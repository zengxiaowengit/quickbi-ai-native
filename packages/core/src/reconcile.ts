// 核对数字：把看板上的数和另一条口径算出来的数逐项比，列出对不上的。参考数有三个来源，按能力用：
//   1. 传进来的参考 SQL（按维度分组，或只有合计），由取数层的 preview 执行
//   2. 数据网关登记在表上的指标口径（表详情里的 metrics），和看板用同样的条件算一遍
//   3. 都没有时，查各分组加起来和总数是否一致：不能相加却加了、关联重复、条件不一致时会对不上
import type { Engine } from './engine';
import { additive, derived, expandMeasures, fillDerived, timeAggOf } from './measure';
import { NULL_LABEL, sourceSql, whereSql } from './sql';
import { tablesOf } from './sql-check';
import type { Dataset, Range, Row, WidgetDef } from './types';
import { fail, spanDays } from './util';
import { isTime } from './validate';

/** 相对误差在这以内算一致：浮点误差、四舍五入 */
const TOLERANCE = 1e-4;
/** preview 一次最多给这么多行 */
const REF_ROWS = 100;
const MAX_DIFFS = 20;

export interface Diff { [dim: string]: unknown; measure: string; board: number | null; ref: number | null; diff: number; pct: number | null }
const near = (a: number | null, b: number | null, tol: number) => (a == null || b == null ? a === b : Math.abs(a - b) <= Math.max(tol * Math.max(Math.abs(a), Math.abs(b)), 0.005 * (Math.abs(a) < 1 ? 0.001 : 1)));
const num = (v: unknown): number | null => (v == null || v === '' ? null : typeof v === 'number' ? v : Number.isFinite(Number(v)) ? Number(v) : NaN);
const day = (r: Range) => `${r.from} 至 ${r.to}`;

/** 组件按哪些维度分组：和图上看到的一致，下钻到哪一层就按哪一层 */
function groupOf(e: Engine, w: WidgetDef): string[] {
  const t = e.types[w.type], st = e.vs(w.id), dims = w.drill ? [w.drill[st.drill.length] ?? w.dims![0]] : w.dims ?? [];
  return [...new Set([...(t.grain && !(w.type === 'heat' && w.series) ? [e.grainOf(w)] : []), ...dims, ...(w.series ? [w.series] : []), ...(w.cols ? [w.cols] : [])])];
}
/** 换掉参考 SQL 里的日期占位符 */
const fill = (sql: string, r: Range) => sql.replace(/:(from|to)\b/g, (_, k: 'from' | 'to') => `'${r[k]}'`);

/** 参考结果的一行转成看板的写法：编码换成名称，日期截到同样的粒度 */
function dimValue(ds: Dataset, k: string, v: unknown): string {
  if (v == null || v === '') return NULL_LABEL;
  const s = String(v);
  if (isTime(k)) { const d = /^\d{6}(\d\d)?$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}${s.length > 6 ? `-${s.slice(6)}` : ''}` : s; return k === 'month' ? d.slice(0, 7) : k === 'year' ? d.slice(0, 4) : k === 'day' || k === 'week' ? d.slice(0, 10) : k === 'hour' ? `${d.slice(0, 13)}:00` : d; }
  return ds.dims[k]?.codes?.[s] ?? s;
}
/** 参考结果的列对应到维度、指标：按 key、中文名、列名找；只剩一个对不上时按位置认 */
function columns(ds: Dataset, dims: string[], ms: string[], cols: string[], label: (k: string) => string): Record<string, string> {
  const map: Record<string, string> = {}, low = (s: string) => s.trim().toLowerCase();
  const names = (k: string) => [k, label(k), ds.dims[k]?.column, ds.measures[k]?.column, ...(isTime(k) ? [ds.dateField, '日期', '时间', 'dt'] : [])].filter(Boolean).map(x => low(x!));
  for (const k of [...dims, ...ms]) { const c = cols.find(c => names(k).includes(low(c)) && !Object.values(map).includes(c)); if (c) map[k] = c; }
  const lost = [...dims, ...ms].filter(k => !map[k]), free = cols.filter(c => !Object.values(map).includes(c));
  if (lost.length === 1 && free.length === 1) map[lost[0]] = free[0];
  const dim = dims.filter(k => !map[k]), any = ms.some(k => map[k]);
  if (dim.length || !any) fail(`参考结果的列（${cols.join('、')}）和组件对不上，缺 ${[...dim, ...(any ? [] : ms)].map(k => `${k}（${label(k)}）`).join('、')}。请在 SQL 里用 AS 写成 ${[...dims, ...ms].join('、')}`);
  return map;
}
/** 从差异的规律猜原因，省得逐项去找 */
function guess(ds: Dataset, diffs: Diff[], total: number, onlyRef: number, onlyBoard: number): string[] {
  const out: string[] = [], rs = diffs.filter(d => d.board && d.ref).map(d => d.board! / d.ref!), r = rs[0], fixed = rs.length > 0 && rs.every(x => Math.abs(x / r - 1) < 1e-3);
  const power = fixed && [100, 1e3, 1e4, 1e6, 1e8].find(p => Math.abs(r / p - 1) < 1e-3 || Math.abs(r * p - 1) < 1e-3);
  if (power) out.push(`都正好差 ${power} 倍，多半是单位或百分比的写法不同（元和万元、0.56 和 56）`);
  else if (fixed && rs.length > 1) out.push(`都差同样的比例（${r.toFixed(4)} 倍），多半是某个条件或关联让一边整体多算了`);
  else if (diffs.length && diffs.length < total) out.push('只有一部分对不上，先看这些取值的条件、归属口径是否相同');
  if (onlyRef) out.push('有的取值只在参考结果里：看板可能多了筛选，或你的数据权限看不到这些');
  if (onlyBoard) out.push('有的取值只在看板上：参考 SQL 可能多了条件，或用了内关联丢了行');
  if (diffs.some(d => ds.measures[d.measure]?.agg === 'distinct')) out.push('去重人数各组不能相加，两边都要直接按去重计数算');
  return out;
}

export interface ReconcileArgs { widget?: string; sql?: string; tolerance?: number }
export async function reconcile(e: Engine, a: ReconcileArgs) {
  const tol = a.tolerance ?? TOLERANCE;
  if (!a.sql) {
    const ws = a.widget ? [e.widget(a.widget)] : e.board().widgets.filter(w => !e.types[w.type].still && w.type !== 'detail' && w.measures?.length);
    // 同样的条件和分组只查一次
    const items = await Promise.all(ws.map(w => selfCheck(e, e.eff(w), tol))), bad = items.filter(x => !x.ok), refs = items.some(x => x.by === '登记的口径');
    return {
      ok: !bad.length, checked: items.length, items: bad.length ? bad : items.slice(0, MAX_DIFFS),
      summary: bad.length ? `${bad.length} 个组件对不上` : `${items.length} 个组件都对得上`,
      ...(!refs && { note: '表上没有登记参考口径，这里只查了各分组相加和总数是否一致。要和别的来源比，传 widget 和参考 sql' })
    };
  }
  if (!a.widget) fail('用参考 SQL 核对时要写 widget：和哪个组件比');
  if (!e.source.preview) fail('当前查询服务不能执行参考 SQL。可以不传 sql，先查各分组相加和总数是否一致');
  const w = e.eff(e.widget(a.widget)), ds = e.dsOf(w), c = e.conditions(w), dims = groupOf(e, w), ms = w.measures ?? [], label = (k: string) => e.label(k, ds);
  if (!ms.length || w.type === 'detail') fail(`组件「${w.title}」${ms.length ? '是明细表，一行一条记录' : '没有指标'}，不用核对`);
  const conds = c.filters.map(f => ({ ...f, field: label(f.field) }));
  const [board, ref] = await Promise.all([query(e, w, ds, dims, ms), e.source.preview({ sql: fill(a.sql, c.range) }, REF_ROWS)]);
  const cut = ref.rows.length >= REF_ROWS, cols = ref.columns.map(x => x.name);
  if (!ref.rows.length) fail(`参考 SQL 没有查到数据。组件的条件是 ${day(c.range)}${conds.length ? `，${JSON.stringify(conds)}` : ''}`);
  // 参考结果只有一行、又没有维度列：和总数比
  const flat = ref.rows.length === 1 && dims.length > 0 && !dims.some(k => cols.some(x => [k, label(k), ds.dims[k]?.column].includes(x))), by = flat ? [] : dims;
  const mine = flat ? await query(e, w, ds, [], ms) : board, map = columns(ds, by, ms, cols, label), key = (f: (k: string) => string) => by.map(f).join('\u0001');
  const theirs = new Map(ref.rows.map(r => [key(k => dimValue(ds, k, r[map[k]])), r])), ours = new Map(mine.map(r => [key(k => dimValue(ds, k, r[k])), r]));
  if (theirs.size < ref.rows.length) fail(`参考结果里 ${by.map(label).join('、')} 有重复的行，请先按它们 GROUP BY`);
  const say = (k: string) => k.split('\u0001').join(' / '), diffs: Diff[] = [], seen = ms.filter(m => map[m]);
  let same = 0;
  for (const [k, r] of theirs) {
    const o = ours.get(k);
    if (!o) continue;
    for (const m of seen) {
      const x = num(o[m]), y = num(r[map[m]]);
      if (near(x, y, tol)) same++;
      else diffs.push({ ...Object.fromEntries(by.map((d, i) => [d, k.split('\u0001')[i]])), measure: m, board: x, ref: y, diff: +((x ?? 0) - (y ?? 0)).toPrecision(8), pct: y ? +(((x ?? 0) - y) / Math.abs(y)).toFixed(6) : null });
    }
  }
  diffs.sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));
  const onlyRef = [...theirs.keys()].filter(k => !ours.has(k)).map(say), onlyBoard = cut ? [] : [...ours.keys()].filter(k => !theirs.has(k)).map(say), ok = !diffs.length && !onlyRef.length && !onlyBoard.length;
  return {
    ok, widget: w.id, title: w.title, summary: ok ? `${same} 个数全部一致` : `${same} 个数一致，${diffs.length} 个不同${onlyRef.length + onlyBoard.length ? `，${onlyRef.length + onlyBoard.length} 个取值只有一边有` : ''}`,
    by: by.map(k => `${k}:${label(k)}`), measures: seen.map(k => `${k}:${label(k)}`), ...(seen.length < ms.length && { notCompared: ms.filter(m => !map[m]) }),
    // 参考 SQL 的条件是自己写的，把组件的条件列出来好对
    range: c.range, filters: conds, ...(c.having && { having: c.having.filters }),
    ...(diffs.length && { diffs: diffs.slice(0, MAX_DIFFS), ...(diffs.length > MAX_DIFFS && { more: diffs.length - MAX_DIFFS }) }), ...(onlyRef.length && { onlyRef: onlyRef.slice(0, MAX_DIFFS) }), ...(onlyBoard.length && { onlyBoard: onlyBoard.slice(0, MAX_DIFFS) }),
    ...(!ok && { likely: guess(ds, diffs, same + diffs.length, onlyRef.length, onlyBoard.length) }),
    ...(cut && { note: `参考结果只取了前 ${REF_ROWS} 行，没比到的不算。要全部核对，把 SQL 改成合计，或按更粗的维度分组` })
  };
}

/** 和组件同样的条件查一次；比率、公式指标由查回来的基础指标算 */
async function query(e: Engine, w: WidgetDef, ds: Dataset, dims: string[], ms: string[], range = e.conditions(w).range): Promise<Row[]> {
  const c = e.conditions(w), all = e.expand(ms, ds);
  const r = await e.source.query({ dataset: ds.id, dims, measures: all, range, filters: c.filters, ...(c.having && { having: c.having }), ...(w.time && { time: w.time }), board: e.state.dash, widget: w.id });
  r.rows.forEach(x => fillDerived(ds, x));
  return r.rows;
}

interface SelfItem { widget: string; title: string; ok: boolean; by: '登记的口径' | '分组相加'; diffs?: { measure: string; board: number | null; ref: number | null; sql?: string }[]; note?: string }
/** 没有给参考 SQL 时：表上登记了口径就用登记的，否则查分组相加 */
async function selfCheck(e: Engine, w: WidgetDef, tol: number): Promise<SelfItem> {
  const ds = e.dsOf(w), c = e.conditions(w), ms = w.measures ?? [], dims = groupOf(e, w).filter(k => !isTime(k)), base = { widget: w.id, title: w.title }, diffs: NonNullable<SelfItem['diffs']> = [];
  try {
    // 参考 SQL 用自己的账号算。公共账号的看板，只有自己也能看全部时两边才是同一批数据
    const mine = e.board().access === 'menu' ? await e.source.scope?.(ds.id).catch(() => null) : null, same = e.board().access !== 'menu' || (!!mine && !mine.error && mine.rules.every(r => r.values === 'all'));
    const table = same && ds.table && e.source.table && e.source.preview && !c.having ? await e.source.table(tablesOf(ds)[0]).catch(() => null) : null, total = (await query(e, w, ds, [], ms))[0] ?? {};
    let used = 0;
    for (const m of ms) {
      const def = ds.measures[m], reg = table?.metrics?.find(x => x.sql && (x.name === def.label || x.name === m)), aggs = new Set(expandMeasures(ds, [m]).filter(k => !derived(ds.measures[k])).map(k => timeAggOf(ds.measures[k], w.time?.[k]))), agg = aggs.size === 1 ? [...aggs][0] : null;
      // 登记的口径只有一个算式时，套上组件的条件算；时点值看最后一天，比率看分子分母怎么合并。日均、最大这类多天合并登记里没有，不比
      if (!reg || !(agg === 'sum' || agg === 'end' || spanDays(c.range) === 1)) continue;
      const range = agg === 'end' ? { from: c.range.to, to: c.range.to } : c.range, whole = /^\s*(select|with)\b/i.test(reg.sql!);
      if (whole && (!/:from\b|:to\b/.test(reg.sql!) || c.filters.length)) continue;
      const r = await e.source.preview!({ sql: whole ? fill(reg.sql!, range) : `SELECT ${reg.sql} AS v\nFROM ${sourceSql(ds)}\nWHERE ${whereSql(ds, { range, filters: c.filters })}` }, 2);
      if (r.rows.length !== 1) continue;
      const x = num(total[m]), y = num(Object.values(r.rows[0])[0]);
      // 时点值取的那天正好没有数据（周末、节假日），比不了
      if (y == null && agg === 'end') continue;
      used++;
      if (!near(x, y, tol)) diffs.push({ measure: e.label(m, ds), board: x, ref: y, sql: r.sql });
    }
    if (used) return { ...base, ok: !diffs.length, by: '登记的口径', ...(diffs.length && { diffs }) };
    const sum = ms.filter(m => additive(ds.measures[m]) && !derived(ds.measures[m]));
    if (dims.length && sum.length) {
      const rows = await query(e, w, ds, dims, sum);
      for (const m of sum) { const x = rows.reduce((n, r) => n + (num(r[m]) ?? 0), 0), y = num(total[m]) ?? 0; if (!near(x, y, tol)) diffs.push({ measure: e.label(m, ds), board: x, ref: y }); }
    }
    return { ...base, ok: !diffs.length, by: '分组相加', ...(diffs.length && { diffs, note: `各${dims.map(k => e.label(k, ds)).join('、')}加起来和总数不一样：这个指标可能不能相加（去重人数写 agg: distinct），或关联后有重复的行` }), ...(!dims.length && { note: '没有分组，只有一个总数' }) };
  } catch (err) { return { ...base, ok: false, by: '分组相加', note: `查不出来：${(err as Error).message}` }; }
}
