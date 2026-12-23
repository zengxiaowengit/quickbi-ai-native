// 访问记录：谁、什么时候、在哪个空间打开 / 查询 / 导出 / 分享了什么、用哪个账号查的、当时能看多大范围、成不成功。写进 anbi_access_log。
// 范围只记一句话和编号，编号对应的完整条件存在 anbi_scope，一样的只存一份。
// 先放在内存里，每秒或攒够 200 条批量写一次，不拖慢查询；数据库连不上时留着下次再写，留不下的丢弃并报告条数。
import { randomBytes } from 'node:crypto';
import { DEFAULT_SETTINGS, type ScopeInfo, type Settings, type User } from '@anbi/core';
import type { AccessNote, QueryRecord } from './data';
import { isDup, type SqlDb, type SqlValue } from './db';
import type { Decision } from './decide';
import { callInfo, clip, every, type Channel } from './util';

type AccessKind = 'open' | 'export' | 'query' | 'share' | 'check' | 'login' | 'logout';
interface AccessEntry {
  id: string; at: string; kind: AccessKind; space: string | null;
  user: string; name: string;
  channel: Channel | null; board: string | null; widget: string | null; dataset: string | null;
  /** 查询的用途：query 图表、detail 明细、export 取很多行明细、values 下拉取值…… */
  purpose: string | null;
  /** 怎么查的，同 ScopeInfo.by。runAs 是实际执行的 StarRocks 账号 */
  account: ScopeInfo['by'] | null; runAs: string | null;
  format: string | null; rows: number | null; ms: number | null; ok: boolean; cached: boolean; error: string | null;
  /** 当时能看的范围，一句话；scopeKey 是编号 */
  scope: string | null; scopeKey: string | null;
  qid: string | null; sql: string | null;
}
interface AuditOptions {
  db: SqlDb;
  /** 登录人对应的 StarRocks 账号，默认同用户 id */
  account?(user: User): string | null | undefined;
  /** 现在生效的系统设置（repo.settings）。每次用时取，管理员改了马上生效 */
  settings?(): Settings;
  /** 记下执行的 SQL，默认记 */
  keepSql?: boolean;
  /** 攒多久写一次（毫秒），默认 1000 */
  flushMs?: number;
  onError?(e: unknown): void;
}
/** 页面和命令里要记的事；text 是补充说明 */
export interface TrackNote { type: 'open' | 'export' | 'share' | 'check'; board?: string; widget?: string; dataset?: string; format?: string; rows?: number; text?: string }
export interface AccessQuery {
  space?: string; user?: string; board?: string; /** export 包括取了很多行明细的查询 */ kind?: string; ok?: boolean; from?: string; to?: string; /** 只要比这一条更早的，翻页用 */ before?: string; limit?: number;
  /** 只看这个人自己的，和这些看板的 */
  only?: { user: string; boards: string[] };
}

const BATCH = 200, MAX_QUEUE = 10_000, DAY = 86_400_000;
const COLS = ['id', 'at', 'kind', 'space', 'user_id', 'user_name', 'channel', 'board', 'widget', 'dataset', 'purpose', 'account', 'run_as', 'format', 'n_rows', 'ms', 'ok', 'cached', 'error', 'scope', 'scope_key', 'qid', 'sql_text'];
/** 编号按时间递增：按编号排序就是按时间排序，清理时也按编号删 */
const idAt = (t: number, tail = '') => t.toString(36).padStart(9, '0') + tail;

export function createAudit(o: AuditOptions) {
  const { db } = o;
  /** 等着写的，和没写过的范围 */
  let queue: AccessEntry[] = [], n = 0, dropped = 0, writing: Promise<void> | null = null;
  const scopes = new Map<string, string>(), known = new Set<string>();
  const stop = every(o.flushMs ?? 1000, flush, o.onError), stopPurge = every(3_600_000, purge, o.onError);

  function push(p: Partial<AccessEntry> & Pick<AccessEntry, 'kind'>, user: User, ok = true) {
    if (queue.length >= MAX_QUEUE) { dropped++; return; }
    const t = Date.now();
    queue.push({
      id: idAt(t, (n = (n + 1) % 1_679_616).toString(36).padStart(4, '0') + randomBytes(4).toString('hex')), at: new Date(t).toISOString(), space: null, user: user.id, name: user.name, channel: callInfo()?.channel ?? null,
      board: null, widget: null, dataset: null, purpose: null, account: null, runAs: null, format: null, rows: null, ms: null, ok, cached: false, error: null, scope: null, scopeKey: null, qid: null, sql: null, ...p
    });
    if (queue.length >= BATCH) void flush().catch(e => o.onError?.(e));
  }
  /** 用哪个账号、什么范围。没通过的没有查，不写账号 */
  function how(d: Decision | undefined, user: User): Partial<AccessEntry> {
    if (!d?.ok) return {};
    if (d.scope && !known.has(d.scope)) scopes.set(d.scope, JSON.stringify(d.guards));
    return { account: d.as, runAs: d.account ?? o.account?.(user) ?? user.id, scope: d.said, scopeKey: d.scope ?? null };
  }
  function flush(): Promise<void> {
    return (writing ??= (async () => {
      while (queue.length) {
        for (const [id, body] of scopes) {
          // 别的副本写过了就行；死锁、等锁超时的这一次没写进去，留着下次再写
          await db.run('INSERT INTO anbi_scope (id, body, at) VALUES (?, ?, ?)', [id, body, new Date().toISOString()]).catch(e => { if (!isDup(e)) throw e; });
          scopes.delete(id); known.add(id);
          if (known.size > 10_000) known.clear();
        }
        const part = queue.slice(0, BATCH);
        const row = (e: AccessEntry): SqlValue[] => [e.id, e.at, e.kind, clip(e.space, 32), clip(e.user, 64) ?? '', clip(e.name, 64) ?? '', e.channel, clip(e.board, 64), clip(e.widget, 64), clip(e.dataset, 64), clip(e.purpose, 16), e.account, clip(e.runAs, 64), clip(e.format, 16), e.rows, e.ms, e.ok ? 1 : 0, e.cached ? 1 : 0, clip(e.error, 500), clip(e.scope, 1000), e.scopeKey, clip(e.qid, 32), o.keepSql === false ? null : clip(e.sql, 100_000)];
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
      // 取日期、数行数、读表结构是查询的准备工作，成功的不记
      if ((r.purpose === 'dates' || r.purpose === 'count' || r.purpose === 'meta') && !r.error) return;
      push({ kind: 'query', space: r.space, board: r.board ?? null, widget: r.widget ?? null, dataset: r.dataset ?? null, purpose: callInfo()?.exporting && r.purpose === 'detail' ? 'export' : r.purpose, ...how(r.decided, r.user), rows: r.rows, ms: r.ms, error: r.error ?? null, qid: r.qid, sql: r.sql }, r.user, !r.error);
    },
    /** 用了缓存、或者没查就被拦下来的 */
    onAccess(a: AccessNote) {
      push({ kind: 'query', space: a.space, board: a.board ?? null, widget: a.widget ?? null, dataset: a.dataset ?? null, purpose: a.purpose === 'detail' && callInfo()?.exporting ? 'export' : a.purpose, ...how(a.decided, a.user), rows: a.rows, ms: a.ms, error: a.error ?? null, cached: !a.error }, a.user, !a.error);
    },
    /** 打开看板、导出文件、分享、权限检查 */
    track(user: User, space: string, e: TrackNote) {
      push({ kind: e.type, space, board: e.board ?? null, widget: e.widget ?? null, dataset: e.dataset ?? null, format: e.format ?? null, rows: e.rows ?? null, scope: e.text ?? null }, user);
    },
    /** 登录、退出。没登录成功时 user 是能认出来的那部分 */
    login(user: User, kind: 'login' | 'logout', error?: string) { push({ kind, error: error ?? null }, user, !error); },
    async list(q: AccessQuery): Promise<AccessEntry[]> {
      await flush().catch(e => o.onError?.(e));
      const where: string[] = [], ps: SqlValue[] = [], add = (sql: string, ...v: SqlValue[]) => { where.push(sql); ps.push(...v); };
      if (q.space) add('space = ?', q.space);
      if (q.user) add('user_id = ?', q.user);
      if (q.board) add('board = ?', q.board);
      if (q.kind === 'export') add("(kind = 'export' OR purpose = 'export')"); else if (q.kind) add('kind = ?', q.kind);
      if (q.ok !== undefined) add('ok = ?', q.ok ? 1 : 0);
      if (q.from) add('at >= ?', q.from);
      if (q.to) add('at < ?', q.to);
      if (q.before) add('id < ?', q.before);
      if (q.only) { const { user, boards } = q.only; add(`(user_id = ?${boards.length ? ` OR board IN (${boards.map(() => '?').join(', ')})` : ''})`, user, ...boards); }
      const rows = await db.all<Record<string, string & number>>(`SELECT ${COLS.join(', ')} FROM anbi_access_log${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`, [...ps, Math.min(Math.max(1, Math.floor(q.limit ?? 100) || 100), 500)]);
      return rows.map(r => ({
        id: r.id, at: r.at, kind: r.kind as string as AccessKind, space: r.space, user: r.user_id, name: r.user_name, channel: r.channel as string as Channel, board: r.board, widget: r.widget, dataset: r.dataset, purpose: r.purpose, account: r.account as string as ScopeInfo['by'], runAs: r.run_as,
        format: r.format, rows: r.n_rows == null ? null : Number(r.n_rows), ms: r.ms == null ? null : Number(r.ms), ok: !!Number(r.ok), cached: !!Number(r.cached), error: r.error, scope: r.scope, scopeKey: r.scope_key, qid: r.qid, sql: r.sql_text
      }));
    },
    flush, purge, status: () => ({ queued: queue.length, dropped }),
    /** 停止定时任务，把攒着的写完 */
    async close() { stop(); stopPurge(); await flush().catch(e => o.onError?.(e)); }
  };
}
export type Audit = ReturnType<typeof createAudit>;
