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
import { blockedReason, derived, expandMeasures, spansDays, timeAggOf } from './measure';
import type { Dataset, DetailRequest, Filter, Grain, MeasureDef, QueryRequest, Range, TimeAgg } from './types';
import { fail, GRAINS, monthEnd, periodOf } from './util';
import { isTime } from './validate';

/** 取值为空（NULL）的行在界面上显示成它，筛选它就是筛选空值 */
export const NULL_LABEL = '（空）';
/** 条件里只有它时一行都不会有：按名称筛选但字典里一个都对不上 */
export const NOTHING = '\u0000';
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
  const col = dimCol(ds, k);
  return ds.dims[k].blank ? `NULLIF(${col}, '')` : col;
}
/** 筛选时用的列：普通维度就是列本身，能用上索引和分区裁剪 */
function dimCol(ds: Dataset, k: string): string {
  if (isTime(k)) return dimExpr(ds, k);
  const def = ds.dims[k] ?? fail(`数据集 ${ds.id} 没有维度 ${k}`);
  return ident(def.column ?? k);
}

// ———————————————————— 指标 ————————————————————
// 一个指标分两步合并：先在同一天内合并多行（agg），再把多天合并成一个数（time）。能写成一层的写一层；
// 要先得到“每天一个数”才能往下算的（每天的合计取最大、日均去重人数等）写成两层；两种都有时用 UNION ALL 拼起来。

interface Ctx {
  /** 请求的时间维度（最粗的那个就是合并多天的单位），没有时整段合并成一个数 */
  grain: Grain | null;
  dims: string[];
  filters: Filter[];
  time: Record<string, TimeAgg>;
  range?: Range;
  /** 区间里有数据的日期，升序 */
  dates?: string[];
}
type Req = Pick<QueryRequest, 'dims' | 'filters' | 'time'> & { range?: Range };
const FINER = new Set<Grain>(['minute', 'hour', 'day']);
const ctxOf = (req: Req, dates?: string[]): Ctx => {
  const ts = req.dims.filter(isTime);
  // 同时按两种时间分组时，按细的那个合并
  return { grain: GRAINS.find(g => ts.includes(g)) ?? null, dims: req.dims, filters: req.filters, time: req.time ?? {}, range: req.range, dates };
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
const daysOf = (c: Ctx, t: TimeAgg) => [...spans(c).values()].map(x => (t === 'begin' ? x.first : x.last));
const inDates = (ds: Dataset, days: string[]) => `${ident(ds.dateField)} IN (${(days.length ? days : ['1970-01-01']).map(quote).join(', ')})`;

/** 时点值以什么为一次快照：实时表每个时刻一份，其他表每天一份 */
const byMoment = (ds: Dataset, k: string) => !!ds.timeField && (ds.measures[k].nature === 'stock' || ds.measures[k].nature === 'rate');
/** 每组最多只有一天（一个月表的一期），不存在合并多天的问题 */
const oneDay = (ds: Dataset, c: Ctx) => (!!c.grain && (FINER.has(c.grain) || (ds.timeGrain === 'month' && c.grain === 'month'))) || !spansDays(ds, c.range);
const blocked = (ds: Dataset, k: string, c: Ctx) => !!blockedReason(ds, k, c.dims, c.filters, { time: c.time[k], range: c.range });

/** 同一天内多行怎么合并 */
function wrap(ds: Dataset, k: string, x: string): string {
  const m = ds.measures[k], a = m.agg ?? 'sum';
  // 底表里存的是 BITMAP / HLL 时，用对应的函数合并，跨天、跨部门都不会重复算
  if (a === 'distinct') return m.sketch === 'bitmap' ? `BITMAP_UNION_COUNT(${x})` : m.sketch === 'hll' ? `HLL_UNION_AGG(${x})` : `COUNT(DISTINCT ${x})`;
  return `${a.toUpperCase()}(${x})`;
}
const colOf = (ds: Dataset, k: string) => ident(ds.measures[k].column ?? k);
/** 这一行有没有数，按天数合并时用 */
function present(ds: Dataset, k: string): string {
  const m = ds.measures[k], x = colOf(ds, k);
  return m.sketch === 'bitmap' ? `BITMAP_COUNT(${x}) > 0` : m.sketch === 'hll' ? `HLL_CARDINALITY(${x}) > 0` : m.agg === 'count' || m.agg === 'distinct' ? `${x} IS NOT NULL` : `${x} <> 0`;
}
/** 除以这一期有数据的天数 */
function perDay(ds: Dataset, c: Ctx, sum: string, period?: string): string {
  const ps = [...spans(c)];
  return c.grain ? `${sum} / MAX(CASE ${period ?? dimExpr(ds, c.grain)} ${ps.map(([p, x]) => `WHEN ${quote(p)} THEN ${x.n}.0`).join(' ')} END)` : `${sum} / ${ps[0]?.[1].n ?? 1}.0`;
}

/** 要不要先算出每天（每个时刻）一个数。返回按什么分，一层就够时返回 null */
function layerOf(ds: Dataset, k: string, c: Ctx): 'day' | 'moment' | null {
  const m = ds.measures[k], t = timeAggOf(m, c.time[k]), a = m.agg ?? 'sum';
  if (t === 'sum' || t === 'days' || blocked(ds, k, c)) return null;
  if (byMoment(ds, k)) return 'moment';
  if (oneDay(ds, c) || t === 'end' || t === 'begin' || solid(m)) return null;
  if (a === 'sum' || a === 'count') return t === 'avg' ? null : 'day';
  return a === t && t !== 'avg' ? null : 'day';
}
/** 表里算好的比率、去重数：每组每天只有一行，对天取平均、最大、最小就是对行取 */
const solid = (m: MeasureDef) => m.nature === 'rate' || m.additive === false;

/** 一层的写法 */
function flatExpr(ds: Dataset, k: string, c: Ctx): string {
  const m = ds.measures[k], x = colOf(ds, k), t = timeAggOf(m, c.time[k]);
  if (blocked(ds, k, c)) return 'NULL';
  if (t === 'days') return `COUNT(DISTINCT CASE WHEN ${present(ds, k)} THEN ${ident(ds.dateField)} END)`;
  if (t === 'sum' || oneDay(ds, c)) return wrap(ds, k, x);
  if (t === 'end' || t === 'begin') return wrap(ds, k, `CASE WHEN ${inDates(ds, daysOf(c, t))} THEN ${x} END`);
  if (solid(m)) return `${t.toUpperCase()}(${x})`;
  return t === 'avg' ? perDay(ds, c, wrap(ds, k, x)) : wrap(ds, k, x);
}
/** 本来一层就够的指标，能不能顺便在“每天一个数”那一层里算，省得把表扫两遍 */
function fits(ds: Dataset, k: string, c: Ctx, layer: 'day' | 'moment'): boolean {
  const m = ds.measures[k], a = m.agg ?? 'sum', t = timeAggOf(m, c.time[k]);
  if (blocked(ds, k, c)) return true;
  if (layer === 'moment') return t === 'sum' && a !== 'distinct' && a !== 'avg';
  return !byMoment(ds, k) && (a === 'sum' || a === 'count' || ((a === 'max' || a === 'min') && (t === 'sum' || t === a)));
}
/** 两层的写法：里层得到每天（每个时刻）一个数，外层再合并 */
function layerExpr(ds: Dataset, k: string, c: Ctx, layer: 'day' | 'moment'): { inner: string; outer: string } {
  const m = ds.measures[k], a = m.agg ?? 'sum', t = timeAggOf(m, c.time[k]), x = ident(k), inner = wrap(ds, k, colOf(ds, k));
  if (blocked(ds, k, c)) return { inner: 'NULL', outer: `MAX(${x})` };
  if (t === 'days') return { inner: `MAX(CASE WHEN ${present(ds, k)} THEN 1 END)`, outer: `SUM(${x})` };
  if (t === 'sum') return { inner, outer: a === 'max' || a === 'min' ? wrap(ds, k, x) : `SUM(${x})` };
  if (t === 'max' || t === 'min') return { inner, outer: `${t.toUpperCase()}(${x})` };
  if (t === 'avg') return { inner, outer: layer === 'moment' || solid(m) || a === 'avg' || a === 'max' || a === 'min' ? `AVG(${x})` : oneDay(ds, c) ? `SUM(${x})` : perDay(ds, c, `SUM(${x})`, c.grain ? ident(c.grain) : undefined) };
  if (layer === 'moment') return { inner, outer: `${t === 'end' ? 'MAX_BY' : 'MIN_BY'}(${x}, t_)` };
  return { inner, outer: oneDay(ds, c) ? `SUM(${x})` : `SUM(CASE WHEN t_ IN (${daysOf(c, t).map(quote).join(', ')}) THEN ${x}${a === 'count' || a === 'distinct' ? ' ELSE 0' : ''} END)` };
}
function measureSql(ds: Dataset, k: string, base: (k: string) => string): string {
  const e = derived(ds.measures[k]);
  return e ? exprSql(e, x => measureSql(ds, x, base)) : base(k);
}
/** 这次查询要不要先查出有数据的日期（期末、期初、日均） */
export function needsDates(ds: Dataset, req: Pick<QueryRequest, 'dims' | 'measures' | 'filters' | 'time' | 'having'> & { range?: Range }): boolean {
  const need = (c: Ctx, ks: string[]) => !oneDay(ds, c) && expandMeasures(ds, ks).some(k => !derived(ds.measures[k]) && !byMoment(ds, k) && ['end', 'begin', 'avg'].includes(timeAggOf(ds.measures[k], req.time?.[k])));
  const h = req.having, hs = h?.filters.filter(isActive).map(f => f.field) ?? [];
  return need(ctxOf(req), req.measures) || (hs.length > 0 && need(ctxOf({ ...req, dims: h!.by }), hs));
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
/** 文字维度里，空字符串和 NULL 都显示成（空），筛选时也一起算 */
const inList = (col: string, vs: string[], text = true): string => {
  const real = vs.filter(v => v !== NULL_LABEL && v !== NOTHING), nil = vs.includes(NULL_LABEL), all = nil && text ? [...real, ''] : real;
  const a = all.length > 1 ? `${col} IN (${all.map(quote).join(', ')})` : all.length ? `${col} = ${quote(all[0])}` : '';
  return nil ? (a ? `(${a} OR ${col} IS NULL)` : `${col} IS NULL`) : a || '1 = 0';
};
const isText = (ds: Dataset, k: string) => !isTime(k) && (ds.dims[k]?.type ?? 'string') === 'string';
/** 条件有没有实际内容；空的下拉、没填的数值区间都算没有 */
export const isActive = (f: Filter): boolean =>
  f.op === 'range' ? f.min != null || f.max != null : f.op === 'tree' ? !!f.paths?.length : f.values.some(v => v !== '');
export function filterSql(ds: Dataset, f: Filter): string {
  if (f.op === 'tree') {
    const ls = f.levels ?? [], cols = ls.map(l => dimCol(ds, l)), one = (p: string[]) => p.map((v, i) => inList(cols[i], [v], isText(ds, ls[i]))).join(' AND ');
    // 只选了同一层的节点时写成 IN，SQL 更短
    if (f.paths!.every(p => p.length === 1)) return inList(cols[0], f.paths!.map(p => p[0]), isText(ds, ls[0]));
    if (f.paths!.length === 1) return one(f.paths![0]);
    return `(${f.paths!.map(p => (p.length > 1 ? `(${one(p)})` : one(p))).join(' OR ')})`;
  }
  const col = ds.measures[f.field] ? colOf(ds, f.field) : dimCol(ds, f.field), text = isText(ds, f.field);
  if (f.op === 'range') return [f.min != null && `${col} >= ${Number(f.min)}`, f.max != null && `${col} <= ${Number(f.max)}`].filter(Boolean).join(' AND ');
  if (f.op === 'contains') { const xs = f.values.filter(Boolean).map(v => `INSTR(${col}, ${quote(v)}) > 0`); return xs.length > 1 ? `(${xs.join(' OR ')})` : xs[0]; }
  if (f.op === 'not') {
    const real = f.values.filter(v => v !== NULL_LABEL), nil = real.length < f.values.length, all = nil && text ? [...real, ''] : real;
    if (!all.length) return `${col} IS NOT NULL`;
    const a = all.length > 1 ? `${col} NOT IN (${all.map(quote).join(', ')})` : `${col} <> ${quote(all[0])}`;
    // NULL 和任何值比较都不成立：排除“（空）”时正好去掉，否则要补回来
    return nil ? a : `(${a} OR ${col} IS NULL)`;
  }
  return inList(col, f.values, text);
}

export function whereSql(ds: Dataset, req: Pick<QueryRequest, 'range' | 'filters'> & Partial<QueryRequest>, dates?: string[], days?: string[]): string {
  const parts = [days ? inDates(ds, days) : dateWhere(ds, req.range)];
  if (req.until && ds.timeField) parts.push(`DATE_FORMAT(${ident(ds.timeField)}, '%H:%i') <= ${quote(req.until)}`);
  for (const f of req.filters) if (isActive(f)) parts.push(filterSql(ds, f));
  // 对指标的筛选作用在别的分组上（如查合计时，只算符合条件的客户）
  const h = req.having, fs = h?.filters.filter(isActive) ?? [];
  if (h && fs.length && !sameDims(h.by, req.dims ?? [])) {
    // 名称为空的那一组也要能对上，所以先把 NULL 换成空字符串再比
    const key = (x: string, k: string) => (isTime(k) ? x : isText(ds, k) ? `IFNULL(${x}, '')` : `IFNULL(CAST(${x} AS VARCHAR), '')`), g = grouping(ds, { dims: h.by, measures: [], range: req.range, filters: req.filters, until: req.until, time: req.time, having: h }, dates);
    const outer = h.by.map(k => key(dimCol(ds, k), k)), inner = g.by.map((x, i) => key(x, h.by[i]));
    parts.push(`${outer.length > 1 ? `(${outer.join(', ')})` : outer[0]} IN (\n    SELECT ${inner.join(', ')}\n    ${`${g.from}\nGROUP BY ${g.by.join(', ')}\nHAVING ${g.having}`.replace(/\n/g, '\n    ')}\n  )`);
  }
  return parts.join('\n  AND ');
}
const sameDims = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x));

// ———————————————————— 汇总查询 ————————————————————

/** 分组和指标的写法：expr 是最外层里某个基础指标的表达式，by 是最外层的分组列 */
function grouping(ds: Dataset, req: Pick<QueryRequest, 'dims' | 'measures' | 'range' | 'filters' | 'until' | 'time' | 'having'>, dates?: string[]) {
  const c = ctxOf(req, dates), dims = req.dims, cols = dims.map(k => dimExpr(ds, k)), own = req.having && sameDims(req.having.by, dims) ? req.having.filters.filter(isActive) : [];
  const all = expandMeasures(ds, [...req.measures, ...own.map(f => f.field)]).filter(k => !derived(ds.measures[k]));
  const layer = new Map(all.map(k => [k, layerOf(ds, k, c)])), kinds = (['day', 'moment'] as const).filter(l => [...layer.values()].includes(l));
  // 有一部分要分两层时，其余的能放进去就放进去
  const rest = all.filter(k => !layer.get(k)), host = kinds.find(l => rest.every(k => fits(ds, k, c, l)));
  if (host) for (const k of rest) layer.set(k, host);
  const flat = host ? [] : rest;

  // 按“笔数 ≥ 0”这样筛选时，期末那天没有数据的组也算 0，不能不扫
  const zero = expandMeasures(ds, own.map(f => f.field)).some(k => ['count', 'distinct'].includes(ds.measures[k].agg ?? ''));
  const where = (ks: string[], split: boolean) => {
    // 全部指标都只要期末、期初那几天时，只扫这几天的分区
    const live = ks.filter(k => !blocked(ds, k, c)), ts = new Set(live.map(k => timeAggOf(ds.measures[k], c.time[k])));
    const point = !split && !zero && !oneDay(ds, c) && live.length > 0 && [...ts].every(t => t === 'end' || t === 'begin') && dates;
    return whereSql(ds, req, dates, point ? [...new Set([...ts].flatMap(t => daysOf(c, t)))].sort() : undefined);
  };
  const names = dims.map(ident), pad = (x: string) => x.replace(/\n/g, '\n  ');
  const flatSel = (ks: string[]) => `FROM ${sourceSql(ds)}\nWHERE ${where(ks, false)}`;
  const layerFrom = (l: 'day' | 'moment', ks: string[]) => {
    const unit = ident(l === 'day' ? ds.dateField : ds.timeField!);
    return `FROM (\n  SELECT ${[...dims.map((k, i) => as(cols[i], k)), `${unit} AS t_`, ...ks.map(k => `${layerExpr(ds, k, c, l).inner} AS ${ident(k)}`)].join(', ')}\n  FROM ${pad(sourceSql(ds))}\n  WHERE ${pad(where(ks, true))}\n  GROUP BY ${[...cols, unit].join(', ')}\n) x`;
  };
  const inLayer = (l: 'day' | 'moment') => all.filter(k => layer.get(k) === l), group = (by: string[]) => (by.length ? `\nGROUP BY ${by.join(', ')}` : '');
  let from: string, by: string[], base: (k: string) => string;
  if (!kinds.length) { from = flatSel(flat); by = cols; base = k => flatExpr(ds, k, c); }
  else if (!flat.length && kinds.length === 1) { from = layerFrom(kinds[0], inLayer(kinds[0])); by = names; base = k => layerExpr(ds, k, c, kinds[0]).outer; }
  else {
    // 每一段只算自己那几个指标，其余写 NULL，最外层取不为空的那个
    const seg = (ks: string[], src: string, g: string[], x: (k: string) => string) => `SELECT ${[...dims.map((k, i) => as(g[i], k)), ...all.map(k => `${ks.includes(k) ? x(k) : 'NULL'} AS ${ident(k)}`)].join(', ')}\n${src}${group(g)}`;
    const parts = [...(flat.length ? [seg(flat, flatSel(flat), cols, k => flatExpr(ds, k, c))] : []), ...kinds.map(l => seg(inLayer(l), layerFrom(l, inLayer(l)), names, k => layerExpr(ds, k, c, l).outer))];
    from = `FROM (\n  ${parts.map(pad).join('\n  UNION ALL\n  ')}\n) u`; by = names; base = k => `MAX(${ident(k)})`;
  }
  const expr = (k: string) => measureSql(ds, k, base);
  const having = own.map(f => [f.min != null && `${expr(f.field)} >= ${Number(f.min)}`, f.max != null && `${expr(f.field)} <= ${Number(f.max)}`].filter(Boolean).join(' AND ')).join('\n   AND ');
  return { from, by, expr, having, /** 全部指标都不出数：没有汇总函数，不分组时会一行变多行 */ empty: all.every(k => blocked(ds, k, c)) };
}

/** dates：区间里有数据的日期，needsDates 为 true 时必须传 */
export function toSql(ds: Dataset, req: QueryRequest, dates?: string[]): string {
  const g = grouping(ds, req, dates), dims = req.dims, names = dims.map(ident);
  // 数值相同时再按维度排：前 N 项和翻页的结果每次都一样
  const order = req.sort ? [`${ident(req.sort.key)} ${req.sort.desc ? 'DESC' : 'ASC'}`, ...names.filter((_, i) => dims[i] !== req.sort!.key)] : g.by;
  return `SELECT\n  ${[...dims.map((k, i) => as(g.by[i], k)), ...req.measures.map(k => as(g.expr(k), k))].join(',\n  ')}\n${g.from}`
    + (dims.length ? `\nGROUP BY ${g.by.join(', ')}` : '') + (g.having ? `\nHAVING ${g.having}` : '')
    + (order.length ? `\nORDER BY ${order.join(', ')}` : '') + (!dims.length && g.empty ? '\nLIMIT 1' : req.limit ? `\nLIMIT ${Math.floor(req.limit)}` : '') + ';';
}

// ———————————————————— 明细 ————————————————————

/** 明细里 BITMAP / HLL 列显示这一行去重后有几个 */
const rawCol = (ds: Dataset, k: string) => {
  const m = ds.measures[k];
  return !m ? dimExpr(ds, k) : m.sketch === 'bitmap' ? `BITMAP_COUNT(${colOf(ds, k)})` : m.sketch === 'hll' ? `HLL_CARDINALITY(${colOf(ds, k)})` : colOf(ds, k);
};
export function toDetailSql(ds: Dataset, req: DetailRequest): string {
  const key = ds.rowKey ? [ident(ds.rowKey.field)] : [], s = req.sort, day = ident(ds.timeField ?? ds.dateField);
  const cols = [...key, ...req.dims.map(k => as(dimExpr(ds, k), k)), ...req.measures.map(k => as(rawCol(ds, k), k))];
  // 没有主键时用能确定一行的维度接着排，否则翻页会重复或漏掉
  const rest = key.length ? key : (ds.grain ?? req.dims.filter(k => !isTime(k))).map(k => dimCol(ds, k)), first = s && (s.key === 'day' ? ident(ds.dateField) : rawCol(ds, s.key));
  const order = [...new Set([first, day, ...rest])].filter((x): x is string => !!x).map(x => (x === first ? `${x} ${s!.desc ? 'DESC' : 'ASC'}` : x === day ? `${x} DESC` : x));
  return `SELECT ${cols.join(', ')}\nFROM ${sourceSql(ds)}\nWHERE ${whereSql(ds, detailReq(req))}\nORDER BY ${order.join(', ')}\nLIMIT ${Math.floor(req.offset)}, ${Math.floor(req.limit)};`;
}
/** 明细里对指标的筛选直接作用在每一行上 */
const detailReq = (r: Pick<QueryRequest, 'range' | 'filters' | 'having'>) => ({ range: r.range, filters: [...r.filters, ...(r.having?.filters ?? [])] });
/** 明细查询的总行数 */
export const toCountSql = (ds: Dataset, req: Pick<QueryRequest, 'range' | 'filters' | 'having'>) => `SELECT COUNT(*) AS total\nFROM ${sourceSql(ds)}\nWHERE ${whereSql(ds, detailReq(req))};`;

// ———————————————————— 查询服务用的辅助 SQL ————————————————————

/** 数据最早的一天。变化很少，可以缓存很久 */
export const toFirstDateSql = (ds: Dataset) => `SELECT DATE_FORMAT(MIN(${ident(ds.dateField)}), '%Y-%m-%d') AS d\nFROM ${sourceSql(ds)};`;
/** 数据最新的一天（实时表还有时刻）。since：只看这天以后的分区，不扫全表 */
export const toLastDateSql = (ds: Dataset, since?: string) =>
  `SELECT DATE_FORMAT(MAX(${ident(ds.dateField)}), '%Y-%m-%d') AS d${ds.timeField ? `, DATE_FORMAT(MAX(${ident(ds.timeField)}), '%Y-%m-%d %H:%i') AS t` : ''}\nFROM ${sourceSql(ds)}${since ? `\nWHERE ${ident(ds.dateField)} >= ${quote(since)}` : ''};`;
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
