// 结构化请求 → StarRocks SQL 的参考实现。
// 浏览器端只用它生成“查看 SQL”的预览；查询服务（Node）可以直接复用它真正执行。
//
// 安全约定：
// - 表名、列名、聚合表达式只来自管理员维护的 Dataset，从不来自请求；请求里的字段先按 Dataset 白名单校验。
// - 请求里的取值一律经 quote() 转义成字面量。不要改用服务端预处理语句（PREPARE / JDBC useServerPrepStmts=true）：
//   StarRocks 目前在预处理语句下会绕过 Ranger 行过滤和脱敏（StarRocks issue #78176）。
import type { Dataset, DetailRequest, QueryRequest } from './types';
import { fail } from './util';

export const quote = (v: unknown) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
const ident = (s: string) => (/^[A-Za-z_][\w.]*$/.test(s) ? s : fail(`非法的列名或表名：${s}`));

/** 时间维度输出成字符串：day = YYYY-MM-DD，week = 当周周一 YYYY-MM-DD，month = YYYY-MM */
export function dimExpr(ds: Dataset, k: string): string {
  const d = ident(ds.dateField);
  if (k === 'day') return `DATE_FORMAT(${d}, '%Y-%m-%d')`;
  if (k === 'week') return `DATE_FORMAT(DATE_TRUNC('week', ${d}), '%Y-%m-%d')`;
  if (k === 'month') return `DATE_FORMAT(${d}, '%Y-%m')`;
  const def = ds.dims[k] ?? fail(`数据集 ${ds.id} 没有维度 ${k}`);
  return ident(def.column ?? k);
}

export function measureExpr(ds: Dataset, k: string): string {
  const m = ds.measures[k] ?? fail(`数据集 ${ds.id} 没有指标 ${k}`);
  if (m.ratio) return `${measureExpr(ds, m.ratio[0])} / NULLIF(${measureExpr(ds, m.ratio[1])}, 0)`;
  const col = ident(m.column ?? k);
  return m.agg === 'count' ? `COUNT(${col})` : `SUM(${col})`;
}

export function whereSql(ds: Dataset, req: Pick<QueryRequest, 'range' | 'filters'>): string {
  const parts = [`${ident(ds.dateField)} BETWEEN ${quote(req.range.from)} AND ${quote(req.range.to)}`];
  for (const f of req.filters) {
    if (!f.values.length) continue;
    const col = dimExpr(ds, f.field);
    parts.push(f.values.length > 1 ? `${col} IN (${f.values.map(quote).join(', ')})` : `${col} = ${quote(f.values[0])}`);
  }
  return parts.join('\n  AND ');
}

export function toSql(ds: Dataset, req: QueryRequest): string {
  const dims = req.dims, sel = [
    ...dims.map(k => { const e = dimExpr(ds, k); return e === k ? k : `${e} AS ${k}`; }),
    ...req.measures.map(k => `${measureExpr(ds, k)} AS ${k}`)
  ];
  const by = dims.map(k => dimExpr(ds, k)).join(', ');
  const order = req.sort ? `${ident(req.sort.key)} ${req.sort.desc ? 'DESC' : 'ASC'}` : by;
  return `SELECT\n  ${sel.join(',\n  ')}\nFROM ${ident(ds.table)}\nWHERE ${whereSql(ds, req)}`
    + (dims.length ? `\nGROUP BY ${by}` : '')
    + (order ? `\nORDER BY ${order}` : '')
    + (req.limit ? `\nLIMIT ${Math.floor(req.limit)}` : '') + ';';
}

export function toDetailSql(ds: Dataset, req: DetailRequest): string {
  const key = ds.rowKey ? [ident(ds.rowKey.field)] : [];
  const cols = [
    ...key,
    ...req.dims.map(k => { const e = dimExpr(ds, k); return e === k ? k : `${e} AS ${k}`; }),
    ...req.measures.map(k => { const c = ident(ds.measures[k]?.column ?? k); return c === k ? k : `${c} AS ${k}`; })
  ];
  const s = req.sort, order = [s ? `${s.key === 'day' ? ident(ds.dateField) : dimOrMeasure(ds, s.key)} ${s.desc ? 'DESC' : 'ASC'}` : `${ident(ds.dateField)} DESC`, ...key].join(', ');
  return `SELECT ${cols.join(', ')}\nFROM ${ident(ds.table)}\nWHERE ${whereSql(ds, req)}\nORDER BY ${order}\nLIMIT ${Math.floor(req.offset)}, ${Math.floor(req.limit)};`;
}

const dimOrMeasure = (ds: Dataset, k: string) => (ds.measures[k] ? ident(ds.measures[k].column ?? k) : dimExpr(ds, k));

// ———————————————————— 查询服务用的辅助 SQL ————————————————————

/** 数据集有数据的日期范围 */
export const toDateRangeSql = (ds: Dataset) =>
  `SELECT DATE_FORMAT(MIN(${ident(ds.dateField)}), '%Y-%m-%d') AS date_from, DATE_FORMAT(MAX(${ident(ds.dateField)}), '%Y-%m-%d') AS date_to\nFROM ${ident(ds.table)};`;
/** 维度的全部取值（筛选下拉用），最多 limit 个 */
export const toValuesSql = (ds: Dataset, field: string, limit = 2000) => {
  const c = dimExpr(ds, field);
  return `SELECT DISTINCT ${c} AS v\nFROM ${ident(ds.table)}\nWHERE ${c} IS NOT NULL\nORDER BY v\nLIMIT ${Math.floor(limit)};`;
};
/** 明细查询的总行数 */
export const toCountSql = (ds: Dataset, req: Pick<QueryRequest, 'range' | 'filters'>) => `SELECT COUNT(*) AS total\nFROM ${ident(ds.table)}\nWHERE ${whereSql(ds, req)};`;
/** 物理表的字段（建数据集时用） */
export const toColumnsSql = (table: string) => `SHOW FULL COLUMNS FROM ${ident(table)};`;
