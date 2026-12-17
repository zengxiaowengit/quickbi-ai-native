// 查询服务：按数据集白名单校验结构化请求 → 生成 SQL → 以当前用户身份在 StarRocks 上执行。
// 数据集定义从配置库读取，所以在界面上或由 AI 新建 / 修改数据集后立即可查，不用重启。
// 两种接法：
//   execute(sql, user, ds)  生产：用当前用户的身份执行 SQL（行列权限由 SR 生效，见 docs/ARCHITECTURE.md 的注意事项）
//   source(user)            开发 / 演示：直接给一个 DataSource（例如模拟数据）
import {
  BIError, fail, toColumnsSql, toCountSql, toDateRangeSql, toDetailSql, toSql, toValuesSql, validateDetail, validateQuery,
  type Column, type DataSource, type Dataset, type DetailRequest, type DetailResult, type QueryRequest, type QueryResult, type Row, type User
} from '@litebi/core';
import type { Repo } from './repo';

export interface DataServiceOptions {
  execute?(sql: string, user: User, ds: Dataset | null): Promise<Row[]>;
  source?(user: User): DataSource;
  /** 返回 SQL 给前端“查看 SQL”，默认开启 */
  exposeSql?: boolean;
  /** 聚合查询的行数上限，默认 5000 */
  maxRows?: number;
  /** 日期范围、维度取值的缓存时间（毫秒），默认 5 分钟。缓存键包含用户 */
  cacheTtl?: number;
}

/** 按用户提供 DataSource：服务端会话（AI 接口）和 HTTP 查询接口都用它 */
export function createDataService(repo: Repo, o: DataServiceOptions) {
  if (!o.execute && !o.source) throw new Error('createDataService 需要 execute 或 source');
  const ttl = o.cacheTtl ?? 300_000, maxRows = o.maxRows ?? 5000, cache = new Map<string, { at: number; v: Promise<unknown> }>();
  let dsCache: { rev: number; map: Record<string, Dataset> } | null = null;
  repo.subscribe(() => { dsCache = null; });
  async function dataset(id: unknown): Promise<Dataset> {
    if (!dsCache) { const s = await repo.load(); dsCache = { rev: s.revision, map: s.config.datasets }; }
    if (typeof id !== 'string' || !Object.hasOwn(dsCache.map, id)) fail(`没有数据集 ${String(id)}`);
    return dsCache.map[id];
  }
  const cached = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.v as Promise<T>;
    const v = fn();
    cache.set(key, { at: Date.now(), v });
    v.catch(() => cache.delete(key));
    if (cache.size > 5000) cache.delete(cache.keys().next().value!);
    return v;
  };
  const sqlOut = (sql: string) => (o.exposeSql === false ? {} : { sql });
  /** 数据库驱动可能把 DECIMAL / BIGINT 返回成字符串：指标统一转数字 */
  const numeric = (ds: Dataset, rows: Row[], measures: string[]) => rows.map(r => {
    const x = { ...r };
    for (const m of measures) if (x[m] != null && typeof x[m] !== 'number') x[m] = Number(x[m]);
    for (const [k, d] of Object.entries(ds.measures)) if (d.ratio && k in x && x[k] != null) x[k] = Number(x[k]);
    return x;
  });

  function forUser(user: User): DataSource {
    const src = o.source?.(user), key = (...p: unknown[]) => JSON.stringify([user.id, ...p]);
    const run = (sql: string, ds: Dataset | null) => o.execute!(sql, user, ds);
    return {
      async dateRange(id) {
        const ds = await dataset(id);
        return cached(key('range', ds.id, ds.table, ds.dateField), async () => {
          if (src) return src.dateRange(ds.id);
          const [r] = await run(toDateRangeSql(ds), ds);
          if (!r?.date_from || !r?.date_to) fail(`数据集 ${ds.title} 的表里没有数据，或当前用户无权查看`);
          return { from: String(r.date_from), to: String(r.date_to) };
        });
      },
      async values(id, field) {
        const ds = await dataset(id);
        if (!Object.hasOwn(ds.dims, field)) fail(`数据集 ${ds.title} 没有维度 ${field}`);
        return cached(key('values', ds.id, field, ds.dims[field].column ?? field), async () =>
          src ? src.values(ds.id, field) : (await run(toValuesSql(ds, field), ds)).map(r => String(r.v)));
      },
      async query(req: QueryRequest): Promise<QueryResult> {
        const ds = await dataset(req?.dataset), q = validateQuery(ds, req, maxRows);
        if (src) { const r = await src.query(q); return { rows: r.rows, ...sqlOut(r.sql ?? toSql(ds, q)) }; }
        const sql = toSql(ds, q);
        return { rows: numeric(ds, await run(sql, ds), q.measures), ...sqlOut(sql) };
      },
      async detail(req: DetailRequest): Promise<DetailResult> {
        const ds = await dataset(req?.dataset), q = validateDetail(ds, req);
        if (src) { const r = await src.detail(q); return { rows: r.rows, total: r.total, ...sqlOut(r.sql ?? toDetailSql(ds, q)) }; }
        const sql = toDetailSql(ds, q), [rows, count] = await Promise.all([run(sql, ds), run(toCountSql(ds, q), ds)]);
        return { rows: numeric(ds, rows, q.measures), total: Number(count[0]?.total ?? 0), ...sqlOut(sql) };
      },
      async columns(table: string): Promise<Column[]> {
        if (typeof table !== 'string' || !/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/.test(table)) fail('表名应为 表名 或 库名.表名');
        if (src) return src.columns ? src.columns(table) : fail('当前取数方式不支持读取表字段');
        const rows = await run(toColumnsSql(table), null).catch(e => { throw new BIError(`读不到表 ${table} 的字段：${(e as Error).message}`); });
        return rows.map(r => ({ name: String(r.Field ?? r.field ?? r.COLUMN_NAME), type: String(r.Type ?? r.type ?? r.DATA_TYPE ?? ''), ...((r.Comment ?? r.comment) && { comment: String(r.Comment ?? r.comment) }) }));
      }
    };
  }
  return { forUser, dataset };
}
export type DataService = ReturnType<typeof createDataService>;
