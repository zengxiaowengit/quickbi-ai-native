// 组件类型注册表：每种组件声明维度 / 指标个数、额外校验和取数逻辑。
// 渲染在 @anbi/react 里按同名类型注册；新增组件类型 = 这里注册取数 + 界面层注册渲染。
import type { Engine } from './engine';
import { additive, blockedReason, derived, fillDerived } from './measure';
import type { CalcFn, Col, Dataset, Filter, Grain, QueryRequest, QueryResult, Range, Row, SortSpec, StyleKey, ViewState, WidgetData, WidgetDef } from './types';
import { addDays, fail, growth, isWeekend, lastYearOf, periodOf, periodRange, periods, shiftPeriod, spanDays } from './util';
import { canCalc, isTime } from './validate';

export interface DataCtx {
  engine: Engine;
  /** 已套用当前页签的组件定义 */
  w: WidgetDef;
  st: ViewState;
  ds: Dataset;
  range: Range;
  filters: Filter[];
  /** 对指标的数值范围筛选，q 会自动带上；直接查明细时要自己传 */
  having: QueryRequest['having'] | null;
  /** 组件的指标 */
  m: string[];
  /** 界面不再需要这次结果时会取消 */
  signal?: AbortSignal;
  /** 数据的最后一天：区间超过它时，最后一期还没过完 */
  last: string;
  /** 实时数据只看今天时，今天已经到几点几分：和昨天、去年比时只比到同一时刻 */
  until?: string;
  /** 按当前条件查询；measures 默认为组件指标，比率指标的分子分母会自动带上 */
  q(spec: { dims?: string[]; measures?: string[]; range?: Range; until?: string; sort?: SortSpec; limit?: number; filters?: Filter[]; having?: QueryRequest['having'] | null }): Promise<QueryResult>;
  /** 环比（上一个等长区间）或同比（去年同期）区间；早于数据起点时为 null。只看一天时，对比日没有数据就换成它之前最近一个有数据的日子 */
  shifted(kind: 'pop' | 'yoy'): Promise<Range | null>;
  /** 只选了一天（按月的表只选了一个月）时，看走势用的那段时间；不是时为 null */
  recent: Range | null;
  grain(): Grain;
  dcol(k: string): Col;
  mcol(k: string): Col;
  /** 提示信息列（tips），只在悬停提示和数据视图里显示 */
  tcols(): Col[];
  /** 汇总多行：可累加指标求和，比率指标重新计算 */
  sum(rows: Row[]): Row;
  out(cols: Col[], rows: Row[], results: (QueryResult | null | undefined)[], extra?: Partial<WidgetData>): WidgetData;
}

export interface CheckCtx { ds: Dataset; at: string }

export interface WidgetType {
  label: string;
  /** 维度个数 [最少, 最多]，不填表示不用维度 */
  dims?: [number, number];
  measures: [number, number];
  /** 必须配置 series（堆积系列） */
  series?: boolean;
  /** dims 允许使用时间维度 day / week / month */
  time?: boolean;
  /** 按时间粒度取数（日 / 周 / 月），查看时可以切换 */
  grain?: boolean;
  /** 看走势的图：只选了一天时一个点看不出走势，画到这天为止的 30 天 */
  recent?: boolean;
  /** 给 AI 看的补充说明 */
  hint?: string;
  /** 支持的样式项（note、formats 所有组件都支持） */
  styles?: StyleKey[];
  /** 支持的快速计算 */
  calc?: CalcFn[];
  /** 支持 top / other */
  top?: boolean;
  /** 支持提示信息 tips */
  tips?: boolean;
  /** 可以拆系列但不是必须（series 为 true 表示必须） */
  split?: boolean;
  /** 不查数据的组件（文字、网页），不需要数据集字段 */
  still?: boolean;
  /** 编辑器里的分组 */
  group?: '指标' | '趋势' | '比较' | '构成' | '关系' | '表格' | '内容';
  /** 自动排版时放哪：text 最上、top 指标卡、wide 宽图、side 窄图、half 半宽、table 最下 */
  place?: 'text' | 'top' | 'wide' | 'side' | 'half' | 'table';
  /** 没写 h 时的高度（像素，含标题） */
  size?(w: WidgetDef): number;
  check?(w: WidgetDef, c: CheckCtx): void;
  data(c: DataCtx): Promise<WidgetData>;
}

const unitOf = (ds: Dataset, k: string) => (ds.measures[k].format === 'percent' ? '%' : ds.measures[k].unit ?? '');
const groupBy = (rows: Row[], k: string) => {
  const g = new Map<unknown, Row[]>();
  for (const r of rows) { const v = r[k]; const x = g.get(v); x ? x.push(r) : g.set(v, [r]); }
  return g;
};

export const CALC_NAME: Record<CalcFn, (label: string) => string> = {
  share: l => `${l}占比`, cum: l => `累计${l}`, rank: l => `${l}排名`, yoy: l => `${l}同比`, pop: l => `${l}环比`, ytd: l => `${l}年累计`, mtd: l => `${l}月累计`, roll: l => `${l}滚动合计`
};
const calcName = (fn: CalcFn, l: string, n?: number) => (fn === 'roll' ? `${l}近 ${n ?? 3} 期` : CALC_NAME[fn](l));
type CalcItem = { m: string; fn: CalcFn; n?: number };
/** 展开组件的快速计算：m 省略时作用于全部指标，跳过不能这样算的指标 */
export function calcList(w: WidgetDef, ds: Dataset, measures = w.measures ?? []): CalcItem[] {
  const out = new Map<string, CalcItem>();
  for (const x of w.calc ?? []) for (const m of x.m ? [x.m] : measures) {
    if (!measures.includes(m) || !canCalc(ds.measures[m], x.fn, w.time?.[m])) continue;
    out.set(`${m}:${x.fn}`, { m, fn: x.fn, ...(x.fn === 'roll' && { n: x.n ?? 3 }) });
  }
  return [...out.values()];
}
const isPp = (ds: Dataset, m: string) => ds.measures[m].format === 'percent';
const delta = (a: number | null | undefined, b: number | null | undefined, pp: boolean) => (a == null || b == null ? null : pp ? a - b : growth(a, b));

/** 同样的查询换成环比 / 同比区间，按行键对齐 */
type Shifted = { rows: Map<string, Row>; foot: Row | null } | null;

/**
 * 在行上追加快速计算列，返回新增的列。
 * heads：交叉表透视的列取值，没有透视时为 ['']；值列 key 为 `${head}|${m}` 或 m。
 * foot：合计行（占比的分母）。“其他”行（_other）不参与排名和同环比。小计行（_sub）只参与占比和同环比。
 */
function addCalc(c: DataCtx, rows: Row[], foot: Row | null, keyOf: (r: Row) => string, heads: string[], shifts: Partial<Record<'yoy' | 'pop', Shifted>>): Col[] {
  const cols: Col[] = [], leaf = rows.filter(r => !r._sub);
  for (const h of heads) for (const { m, fn, n } of calcList(c.w, c.ds, c.m)) {
    if (fn === 'ytd' || fn === 'mtd' || fn === 'roll') continue;
    const base = h ? `${h}|${m}` : m, key = `${base}:${fn}`, name = calcName(fn, c.mcol(m).label, n);
    cols.push({ key, label: h ? `${h} ${name}` : name, name, ref: `${m}:${fn}`, ...(h && { head: h }), ...(fn === 'share' ? { pct: true } : fn === 'rank' ? { rank: true } : fn === 'cum' ? { m } : { diff: true, m }) });
    if (fn === 'share') {
      const t = foot?.[base];
      for (const r of rows) r[key] = t && r[base] != null ? r[base] / t : null;
      if (foot) foot[key] = t ? 1 : null;
    } else if (fn === 'cum') {
      let sum = 0;
      for (const r of leaf) { sum += r[base] ?? 0; r[key] = sum; }
    } else if (fn === 'rank') {
      const vals = leaf.filter(r => !r._other && r[base] != null).map(r => r[base] as number).sort((a, b) => b - a);
      for (const r of rows) r[key] = r._sub || r._other || r[base] == null ? null : vals.indexOf(r[base]) + 1;
    } else {
      const sh = shifts[fn as 'yoy' | 'pop'];
      for (const r of rows) r[key] = r._other ? null : delta(r[base], sh?.rows.get(keyOf(r))?.[base], isPp(c.ds, m));
      if (foot) foot[key] = delta(foot[base], sh?.foot?.[base], isPp(c.ds, m));
    }
  }
  return cols;
}
/** 组件数据里有没有真正的数值：趋势图的时间轴是补齐的，指标卡没有数据时值为空，行数不能说明有数据 */
export const hasData = (d: WidgetData) => d.rows.some(r => d.cols.some(c => (c.m || c.self || c.pct) && !c.diff && r[c.key] != null)) || (!!d.text && !d.rows.length);
/** 区间内的全部时间点，加上查询结果里多出来的点（数据源按别的规则切周时） */
const timeAxis = (c: DataCtx, g: Grain, rows: Row[], range = c.range) => {
  // 小时、分钟：从第一个有数据的点补到最后一个，不画出还没到的时间；跨天的空档（夜间、周末）只留一个空点，线在这里断开
  if (g === 'hour' || g === 'minute') {
    const xs = [...new Set(rows.map(r => r[g] as string))].sort();
    return xs.flatMap((x, i) => {
      const next = xs[i + 1], out = [x];
      for (let v = next && shiftPeriod(x, g, 1); v < next; v = shiftPeriod(v, g, 1)) { out.push(v); if (next.slice(0, 10) !== x.slice(0, 10)) break; }
      return out;
    });
  }
  const got = new Set(rows.map(r => r[g] as string)), xs = [...new Set([...periods(range, g), ...got])].sort();
  // 只在交易日、工作日出数的表：周末全都没有数据、平日大多有。没有数据的日子不画，线不会在每个周末、节假日断开；头尾缺的平日照样留着
  if (g === 'day' && got.size > 1) {
    const [a, b] = [xs.find(v => got.has(v))!, xs.findLast(v => got.has(v))!], inner = xs.filter(v => v >= a && v <= b), rest = inner.filter(isWeekend);
    if (rest.length && !rest.some(v => got.has(v)) && got.size * 2 >= inner.length - rest.length) return xs.filter(v => got.has(v) || (!isWeekend(v) && (v < a || v > b)));
  }
  return xs;
};
/** 时间轴跳过了没有数据的日子时，对比的那天也可能没有数据：取它之前最近一个有数据的日子（最多往前 10 天） */
const nearest = (c: DataCtx, g: Grain, axis: string[]) => {
  const skip = g === 'day' && axis.length < periods(c.range, g).length;
  return (by: Map<unknown, Row>, v: string) => { let x = by.get(v); for (let i = 1; skip && !x && i <= 10; i++) x = by.get(addDays(v, -i)); return x; };
};
const needs = (c: DataCtx, fn: CalcFn) => calcList(c.w, c.ds, c.m).some(x => x.fn === fn);
/** 时间轴的最后一期还没过完：返回这一期 */
const partialOf = (c: DataCtx, g: Grain, axis: string[]): string | undefined => {
  const p = axis.at(-1);
  if (!p || g === 'day' || g === 'hour' || g === 'minute') return undefined;
  return periodOf(c.last, g) === p && periodRange(p, g).to > c.last && c.range.to >= c.last ? p : undefined;
};

/** 合计减去前 N 项得到“其他”：可累加指标相减，比率和公式用基础指标重算，不能加的为空 */
function otherRow(c: DataCtx, total: Row, top: Row[], k: string): Row {
  const part = c.sum(top), o: Row = { [k]: '其他', _other: true };
  for (const [m, d] of Object.entries(c.ds.measures)) if (!derived(d) && m in total) o[m] = additive(d) ? (total[m] ?? 0) - (part[m] ?? 0) : null;
  fillDerived(c.ds, o);
  return o;
}

/** 默认顺序：时间按先后；有固定取值的按登记的顺序（排行榜除外，它总是按数值排名次）；其他按第一个指标降序。组件设置了 sort 时按它 */
function orderRows(c: DataCtx, rows: Row[], lv: string): Row[] {
  const s = c.st.sort ?? c.w.sort, cmp = (a: unknown, b: unknown) => (a == null ? 1 : b == null ? -1 : a < b ? -1 : a > b ? 1 : 0);
  if (isTime(lv) && (!s || s.key === lv)) return [...rows].sort((a, b) => cmp(a[lv], b[lv]) * (s?.desc ? -1 : 1));
  const known = c.engine.knownValues(lv, c.ds.id), at = (v: string) => { const i = known?.indexOf(v) ?? -1; return i < 0 ? 1e9 : i; };
  if (s?.key === lv) return [...rows].sort((a, b) => (known ? at(a[lv]) - at(b[lv]) || cmp(a[lv], b[lv]) : cmp(a[lv], b[lv])) * (s.desc ? -1 : 1));
  if (s && s.key in (rows[0] ?? {})) {
    if (!c.w.series) return [...rows].sort((a, b) => (a[s.key] == null ? 1 : b[s.key] == null ? -1 : (a[s.key] - b[s.key]) * (s.desc ? -1 : 1)));
    // 拆系列时按每个类别的合计排
    const sum = new Map([...groupBy(rows, lv)].map(([k, xs]) => [k, xs.reduce((t, r) => t + (r[s.key] ?? 0), 0)]));
    return [...rows].sort((a, b) => (sum.get(a[lv])! - sum.get(b[lv])!) * (s.desc ? -1 : 1));
  }
  if (c.ds.dims[lv]?.values && c.w.type !== 'rank') return [...rows].sort((a, b) => at(a[lv]) - at(b[lv]));
  return orderBy(rows, lv, c.m[0], !!c.w.series);
}
const orderBy = (rows: Row[], lv: string, m: string, split: boolean) => {
  const sum = new Map([...groupBy(rows, lv)].map(([k, xs]) => [k, split ? xs.reduce((t, r) => t + (r[m] ?? 0), 0) : xs[0][m]]));
  return [...rows].sort((a, b) => (sum.get(b[lv]) ?? -Infinity) - (sum.get(a[lv]) ?? -Infinity));
};

/** 柱、堆积、环、排行、散点、漏斗等共用：按当前下钻层级分组，可取前 N 项、合并其他、追加快速计算 */
async function grouped(c: DataCtx, o: { rank?: boolean; dims?: string[] } = {}): Promise<WidgetData> {
  const { w, st, m } = c, lv = w.drill ? w.drill[st.drill.length] ?? w.dims![0] : w.dims![0], time = isTime(lv);
  const dims = o.dims ?? (w.series ? [lv, w.series] : [lv]), top = time ? undefined : o.rank ? w.top || 10 : w.top;
  const share = needs(c, 'share'), other = !!(top && w.other), s = w.sort && m.includes(w.sort.key) ? w.sort : { key: m[0], desc: true };
  // 拆系列又要前 N 项：先选出前 N 个类别，再查它们的系列
  let only: Filter[] | undefined, pick: QueryResult | null = null;
  if (top && w.series) {
    pick = await c.q({ dims: [lv], sort: s, limit: top });
    only = [{ field: lv, values: pick.rows.map(r => String(r[lv])) }];
  }
  const [yr, pr] = await Promise.all([!time && needs(c, 'yoy') ? c.shifted('yoy') : null, !time && needs(c, 'pop') ? c.shifted('pop') : null]);
  const [r, t, yo, po] = await Promise.all([
    c.q({ dims, sort: top && !w.series ? s : undefined, limit: top && !w.series ? top : undefined, ...(only && { filters: [...c.filters, ...only] }) }),
    share || other ? c.q({}) : null, yr && c.q({ dims: [lv], range: yr }), pr && c.q({ dims: [lv], range: pr })
  ]);
  let rows = r.rows.map(x => ({ ...x })), axis: string[] | undefined;
  const total = t?.rows[0] ?? null, notes = notesOf(c, dims, [r, t]);
  if (time) {
    axis = timeAxis(c, lv, rows);
    if (!w.series) { const by = new Map(rows.map(x => [x[lv], x])); rows = axis.map(v => by.get(v) ?? { [lv]: v }); }
  }
  rows = orderRows(c, rows, lv);
  if (other && total && !w.series && rows.length >= top!) rows.push(otherRow(c, total, rows, lv));
  const map = (x: QueryResult | null): Shifted => x && { rows: new Map(x.rows.map(y => [String(y[lv]), y])), foot: null };
  let sh = { yoy: map(yo), pop: map(po) };
  // 按时间看时，环比是和上一期比，同比是和去年同一期比
  if (time && !w.series && (needs(c, 'yoy') || needs(c, 'pop'))) sh = await timeShifts(c, lv, axis!);
  const extra = w.series ? [] : [...addCalc(c, rows, total && { ...total }, y => String(y[lv]), [''], sh), ...(time ? await addRunning(c, rows, lv) : [])];
  return c.out([...dims.map(c.dcol), ...m.map(c.mcol), ...extra, ...c.tcols()], rows, [pick, r, t, yo, po], { level: lv, ...(time && { grain: lv, axis, partial: partialOf(c, lv, axis!) }), ...(notes.length && { notes }), ...((yr || pr) && { compare: { ...(pr && { pop: pr }), ...(yr && { yoy: yr }) } }) });
}
/** 时间维度的同比、环比：把上一期、去年同期查出来，按本期的时间点对齐 */
async function timeShifts(c: DataCtx, g: Grain, axis: string[]) {
  const at = nearest(c, g, axis);
  const load = async (to: (v: string) => string) => {
    if (!axis.length) return null;
    const a = addDays(periodRange(to(axis[0]), g).from, g === 'day' ? -10 : 0), b = periodRange(to(axis.at(-1)!), g).to;
    const r = await c.q({ dims: [g], range: { from: a, to: b } }), by = new Map(r.rows.map(x => [x[g], x]));
    return { rows: new Map(axis.flatMap(v => { const x = at(by, to(v)); return x ? [[v, x] as [string, Row]] : []; })), foot: null };
  };
  const [yoy, pop] = await Promise.all([needs(c, 'yoy') ? load(v => lastYearOf(v, g)) : null, needs(c, 'pop') ? load(v => shiftPeriod(v, g, -1)) : null]);
  // 最后一期没过完时，和上一期整期比没有意义
  const p = partialOf(c, g, axis);
  if (p) { pop?.rows.delete(p); yoy?.rows.delete(p); }
  return { yoy, pop };
}
/**
 * 年累计、月累计、近 N 期。
 * 年累计、月累计按天加（按月的表按月加）：每一期给出“到这一期最后一天为止，这一年、这个月已经有多少”，跨年的周、从月中开始的区间都对得上。
 * 近 N 期按时间点往前加；数据还没有那么早时不出数。
 */
async function addRunning(c: DataCtx, rows: Row[], g: Grain): Promise<Col[]> {
  const cs = calcList(c.w, c.ds, c.m).filter(x => ['ytd', 'mtd', 'roll'].includes(x.fn));
  if (!cs.length || !rows.length) return [];
  const xs = rows.map(r => r[g] as string).sort(), first = periodRange(xs[0], g), { from, to } = c.range, roll = Math.max(0, ...cs.map(x => x.n ?? 0)), unit: Grain = c.ds.timeGrain === 'month' ? 'month' : 'day';
  const lowest = roll ? periodRange(shiftPeriod(xs[0], g, 1 - roll), g).from : from, year = cs.some(x => x.fn === 'ytd') ? `${first.to.slice(0, 4)}-01-01` : cs.some(x => x.fn === 'mtd') ? `${first.to.slice(0, 7)}-01` : null;
  const [pre, days] = await Promise.all([
    // 一直查到区间开始的前一天：区间从期中开始时，第一期前半段也要算进来
    lowest < from ? c.q({ dims: [g], range: { from: lowest, to: addDays(from, -1) } }) : null, year ? c.q({ dims: [unit], range: { from: year < from ? year : from, to } }) : null
  ]);
  const total = (part: Row[], m: string) => (part.some(x => x[m] != null) ? part.reduce((s, x) => s + (x[m] ?? 0), 0) : null), all = [...(pre?.rows ?? []), ...rows], begin = c.engine.dataRange(c.ds.id).from;
  return cs.map(({ m, fn, n: k }) => {
    const key = `${m}:${fn}`;
    for (const r of rows) {
      const p = r[g] as string, low = fn === 'roll' ? shiftPeriod(p, g, 1 - k!) : '', end = [periodRange(p, g).to, to].sort()[0], head = end.slice(0, fn === 'ytd' ? 4 : 7);
      r[key] = fn !== 'roll' ? total(days!.rows.filter(x => x[unit].startsWith(head) && x[unit] <= end), m) : periodRange(low, g).to < begin ? null : total(all.filter(x => x[g] >= low && x[g] <= p), m);
    }
    return { key, label: calcName(fn, c.mcol(m).label, k), name: calcName(fn, c.mcol(m).label, k), ref: key, m };
  });
}
/** 没有出数的指标和原因 */
const notesOf = (c: DataCtx, dims: string[], rs: (QueryResult | null)[] = []): string[] =>
  [...new Set([...rs.flatMap(r => Object.values(r?.notes ?? {})), ...c.m.map(k => blockedReason(c.ds, k, dims, c.filters, { time: c.w.time?.[k], range: c.range })).filter((x): x is string => !!x)])];
/** 趋势类图（线、面积）共用：按时间粒度查，可以拆系列 */
async function overTime(c: DataCtx): Promise<WidgetData> {
  const { w, m } = c, g = c.grain(), dims = w.series ? [g, w.series] : [g], notes = notesOf(c, dims);
  const one = m.length === 1 && !w.series, ly = (c.st.lastYear ?? w.lastYear ?? one) && !w.series ? await c.shifted('yoy') : null;
  const running = !w.series && calcList(w, c.ds, m).some(x => ['ytd', 'mtd', 'roll'].includes(x.fn));
  const [cur, old] = await Promise.all([c.q({ dims }), ly && c.q({ range: ly, dims })]);
  const axis = timeAxis(c, g, cur.rows), partial = partialOf(c, g, axis);
  if (w.series) return c.out([c.dcol(g), c.dcol(w.series), c.mcol(m[0])], cur.rows, [cur], { grain: g, axis, partial, ...(notes.length && { notes }) });
  // 时间轴按区间补齐：没有数据的点显示为空，不跳过。去年同期按时间点对齐，周按第几周对齐
  const now = new Map(cur.rows.map(r => [r[g], r])), was = new Map(old?.rows.map(r => [r[g], r]) ?? []), back = ly && g === 'week' ? periods(ly, g) : [], at = nearest(c, g, axis);
  const rows = axis.map((x, i) => {
    const r: Row = { [g]: x }, p = at(was, g === 'week' ? back[i] : x.length > 10 && ly?.from === ly?.to ? `${ly?.from}${x.slice(10)}` : lastYearOf(x, g));
    for (const k of m) { r[k] = now.get(x)?.[k] ?? null; if (ly) r[`${k}:prev`] = p?.[k] ?? null; }
    return r;
  });
  for (const { m: k } of calcList(w, c.ds, m).filter(x => x.fn === 'cum')) {
    let a = 0, b: number | null = null;
    for (const r of rows) { a += r[k] ?? 0; r[k] = a; if (ly) { if (r[`${k}:prev`] != null) b = (b ?? 0) + r[`${k}:prev`]; r[`${k}:prev`] = b; } }
  }
  const extra = running ? await addRunning(c, rows, g) : [];
  if (ly) for (const r of rows) for (const k of m) r[`${k}:yoy`] = delta(r[k], r[`${k}:prev`], isPp(c.ds, k));
  const pre = (k: string) => (calcList(w, c.ds, m).some(x => x.fn === 'cum' && x.m === k) ? '累计' : ''), nm = (k: string) => (one ? '' : c.mcol(k).label);
  return c.out([
    c.dcol(g), ...m.map(k => ({ ...c.mcol(k), label: `${pre(k)}${c.mcol(k).label}` })), ...extra,
    ...(ly ? m.flatMap(k => [{ key: `${k}:prev`, label: `${nm(k)}去年同期${pre(k)}`, m: k, ref: k, prev: true }, { key: `${k}:yoy`, label: `${nm(k)}${pre(k)}同比`, diff: true, m: k, ref: `${k}:yoy` }]) : [])
  ], rows, [cur, old], { grain: g, axis, partial, ...(notes.length && { notes }), ...(ly && { compare: { yoy: ly } }) });
}
const sameUnit = (w: WidgetDef, { ds, at }: CheckCtx) => {
  if (new Set((w.measures ?? []).map(k => unitOf(ds, k))).size > 1) fail(`${at}的指标单位不同，不能共用一个坐标轴。请拆成两个图，或用组合图（combo）把其中一个放到右轴（right）`);
};
const chart = (w: WidgetDef) => (w.w <= 4 ? 320 : 344);
const rowsHigh = (n: number, each: number, base = 64) => Math.min(640, Math.max(240, base + n * each));

export const builtinWidgets: Record<string, WidgetType> = {
  kpi: {
    label: '指标卡', group: '指标', place: 'top', measures: [1, 8], hint: '自动计算环比和同比，带迷你趋势；calc 可以加年累计（ytd）、月累计（mtd）', styles: ['rules'], calc: ['ytd', 'mtd'],
    // 每格放得下名称、数值、环比、同比；加了年累计、月累计时每样多一行
    size: w => { const n = w.measures?.length ?? 1, per = Math.max(1, Math.floor(w.w / 2)), more = new Set(w.calc?.map(x => x.fn)).size; return 72 + Math.ceil(n / per) * (96 + more * 18); },
    async data(c) {
      const n = spanDays(c.range), g: Grain = c.w.grain ?? (n <= 31 ? 'day' : n <= 120 ? 'week' : n <= 1100 ? 'month' : 'year'), [pr, yr] = await Promise.all([c.shifted('pop'), c.shifted('yoy')]), cs = calcList(c.w, c.ds, c.m), y = c.range.to.slice(0, 4), mo = c.range.to.slice(0, 7);
      const has = (f: CalcFn) => cs.some(x => x.fn === f), back = c.until ? null : c.recent, sg: Grain = back ? (c.ds.timeGrain === 'month' ? 'month' : 'day') : n > 1 ? g : 'hour';
      const [cur, pop, yoy, sp, ytd, mtd] = await Promise.all([
        c.q({}), pr && c.q({ range: pr, until: c.until }), yr && c.q({ range: yr, until: c.until }), back ? c.q({ dims: [sg], range: back }) : n > 1 || c.until ? c.q({ dims: [sg] }) : null,
        has('ytd') ? c.q({ range: { from: `${y}-01-01`, to: c.range.to } }) : null, has('mtd') ? c.q({ range: { from: `${mo}-01`, to: c.range.to } }) : null
      ]);
      const now = cur.rows[0], a = pop?.rows[0], b = yoy?.rows[0], notes = notesOf(c, [], [cur]);
      const extra = [['ytd', '年累计', ytd], ['mtd', '月累计', mtd]] as const;
      // 迷你趋势的时间轴补齐，没有数据的点是空的；最后一期没过完时注明，界面上画成虚线
      const at = new Map(sp?.rows.map(r => [r[sg] as string, r]) ?? []), axis = sp ? timeAxis(c, sg, sp.rows, back ?? c.range) : [], partial = partialOf(c, sg, axis);
      return c.out(
        [{ key: 'label', label: '指标' }, { key: 'value', label: '本期', self: true }, { key: 'pop', label: '环比', diff: true, self: true }, { key: 'yoy', label: '同比', diff: true, self: true }, ...extra.filter(x => x[2]).map(([key, label]) => ({ key, label, self: true }))],
        now ? c.m.map(k => ({
          key: k, label: c.mcol(k).label, m: k, value: now[k], pop: delta(now[k], a?.[k], isPp(c.ds, k)), yoy: delta(now[k], b?.[k], isPp(c.ds, k)), spark: axis.map(x => at.get(x)?.[k] ?? null),
          ...Object.fromEntries(extra.filter(([f, , r]) => r && cs.some(x => x.fn === f && x.m === k)).map(([f, , r]) => [f, r!.rows[0]?.[k] ?? null]))
        })) : [],
        [cur, pop, yoy, sp, ytd, mtd], { compare: { ...(pr && { pop: pr }), ...(yr && { yoy: yr }) }, ...(partial && { partial }), ...(back && { recent: back }), ...(notes.length && { notes }) });
    }
  },
  gauge: {
    label: '仪表盘', group: '指标', place: 'side', measures: [1, 1], hint: '一个数和目标的差距。target 是目标指标；不写时目标 = 去年同期 × growth；比率指标（百分比）不需要目标，按 0–100% 显示', styles: ['colors'], size: () => 280,
    async data(c) {
      const k = c.m[0], t = c.w.target, yr = !t && !isPp(c.ds, k) ? await c.shifted('yoy') : null, [cur, old] = await Promise.all([c.q({ measures: t ? [k, t] : [k] }), yr && c.q({ range: yr })]);
      const v = cur.rows[0]?.[k] ?? null, was = old?.rows[0]?.[k], goal = t ? cur.rows[0]?.[t] ?? null : isPp(c.ds, k) ? 1 : was > 0 ? was * (c.w.growth || 1.1) : null, notes = notesOf(c, []);
      return c.out([{ key: 'value', label: c.mcol(k).label, m: k, ref: k }, { key: 'goal', label: '目标', m: k }, { key: 'done', label: '完成率', pct: true }], v == null ? [] : [{ value: v, goal, done: goal ? v / goal : null }], [cur, old], notes.length ? { notes } : {});
    }
  },

  trend: {
    label: '趋势图', group: '趋势', place: 'wide', measures: [1, 5], grain: true, recent: true, split: true, hint: '折线，横轴就是时间，不写 dims；粒度按时间范围自动选，要固定写 grain。一个指标时叠加去年同期（lastYear 可关）；可以放多个同单位指标，或用 series 拆成多条线；calc 用 cum 累计、ytd 年累计、mtd 月累计、roll 近 N 期',
    styles: ['labels', 'legend', 'smooth', 'ref', 'colors', 'axis', 'zoom', 'marks'], calc: ['cum', 'ytd', 'mtd', 'roll'], check: sameUnit, size: chart, data: overTime
  },
  area: {
    label: '面积图', group: '趋势', place: 'wide', measures: [1, 1], grain: true, recent: true, split: true, hint: '强调总量随时间的变化，横轴就是时间，不写 dims。带 series 时堆积显示构成，percent=true 按 100% 显示占比', styles: ['legend', 'smooth', 'colors', 'ref', 'axis', 'zoom'], size: chart,
    check(w, { ds, at }) { if (w.series && !additive(ds.measures[w.measures![0]])) fail(`${at}的指标不能相加，不能堆积；请用趋势图（trend）`); if (w.percent && !w.series) fail(`${at}的 percent 要和 series 一起用`); },
    data: overTime
  },
  bar: {
    label: '柱图', group: '比较', place: 'half', dims: [1, 1], measures: [1, 5], time: true, split: true, hint: '类别比较，也可以按时间（dims 用 day / week / month / quarter / year）。series 拆成并排的柱子；可配 drill 下钻、horizontal 横向；top + other 只显示前 N 项并合并其他',
    styles: ['labels', 'legend', 'ref', 'colors', 'scroll', 'axis', 'zoom', 'marks'], calc: ['share', 'cum', 'rank', 'yoy', 'pop', 'ytd', 'mtd', 'roll'], top: true, tips: true, check: sameUnit, size: chart, data: c => grouped(c)
  },
  combo: {
    label: '组合图', group: '比较', place: 'wide', dims: [1, 1], measures: [2, 5], time: true, hint: '柱 + 线、左右两个轴，用来同时看量和率。lines 写画成线的指标，right 写用右轴的指标；不写时，和第一个指标单位不同的画成线、放右轴',
    styles: ['labels', 'legend', 'colors', 'scroll', 'axis', 'zoom'], top: true, tips: true, size: chart,
    check(w, { ds, at }) {
      const r = w.right ?? w.measures!.filter(k => unitOf(ds, k) !== unitOf(ds, w.measures![0])), side = (ks: string[]) => new Set(ks.map(k => unitOf(ds, k))).size;
      if (side(r) > 1 || side(w.measures!.filter(k => !r.includes(k))) > 1) fail(`${at}每个轴上的指标单位要相同，最多两种单位`);
    },
    data: c => grouped(c)
  },
  stack: {
    label: '堆积柱图', group: '构成', place: 'half', dims: [1, 1], measures: [1, 1], time: true, series: true, hint: '每个类别的构成，也可以按时间。percent=true 显示占比', styles: ['labels', 'legend', 'colors', 'scroll', 'axis', 'zoom'], top: true, tips: true, size: chart,
    check(w, { ds, at }) { if (!additive(ds.measures[w.measures![0]])) fail(`${at}的指标不能相加，不能堆积；请用柱图（bar）加 series 并排显示`); },
    data: c => grouped(c)
  },
  pie: {
    label: '环图', group: '构成', place: 'side', dims: [1, 1], measures: [1, 1], hint: '占比，超过 6 项时合并为“其他”，中间显示合计；rose=true 画成玫瑰图', styles: ['labels', 'legend', 'colors'], calc: ['yoy', 'pop'], tips: true, size: chart,
    check(w, { ds, at }) { if (!additive(ds.measures[w.measures![0]])) fail(`${at}的指标不能相加，看不了占比；请用柱图或排行榜`); }, data: c => grouped(c)
  },
  treemap: {
    label: '矩形树图', group: '构成', place: 'half', dims: [1, 3], measures: [1, 1], hint: '用面积比较很多类别的占比，可以有上下级（dims 从上级到下级）', styles: ['labels', 'colors'], tips: true, size: chart,
    check(w, { ds, at }) { if (!additive(ds.measures[w.measures![0]])) fail(`${at}的指标不能相加，看不了占比；请用柱图或排行榜`); }, data: c => grouped(c, { dims: c.w.dims })
  },
  rank: { label: '排行榜', group: '比较', place: 'side', dims: [1, 1], measures: [1, 1], hint: 'top 控制条数，默认 10；other=true 把其余项合并为“其他”；style.spread=true 铺满高度', styles: ['spread', 'colors'], calc: ['share', 'cum', 'yoy', 'pop'], top: true, tips: true, size: w => rowsHigh((w.top ?? 10) + (w.other ? 1 : 0), 32), data: c => grouped(c, { rank: true }) },
  funnel: {
    label: '漏斗图', group: '比较', place: 'side', dims: [0, 1], measures: [1, 8], hint: '看每一步的转化。两种写法：按顺序放多个指标（如 触达、互动、成交），或一个维度加一个指标（维度取值就是步骤，按登记的顺序）', styles: ['labels', 'colors'], size: chart,
    check(w, { at }) { if ((w.dims?.length ?? 0) ? w.measures!.length !== 1 : w.measures!.length < 2) fail(`${at}漏斗图要么 1 个维度加 1 个指标，要么不放维度、放 2 个以上指标`); },
    async data(c) {
      const steps = (rows: { step: string; value: number | null; m: string }[], rs: QueryResult[]) => {
        // 有负数时转化率没有意义，留空
        const part = (a: number | null, b: number | null) => ((a ?? 0) >= 0 && (b ?? 0) > 0 ? (a ?? 0) / b! : null), out = rows.map((r, i) => ({ ...r, rate: i ? part(r.value, rows[i - 1].value) : null, all: i ? part(r.value, rows[0].value) : null }));
        return c.out([{ key: 'step', label: '步骤' }, { key: 'value', label: '数量', self: true }, { key: 'rate', label: '上一步转化率', pct: true }, { key: 'all', label: '总转化率', pct: true }], out, rs, { level: c.w.dims?.[0] });
      };
      if (c.w.dims?.length) { const r = await grouped(c), d = r.level!; return { ...steps(r.rows.map(x => ({ step: x[d], value: x[c.m[0]], m: c.m[0] })), []), sql: r.sql }; }
      const r = await c.q({});
      return steps(r.rows[0] ? c.m.map(k => ({ step: c.mcol(k).label, value: r.rows[0][k] ?? null, m: k })) : [], [r]);
    }
  },
  waterfall: {
    label: '瀑布图', group: '构成', place: 'half', dims: [0, 1], measures: [1, 10], hint: '看总数由哪些增减构成。一个维度加一个指标：各类别加起来到合计；或不放维度、按顺序放多个指标（增为正、减为负）', styles: ['labels', 'axis'], size: chart,
    check(w, { ds, at }) {
      if ((w.dims?.length ?? 0) ? w.measures!.length !== 1 : w.measures!.length < 2) fail(`${at}瀑布图要么 1 个维度加 1 个指标，要么不放维度、放 2 个以上指标`);
      sameUnit(w, { ds, at }); if (w.dims?.length && !additive(ds.measures[w.measures![0]])) fail(`${at}的指标不能相加，不能画瀑布图`);
    },
    async data(c) {
      const k = c.m[0], r = c.w.dims?.length ? await grouped(c) : null, one = r ? null : await c.q({});
      const items = r ? r.rows.map(x => ({ step: x[r.level!] as string, value: (x[k] ?? 0) as number, m: k })) : c.m.some(m => one!.rows[0]?.[m] != null) ? c.m.map(m => ({ step: c.mcol(m).label, value: (one!.rows[0][m] ?? 0) as number, m })) : [];
      let acc = 0;
      const rows: Row[] = items.map(x => { const from = acc; acc += x.value; return { ...x, from, to: acc }; });
      if (rows.length) rows.push({ step: '合计', value: acc, from: 0, to: acc, m: k, _total: true });
      return { ...c.out([{ key: 'step', label: r ? c.dcol(r.level!).label : '项目' }, { key: 'value', label: '增减', self: true }, { key: 'to', label: '累计', self: true }], rows, one ? [one] : [], { level: r?.level }), ...(r && { sql: r.sql }) };
    }
  },
  scatter: {
    label: '散点图', group: '关系', place: 'half', dims: [1, 1], measures: [2, 3], hint: '前两个指标是横轴和纵轴，以平均值分四个象限；第三个指标画成气泡大小', styles: ['labels', 'ref', 'axis', 'colors'], tips: true, size: chart, data: c => grouped(c)
  },
  radar: {
    label: '雷达图', group: '关系', place: 'side', dims: [1, 1], measures: [1, 8], split: true, hint: '几个对象在多个方面的对比。series + 1 个指标：dims 是各个方面、series 是对象；或 dims 是对象、放 3 个以上指标当方面（各指标按最大值换算）', styles: ['legend', 'colors'], top: true, size: chart,
    check(w, { at }) { if (!w.series && w.measures!.length < 3) fail(`${at}雷达图要么有 series，要么放 3 个以上指标`); }, data: c => grouped(c)
  },
  sankey: {
    label: '桑基图', group: '关系', place: 'wide', dims: [2, 4], measures: [1, 1], hint: '看数量怎么从一类流到另一类，dims 按流向从左到右', styles: ['colors'], size: () => 400,
    check(w, { ds, at }) { if (!additive(ds.measures[w.measures![0]])) fail(`${at}的指标不能相加，不能画桑基图`); }, data: c => grouped(c, { dims: c.w.dims })
  },
  heat: {
    label: '热力图', group: '关系', place: 'wide', dims: [1, 1], measures: [1, 1], grain: true, split: true, hint: '行是维度取值，列默认是时间（粒度自动选），写了 series 时列是 series 的取值；有正有负时用双色（0 为中间色）', styles: ['labels', 'scroll'], tips: true, size: chart,
    async data(c) {
      const d = c.w.dims![0], s = c.w.series, notes = notesOf(c, [d]);
      if (s) { const r = await c.q({ dims: [d, s] }); return c.out([c.dcol(d), c.dcol(s), c.mcol(c.m[0]), ...c.tcols()], orderRows(c, r.rows, d), [r], { axis: c.engine.knownValues(s, c.ds.id), ...(notes.length && { notes }) }); }
      // 列的粒度跟趋势图一致（区间短按日、中等按周、长按月），时间轴按区间补齐，没有数据的列留空
      const g = c.grain(), r = await c.q({ dims: [d, g] }), axis = timeAxis(c, g, r.rows);
      return c.out([c.dcol(d), c.dcol(g), c.mcol(c.m[0]), ...c.tcols()], r.rows, [r], { grain: g, axis, partial: partialOf(c, g, axis), ...(notes.length && { notes }) });
    }
  },
  goal: {
    label: '目标完成率', group: '比较', place: 'side', dims: [1, 1], measures: [1, 1], hint: 'target 是表里的目标指标；不写时目标 = 去年同期 × growth（默认 1.1），去年同期没有数据或不是正数时不设目标', styles: ['spread'], top: true, size: w => rowsHigh(w.top ?? 8, 40),
    check(w, { ds, at }) { if (!w.target && derived(ds.measures[w.measures![0]])) fail(`${at}的指标要能累加，不能用比率或公式指标；或者用 target 指定目标指标`); },
    async data(c) {
      const d = c.w.dims![0], k = c.m[0], t = c.w.target, yr = t ? null : await c.shifted('yoy'), x = c.w.growth || 1.1, notes = notesOf(c, [d]);
      const [cur, old] = await Promise.all([c.q({ dims: [d], measures: t ? [k, t] : [k] }), yr && c.q({ range: yr, dims: [d] })]);
      // 目标只在去年同期为正数时成立：没有同期、同期为 0 或负数时，目标和完成率都为空
      const was = new Map<unknown, number>(old?.rows.filter(r => r[k] > 0).map(r => [r[d], r[k] * x]) ?? []);
      let rows: Row[] = cur.rows.map(r => { const g = t ? r[t] ?? null : was.get(r[d]) ?? null; return { [d]: r[d], cur: r[k], goal: g, done: g && r[k] != null ? r[k] / g : null }; }).sort((a, b) => (b.done ?? -1) - (a.done ?? -1));
      if (c.w.top) rows = rows.slice(0, c.w.top);
      return c.out([c.dcol(d), { key: 'cur', label: '实际', m: k, ref: k }, { key: 'goal', label: '目标', m: k }, { key: 'done', label: '完成率', pct: true }], rows, [cur, old], { level: d, ...(notes.length && { notes }), ...(yr && { compare: { yoy: yr } }) });
    }
  },
  cross: {
    label: '交叉表', group: '表格', place: 'table', dims: [1, 6], measures: [1, 20], time: true, tips: false, hint: 'cols 为列维度（透视，可以是时间），bar 为显示数据条的指标；subtotal 每层小计，collapse 默认折叠到第几层，freeze 冻结前几列；calc 追加占比、累计、排名、同比、环比列',
    styles: ['rules'], calc: ['share', 'cum', 'rank', 'yoy', 'pop'], size: () => 440, data: crossData
  },
  detail: {
    label: '明细表', group: '表格', place: 'table', dims: [0, 30], measures: [0, 20], time: true, hint: '一行一条记录，服务端分页；不能用比率和公式指标', styles: ['rules'], size: () => 440,
    check(w, { ds, at }) { if (!w.dims?.length && !w.measures?.length) fail(`${at}至少要有一个字段`); if (w.measures?.some(k => derived(ds.measures[k]))) fail(`${at}不能用比率和公式指标`); },
    async data(c) {
      const { st, ds, m } = c, dims = c.w.dims ?? [], size = st.pageSize || 20, page = st.page || 1;
      const r = await c.engine.source.detail({ dataset: ds.id, range: c.range, filters: c.filters, ...(c.having && { having: c.having }), dims, measures: m, sort: st.sort ?? c.w.sort, offset: (page - 1) * size, limit: size, board: c.engine.state.dash, widget: c.w.id }, c.signal);
      const key = ds.rowKey && !dims.includes(ds.rowKey.field) ? [{ key: ds.rowKey.field, label: ds.rowKey.label }] : [];
      return c.out([...key, ...dims.map(c.dcol), ...m.map(c.mcol)], r.rows, [r], { total: r.total, paged: true });
    }
  },
  text: {
    label: '文字', group: '内容', place: 'text', still: true, measures: [0, 0], hint: '标题、说明、结论。text 写 Markdown（标题、加粗、列表、链接、图片、表格）；{{指标key}} 换成当前条件下的数值，{{指标key:yoy}}、{{指标key:pop}} 是同比、环比，{{日期}} 是当前时间范围。style.look 用 banner 做通栏标题、note 做提示条',
    size: w => { const ls = (w.text ?? '').split('\n').filter(x => x.trim()); return w.style?.look === 'banner' ? 72 + Math.max(0, ls.length - 1) * 24 : Math.min(400, 40 + ls.reduce((n, l) => n + (/^#/.test(l) ? 36 : 24 * Math.ceil(l.length / (w.w * 9))), 0)); },
    async data(c) {
      // 时间范围不用查数据，先换掉；只有一天时写一个日期
      const { from, to } = c.range, src = (c.w.text ?? '').replace(/\{\{\s*日期\s*\}\}/g, from === to ? from : `${from} 至 ${to}`), keys = [...new Set([...src.matchAll(/\{\{\s*([A-Za-z_]\w*)(?::(yoy|pop))?\s*\}\}/g)].map(x => x[1]))].filter(k => Object.hasOwn(c.ds.measures, k));
      if (!keys.length) return c.out([], [], [], { text: src });
      const use = (f: string) => new RegExp(`:${f}\\s*\\}\\}`).test(src), [pr, yr] = await Promise.all([use('pop') ? c.shifted('pop') : null, use('yoy') ? c.shifted('yoy') : null]);
      // 数查不出来时文字照常显示，数值写成 --，原因放进提示
      let why = '';
      const [cur, a, b] = await Promise.all([c.q({ measures: keys }), pr && c.q({ measures: keys, range: pr }), yr && c.q({ measures: keys, range: yr })]).catch(e => { why = (e as Error).message; return [null, null, null]; });
      const f = c.engine.formatter(c.w), row = cur?.rows[0], notes = why ? [why] : notesOf(c, [], [cur]);
      const text = src.replace(/\{\{\s*([A-Za-z_]\w*)(?::(yoy|pop))?\s*\}\}/g, (all, k: string, fn?: string) => {
        if (!keys.includes(k)) return all;
        if (!fn) return f(row?.[k], k);
        const d = delta(row?.[k], (fn === 'pop' ? a : b)?.rows[0]?.[k], isPp(c.ds, k));
        return d == null ? '--' : `${d > 0 ? '+' : ''}${(d * 100).toFixed(1)}${isPp(c.ds, k) ? 'pp' : '%'}`;
      });
      return c.out(keys.map(c.mcol), row ? [row] : [], [cur, a, b], { text, ...(notes.length && { notes }) });
    }
  },
  web: {
    label: '网页', group: '内容', place: 'half', still: true, measures: [0, 0], hint: '嵌入一个网页，url 只能是允许的网站', size: () => 400,
    check(w, { at }) { if (!w.url) fail(`${at}需要 url`); }, data: async c => c.out([], [], [], { text: c.w.url })
  }
};

/** 交叉表：先按每一层分组查出数，再拼成带小计、合计的表。小计单独查，不能相加的指标也对 */
async function crossData(c: DataCtx): Promise<WidgetData> {
  const { w, m } = c, dims = w.dims!, all = w.cols ? [...dims, w.cols] : dims, keyOf = (x: Row) => dims.map(d => x[d] ?? '').join('\u0001');
  const sort = c.st.sort ?? w.sort, subs = (w.subtotal || w.collapse) && dims.length > 1 ? dims.slice(0, -1).map((_, i) => dims.slice(0, i + 1)) : [];
  // 能相加的指标，行合计可以由各列相加；有不能加的，单独查
  const safe = c.engine.expand(m, c.ds).every(k => derived(c.ds.measures[k]) || additive(c.ds.measures[k]));
  const run = async (range?: Range, heads?: string[]) => {
    const [r, t, tc, tr, ...sr] = await Promise.all([
      c.q({ dims: all, limit: 5000, range }), c.q({ range }), w.cols ? c.q({ dims: [w.cols], range }) : null, w.cols && !safe ? c.q({ dims, range, limit: 5000 }) : null,
      ...subs.flatMap(d => [c.q({ dims: d, range, limit: 5000 }), ...(w.cols ? [c.q({ dims: [...d, w.cols], range, limit: 5000 })] : [])])
    ]);
    let foot: Row | null = t.rows[0] ? { ...t.rows[0] } : null, cv: string[] | null = null;
    if (w.cols && tc) {
      const known = isTime(w.cols) ? null : c.engine.knownValues(w.cols, c.ds.id), got = tc.rows.map(x => x[w.cols!] as string);
      cv = heads ?? (isTime(w.cols) ? got.sort() : known ? [...known.filter(v => got.includes(v)), ...got.filter(v => !known.includes(v))] : got);
    }
    /** 一组行（同一个行键、不同列取值）拼成一行 */
    const flat = (xs: Row[], o: Row, total?: Row) => {
      for (const v of cv!) { const x = xs.find(y => y[w.cols!] === v); for (const k of m) o[`${v}|${k}`] = x ? x[k] : null; }
      const s = total ?? c.sum(xs); for (const k of m) o[`合计|${k}`] = s[k] ?? null;
      return o;
    };
    const tot = new Map((tr?.rows ?? []).map(x => [keyOf(x), x]));
    let rows: Row[] = r.rows.map(x => ({ ...x }));
    if (cv) {
      const by = new Map<string, Row[]>();
      for (const x of r.rows) { const k = keyOf(x), g = by.get(k); g ? g.push(x) : by.set(k, [x]); }
      rows = [...by.values()].map(xs => flat(xs, Object.fromEntries(dims.map(d => [d, xs[0][d]])), tot.get(keyOf(xs[0]))));
      foot = foot && flat(tc!.rows, {}, t.rows[0]);
    }
    const step = w.cols ? 2 : 1, sub = subs.map((d, i) => {
      const main = sr[i * step] as QueryResult, split = w.cols ? (sr[i * step + 1] as QueryResult) : null, id = (x: Row) => d.map(k => x[k] ?? '').join('\u0001');
      const by = split && groupByKey(split.rows, id);
      return new Map(main.rows.map(x => [id(x), cv ? flat(by!.get(id(x)) ?? [], Object.fromEntries(d.map(k => [k, x[k]])), x) : { ...x }]));
    });
    return { rows, foot, cv, sub, results: [r, t, tc, tr, ...sr] as (QueryResult | null)[] };
  };
  const cur = await run(), heads = cur.cv ? [...cur.cv, '合计'] : null;
  const [yr, pr] = await Promise.all([needs(c, 'yoy') ? c.shifted('yoy') : null, needs(c, 'pop') ? c.shifted('pop') : null]);
  const [yo, po] = await Promise.all([yr && run(yr, cur.cv ?? undefined), pr && run(pr, cur.cv ?? undefined)]);
  // 按层级排序，每一层按小计（没有小计时按下级之和）排，保持分组；有小计时插进每组开头
  const val = (r: Row | undefined, k: string) => (r ? r[k] ?? r[`合计|${k}`] : null) as number | null;
  const order = (rows: Row[], i: number, path: string[]): Row[] => {
    const d = dims[i], groups = [...groupBy(rows, d)], known = isTime(d) ? null : c.ds.dims[d]?.values, sk = sort && c.ds.measures[sort.key] ? sort.key : null;
    const subOf = (v: unknown) => cur.sub[i]?.get([...path, v ?? ''].join('\u0001'));
    const score = (v: unknown, xs: Row[]) => (i === dims.length - 1 ? val(xs[0], sk!) : val(subOf(v), sk!) ?? xs.reduce((s, r) => s + (val(r, sk!) ?? 0), 0)) ?? -Infinity;
    if (sk) groups.sort((a, b) => (score(a[0], a[1]) - score(b[0], b[1])) * (sort!.desc ? -1 : 1));
    else if (sort?.key === d || known || isTime(d)) groups.sort((a, b) => { const p = (v: unknown) => (known ? (known.indexOf(v as string) + 1 || 1e9) : 0); return (p(a[0]) - p(b[0]) || (String(a[0]) < String(b[0]) ? -1 : 1)) * (sort?.key === d && sort.desc ? -1 : 1); });
    return groups.flatMap(([v, xs]) => {
      if (i === dims.length - 1) return xs;
      const s = subOf(v);
      return [...(s ? [{ ...s, _sub: i + 1, _path: [...path, v ?? ''].join('\u0001') }] : []), ...order(xs, i + 1, [...path, String(v ?? '')])];
    });
  };
  const rows = order(cur.rows, 0, []);
  for (const r of rows) if (!r._sub && subs.length) r._path = keyOf(r);
  const shift = (x: Awaited<ReturnType<typeof run>> | null): Shifted => x && { rows: new Map([...x.rows.map(y => [keyOf(y), y] as const), ...x.sub.flatMap(s => [...s])]), foot: x.foot };
  const extra = addCalc(c, rows, cur.foot, r => (r._sub ? r._path : keyOf(r)), heads ?? [''], { yoy: shift(yo), pop: shift(po) });
  const head = (h: string) => [...m.map(k => ({ key: `${h}|${k}`, label: `${h} ${c.mcol(k).label}`, name: c.mcol(k).label, m: k, ref: k, head: h })), ...extra.filter(x => x.head === h)];
  const cols: Col[] = [...dims.map(c.dcol), ...(heads ? heads.flatMap(head) : [...m.map(c.mcol), ...extra])], notes = notesOf(c, all, cur.results);
  const leaf = rows.filter(r => !r._sub).length;
  return c.out(cols, rows, [...cur.results, ...(yo?.results ?? []), ...(po?.results ?? [])], {
    foot: cur.foot, heads, total: leaf, ...((yr || pr) && { compare: { ...(pr && { pop: pr }), ...(yr && { yoy: yr }) } }),
    ...(notes.length && { notes })
  });
}
const groupByKey = (rows: Row[], f: (r: Row) => string) => { const g = new Map<string, Row[]>(); for (const r of rows) { const k = f(r), x = g.get(k); x ? x.push(r) : g.set(k, [r]); } return g; };
