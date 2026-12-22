// 结构化请求 → StarRocks SQL。查询服务用它真正执行，界面上的“查看 SQL”显示的也是它。
//
// 安全约定：
// - 表名、列名、聚合表达式、SQL 数据集的 SQL 只来自保存时检查过的 Dataset，从不来自请求；请求里的字段先按 Dataset 白名单校验。
// - 请求里的取值一律经 quote() 转义成字面量。不要改用服务端预处理语句（PREPARE / JDBC useServerPrepStmts=true）：
//   StarRocks 目前在预处理语句下会绕过 Ranger 行过滤和脱敏（StarRocks issue #78176）。
// - 不生成 SELECT 列表里的子查询：它会绕过行策略和脱敏（StarRocks issue #82969）。
//
// 时点值（权益、保证金）按期末取：先用 toDatesSql 查出区间里有数据的日期，再作为 dates 传给 toSql，SQL 里直接写日期，分区能裁剪。
import { exprSql } from './formula';
import { blockedReason, derived, expandMeasures, timeAggOf } from './measure';
import type { Dataset, DetailRequest, Filter, Grain, QueryRequest, Range, TimeAgg } from './types';
import { fail, monthEnd, periodOf } from './util';
import { isTime } from './validate';

/** 取值为空（NULL）的行在界面上显示成它，筛选它就是筛选空值 */
export const NULL_LABEL = '（空）';
export const quote = (v: unknown) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
/** 会和 SQL 关键字冲突的名字加反引号，其余保持原样，SQL 好读 */
const RESERVED = new Set('all alter analyze and as asc between by case column create cross current_date date day delete desc describe distinct div drop else end exists explain false for from full function group grouping groups having hour if in index inner insert int interval into is join key keys lag last lead left like limit minute mod month natural not null nulls on or order out outer over partition percentile primary qualify quarter range rank read replace right row row_number rows second select set show sum system table tablet then time timestamp to true type union unique update use user using values view week when where window with year'.split(' '));
const part = (s: string) => (RESERVED.has(s.toLowerCase()) ? `\`${s}\`` : s);
const ident = (s: string) => (/^[A-Za-z_]\w*(\.[A-Za-z_]\w*){0,2}$/.test(s) ? s.split('.').map(part).join('.') : fail(`非法的列名或表名：${s}`));
const as = (expr: string, k: string) => (expr === ident(k) ? expr : `${expr} AS ${ident(k)}`);
/** FROM 后面的来源：表，或者把 SQL 数据集的 SQL 放进括号 */
export const sourceSql = (ds: Dataset) => (ds.sql ? `(\n${ds.sql.trim().replace(/;\s*$/, '')}\n) t` : ident(ds.table ?? fail(`数据集 ${ds.id} 没有设置表`)));

/** 时间维度输出成字符串：day YYYY-MM-DD，week 当周周一，month YYYY-MM，quarter YYYY-Q1，year YYYY，hour / minute YYYY-MM-DD HH:MM */
export function dimExpr(ds: Dataset, k: string): string {
  if (isTime(k)) {
    const d = ident(ds.dateField);
    if (k === 'hour' || k === 'minute') {
      const t = ident(ds.timeField ?? fail(`数据集 ${ds.title} 没有时间列，不能按${k === 'hour' ? '小时' : '分钟'}看`));
      return `DATE_FORMAT(${t}, '${k === 'hour' ? '%Y-%m-%d %H:00' : '%Y-%m-%d %H:%i'}')`;
    }
    if (k === 'day') return `DATE_FORMAT(${d}, '%Y-%m-%d')`;
    if (k === 'week') return `DATE_FORMAT(DATE_TRUNC('week', ${d}), '%Y-%m-%d')`;
    if (k === 'month') return `DATE_FORMAT(${d}, '%Y-%m')`;
    if (k === 'quarter') return `CONCAT(YEAR(${d}), '-Q', QUARTER(${d}))`;
    return `DATE_FORMAT(${d}, '%Y')`;
  }
  const def = ds.dims[k] ?? fail(`数据集 ${ds.id} 没有维度 ${k}`);
  return ident(def.column ?? k);
}

// ———————————————————— 指标 ————————————————————

interface Ctx {
  /** 请求的时间维度（最粗的那个就是合并多天的单位），没有时整段合并成一个数 */
  grain: Grain | null;
  dims: string[];
  filters: Filter[];
  time: Record<string, TimeAgg>;
  /** 区间里有数据的日期，升序 */
  dates?: string[];
}
const FINER = new Set<Grain>(['minute', 'hour', 'day']);
const ctxOf = (req: Pick<QueryRequest, 'dims' | 'filters' | 'time'>, dates?: string[]): Ctx => {
  const ts = req.dims.filter(isTime);
  // 同时按两种时间分组时，按细的那个合并
  const order: Grain[] = ['minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];
  return { grain: order.find(g => ts.includes(g)) ?? null, dims: req.dims, filters: req.filters, time: req.time ?? {}, dates };
};
/** 每一期的最后一天、第一天、天数 */
function spans(c: Ctx) {
  const m = new Map<string, { first: string; last: string; n: number }>();
  for (const d of c.dates ?? fail('缺少日期清单')) {
    const p = c.grain ? periodOf(d, c.grain) : '', x = m.get(p);
    if (x) { x.last = d; x.n++; } else m.set(p, { first: d, last: d, n: 1 });
  }
  return m;
}
const inDates = (ds: Dataset, days: string[]) => `${ident(ds.dateField)} IN (${(days.length ? days : ['1970-01-01']).map(quote).join(', ')})`;

function baseExpr(ds: Dataset, k: string, c: Ctx): string {
  const m = ds.measures[k] ?? fail(`数据集 ${ds.id} 没有指标 ${k}`), col = ident(m.column ?? k), agg = m.agg ?? 'sum';
  if (blockedReason(ds, k, c.dims, c.filters)) return 'NULL';
  const t = timeAggOf(m, c.time[k]), single = !!c.grain && FINER.has(c.grain);
  const wrap = (x: string) => agg === 'distinct' ? `COUNT(DISTINCT ${x})` : agg === 'count' ? `COUNT(${x})` : agg === 'max' || agg === 'min' || agg === 'avg' ? `${agg.toUpperCase()}(${x})` : `SUM(${x})`;
  if (t === 'days') return `COUNT(DISTINCT CASE WHEN ${agg === 'count' || agg === 'distinct' ? `${col} IS NOT NULL` : `${col} <> 0`} THEN ${ident(ds.dateField)} END)`;
  // 每组只有一天，不存在合并多天的问题
  if (single || t === 'sum') return wrap(col);
  if (t === 'end' || t === 'begin') {
    const days = [...spans(c).values()].map(x => (t === 'end' ? x.last : x.first));
    return wrap(`CASE WHEN ${inDates(ds, days)} THEN ${col} END`);
  }
  if (agg === 'max' || agg === 'min' || agg === 'avg' || agg === 'distinct') return wrap(col);
  // 已经算好的比率：每组每天只有一行，直接对天取平均、最大、最小
  if (m.nature === 'rate' || m.additive === false) return `${t.toUpperCase()}(${col})`;
  if (t === 'avg') {
    const ps = [...spans(c)];
    if (!c.grain) return `${wrap(col)} / ${ps[0]?.[1].n ?? 1}.0`;
    return `${wrap(col)} / MAX(CASE ${dimExpr(ds, c.grain)} ${ps.map(([p, x]) => `WHEN ${quote(p)} THEN ${x.n}.0`).join(' ')} END)`;
  }
  return fail(`${m.label}的“${t === 'max' ? '最大' : '最小'}”要先按天汇总`);
}
function measureSql(ds: Dataset, k: string, base: (k: string) => string): string {
  const e = derived(ds.measures[k]);
  return e ? exprSql(e, x => measureSql(ds, x, base)) : base(k);
}
/** 多天取最大、最小，而且每天要先把多行加起来：需要先按天汇总一层 */
const needsDaily = (ds: Dataset, k: string, c: Ctx) => {
  const m = ds.measures[k], t = timeAggOf(m, c.time[k]);
  return !derived(m) && (t === 'max' || t === 'min') && !(c.grain && FINER.has(c.grain)) && (m.agg == null || m.agg === 'sum' || m.agg === 'count') && m.nature !== 'rate' && m.additive !== false;
};
/** 这次查询要不要先查出有数据的日期（期末、期初、日均） */
export function needsDates(ds: Dataset, req: Pick<QueryRequest, 'dims' | 'measures' | 'filters' | 'time' | 'having'>): boolean {
  const c = ctxOf(req);
  if (c.grain && FINER.has(c.grain)) return false;
  return expandMeasures(ds, [...req.measures, ...(req.having?.filters.map(f => f.field) ?? [])]).some(k => !derived(ds.measures[k]) && ['end', 'begin', 'avg'].includes(timeAggOf(ds.measures[k], req.time?.[k])));
}
/** 区间里有数据的日期 */
export const toDatesSql = (ds: Dataset, range: Range) =>
  `SELECT DISTINCT DATE_FORMAT(${ident(ds.dateField)}, '%Y-%m-%d') AS d\nFROM ${sourceSql(ds)}\nWHERE ${dateWhere(ds, range)}\nORDER BY d;`;

// ———————————————————— 条件 ————————————————————

/** 按月的表，日期列存的可能是月初或月末，区间放宽到整月 */
const dateWhere = (ds: Dataset, r: Range) => {
  const [from, to] = ds.timeGrain === 'month' ? [`${r.from.slice(0, 7)}-01`, monthEnd(r.to)] : [r.from, r.to];
  return from === to ? `${ident(ds.dateField)} = ${quote(from)}` : `${ident(ds.dateField)} BETWEEN ${quote(from)} AND ${quote(to)}`;
};
const inList = (col: string, vs: string[]): string => {
  const real = vs.filter(v => v !== NULL_LABEL), nil = real.length < vs.length;
  const a = real.length > 1 ? `${col} IN (${real.map(quote).join(', ')})` : real.length ? `${col} = ${quote(real[0])}` : '';
  return nil ? (a ? `(${a} OR ${col} IS NULL)` : `${col} IS NULL`) : a;
};
/** 条件有没有实际内容；空的下拉、没填的数值区间都算没有 */
export const isActive = (f: Filter): boolean =>
  f.op === 'range' ? f.min != null || f.max != null : f.op === 'tree' ? !!f.paths?.length : f.values.some(v => v !== '');
export function filterSql(ds: Dataset, f: Filter): string {
  if (f.op === 'tree') {
    const cols = (f.levels ?? []).map(l => dimExpr(ds, l));
    const one = (p: string[]) => p.map((v, i) => inList(cols[i], [v])).join(' AND ');
    // 只选了同一层的节点时写成 IN，SQL 更短
    if (f.paths!.every(p => p.length === 1)) return inList(cols[0], f.paths!.map(p => p[0]));
    return `(${f.paths!.map(p => (p.length > 1 ? `(${one(p)})` : one(p))).join(' OR ')})`;
  }
  const col = ds.measures[f.field] ? ident(ds.measures[f.field].column ?? f.field) : dimExpr(ds, f.field);
  if (f.op === 'range') return [f.min != null && `${col} >= ${Number(f.min)}`, f.max != null && `${col} <= ${Number(f.max)}`].filter(Boolean).join(' AND ');
  if (f.op === 'contains') { const xs = f.values.filter(Boolean).map(v => `INSTR(${col}, ${quote(v)}) > 0`); return xs.length > 1 ? `(${xs.join(' OR ')})` : xs[0]; }
  if (f.op === 'not') {
    const real = f.values.filter(v => v !== NULL_LABEL), nil = real.length < f.values.length;
    if (!real.length) return `${col} IS NOT NULL`;
    return nil ? `${col} NOT IN (${real.map(quote).join(', ')})` : `(${col} NOT IN (${real.map(quote).join(', ')}) OR ${col} IS NULL)`;
  }
  return inList(col, f.values);
}
const havingSql = (ds: Dataset, fs: Filter[], c: Ctx) => fs.filter(isActive).map(f => {
  const e = measureSql(ds, f.field, k => baseExpr(ds, k, c));
  return [f.min != null && `${e} >= ${Number(f.min)}`, f.max != null && `${e} <= ${Number(f.max)}`].filter(Boolean).join(' AND ');
}).join('\n   AND ');

export function whereSql(ds: Dataset, req: Pick<QueryRequest, 'range' | 'filters'> & Partial<QueryRequest>, dates?: string[]): string {
  const parts = [dateWhere(ds, req.range)];
  if (req.until && ds.timeField) parts.push(`DATE_FORMAT(${ident(ds.timeField)}, '%H:%i') <= ${quote(req.until)}`);
  for (const f of req.filters) if (isActive(f)) parts.push(filterSql(ds, f));
  // 对指标的筛选作用在别的分组上（如查合计时，只算符合条件的客户）
  const h = req.having, fs = h?.filters.filter(isActive) ?? [];
  if (h && fs.length && !sameDims(h.by, req.dims ?? [])) {
    const cols = h.by.map(k => dimExpr(ds, k)), inner = { range: req.range, filters: req.filters, until: req.until };
    parts.push(`${cols.length > 1 ? `(${cols.join(', ')})` : cols[0]} IN (\n    SELECT ${cols.join(', ')} FROM ${sourceSql(ds)}\n    WHERE ${whereSql(ds, inner).replace(/\n/g, '\n    ')}\n    GROUP BY ${cols.join(', ')}\n    HAVING ${havingSql(ds, fs, ctxOf({ dims: h.by, filters: req.filters, time: req.time }, dates))}\n  )`);
  }
  return parts.join('\n  AND ');
}
const sameDims = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x));

// ———————————————————— 汇总查询 ————————————————————

/** dates：区间里有数据的日期，needsDates 为 true 时必须传 */
export function toSql(ds: Dataset, req: QueryRequest, dates?: string[]): string {
  const c = ctxOf(req, dates), dims = req.dims, by = dims.map(k => dimExpr(ds, k));
  const order = req.sort ? `${ident(req.sort.key)} ${req.sort.desc ? 'DESC' : 'ASC'}` : by.join(', ');
  const h = req.having?.filters.filter(isActive) ?? [], own = h.length && sameDims(req.having!.by, dims);
  const tail = (order ? `\nORDER BY ${order}` : '') + (req.limit ? `\nLIMIT ${Math.floor(req.limit)}` : '') + ';';
  const all = expandMeasures(ds, req.measures).filter(k => !derived(ds.measures[k]));
  if (all.some(k => needsDaily(ds, k, c))) {
    if (own) fail('“最大 / 最小”这种按天合并的指标不能同时按指标筛选');
    return dailySql(ds, req, c, all, where()) + tail;
  }
  function where() {
    const w = whereSql(ds, req, dates);
    // 全部指标都只要期末、期初那几天时，只扫这几天的分区
    const point = !(c.grain && FINER.has(c.grain)) && all.length > 0 && all.every(k => ['end', 'begin'].includes(timeAggOf(ds.measures[k], c.time[k])));
    if (!point || !dates) return w;
    const sp = [...spans(c).values()], ts = new Set(all.map(k => timeAggOf(ds.measures[k], c.time[k])));
    return `${inDates(ds, [...new Set(sp.flatMap(x => [...(ts.has('end') ? [x.last] : []), ...(ts.has('begin') ? [x.first] : [])]))].sort())}${w.slice(dateWhere(ds, req.range).length)}`;
  }
  const sel = [...dims.map((k, i) => as(by[i], k)), ...req.measures.map(k => as(measureSql(ds, k, x => baseExpr(ds, x, c)), k))];
  return `SELECT\n  ${sel.join(',\n  ')}\nFROM ${sourceSql(ds)}\nWHERE ${where()}`
    + (dims.length ? `\nGROUP BY ${by.join(', ')}` : '')
    + (own ? `\nHAVING ${havingSql(ds, h, c)}` : '') + tail;
}

/** 先按天汇总，再对天取最大、最小 */
function dailySql(ds: Dataset, req: QueryRequest, c: Ctx, base: string[], where: string): string {
  const bad = base.filter(k => ['distinct', 'max', 'min', 'avg'].includes(ds.measures[k].agg ?? 'sum'));
  if (bad.length) fail(`${bad.map(k => ds.measures[k].label).join('、')}不能和按天取最大、最小的指标放在同一个图里，请拆成两个图`);
  const by = req.dims.map(k => dimExpr(ds, k)), d = ident(ds.dateField);
  const inner = [...req.dims.map((k, i) => as(by[i], k)), `${d} AS d_`, ...base.map(k => { const m = ds.measures[k], col = ident(m.column ?? k); return `${blockedReason(ds, k, c.dims, c.filters) ? 'NULL' : `${m.agg === 'count' ? 'COUNT' : 'SUM'}(${col})`} AS ${ident(k)}`; })];
  const outer = (k: string) => {
    const t = timeAggOf(ds.measures[k], c.time[k]), x = ident(k);
    if (t === 'max' || t === 'min') return `${t.toUpperCase()}(${x})`;
    if (t === 'days') return `SUM(CASE WHEN ${x} <> 0 THEN 1 ELSE 0 END)`;
    if (t === 'sum') return `SUM(${x})`;
    if (t === 'avg') return `SUM(${x}) / COUNT(DISTINCT d_)`;
    return `SUM(CASE WHEN d_ IN (${[...spans(c).values()].map(s => quote(t === 'end' ? s.last : s.first)).join(', ')}) THEN ${x} END)`;
  };
  const dims = req.dims.map(ident);
  return `SELECT\n  ${[...dims, ...req.measures.map(k => `${measureSql(ds, k, outer)} AS ${ident(k)}`)].join(',\n  ')}\nFROM (\n  SELECT ${inner.join(', ')}\n  FROM ${sourceSql(ds)}\n  WHERE ${where.replace(/\n/g, '\n  ')}\n  GROUP BY ${[...by, d].join(', ')}\n) x`
    + (dims.length ? `\nGROUP BY ${dims.join(', ')}` : '');
}

// ———————————————————— 明细 ————————————————————

const rawCol = (ds: Dataset, k: string) => (ds.measures[k] ? ident(ds.measures[k].column ?? k) : dimExpr(ds, k));
export function toDetailSql(ds: Dataset, req: DetailRequest): string {
  const key = ds.rowKey ? [ident(ds.rowKey.field)] : [];
  const cols = [...key, ...req.dims.map(k => as(dimExpr(ds, k), k)), ...req.measures.map(k => as(rawCol(ds, k), k))];
  const s = req.sort, day = ident(ds.timeField ?? ds.dateField);
  const order = [s ? `${s.key === 'day' ? ident(ds.dateField) : rawCol(ds, s.key)} ${s.desc ? 'DESC' : 'ASC'}` : `${day} DESC`, ...key].join(', ');
  return `SELECT ${cols.join(', ')}\nFROM ${sourceSql(ds)}\nWHERE ${whereSql(ds, detailReq(req))}\nORDER BY ${order}\nLIMIT ${Math.floor(req.offset)}, ${Math.floor(req.limit)};`;
}
/** 明细里对指标的筛选直接作用在每一行上 */
const detailReq = (r: Pick<QueryRequest, 'range' | 'filters' | 'having'>) => ({ range: r.range, filters: [...r.filters, ...(r.having?.filters ?? [])] });
/** 明细查询的总行数 */
export const toCountSql = (ds: Dataset, req: Pick<QueryRequest, 'range' | 'filters' | 'having'>) => `SELECT COUNT(*) AS total\nFROM ${sourceSql(ds)}\nWHERE ${whereSql(ds, detailReq(req))};`;

// ———————————————————— 查询服务用的辅助 SQL ————————————————————

/** 数据集有数据的日期范围。只在没有就绪记录时用，会扫描日期列 */
export const toDateRangeSql = (ds: Dataset) =>
  `SELECT DATE_FORMAT(MIN(${ident(ds.dateField)}), '%Y-%m-%d') AS date_from, DATE_FORMAT(MAX(${ident(ds.dateField)}), '%Y-%m-%d') AS date_to${ds.timeField ? `, DATE_FORMAT(MAX(${ident(ds.timeField)}), '%Y-%m-%d %H:%i') AS time_to` : ''}\nFROM ${sourceSql(ds)};`;
/** 维度的取值（筛选下拉用）。range 让它只扫最近的分区；filters 用于级联 */
export const toValuesSql = (ds: Dataset, field: string, o: { range?: Range; filters?: Filter[]; limit?: number } = {}) => {
  const c = dimExpr(ds, field), w = [`${c} IS NOT NULL`, ...(o.range ? [dateWhere(ds, o.range)] : []), ...(o.filters ?? []).filter(isActive).map(f => filterSql(ds, f))];
  return `SELECT DISTINCT ${c} AS v\nFROM ${sourceSql(ds)}\nWHERE ${w.join('\n  AND ')}\nORDER BY v\nLIMIT ${Math.floor(o.limit ?? 2000)};`;
};
/** 树形筛选：各级取值的组合 */
export const toTreeSql = (ds: Dataset, levels: string[], o: { range?: Range; limit?: number } = {}) => {
  const cs = levels.map(l => dimExpr(ds, l));
  return `SELECT DISTINCT ${levels.map((l, i) => as(cs[i], l)).join(', ')}\nFROM ${sourceSql(ds)}\nWHERE ${[`${cs[0]} IS NOT NULL`, ...(o.range ? [dateWhere(ds, o.range)] : [])].join('\n  AND ')}\nORDER BY ${cs.join(', ')}\nLIMIT ${Math.floor(o.limit ?? 5000)};`;
};
/** 物理表的字段。数据网关没有登记这张表时用 */
export const toColumnsSql = (table: string) => `SHOW FULL COLUMNS FROM ${ident(table)};`;
/** 保存数据集前看前几行：取最近一天，避免全表扫描 */
export const toPreviewSql = (ds: Pick<Dataset, 'table' | 'sql'>, o: { dateField?: string; date?: string; limit?: number } = {}) =>
  `SELECT *\nFROM ${sourceSql(ds as Dataset)}${o.dateField && o.date ? `\nWHERE ${ident(o.dateField)} = ${quote(o.date)}` : ''}\nLIMIT ${Math.floor(o.limit ?? 100)};`;
