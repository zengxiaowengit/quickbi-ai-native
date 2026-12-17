// 组件类型注册表：每种组件声明维度 / 指标个数、额外校验和取数逻辑。
// 渲染在 @litebi/react 里按同名类型注册；新增组件类型 = 这里注册取数 + 界面层注册渲染。
import type { Engine } from './engine';
import type { CalcFn, Col, Dataset, Filter, Grain, QueryResult, Range, Row, SortSpec, StyleKey, ViewState, WidgetData, WidgetDef } from './types';
import { addYears, fail, growth, periods, spanDays } from './util';

export interface DataCtx {
  engine: Engine;
  /** 已套用当前页签的组件定义 */
  w: WidgetDef;
  st: ViewState;
  ds: Dataset;
  range: Range;
  filters: Filter[];
  /** 组件的指标 */
  m: string[];
  /** 按当前条件查询；measures 默认为组件指标，比率指标的分子分母会自动带上 */
  q(spec: { dims?: string[]; measures?: string[]; range?: Range; sort?: SortSpec; limit?: number }): Promise<QueryResult>;
  /** 环比（上一个等长区间）或同比（去年同期）区间；早于数据起点时为 null */
  shifted(kind: 'pop' | 'yoy'): Range | null;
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
  check?(w: WidgetDef, c: CheckCtx): void;
  data(c: DataCtx): Promise<WidgetData>;
}

const unitOf = (ds: Dataset, k: string) => (ds.measures[k].format === 'percent' ? '%' : ds.measures[k].unit ?? '');
const groupBy = (rows: Row[], k: string) => {
  const g = new Map<unknown, Row[]>();
  for (const r of rows) { const v = r[k]; const x = g.get(v); x ? x.push(r) : g.set(v, [r]); }
  return g;
};
/** 交叉表排序：每一层按小计排序，保持层级分组 */
function treeSort(c: DataCtx, rows: Row[], dims: string[], key: string, desc: boolean, i = 0): Row[] {
  return [...groupBy(rows, dims[i]).values()]
    .map(x => [c.sum(x)[key] ?? 0, x] as const)
    .sort((a, b) => (desc ? b[0] - a[0] : a[0] - b[0]))
    .flatMap(([, x]) => (i < dims.length - 1 ? treeSort(c, x, dims, key, desc, i + 1) : x));
}

export const CALC_NAME: Record<CalcFn, (label: string) => string> = {
  share: l => `${l}占比`, cum: l => `累计${l}`, rank: l => `${l}排名`, yoy: l => `${l}同比`, pop: l => `${l}环比`
};
/** 展开组件的快速计算：m 省略时作用于全部指标，占比和累计跳过比率指标 */
export function calcList(w: WidgetDef, ds: Dataset, measures = w.measures ?? []): { m: string; fn: CalcFn }[] {
  const out = new Map<string, { m: string; fn: CalcFn }>();
  for (const x of w.calc ?? []) for (const m of x.m ? [x.m] : measures) {
    if (!measures.includes(m) || ((x.fn === 'share' || x.fn === 'cum') && ds.measures[m]?.ratio)) continue;
    out.set(`${m}:${x.fn}`, { m, fn: x.fn });
  }
  return [...out.values()];
}
const delta = (a: number | null | undefined, b: number | null | undefined, pp: boolean) => (a == null || b == null ? null : pp ? a - b : growth(a, b));

/** 同样的查询换成环比 / 同比区间，按行键对齐 */
type Shifted = { rows: Map<string, Row>; foot: Row | null } | null;

/**
 * 在行上追加快速计算列，返回新增的列。
 * heads：交叉表透视的列取值，没有透视时为 ['']；值列 key 为 `${head}|${m}` 或 m。
 * foot：合计行（占比的分母）。“其他”行（_other）不参与排名和同环比。
 */
function addCalc(c: DataCtx, rows: Row[], foot: Row | null, keyOf: (r: Row) => string, heads: string[], shifts: Partial<Record<'yoy' | 'pop', Shifted>>): Col[] {
  const cols: Col[] = [];
  for (const h of heads) for (const { m, fn } of calcList(c.w, c.ds, c.m)) {
    const base = h ? `${h}|${m}` : m, key = `${base}:${fn}`, pp = c.ds.measures[m].format === 'percent', name = CALC_NAME[fn](c.ds.measures[m].label);
    cols.push({ key, label: h ? `${h} ${name}` : name, name, ref: `${m}:${fn}`, ...(h && { head: h }), ...(fn === 'share' ? { pct: true } : fn === 'rank' ? { rank: true } : fn === 'cum' ? { m } : { diff: true, m }) });
    if (fn === 'share') {
      const t = foot?.[base];
      for (const r of rows) r[key] = t && r[base] != null ? r[base] / t : null;
      if (foot) foot[key] = t ? 1 : null;
    } else if (fn === 'cum') {
      let sum = 0;
      for (const r of rows) { sum += r[base] ?? 0; r[key] = sum; }
    } else if (fn === 'rank') {
      const vals = rows.filter(r => !r._other && r[base] != null).map(r => r[base] as number).sort((a, b) => b - a);
      for (const r of rows) r[key] = r._other || r[base] == null ? null : vals.indexOf(r[base]) + 1;
    } else {
      const sh = shifts[fn];
      for (const r of rows) r[key] = r._other ? null : delta(r[base], sh?.rows.get(keyOf(r))?.[base], pp);
      if (foot) foot[key] = delta(foot[base], sh?.foot?.[base], pp);
    }
  }
  return cols;
}
/** 组件数据里有没有真正的数值：趋势图的时间轴是补齐的，指标卡没有数据时值为空，行数不能说明有数据 */
export const hasData = (d: WidgetData) => d.rows.some(r => d.cols.some(c => (c.m || c.self || c.pct) && !c.diff && r[c.key] != null));
/** 区间内的全部时间点，加上查询结果里多出来的点（数据源按别的规则切周时） */
const timeAxis = (c: DataCtx, g: Grain, rows: Row[]) => [...new Set([...periods(c.range, g), ...rows.map(r => r[g] as string)])].sort();
const needs = (c: DataCtx, fn: CalcFn) => calcList(c.w, c.ds, c.m).some(x => x.fn === fn);

/** 合计减去前 N 项得到“其他”：可累加指标相减，比率指标用分子分母重算 */
function otherRow(c: DataCtx, total: Row, top: Row[], k: string): Row {
  const part = c.sum(top), o: Row = { [k]: '其他', _other: true };
  for (const [m, d] of Object.entries(c.ds.measures)) if (!d.ratio && m in total) o[m] = (total[m] ?? 0) - (part[m] ?? 0);
  for (const [m, d] of Object.entries(c.ds.measures)) if (d.ratio && d.ratio.every(x => x in o)) o[m] = o[d.ratio[1]] ? o[d.ratio[0]] / o[d.ratio[1]] : null;
  return o;
}

/** 柱、堆积、环、排行、散点共用：按当前下钻层级分组，可取前 N 项、合并其他、追加快速计算 */
async function grouped(c: DataCtx, rank = false): Promise<WidgetData> {
  const { w, st, m } = c, lv = w.drill ? w.drill[st.drill.length] : w.dims![0], dims = w.series ? [lv, w.series] : [lv];
  const top = rank ? w.top || 10 : w.top, share = needs(c, 'share'), other = !!(top && w.other);
  const yr = needs(c, 'yoy') ? c.shifted('yoy') : null, pr = needs(c, 'pop') ? c.shifted('pop') : null;
  const all = (range?: Range) => c.q({ dims: [lv], range });
  const [r, t, yo, po] = await Promise.all([
    c.q({ dims, sort: top ? { key: m[0], desc: true } : undefined, limit: top }),
    share || other ? c.q({}) : null, yr && all(yr), pr && all(pr)
  ]);
  const rows = r.rows.map(x => ({ ...x })), total = t?.rows[0] ?? null;
  if (other && total && rows.length >= top!) rows.push(otherRow(c, total, rows, lv));
  const map = (x: QueryResult | null): Shifted => x && { rows: new Map(x.rows.map(y => [String(y[lv]), y])), foot: null };
  const extra = w.series ? [] : addCalc(c, rows, total && { ...total }, y => String(y[lv]), [''], { yoy: map(yo), pop: map(po) });
  return c.out([...dims.map(c.dcol), ...m.map(c.mcol), ...extra, ...c.tcols()], rows, [r, t, yo, po], { level: lv });
}

export const builtinWidgets: Record<string, WidgetType> = {
  kpi: {
    label: '指标卡', measures: [1, 8], hint: '自动计算环比和同比，带迷你趋势', styles: ['rules'],
    async data(c) {
      const n = spanDays(c.range), g: Grain = n <= 31 ? 'day' : n <= 120 ? 'week' : 'month', pr = c.shifted('pop'), yr = c.shifted('yoy');
      const [cur, pop, yoy, sp] = await Promise.all([c.q({}), pr && c.q({ range: pr }), yr && c.q({ range: yr }), c.q({ dims: [g] })]);
      const now = cur.rows[0], a = pop?.rows[0], b = yoy?.rows[0];
      const diff = (k: string, o?: Row) => (!now || !o || now[k] == null || o[k] == null ? null : c.ds.measures[k].format === 'percent' ? now[k] - o[k] : growth(now[k], o[k]));
      return c.out(
        [{ key: 'label', label: '指标' }, { key: 'value', label: '本期', self: true }, { key: 'pop', label: '环比', diff: true }, { key: 'yoy', label: '同比', diff: true }],
        now ? c.m.map(k => ({ key: k, label: c.ds.measures[k].label, m: k, value: now[k], pop: diff(k, a), yoy: diff(k, b), spark: sp.rows.map(r => r[k]) })) : [],
        [cur, pop, yoy, sp]);
    }
  },

  trend: {
    label: '趋势图', measures: [1, 1], grain: true, hint: '按日 / 周 / 月显示，并叠加去年同期；calc 用 cum 显示累计值',
    styles: ['labels', 'legend', 'smooth', 'ref'], calc: ['cum'],
    async data(c) {
      const g = c.grain(), k = c.m[0], yr = c.shifted('yoy');
      const [cur, old] = await Promise.all([c.q({ dims: [g] }), yr && c.q({ range: yr, dims: [g] })]);
      // 时间轴按区间补齐：没有数据的日 / 周 / 月显示为空，不跳过
      const now = new Map(cur.rows.map(r => [r[g], r[k]])), was = new Map(old?.rows.map(r => [r[g], r[k]]) ?? []), back = yr ? periods(yr, g) : [];
      // 周按序号对齐（去年同期的第 i 周），日和月按日历对齐
      const rows = timeAxis(c, g, cur.rows).map((x, i) => {
        const v = now.get(x) ?? null, q = g === 'week' ? back[i] : g === 'day' ? addYears(x, -1) : addYears(x + '-01', -1).slice(0, 7), p = (q && was.get(q)) ?? null;
        return { [g]: x, cur: v, prev: p, yoy: v == null || p == null ? null : growth(v, p) };
      });
      const cum = needs(c, 'cum');
      if (cum) {
        let a = 0, b: number | null = null;
        for (const r of rows) { a += r.cur ?? 0; if (r.prev != null) b = (b ?? 0) + r.prev; Object.assign(r, { cur: a, prev: b, yoy: b == null ? null : growth(a, b) }); }
      }
      const pre = cum ? '累计' : '';
      return c.out([c.dcol(g), { key: 'cur', label: `本期${pre}`, m: k, ref: k }, { key: 'prev', label: `去年同期${pre}`, m: k, ref: k }, { key: 'yoy', label: `${pre}同比`, diff: true, m: k }], rows, [cur, old], { grain: g });
    }
  },

  area: {
    label: '堆积面积图', measures: [1, 1], grain: true, series: true, hint: '按时间显示各系列构成', styles: ['legend', 'smooth', 'colors'],
    async data(c) {
      const g = c.grain(), r = await c.q({ dims: [g, c.w.series!] });
      return c.out([c.dcol(g), c.dcol(c.w.series!), c.mcol(c.m[0])], r.rows, [r], { grain: g, axis: timeAxis(c, g, r.rows) });
    }
  },

  bar: {
    label: '柱图', dims: [1, 1], measures: [1, 3], hint: '可配 drill 下钻、horizontal 横向；top + other 只显示前 N 项并合并其他',
    styles: ['labels', 'legend', 'ref', 'colors', 'scroll'], calc: ['share', 'cum', 'rank', 'yoy', 'pop'], top: true, tips: true,
    check(w, { ds, at }) {
      if (new Set(w.measures!.map(k => unitOf(ds, k))).size > 1) fail(`${at}的指标单位不同，不能共用一个坐标轴，请拆成两个图`);
    },
    data: c => grouped(c)
  },

  stack: { label: '堆积柱图', dims: [1, 1], measures: [1, 1], series: true, hint: 'percent=true 显示占比', styles: ['labels', 'legend', 'colors', 'scroll'], tips: true, data: c => grouped(c) },
  pie: { label: '环图', dims: [1, 1], measures: [1, 1], hint: '超过 4 项时合并为“其他”', styles: ['labels', 'colors'], calc: ['yoy', 'pop'], tips: true, data: c => grouped(c) },
  rank: { label: '排行榜', dims: [1, 1], measures: [1, 1], hint: 'top 控制条数，默认 10；other=true 把其余项合并为“其他”；条目默认从顶部排列，style.spread=true 铺满高度', styles: ['spread'], calc: ['share', 'cum', 'yoy', 'pop'], top: true, data: c => grouped(c, true) },
  scatter: { label: '四象限散点图', dims: [1, 1], measures: [2, 2], hint: '两个指标分别为横轴和纵轴，以平均值分象限', styles: ['labels'], tips: true, data: c => grouped(c) },

  heat: {
    label: '热力图', dims: [1, 1], measures: [1, 1], grain: true, hint: '行是维度取值，列是时间：和趋势图一样按查询区间自动按日 / 周 / 月，可以切换；数据标签默认显示，格子放不下时自动隐藏；有正有负时用双色（0 为中间色）', styles: ['labels', 'scroll'], tips: true,
    async data(c) {
      // 列的粒度跟趋势图一致（区间短按日、中等按周、长按月），时间轴按区间补齐，没有数据的列留空
      const g = c.grain(), d = c.w.dims![0], r = await c.q({ dims: [d, g] });
      return c.out([c.dcol(d), c.dcol(g), c.mcol(c.m[0]), ...c.tcols()], r.rows, [r], { grain: g, axis: timeAxis(c, g, r.rows) });
    }
  },

  goal: {
    label: '目标完成率', dims: [1, 1], measures: [1, 1], hint: '目标 = 去年同期 × growth（默认 1.1）；去年同期没有数据或不是正数时不设目标', styles: ['spread'],
    check(w, { ds, at }) { if (ds.measures[w.measures![0]].ratio) fail(`${at}的指标要能累加，不能用比率指标`); },
    async data(c) {
      const d = c.w.dims![0], k = c.m[0], yr = c.shifted('yoy'), x = c.w.growth || 1.1;
      const [cur, old] = await Promise.all([c.q({ dims: [d] }), yr && c.q({ range: yr, dims: [d] })]);
      // 目标只在去年同期为正数时成立：没有同期、同期为 0 或负数时，目标和完成率都为空
      const target = new Map<unknown, number>(old?.rows.filter(r => r[k] > 0).map(r => [r[d], r[k] * x]) ?? []);
      const rows = cur.rows.map(r => { const g = target.get(r[d]) ?? null; return { [d]: r[d], cur: r[k], goal: g, done: g && r[k] != null ? r[k] / g : null }; })
        .sort((a, b) => (b.done ?? -1) - (a.done ?? -1));
      return c.out([c.dcol(d), { key: 'cur', label: '实际', m: k }, { key: 'goal', label: '目标', m: k }, { key: 'done', label: '完成率', pct: true }], rows, [cur, old]);
    }
  },

  cross: {
    label: '交叉表', dims: [1, 4], measures: [1, 8], time: true, hint: 'cols 为列维度（透视），bar 为显示数据条的指标；calc 追加占比、累计、排名、同比、环比列',
    styles: ['rules'], calc: ['share', 'cum', 'rank', 'yoy', 'pop'],
    async data(c) {
      const { w, st, m } = c, dims = w.dims!, all = w.cols ? [...dims, w.cols] : dims, keyOf = (x: Row) => dims.map(d => x[d]).join('\u0001');
      /** 查一个区间并展开成表格行；heads 给定时按同样的列取值展开，便于和本期对齐 */
      const run = async (range?: Range, heads?: string[]) => {
        const [r, t, tc] = await Promise.all([c.q({ dims: all, limit: 5000, range }), c.q({ range }), w.cols ? c.q({ dims: [w.cols], range }) : null]);
        let rows = !range && st.sort && c.ds.measures[st.sort.key] ? treeSort(c, r.rows, dims, st.sort.key, st.sort.desc) : r.rows;
        let foot: Row | null = t.rows[0] ? { ...t.rows[0] } : null, cv: string[] | null = null;
        if (w.cols && tc) {
          cv = heads ?? tc.rows.map(x => x[w.cols!]);
          const by = new Map<string, Row[]>();
          for (const x of rows) { const k = keyOf(x), g = by.get(k); g ? g.push(x) : by.set(k, [x]); }
          const flat = (xs: Row[], o: Row) => {
            for (const v of cv!) { const x = xs.find(y => y[w.cols!] === v); for (const k of m) o[`${v}|${k}`] = x ? x[k] : null; }
            const s = c.sum(xs); for (const k of m) o[`合计|${k}`] = s[k];
            return o;
          };
          rows = [...by.values()].map(xs => flat(xs, Object.fromEntries(dims.map(d => [d, xs[0][d]]))));
          foot = foot && flat(tc.rows, {});
        } else rows = rows.map(x => ({ ...x }));
        return { rows, foot, cv, results: [r, t, tc] };
      };
      const cur = await run(), heads = cur.cv ? [...cur.cv, '合计'] : null;
      const yr = needs(c, 'yoy') ? c.shifted('yoy') : null, pr = needs(c, 'pop') ? c.shifted('pop') : null;
      const [yo, po] = await Promise.all([yr && run(yr, cur.cv ?? undefined), pr && run(pr, cur.cv ?? undefined)]);
      const sh = (x: Awaited<ReturnType<typeof run>> | null): Shifted => x && { rows: new Map(x.rows.map(y => [keyOf(y), y])), foot: x.foot };
      const extra = addCalc(c, cur.rows, cur.foot, keyOf, heads ?? [''], { yoy: sh(yo), pop: sh(po) });
      const head = (h: string) => [...m.map(k => ({ key: `${h}|${k}`, label: `${h} ${c.ds.measures[k].label}`, name: c.ds.measures[k].label, m: k, ref: k, head: h })), ...extra.filter(x => x.head === h)];
      const cols: Col[] = [...dims.map(c.dcol), ...(heads ? heads.flatMap(head) : [...m.map(c.mcol), ...extra])];
      return c.out(cols, cur.rows, [...cur.results, ...(yo?.results ?? []), ...(po?.results ?? [])], { foot: cur.foot, heads, total: cur.rows.length });
    }
  },

  detail: {
    label: '明细表', dims: [1, 12], measures: [1, 8], time: true, hint: '服务端分页，不能用比率指标', styles: ['rules'],
    check(w, { ds, at }) { if (w.measures!.some(k => ds.measures[k].ratio)) fail(`${at}不能用比率指标`); },
    async data(c) {
      const { st, ds, m } = c, dims = c.w.dims!, size = st.pageSize || 20, page = st.page || 1;
      const r = await c.engine.source.detail({ dataset: ds.id, range: c.range, filters: c.filters, dims, measures: m, sort: st.sort, offset: (page - 1) * size, limit: size });
      const key = ds.rowKey ? [{ key: ds.rowKey.field, label: ds.rowKey.label }] : [];
      return c.out([...key, ...dims.map(c.dcol), ...m.map(c.mcol)], r.rows, [r], { total: r.total, paged: true });
    }
  }
};
