// 访问记录：谁、什么时候、打开 / 导出 / 查询了什么、用谁的账号查的、多少行、成不成功。写进 anbi_access_log。
// 先放在内存里，每秒或攒够 200 条批量写一次，不拖慢查询；数据库连不上时留着下次再写，留不下的丢弃并报告条数。
import { randomBytes } from 'node:crypto';
import { DEFAULT_SETTINGS, type ScopeInfo, type Settings, type TrackEvent, type User } from '@anbi/core';
import type { QueryRecord } from './data';
import type { SqlDb, SqlValue } from './db';
import type { AccessNote } from './guard';
import { callInfo, clip, every, within, type Channel } from './util';

type AccessKind = 'open' | 'export' | 'query' | 'login' | 'logout';
interface AccessEntry {
  id: string; at: string; kind: AccessKind;
  /** 打开的人 */
  user: string; name: string;
  channel: Channel | null; board: string | null; widget: string | null; dataset: string | null;
  /** 查询的用途：query 图表、detail 明细、export 取很多行明细、values 下拉取值…… */
  purpose: string | null;
  /** self 按打开人的账号查；platform 按公共账号查。runAs 是实际执行的 StarRocks 账号 */
  account: 'self' | 'platform' | null; runAs: string | null;
  format: string | null; rows: number | null; ms: number | null; ok: boolean; cached: boolean; error: string | null;
  /** 当时能看的数据范围 */
  scope: string | null;
  qid: string | null; sql: string | null;
}
interface AuditOptions {
  db: SqlDb;
  /** 公共账号的名称，记在“实际执行的账号”里 */
  sharedAccount?: string;
  /** 登录人对应的 StarRocks 账号，默认同用户 id */
  account?(user: User): string | null | undefined;
  /** 数据范围：写记录前异步取，取不到不影响记录 */
  scope?(user: User, dataset: string, board?: string): Promise<ScopeInfo>;
  /** 现在生效的系统设置（repo.settings）。每次用时取，管理员改了马上生效 */
  settings?(): Settings;
  /** 记下执行的 SQL，默认记 */
  keepSql?: boolean;
  /** 攒多久写一次（毫秒），默认 1000 */
  flushMs?: number;
  onError?(e: unknown): void;
}
interface AccessQuery { user?: string; board?: string; kind?: string; ok?: boolean; from?: string; to?: string; /** 只要比这一条更早的，翻页用 */ before?: string; limit?: number }

const BATCH = 200, MAX_QUEUE = 10_000, DAY = 86_400_000;
const COLS = ['id', 'at', 'kind', 'user_id', 'user_name', 'channel', 'board', 'widget', 'dataset', 'purpose', 'account', 'run_as', 'format', 'n_rows', 'ms', 'ok', 'cached', 'error', 'scope', 'qid', 'sql_text'];
/** 编号按时间递增：按编号排序就是按时间排序，清理时也按编号删 */
const idAt = (t: number, tail = '') => t.toString(36).padStart(9, '0') + tail;
/** 取数层给了一句话说明就用它，没有时按规则拼 */
const scopeText = (s: ScopeInfo & { summary?: string }) => s.summary ?? (s.rules.map(r => `${r.label}：${r.values === 'all' ? '全部' : r.values.length ? r.values.slice(0, 20).join('、') + (r.values.length > 20 ? ` 等 ${r.values.length} 个` : '') : '无'}`).join('；') || s.error || '没有行范围限制');

export function createAudit(o: AuditOptions) {
  const { db } = o, scopes = new Map<string, { at: number; v: Promise<string | null> }>();
  type Item = { e: AccessEntry; who?: User };
  let queue: Item[] = [], n = 0, dropped = 0, writing: Promise<void> | null = null;
  const stop = every(o.flushMs ?? 1000, flush, o.onError), stopPurge = every(3_600_000, purge, o.onError);

  function push(p: Partial<AccessEntry> & Pick<AccessEntry, 'kind'>, user: User, ok = true) {
    if (queue.length >= MAX_QUEUE) { dropped++; return; }
    const t = Date.now(), runAs = p.account === 'platform' ? o.sharedAccount ?? '公共账号' : p.account === 'self' ? o.account?.(user) ?? user.id : null;
    queue.push({
      e: {
        id: idAt(t, (n = (n + 1) % 1_679_616).toString(36).padStart(4, '0') + randomBytes(4).toString('hex')), at: new Date(t).toISOString(), user: user.id, name: user.name, channel: callInfo()?.channel ?? null,
        board: null, widget: null, dataset: null, purpose: null, account: null, runAs, format: null, rows: null, ms: null, ok, cached: false, error: null, scope: null, qid: null, sql: null, ...p
      }, who: user
    });
    if (queue.length >= BATCH) void flush().catch(e => o.onError?.(e));
  }
  /** 数据范围五分钟内只取一次。取不到就留空 */
  function scopeOf(user: User, e: AccessEntry): Promise<string | null> | null {
    if (!o.scope || !e.dataset || (e.kind !== 'query')) return null;
    const k = `${e.account === 'platform' ? '*' : user.id}|${e.dataset}`;
    let hit = scopes.get(k);
    if (!hit || Date.now() - hit.at > 300_000) {
      scopes.delete(k);
      scopes.set(k, hit = { at: Date.now(), v: within(o.scope(user, e.dataset, e.account === 'platform' ? e.board ?? undefined : undefined), 3000, '取数据范围超时').then(scopeText, () => null) });
      if (scopes.size > 5000) scopes.delete(scopes.keys().next().value!);
    }
    return hit.v;
  }
  function flush(): Promise<void> {
    return (writing ??= (async () => {
      while (queue.length) {
        const part = queue.slice(0, BATCH);
        await Promise.all(part.map(async x => { if (x.who && x.e.scope == null) x.e.scope = (await scopeOf(x.who, x.e)) ?? null; }));
        const row = ({ e }: Item): SqlValue[] => [e.id, e.at, e.kind, clip(e.user, 64) ?? '', clip(e.name, 64) ?? '', e.channel, clip(e.board, 64), clip(e.widget, 64), clip(e.dataset, 64), clip(e.purpose, 16), e.account, clip(e.runAs, 64), clip(e.format, 16), e.rows, e.ms, e.ok ? 1 : 0, e.cached ? 1 : 0, clip(e.error, 500), clip(e.scope, 1000), clip(e.qid, 32), o.keepSql === false ? null : clip(e.sql, 100_000)];
        await db.run(`INSERT INTO anbi_access_log (${COLS.join(', ')}) VALUES ${part.map(() => `(${COLS.map(() => '?').join(', ')})`).join(', ')}`, part.flatMap(row));
        queue = queue.slice(part.length);
      }
      if (dropped) { const d = dropped; dropped = 0; o.onError?.(new Error(`访问记录积压太多，丢弃了 ${d} 条`)); }
    })().finally(() => { writing = null; }));
  }
  /** 清理过期的记录：一批最多 5000 条，不长时间占着表 */
  async function purge() {
    const keep = (o.settings?.() ?? DEFAULT_SETTINGS).logDays, cut = idAt(Date.now() - keep * DAY);
    if (!keep) return;
    for (;;) {
      const [r] = await db.all<{ id: string }>('SELECT id FROM anbi_access_log WHERE id < ? ORDER BY id LIMIT 1 OFFSET 4999', [cut]);
      await db.run('DELETE FROM anbi_access_log WHERE id <= ?', [r?.id ?? cut]);
      if (!r) return;
    }
  }

  return {
    /** 接到 createDataService 的 onQuery */
    onQuery(r: QueryRecord) {
      const c = callInfo();
      if (c) c.sqls++;
      // 取日期、读表结构是查询的准备工作，成功的不记
      if ((r.purpose === 'dates' || r.purpose === 'meta') && !r.error) return;
      push({ kind: 'query', board: r.board ?? null, widget: r.widget ?? null, dataset: r.dataset ?? null, purpose: c?.exporting && r.purpose === 'detail' ? 'export' : r.purpose, account: r.as, rows: r.rows, ms: r.ms, error: r.error ?? null, qid: r.qid, sql: r.sql }, r.user, !r.error);
    },
    /** 用了缓存、或者没查就被拦下来的 */
    onAccess(a: AccessNote) {
      push({ kind: 'query', board: a.board ?? null, widget: a.widget ?? null, dataset: a.dataset ?? null, purpose: a.purpose === 'detail' && callInfo()?.exporting ? 'export' : a.purpose, account: a.account, rows: a.rows, ms: a.ms, error: a.error ?? null, cached: !a.error }, a.user, !a.error);
    },
    /** 页面上打开看板、导出文件 */
    track(user: User, e: TrackEvent & { rows?: number }, account: 'self' | 'platform') {
      push({ kind: e.type, board: e.board, widget: e.widget ?? null, format: e.format ?? null, rows: e.rows ?? null, account }, user);
    },
    /** 登录、退出。没登录成功时 user 是能认出来的那部分 */
    login(user: User, kind: 'login' | 'logout', error?: string) { push({ kind, error: error ?? null }, user, !error); },
    /** visible 限定能看的看板时，只返回这些看板的记录和他自己的 */
    async list(q: AccessQuery, who?: { user: User; visible?: ReadonlySet<string> | null }): Promise<AccessEntry[]> {
      await flush().catch(e => o.onError?.(e));
      const where: string[] = [], ps: SqlValue[] = [], add = (sql: string, ...v: SqlValue[]) => { where.push(sql); ps.push(...v); };
      if (q.user) add('user_id = ?', q.user);
      if (q.board) add('board = ?', q.board);
      if (q.kind) add('kind = ?', q.kind);
      if (q.ok !== undefined) add('ok = ?', q.ok ? 1 : 0);
      if (q.from) add('at >= ?', q.from);
      if (q.to) add('at < ?', q.to);
      if (q.before) add('id < ?', q.before);
      if (who?.visible) { const ids = [...who.visible]; add(`(user_id = ?${ids.length ? ` OR board IN (${ids.map(() => '?').join(', ')})` : ''})`, who.user.id, ...ids); }
      const rows = await db.all<Record<string, string & number>>(`SELECT ${COLS.join(', ')} FROM anbi_access_log${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`, [...ps, Math.min(Math.max(1, Math.floor(q.limit ?? 100) || 100), 500)]);
      return rows.map(r => ({
        id: r.id, at: r.at, kind: r.kind as string as AccessKind, user: r.user_id, name: r.user_name, channel: r.channel as string as Channel, board: r.board, widget: r.widget, dataset: r.dataset, purpose: r.purpose, account: r.account as string as 'self', runAs: r.run_as,
        format: r.format, rows: r.n_rows == null ? null : Number(r.n_rows), ms: r.ms == null ? null : Number(r.ms), ok: !!Number(r.ok), cached: !!Number(r.cached), error: r.error, scope: r.scope, qid: r.qid, sql: r.sql_text
      }));
    },
    flush, purge, status: () => ({ queued: queue.length, dropped }),
    /** 停止定时任务，把攒着的写完 */
    async close() { stop(); stopPurge(); await flush().catch(e => o.onError?.(e)); }
  };
}
export type Audit = ReturnType<typeof createAudit>;
