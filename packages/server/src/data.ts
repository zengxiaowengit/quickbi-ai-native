// 查询服务：按数据集白名单校验结构化请求 → 生成 SQL → 在 StarRocks 上执行 → 编码换成名称。
// 数据集定义从配置库读取，所以在界面上或由 AI 新建 / 修改数据集后立即可查，不用重启。
// 用谁的账号查由看板的权限方式决定：默认是打开人自己的账号，行列权限在 StarRocks 里生效；“只按菜单”的看板用公共账号。
import { randomUUID } from 'node:crypto';
import {
  BIError, blockedReason, checkDataset, checkSql, clone, derived, expandMeasures, fail, isActive, iso, needsDates, tablesOf, toColumnsSql, toCountSql, toDateRangeSql, toDatesSql, toDetailSql, toPreviewSql, toSql, toTreeSql, toValuesSql,
  validateDetail, validateFilter, validateQuery,
  type BIConfig, type Column, type DataSource, type Dataset, type DateInfo, type Row, type ScopeInfo, type TableInfo, type TableMeta, type User
} from '@anbi/core';
import { accountOf } from './access';
import { codecOf, type DictSource } from './dict';
import type { Repo } from './repo';

/** 执行 SQL 时的上下文 */
export interface QueryCtx {
  /** 这次查询的编号，写进 SQL 注释和审计，出问题时两边能对上 */
  qid: string;
  user: User;
  /** self 用打开人自己的账号；platform 用给 ANBI 的公共账号 */
  as: 'self' | 'platform';
  purpose: 'query' | 'detail' | 'values' | 'dates' | 'preview' | 'meta';
  dataset?: string;
  board?: string;
  widget?: string;
  /** 页面关了、条件变了：等这个结果的人都不要了 */
  signal?: AbortSignal;
}
/** 一次查询的记录，给审计和慢查询排查用 */
export interface QueryRecord extends QueryCtx { sql: string; ms: number; rows: number; error?: string }

/** 表的元数据：来自数据网关（问数 MCP）。没有时退回 SHOW COLUMNS */
export interface MetaSource {
  search?(q: string, user: User): Promise<TableInfo[]>;
  table?(name: string, user: User): Promise<TableMeta | null>;
}
/** 数据就绪：返回这些表都跑完的最近一天；没有记录返回 null */
export type ReadySource = (tables: string[]) => Promise<string | null>;

export interface DataServiceOptions {
  execute(sql: string, ctx: QueryCtx): Promise<Row[]>;
  meta?: MetaSource;
  dict?: DictSource;
  ready?: ReadySource;
  /** 数据权限说明 */
  scope?(o: { user: User; as: 'self' | 'platform'; dataset: Dataset; tables: string[] }): Promise<ScopeInfo>;
  /** 每执行一条 SQL 调用一次（缓存命中不调用） */
  onQuery?(r: QueryRecord): void;
  /** 返回 SQL 给前端“查看 SQL”，默认开启 */
  exposeSql?: boolean;
  /** 聚合查询的行数上限，默认 5000 */
  maxRows?: number;
  /** 查询结果的缓存时间（毫秒），默认 5 分钟；实时数据集 10 秒 */
  cacheTtl?: number;
}
type Conf = Pick<Repo, 'load' | 'subscribe'>;

/** 按用户提供 DataSource：服务端会话（AI 接口）和 HTTP 查询接口都用它 */
export function createDataService(repo: Conf, o: DataServiceOptions) {
  const ttl = o.cacheTtl ?? 300_000, maxRows = o.maxRows ?? 5000, cache = new Map<string, { at: number; v: Promise<unknown> }>(), lastReady = new Map<string, DateInfo>();
  let conf: Promise<BIConfig> | null = null;
  repo.subscribe(() => { conf = null; });
  const config = () => (conf ??= repo.load().then(s => s.config, e => { conf = null; throw e; }));
  async function dataset(id: unknown): Promise<Dataset> {
    const c = await config();
    if (typeof id !== 'string' || !Object.hasOwn(c.datasets, id)) fail(`没有数据集 ${String(id)}`);
    return c.datasets[id as string];
  }
  function cached<T>(key: string, fn: () => Promise<T>, max = ttl): Promise<T> {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < max) return hit.v as Promise<T>;
    const v = fn();
    cache.set(key, { at: Date.now(), v });
    v.catch(() => { if (cache.get(key)?.v === v) cache.delete(key); });
    if (cache.size > 5000) cache.delete(cache.keys().next().value!);
    return v;
  }
  async function run(sql: string, c: Omit<QueryCtx, 'qid'>): Promise<Row[]> {
    const ctx: QueryCtx = { qid: randomUUID().slice(0, 8), ...c }, t = Date.now();
    try {
      const rows = await o.execute(sql, ctx);
      o.onQuery?.({ ...ctx, sql, ms: Date.now() - t, rows: rows.length });
      return rows;
    } catch (e) {
      o.onQuery?.({ ...ctx, sql, ms: Date.now() - t, rows: 0, error: (e as Error).message });
      throw e;
    }
  }
  const sqlOut = (sql: string) => (o.exposeSql === false ? {} : { sql });
  /** 数据库驱动可能把 DECIMAL / BIGINT 返回成字符串：指标统一转数字 */
  const numeric = (rows: Row[], measures: string[]) => rows.map(r => { const x = { ...r }; for (const m of measures) if (x[m] != null && typeof x[m] !== 'number') x[m] = Number(x[m]); return x; });
  const life = (ds: Dataset, maxAge?: number) => Math.min(ds.realtime ? Math.min(ttl, 10_000) : ttl, maxAge ?? Infinity);

  function forUser(user: User): Required<DataSource> {
    /** 缓存按账号分：用平台账号查的，大家共用一份 */
    const who = (as: 'self' | 'platform') => (as === 'platform' ? '*' : user.id);
    const account = async (board: string | undefined, ds: Dataset, fields: string[] = []) => accountOf(await config(), board, ds, fields);
    async function range(ds: Dataset, as: 'self' | 'platform', maxAge?: number): Promise<DateInfo> {
      return cached(JSON.stringify(['range', who(as), ds]), async () => {
        const span = async () => {
          const [r] = await run(toDateRangeSql(ds), { user, as, purpose: 'dates', dataset: ds.id });
          if (!r?.date_from || !r?.date_to) fail(`数据集「${ds.title}」里没有数据，或者你没有权限看`);
          return { from: String(r.date_from), to: String(r.date_to), ...(r.time_to && { time: String(r.time_to) }) };
        };
        if (!o.ready || ds.realtime) return { ...(await span()), ...(!ds.realtime && { ready: 'unknown' as const }) };
        const k = JSON.stringify([who(as), ds.id]), first = () => cached(JSON.stringify(['first', who(as), ds]), span, 86_400_000);
        try {
          const to = await o.ready(tablesOf(ds)), s = await first();
          const info: DateInfo = to ? { from: s.from, to: to < s.from ? s.to : to, ready: 'ok' } : { ...(await span()), ready: 'unknown' };
          lastReady.set(k, info);
          return info;
        } catch (e) {
          const old = lastReady.get(k);
          if (old) return { ...old, ready: 'stale' };
          throw e;
        }
      }, life(ds, maxAge));
    }
    const src: Required<DataSource> = {
      async dateRange(id, board) { const ds = await dataset(id); return range(ds, await account(board, ds)); },
      async values(id, field, within, board) {
        const ds = await dataset(id), d = ds.dims[field] ?? fail(`数据集「${ds.title}」没有维度 ${field}`), fs = (within ?? []).filter(isActive).map(f => validateFilter(ds, f));
        const as = await account(board, ds, [field, ...fs.flatMap(f => [f.field, ...(f.levels ?? [])])]);
        return cached(JSON.stringify(['values', who(as), ds.id, field, d, fs]), async () => {
          const codec = await codecOf(ds, [field, ...fs.flatMap(f => [f.field, ...(f.levels ?? [])])], o.dict);
          // 只扫最近一年的分区；老数据里才有的取值不出现在下拉里
          const r = await range(ds, as), from = r.from > yearAgo(r.to) ? r.from : yearAgo(r.to);
          return codec.values(field, (await run(toValuesSql(ds, field, { range: { from, to: r.to }, filters: codec.filters(fs) }), { user, as, purpose: 'values', dataset: ds.id, board })).map(x => String(x.v)));
        });
      },
      async tree(id, levels, board) {
        const ds = await dataset(id);
        if (!Array.isArray(levels) || !levels.length || levels.some(l => !Object.hasOwn(ds.dims, l))) fail('levels 应为维度数组');
        const as = await account(board, ds, levels);
        return cached(JSON.stringify(['tree', who(as), ds.id, levels]), async () => {
          const codec = await codecOf(ds, levels, o.dict), r = await range(ds, as), from = r.from > yearAgo(r.to) ? r.from : yearAgo(r.to);
          const rows = codec.rows(await run(toTreeSql(ds, levels, { range: { from, to: r.to } }), { user, as, purpose: 'values', dataset: ds.id, board }), levels), orders = levels.map(l => new Map((ds.dims[l].values ?? codec.known(l) ?? []).map((v, i) => [v, i])));
          return rows.map(x => levels.map(l => String(x[l]))).sort((a, b) => { for (let i = 0; i < levels.length; i++) { const d = (orders[i].get(a[i]) ?? 1e9) - (orders[i].get(b[i]) ?? 1e9) || a[i].localeCompare(b[i], 'zh'); if (d) return d; } return 0; });
        });
      },
      async query(req) {
        const ds = await dataset(req?.dataset), { maxAge, board, widget, ...q } = validateQuery(ds, req, maxRows), used = [...q.filters, ...(q.having?.filters ?? [])];
        const as = await account(board, ds, [...q.dims, ...q.measures, ...used.flatMap(f => [f.field, ...(f.levels ?? [])]), ...(q.having?.by ?? [])]);
        return cached(JSON.stringify(['query', who(as), ds, q]), async () => {
          const codec = await codecOf(ds, [...q.dims, ...used.flatMap(f => f.levels ?? [f.field])], o.dict), x = { ...q, filters: codec.filters(q.filters) }, ctx = { user, as, purpose: 'query' as const, dataset: ds.id, board, widget };
          // 期末、日均要先知道区间里哪些天有数据
          const dates = needsDates(ds, x) ? await cached(JSON.stringify(['dates', who(as), ds.id, ds.table ?? ds.sql, x.range]), async () => (await run(toDatesSql(ds, x.range), { ...ctx, purpose: 'dates' })).map(r => String(r.d)), life(ds, maxAge)) : undefined;
          const sql = toSql(ds, x, dates), rows = numeric(codec.rows(await run(sql, ctx), q.dims), q.measures);
          const notes = Object.fromEntries(expandMeasures(ds, q.measures).filter(k => !derived(ds.measures[k])).flatMap(k => { const t = blockedReason(ds, k, q.dims, q.filters); return t ? [[k, t]] : []; }));
          return { rows, ...sqlOut(sql), ...(Object.keys(notes).length && { notes }) };
        }, life(ds, maxAge));
      },
      async detail(req) {
        const ds = await dataset(req?.dataset), q = validateDetail(ds, req), used = [...q.filters, ...(q.having?.filters ?? [])];
        const as = await account(q.board, ds, [...q.dims, ...q.measures, ...used.flatMap(f => [f.field, ...(f.levels ?? [])])]);
        const codec = await codecOf(ds, [...q.dims, ...used.flatMap(f => f.levels ?? [f.field])], o.dict), x = { ...q, filters: codec.filters(q.filters) }, ctx = { user, as, purpose: 'detail' as const, dataset: ds.id, board: q.board, widget: q.widget };
        const sql = toDetailSql(ds, x), [rows, count] = await Promise.all([run(sql, ctx), cached(JSON.stringify(['count', who(as), ds, x.range, x.filters, x.having]), () => run(toCountSql(ds, x), ctx), life(ds, q.maxAge))]);
        return { rows: numeric(codec.rows(rows, q.dims), q.measures), total: Number(count[0]?.total ?? 0), ...sqlOut(sql) };
      },
      async tables(q) {
        if (!o.meta?.search) fail('没有接数据网关，请直接填写库名.表名');
        return o.meta!.search!(String(q ?? '').slice(0, 200), user);
      },
      async table(name) {
        if (typeof name !== 'string' || !/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/.test(name)) fail('表名应为 表名 或 库名.表名');
        const m = await o.meta?.table?.(name, user).catch(() => null);
        if (m) return m;
        // 网关没有登记这张表：退回表结构
        const rows = await run(toColumnsSql(name), { user, as: 'self', purpose: 'meta' }).catch(e => { throw new BIError(`读不到表 ${name} 的字段：${(e as Error).message}`); });
        return { name, columns: rows.map(r => ({ name: String(r.Field ?? r.field ?? r.COLUMN_NAME), type: String(r.Type ?? r.type ?? r.DATA_TYPE ?? ''), ...((r.Comment ?? r.comment) && { comment: String(r.Comment ?? r.comment) }) })), notes: ['数据网关里没有登记这张表，下面是表结构；口径请找表的负责人确认'] };
      },
      async preview(p, limit = 20) {
        const n = Math.min(100, Math.max(1, Math.floor(limit))), warnings: string[] = [], ds = p.dataset ? checkDataset(clone(p.dataset)) : null, from = { table: ds?.table ?? p.table, sql: ds?.sql ?? p.sql };
        if (!from.table === !from.sql) fail('table、sql、dataset 给其中一个');
        if (from.table && !/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/.test(from.table)) fail('表名应为 表名 或 库名.表名');
        const info = from.sql ? checkSql(from.sql) : null, ctx = { user, as: 'self' as const, purpose: 'preview' as const }, meta = from.table ? await src.table(from.table).catch(() => null) : null;
        if (info?.star) warnings.push('SQL 里用了 SELECT *：表加字段后结果会变，请把要用的字段写出来');
        const dateField = ds?.dateField ?? meta?.dateField, day = dateField ? (await run(toDateRangeSql({ ...from, id: 'preview', dateField } as Dataset), { ...ctx, purpose: 'dates' }).catch(() => []))[0]?.date_to : undefined;
        if (!dateField && from.table) warnings.push('没有识别到日期列，预览直接取前几行');
        if (dateField && !day) warnings.push(`日期列 ${dateField} 里没有数据，或者你没有权限看`);
        const sql = toPreviewSql(from, { dateField, date: day == null ? undefined : String(day), limit: n }), rows = await run(sql, ctx), known = new Map((meta?.columns ?? []).map(c => [c.name, c]));
        const names = rows.length ? Object.keys(rows[0]) : meta?.columns.map(c => c.name) ?? info?.columns ?? [];
        const guess = (k: string): string => { const v = rows.find(r => r[k] != null)?.[k]; return typeof v === 'number' ? 'DOUBLE' : typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? 'DATE' : typeof v === 'string' && /^\d{4}-\d\d-\d\d \d\d:/.test(v) ? 'DATETIME' : 'VARCHAR'; };
        const columns: Column[] = names.map(k => known.get(k) ?? { name: k, type: guess(k) });
        // 登记的表粒度和实际对不上时，不能相加的指标会算错
        if (ds?.grain?.length && ds.table && day) {
          const [c] = await run(`SELECT COUNT(*) AS n, COUNT(DISTINCT CONCAT(${ds.grain.map(k => `IFNULL(${ds.dims[k].column ?? k}, '')`).join(", '|', ")})) AS u FROM ${ds.table} WHERE ${ds.dateField} = '${String(day)}'`, ctx).catch(() => []);
          if (c && Number(c.n) > Number(c.u)) warnings.push(`表的粒度登记为“每天每个${ds.grain.map(k => ds.dims[k].label).join(' × ')}一行”，但最近一天有 ${c.n} 行、只有 ${c.u} 个组合，请核对`);
        }
        return { columns, rows, sql, ...(warnings.length && { warnings }) };
      },
      async scope(id, board) {
        const ds = await dataset(id), as = await account(board, ds);
        if (!o.scope) return { by: as === 'self' ? 'self' : 'platform', account: as === 'self' ? user.name : '平台账号', rules: [], error: '没有接数据权限说明' };
        return o.scope({ user, as, dataset: ds, tables: tablesOf(ds) });
      }
    };
    return src;
  }
  return { forUser, dataset, /** 清掉缓存 */ clear: () => cache.clear() };
}
const yearAgo = (d: string) => { const x = new Date(`${d}T00:00:00`); x.setFullYear(x.getFullYear() - 1); return iso(x); };
export type DataService = ReturnType<typeof createDataService>;
