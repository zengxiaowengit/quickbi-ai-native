// 取数前的检查：看板有没有权限、数据集是不是他能看的看板在用、明细一次能取多少行。页面的查询接口和 AI 会话都走这里。
// 部门、客户等行列权限不在这里管：用打开人自己的账号查，StarRocks 里的权限照常生效。
import { BIError, SHARE_PREFIX, type BIConfig, type Dashboard, type DataSource, type Share, type User } from '@anbi/core';
import { accountOf } from './access';
import type { DataService } from './data';
import { NO_BOARD, type Repo } from './repo';
import { callInfo, withCall } from './util';
import { rangeKey, type Rights } from './view';

/** 一次取的明细超过这么多行，就算导出 */
export const BROWSE_ROWS = 200;
export const EXPORT_LIMIT = 50_000;

/** 没有真的查库的取数：用了缓存，或者被拦下来了 */
export interface AccessNote { user: User; purpose: 'query' | 'detail'; board?: string; widget?: string; dataset?: string; account: 'self' | 'platform'; rows: number; ms: number; error?: string }
export interface GuardOptions {
  repo: Repo;
  data: DataService;
  /** 明细最多看、最多导出多少行，默认 5 万 */
  exportLimit?: number;
  /** 用了缓存或被拦下来时调用，记进访问记录（真的查了库的由 onQuery 记） */
  onAccess?(n: AccessNote): void;
}

const datasetsOf = (d: Pick<Dashboard, 'dataset' | 'widgets'>) => [d.dataset, ...d.widgets.map(w => w.dataset ?? d.dataset)];
const deny = (m: string): never => { throw new BIError(m, 403); };

export function createGuard(o: GuardOptions) {
  const max = Math.min(o.exportLimit ?? EXPORT_LIMIT, EXPORT_LIMIT), shares = new Map<string, { at: number; v: Promise<Share | null> }>(), used = new WeakMap<BIConfig, Map<string, Set<string>>>();
  /** 问数结果页的内容，半分钟内不重复读库 */
  function share(id: string) {
    let hit = shares.get(id);
    if (!hit || Date.now() - hit.at > 30_000) {
      shares.delete(id);
      shares.set(id, hit = { at: Date.now(), v: o.repo.getShare(id) });
      hit.v.catch(() => shares.delete(id));
      if (shares.size > 500) shares.delete(shares.keys().next().value!);
    }
    return hit.v;
  }
  /** 他能看的看板用到的数据集。没发布过的看板也算：可能是通过分享链接打开的 */
  function usedBy(conf: BIConfig, visible: ReadonlySet<string> | null) {
    const k = rangeKey(visible);
    let m = used.get(conf), s: Set<string> | undefined;
    if (!m) used.set(conf, m = new Map());
    if (!(s = m.get(k))) m.set(k, s = new Set(Object.entries(conf.dashboards).filter(([id]) => !visible || visible.has(id)).flatMap(([id, d]) => datasetsOf(conf.published[id] ?? d))));
    return s;
  }
  async function allow(rights: Rights, dataset: string, board?: string) {
    const [{ edit, visible = null }, { config: conf }] = await Promise.all([rights.view(), o.repo.load()]);
    if (typeof board === 'string' && board.startsWith(SHARE_PREFIX)) {
      const s = await share(board.slice(SHARE_PREFIX.length));
      if (!s?.widgets) return deny('打不开这个结果页：链接不存在或已经失效');
      return datasetsOf({ dataset: s.dataset!, widgets: s.widgets }).includes(dataset) ? undefined : deny('这个结果页没有用到要查的数据集');
    }
    // 编辑的人刚新建、还没存进库的看板不在配置里，按没有看板处理
    if (board && (Object.hasOwn(conf.dashboards, board) ? visible && !visible.has(board) : !edit)) deny(NO_BOARD);
    if (!edit && Object.hasOwn(conf.datasets, dataset) && !usedBy(conf, visible).has(dataset)) deny(`你能看的看板都没有用到数据集 ${dataset}，不能查询它`);
  }

  /** 这个人能用的取数接口 */
  function source(user: User, rights: () => Rights): Required<DataSource> {
    const src = o.data.forUser(user), editor = () => rights().need('edit');
    const look = async <T extends { rows: unknown[] }>(purpose: AccessNote['purpose'], q: { dataset: string; board?: string; widget?: string }, exporting: boolean, run: () => Promise<T>): Promise<T> => withCall({ exporting }, async () => {
      const at = Date.now(), note = async (rows: number, error?: string) => {
        if (!o.onAccess || callInfo()!.sqls) return;
        const conf = (await o.repo.load()).config, ds = conf.datasets[q?.dataset];
        let account: AccessNote['account'] = 'self';
        try { if (ds) account = accountOf(conf, q.board, ds, []); } catch { /* 只是记一笔 */ }
        o.onAccess({ user, purpose, board: q?.board, widget: q?.widget, dataset: q?.dataset, account, rows, ms: Date.now() - at, error });
      };
      try { const r = await run(); await note(r.rows.length); return r; } catch (e) { await note(0, (e as Error).message).catch(() => {}); throw e; }
    });
    // 只包一层检查，参数原样往下传（取消信号等也在里面）
    return {
      ...src,
      async dateRange(...a) { await allow(rights(), a[0], a[1]); return src.dateRange(...a); },
      async values(...a) { await allow(rights(), a[0], a[3]); return src.values(...a); },
      async tree(...a) { await allow(rights(), a[0], a[2]); return src.tree(...a); },
      async scope(...a) { await allow(rights(), a[0], a[1]); return src.scope(...a); },
      query: (...a) => look('query', a[0], false, async () => { await allow(rights(), a[0]?.dataset, a[0]?.board); return src.query(...a); }),
      detail(q, ...rest) {
        const { limit, offset } = q ?? {}, many = Number(limit) > BROWSE_ROWS;
        return look('detail', q, many, async () => {
          const r = rights();
          await allow(r, q?.dataset, q?.board);
          if (many && !(await r.can('export'))) deny(`你没有导出权限，一次最多看 ${BROWSE_ROWS} 行明细`);
          if (Number(offset) >= max) deny(`明细最多看、最多导出前 ${max} 行，请先缩小条件`);
          return src.detail(Number.isInteger(limit) && Number.isInteger(offset) ? { ...q, limit: Math.min(limit, max - offset) } : q, ...rest);
        });
      },
      async tables(...a) { await editor(); return src.tables(...a); },
      async table(...a) { await editor(); return src.table(...a); },
      async preview(...a) { await editor(); return src.preview(...a); }
    };
  }
  return { source, exportLimit: max };
}
export type Guard = ReturnType<typeof createGuard>;
