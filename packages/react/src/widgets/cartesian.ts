// 有横纵两根轴的图：趋势、面积、柱图、堆积柱图、组合图、瀑布图。取数结果的格式见 core/src/widgets.ts。
import { additive, isTime, type Grain, type Row } from '@anbi/core';
import {
  axisRange, axisWidth, calcTips, catAxis, diffText, extent, extraTips, fade, finite, fitCategories, fitLabel, hit, isPct, k2, legendLayout, lines, lonely, nameOf, nearAxis, needSymbols, niceUp, nothing, op, pin, plain,
  readable, refLine, refValue, share, shadow, textWidth, tickFmt, tip, trendCls, untilText, valAxis, valueLabel, widest, zeroNote, clip, deepMerge, type ChartInput, type ChartSpec, type TipRow
} from './base';
import { periodTitle } from './dates';
import { measureColors, valueColors } from './palette';
import type { Colors } from '../theme';

type Vals = (number | null)[];
/** 类别轴上的文字：时间写成中文，其余原样 */
const catText = (v: string, g?: Grain) => (g ? periodTitle(v, g) : v);
/** 占比图里色块上的百分比 */
const pct0 = (v: number) => `${Math.round(v * 100)}%`;
/** 最大、最小值所在的下标，全部相同时没有。没过完的一期（part）数还会变大，不当作最小值 */
const peaks = (vals: Vals, part: (i: number) => boolean = () => false): [number, number] | null => {
  let a = -1, b = -1;
  vals.forEach((v, i) => { if (!finite(v)) return; if (a < 0 || v > vals[a]!) a = i; if (!part(i) && (b < 0 || v < vals[b]!)) b = i; });
  return a < 0 || b < 0 || vals[a] === vals[b] ? null : [a, b];
};

/**
 * 分钟、小时的时间轴：长时间没有数据的一段（午休、夜间）只留一个空点，线在这里断开，不占宽度。
 * 返回要保留的下标
 */
function squeeze(n: number, g: Grain, has: (i: number) => boolean): number[] {
  const min = g === 'minute' ? 30 : g === 'hour' ? 3 : 0, out: number[] = [];
  for (let i = 0; i < n;) {
    if (!min || has(i)) { out.push(i++); continue; }
    let j = i; while (j < n && !has(j)) j++;
    if (j - i >= min) out.push(i); else for (let x = i; x < j; x++) out.push(x);
    i = j;
  }
  return out;
}

interface Line { name: string; m: string; color: string; vals: Vals; /** 去年同期 */ prev?: boolean; /** 年累计、近 N 期等附加的线 */ extra?: boolean; /** 系列取值 */ v?: string; /** 同比 */ yoy?: Vals }

/**
 * 趋势图和面积图。一条线是一个指标，或系列维度的一个取值；没过完的最后一期画成虚线（堆积时盖一层浅色）。
 * 线图的数值波动很小（最大最小相差不到三成）时纵轴不从 0 开始，这时线下不铺颜色，免得面积被误读；面积图一定从 0 开始。
 */
function overTime({ e, w, d, sel, C, f }: ChartInput, area: boolean): ChartSpec {
  const ds = e.dsOf(w), g = d.grain!, s = w.series, ms = w.measures!, m = ms[0], pctMode = !!w.percent && !!s && area, stacked = area && !!s, labels = !!w.style?.labels && !stacked, smooth = !!w.style?.smooth;
  const full = d.axis ?? ([...new Set(d.rows.map(r => r[g]))].sort() as string[]);
  let all: Line[];
  if (s) {
    const got = new Set(d.rows.map(r => r[s])), vs = [...(e.knownValues(s, ds.id) ?? []).filter(v => got.has(v)), ...[...got].filter(v => !e.knownValues(s, ds.id)?.includes(v))], color = valueColors(e, C, w, s, vs, !area), at = new Map(d.rows.map(r => [k2(r[g], r[s]), r[m] as number | null]));
    // 堆积时，某个时间点有数据而缺某个系列，按 0 堆叠；整个时间点都没有数据时留空（断开），不当成 0
    const has = new Set(d.rows.filter(r => r[m] != null).map(r => r[g]));
    all = vs.map((v, j) => ({ name: v, m, v, color: color[j], vals: full.map(x => at.get(k2(x, v)) ?? (area && has.has(x) ? 0 : null)) }));
  } else {
    const at = new Map(d.rows.map(r => [r[g] as string, r])), get = (k: string): Vals => full.map(x => (at.get(x)?.[k] ?? null) as number | null), many = ms.length > 1, mc = measureColors(e, C, w, ms, !area || many);
    const extra = d.cols.filter(c => /:(ytd|mtd|roll)$/.test(c.ref ?? '')), spare = C.t.filter(c => !mc.includes(c));
    // 去年同期：一个指标时是灰线，多个指标时和本期同色、更淡
    const prev = d.cols.filter(c => c.prev && (!area || w.lastYear)).map(c => ({ name: c.label, m: c.m!, color: many ? fade(mc[ms.indexOf(c.m!)], 0.45) : C.mute, vals: get(c.key), prev: true })).filter(l => l.vals.some(finite));
    all = [...ms.map((k, j) => ({ name: nameOf(d, k, ds), m: k, color: mc[j], vals: get(k), ...(prev.length && { yoy: get(`${k}:yoy`) }) })), ...extra.map((c, j) => ({ name: c.label, m: c.m!, color: spare[j % spare.length], vals: get(c.key), extra: true })), ...prev];
  }
  if (!all.some(l => !l.extra && l.vals.some(finite))) return nothing();
  const keep = squeeze(full.length, g, i => all.some(l => finite(l.vals[i]))), xs = keep.map(i => full[i]), n = xs.length, partial = d.partial && xs.at(-1) === d.partial ? d.partial : undefined;
  for (const l of all) { l.vals = keep.map(i => l.vals[i]); if (l.yoy) l.yoy = keep.map(i => l.yoy![i]); }
  const now = all.filter(l => !l.prev), cur = now.filter(l => !l.extra), total = xs.map((_, i) => { const v = now.map(l => l.vals[i]).filter(finite); return v.length ? v.reduce((a, b) => a + b, 0) : null; });
  const base = xs.map((_, i) => now.reduce((a, l) => a + Math.abs(l.vals[i] ?? 0), 0));
  const shown = stacked ? total : all.flatMap(l => l.vals), near = !area && n > 1 ? nearAxis(extent(shown)) : null;
  const whole = (vals: Vals) => (partial && n > 1 ? vals.slice(0, -1) : vals), rv = pctMode ? null : refValue(w, whole(stacked ? total : cur[0].vals)), tick = pctMode ? pct0 : tickFmt(f, w, ds, m, shown);
  const lg = legendLayout(w, all.length > 1), marks = !!w.style?.marks && !stacked, grid = { ...lg.grid, top: lg.grid.top + (labels || marks ? 12 : 0), right: 20 }, valueW = axisWidth(tick, pctMode ? [1] : shown);
  // 点多时不做动画。用时长 0，不用 animation: false：上一次动画还没放完就更新时，后者会留下旧的线（ECharts 6.1 的问题）
  const dash = !stacked && !!partial, big = n * all.length > 1500;
  const tipAt = (i: number) => tip(periodTitle(xs[i], g), [
    ...(stacked ? now : all).map((l): TipRow => ({ c: l.color, line: !stacked, n: l.name, v: f(l.vals[i], l.m), muted: l.prev, ...(stacked ? { x: share(l.vals[i], base[i]) } : l.yoy && { x: l.yoy[i] == null ? '' : `同比 ${diffText(ds, l.yoy[i], l.m)}`, cls: trendCls(e, l.yoy[i]) }) })),
    ...(stacked && additive(ds.measures[m]) ? [{ n: '合计', v: f(total[i], m) }] : [])
  ], xs[i] === partial ? untilText(e, ds) : undefined);
  const wall = partial && stacked && finite(total[n - 2]) ? { silent: true, z: 4, itemStyle: { color: C.card, opacity: 0.5 }, data: [[{ xAxis: xs[n - 2] }, { xAxis: partial }]] } : undefined;
  const part = (i: number) => !!partial && i % n === n - 1, markOf = (l: Line) => {
    if (!marks || l.prev || l.extra) return undefined;
    // 两条线以内各标各的；再多只标全部里的最高和最低，免得满图文字
    const p = cur.length <= 2 ? peaks(l.vals, part) : peaks(cur.flatMap(x => x.vals), part)?.map(i => (cur[Math.floor(i / n)] === l ? i % n : -1));
    const data = p?.flatMap((i, j) => (i < 0 ? [] : [{ coord: [xs[i], l.vals[i]], label: { position: j ? 'bottom' : 'top', align: i > n * 0.92 ? 'right' : i < n * 0.08 ? 'left' : 'center', formatter: `${j ? '最低' : '最高'} ${f(l.vals[i], l.m)}` } }]));
    return data?.length ? { symbol: 'circle', symbolSize: 7, animation: false, itemStyle: { color: l.color, borderColor: C.card, borderWidth: 1.5 }, label: { color: C.ink, fontSize: 11, backgroundColor: fade(C.card, 0.7), padding: [1, 3], borderRadius: 3 }, data } : undefined;
  };
  // 最后一段虚线是单独的一条同名线：图例一起控制，提示框按时间点取数，不会重复
  const owner: Line[] = [], series = all.flatMap((l, j) => {
    const cut = dash && !l.prev, vals = cut && n > 1 ? [...l.vals.slice(0, -1), null] : l.vals, width = l.prev ? 1.5 : stacked ? 1.5 : 2, fill = area ? (stacked ? 0.85 : 0.18) : cur.length === 1 && !l.prev && !l.extra && !near ? 0.08 : 0;
    const common = { name: l.name, type: 'line', smooth, symbol: 'circle', symbolSize: 7, itemStyle: { color: l.color, borderColor: C.card, borderWidth: 1.5 }, ...(fill && { areaStyle: { color: l.color, opacity: stacked ? 0.75 : fill } }), ...(big && { animationDuration: 0, animationDurationUpdate: 0 }) };
    const main = {
      ...common, ...(stacked && { stack: 'a', emphasis: { focus: 'series' } }), z: l.prev ? 1 : 3, showSymbol: labels || needSymbols(vals, 1) || (n <= 12 && !l.prev && !stacked), lineStyle: { width, color: stacked ? C.card : l.color },
      data: lonely(pctMode ? vals.map((v, i) => (v == null ? null : base[i] ? v / base[i] : 0)) : vals, l.color), label: valueLabel(C, labels && !l.prev, 'top', p => f(p.value, l.m)), labelLayout: { hideOverlap: true },
      markPoint: markOf(l), ...(j === 0 && { markLine: lines(refLine(w, C, f, m, rv, shown.slice(0, n)), !!sel && xs.includes(sel) && { xAxis: sel, lineStyle: { type: 'solid', width: 1.5, color: C.pri } }) }), ...(j === all.length - 1 && wall && { markArea: wall })
    };
    owner.push(l);
    if (!cut || !finite(l.vals[n - 1])) return [main];
    owner.push(l);
    // 只有这一期，或前一期没有数据时，画一个空心圆点
    const alone = n === 1 || !finite(l.vals[n - 2]);
    return [n === 1 ? { ...main, data: [null] } : main, {
      ...common, z: 3, showSymbol: true, lineStyle: { width, color: l.color, type: [4, 4] }, label: valueLabel(C, labels, 'top', p => f(p.value, l.m)), labelLayout: { hideOverlap: true },
      data: l.vals.map((v, i) => (i === n - 1 ? { value: v, symbolSize: alone ? 9 : 7, itemStyle: hollow(C, l.color) } : i === n - 2 ? { value: v, symbol: 'none', label: { show: false } } : null))
    }];
  });
  // 线不多、宽度够时在线尾写名称，不用来回对图例
  const ends = !stacked && !labels && cur.length > 1 && cur.length <= 4 && !now.some(l => l.extra) && extent(shown).some(Boolean), endW = ends ? Math.min(110, widest(cur.map(l => l.name), 11)) : 0;
  return {
    pickOf: p => { const l = owner[p.seriesIndex]; return p.componentType === 'series' && l && p.dataIndex != null ? hit(g, xs[p.dataIndex], l.m, l.v ? [{ field: s!, value: l.v }] : []) : null; },
    pickAt: i => (xs[i] ? hit(g, xs[i], ms.length === 1 ? m : undefined) : null),
    nav: { n, text: i => plain(tipAt(i)) },
    fit: box => {
      const on = ends && box.width >= 560, right = on ? endW + 14 : grid.right, x = fitCategories({ w, C, cats: xs, time: g, partial, minBand: 0.01, grid: { ...grid, right }, valueW, edge: true })(box);
      // 名称写在有数据的最后一段上：有虚线尾巴时是尾巴，否则是主线
      const last = owner.map((l, i) => on && !l.prev && owner[i + 1] !== l);
      return !ends ? x : deepMerge(x, { grid: { right }, series: owner.map((_, i) => ({ endLabel: { show: last[i] }, labelLayout: { hideOverlap: !on, moveOverlap: on ? 'shiftY' : undefined } })) });
    },
    option: {
      ...lg, legend: { ...lg.legend, data: all.map(l => l.name) }, grid,
      tooltip: { formatter: (ps: any[]) => tipAt(ps[0].dataIndex) },
      xAxis: catAxis(C, xs, { boundaryGap: n === 1 }), yAxis: valAxis(C, tick, { ...near, ...(pctMode ? { max: 1, interval: 0.25 } : axisRange(w.style?.axis, shown, rv)) }),
      series: ends ? series.map(x => ({ ...x, endLabel: { show: false, formatter: (p: any) => clip(p.seriesName, 104, 11), color: C.ink2, fontSize: 11, distance: 8 } })) : series
    }
  };
}
export const trend = (x: ChartInput) => overTime(x, false);
export const area = (x: ChartInput) => overTime(x, true);

/** 没过完的一期的数据点：空心 */
const hollow = (C: Colors, color: string) => ({ color: C.card, borderColor: color, borderWidth: 2 });
/** 柱子的圆角：只有远离 0 的一头有 */
const radius = (v: number, hz: boolean) => (hz ? (v < 0 ? [2, 0, 0, 2] : [0, 2, 2, 0]) : v < 0 ? [0, 0, 2, 2] : [2, 2, 0, 0]);
/** 数据标签在柱子外侧 */
const outside = (v: number, hz: boolean) => (hz ? (v < 0 ? 'left' : 'right') : v < 0 ? 'bottom' : 'top');
/** 没过完的一期画得浅一些 */
const PART = 0.45;
const catsOf = (d: ChartInput['d'], k: string) => (isTime(k) && d.axis ? d.axis : [...new Set(d.rows.map(r => String(r[k] ?? '')))]);
const seriesOf = ({ e, w, d }: ChartInput, s: string) => { const got = new Set(d.rows.map(r => String(r[s] ?? ''))), known = e.knownValues(s, e.dsOf(w).id) ?? []; return [...known.filter(v => got.has(v)), ...[...got].filter(v => !known.includes(v))]; };

/** 柱图：多个指标并排，或按系列维度并排 */
export function bar(x: ChartInput): ChartSpec {
  const { e, w, d, sel, C, f } = x, ds = e.dsOf(w), k = d.level!, time = isTime(k) ? (k as Grain) : undefined, hz = !!w.horizontal, s = w.series, ms = w.measures!, m0 = ms[0];
  const cats = catsOf(d, k), rows = new Map(d.rows.map(r => [s ? k2(r[k], r[s]) : String(r[k] ?? ''), r])), vs = s ? seriesOf(x, s) : [], colors = s ? valueColors(e, C, w, s, vs) : measureColors(e, C, w, ms);
  const bars = (s ? vs : ms).map((v, j) => ({ name: s ? v : nameOf(d, v, ds), m: s ? m0 : v, v: s ? v : undefined, color: colors[j], rows: cats.map(c => rows.get(s ? k2(c, v) : c)) }));
  if (!bars.length) return nothing();
  const vals = bars.flatMap(b => b.rows.map(r => (r?.[b.m] ?? null) as number | null)), rest = cats.map(c => !!rows.get(c)?._other), multi = bars.length > 1, labels = !!w.style?.labels, marks = !!w.style?.marks;
  const part = (i: number) => cats[i % cats.length] === d.partial, real = vals.map((v, i) => (rest[i % cats.length] ? null : v)), rv = refValue(w, real.slice(0, cats.length).map((v, i) => (part(i) ? null : v))), top = marks ? peaks(real, part) : null;
  const tick = tickFmt(f, w, ds, m0, vals), lg = legendLayout(w, multi), out = labels || marks, grid = { ...lg.grid, top: lg.grid.top + (out && !hz ? 12 : 0), right: hz && out ? Math.min(96, widest(vals.filter(finite).slice(0, 200).map(v => f(v, m0)), 11) + (marks ? 26 : 0)) + 10 : 20 };
  const adds = !!s && additive(ds.measures[m0]), tipAt = (i: number) => {
    const r = s ? undefined : rows.get(cats[i]), sum = bars.reduce((a, b) => a + Math.abs(b.rows[i]?.[b.m] ?? 0), 0);
    return tip(catText(cats[i], time), [...bars.map((b): TipRow => ({ c: rest[i] ? C.mute : (!multi && pin(w, C, cats[i])) || b.color, n: b.name, v: f(b.rows[i]?.[b.m], b.m), ...(adds && { x: share(b.rows[i]?.[b.m], sum) }) })), ...calcTips(x, r), ...extraTips(x, r)], cats[i] === d.partial ? untilText(e, ds) : undefined);
  };
  const valueW = axisWidth(tick, vals), fit = fitCategories({ w, C, cats, hz, time, partial: d.partial, minBand: time && !hz ? 3 + 3 * bars.length : hz ? 12 + 10 * bars.length : 16 + 12 * bars.length, grid, valueW });
  return {
    pickOf: p => (p.componentType === 'series' && !rest[p.dataIndex] ? hit(k, cats[p.dataIndex], bars[p.seriesIndex].m, s ? [{ field: s, value: bars[p.seriesIndex].v! }] : []) : null),
    pickAt: i => (cats[i] != null && !rest[i] ? hit(k, cats[i], ms.length === 1 ? m0 : undefined) : null),
    nav: { n: cats.length, text: i => plain(tipAt(i)) },
    fit: box => { const x = fit(box), room = hz ? 1e3 : (box.width - valueW - 28) / cats.length / bars.length + 4; return labels ? deepMerge(x, { series: bars.map(b => ({ label: { formatter: fitLabel(f, b.m, vals, room) } })) }) : x; },
    option: {
      ...lg, grid, graphic: zeroNote(C, !vals.some(v => finite(v) && v !== 0), `${multi && !s ? bars.map(b => b.name).join('、') : nameOf(d, m0, ds)}${vals.some(v => v === 0) ? '都是 0' : '没有数值'}`),
      tooltip: { axisPointer: shadow(C), formatter: (ps: any[]) => tipAt(ps[0].dataIndex) },
      [hz ? 'yAxis' : 'xAxis']: catAxis(C, cats, { inverse: hz }), [hz ? 'xAxis' : 'yAxis']: valAxis(C, tick, { boundaryGap: [out && vals.some(v => (v ?? 0) < 0) ? '8%' : 0, 0], ...axisRange(w.style?.axis, vals, rv) }),
      series: bars.map((b, j) => ({
        name: b.name, type: 'bar', barMaxWidth: 48, barGap: '10%', barCategoryGap: cats.length > 40 ? '20%' : multi ? '30%' : '40%', itemStyle: { color: b.color },
        label: valueLabel(C, labels, hz ? 'right' : 'top', p => f(p.value, b.m)), labelLayout: { hideOverlap: true },
        markLine: j === 0 ? lines(refLine(w, C, f, m0, rv, vals.slice(0, cats.length), hz)) : undefined,
        data: b.rows.map((r, i) => {
          const v = (r?.[b.m] ?? null) as number | null, own = rest[i] ? C.mute : multi ? undefined : pin(w, C, cats[i]), at = j * cats.length + i, peak = top?.indexOf(at) ?? -1;
          return {
            value: v, itemStyle: { borderRadius: radius(v ?? 0, hz), opacity: op(sel, cats[i]) * (cats[i] === d.partial ? PART : 1), ...(own && { color: own }) },
            label: { position: outside(v ?? 0, hz), ...(peak >= 0 && { show: true, color: C.ink, formatter: `${peak ? '最低' : '最高'} ${f(v, b.m)}` }) }
          };
        })
      }))
    }
  };
}

/** 堆积柱图：每个类别的构成。percent 时按占比，分母用绝对值之和：有负数时也不会超过 ±100% */
export function stack(x: ChartInput): ChartSpec {
  const { e, w, d, sel, C, f } = x, ds = e.dsOf(w), k = d.level!, time = isTime(k) ? (k as Grain) : undefined, s = w.series!, m = w.measures![0], hz = !!w.horizontal, pctMode = !!w.percent, labels = !!w.style?.labels, name = nameOf(d, m, ds);
  const cats = catsOf(d, k), sers = seriesOf(x, s), raw = new Map(d.rows.map(r => [k2(r[k], r[s]), r[m] as number])), colors = valueColors(e, C, w, s, sers);
  if (!sers.length) return nothing();
  const at = cats.map(c => sers.map(v => raw.get(k2(c, v)) || 0)), tot = at.map(xs => xs.reduce((a, b) => a + b, 0)), abs = at.map(xs => xs.reduce((a, b) => a + Math.abs(b), 0)), pos = at.map(xs => xs.reduce((a, b) => a + Math.max(0, b), 0)), neg = at.map(xs => xs.reduce((a, b) => a + Math.min(0, b), 0));
  // 每根柱子最外面的一段有圆角
  const outer = at.map(xs => [xs.findLastIndex(v => v > 0), xs.findLastIndex(v => v < 0)]);
  // 提示信息按类别汇总（比率指标重新计算）
  const sums = new Map(d.cols.some(c => c.tip) ? cats.map(c => [c, e.sumRows(d.rows.filter(r => String(r[k]) === c), ds)] as const) : []);
  const tick = pctMode ? pct0 : tickFmt(f, w, ds, m, [...pos, ...neg]), valueW = pctMode ? 40 : axisWidth(tick, [...pos, ...neg]), lg = legendLayout(w, true), grid = { ...lg.grid, top: lg.grid.top + (labels && !hz && !pctMode ? 12 : 0), right: labels && hz && !pctMode ? 64 : 20 };
  const tipAt = (i: number) => tip(catText(cats[i], time), [...sers.map((v, j): TipRow => ({ c: colors[j], n: v, v: f(at[i][j], m), x: share(at[i][j], abs[i]) })), { n: '合计', v: f(tot[i], m) }, ...extraTips(x, sums.get(cats[i]))], cats[i] === d.partial ? untilText(e, ds) : undefined);
  const minBand = time && !hz ? 6 : hz ? 20 : 28, fit = fitCategories({ w, C, cats, hz, time, partial: d.partial, minBand, grid, valueW });
  return {
    pickOf: p => (p.componentType === 'series' && sers[p.seriesIndex] ? hit(k, cats[p.dataIndex], m, [{ field: s, value: sers[p.seriesIndex] }]) : null),
    pickAt: i => (cats[i] != null ? hit(k, cats[i], m) : null),
    nav: { n: cats.length, text: i => plain(tipAt(i)) },
    // 柱子很窄时去掉色块之间的白边，否则只剩白边
    fit: box => { const band = Math.max(minBand, (box.width - valueW - 28) / cats.length), thin = (hz ? box.height - grid.top : box.width - valueW) / Math.max(1, cats.length) < 14 && w.style?.scroll === false; const room = (box.width - valueW - 28) / cats.length + 4, total = fitLabel(f, m, tot, room); return deepMerge(fit(box), { series: [...sers.map(() => ({ itemStyle: { borderWidth: thin || (time && !hz && (box.width - valueW) / cats.length < 14) ? 0 : 1 }, label: { show: labels && pctMode && (hz || band * 0.6 >= 26) } })), ...(labels && !pctMode && !hz ? [{ label: { formatter: (p: any) => total({ value: tot[p.dataIndex] }) } }] : [])] }); },
    option: {
      ...lg, grid, graphic: zeroNote(C, abs.every(t => !t), `${name}${d.rows.some(r => r[m] === 0) ? '都是 0' : '没有数值'}`),
      tooltip: { axisPointer: shadow(C), formatter: (ps: any[]) => tipAt(ps[0].dataIndex) },
      [hz ? 'yAxis' : 'xAxis']: catAxis(C, cats, { inverse: hz }), [hz ? 'xAxis' : 'yAxis']: valAxis(C, tick, pctMode ? { max: 1, interval: 0.25, ...(neg.some(v => v < 0) && { min: -1, interval: 0.5 }) } : axisRange(w.style?.axis, [...pos, ...neg])),
      series: [
        ...sers.map((v, j) => ({
          name: v, type: 'bar', stack: 'a', barMaxWidth: 48, barCategoryGap: cats.length > 40 ? '20%' : '40%', itemStyle: { color: colors[j], borderColor: C.card, borderWidth: 1 },
          // 占比写在色块里，太小的不写
          label: { show: labels && pctMode, position: 'inside', fontSize: 11, color: readable(colors[j], C.ink, C.card), formatter: (p: any) => (Math.abs(p.value) >= 0.08 ? pct0(p.value) : '') }, labelLayout: { hideOverlap: true },
          data: cats.map((c, i) => ({ value: pctMode ? (abs[i] ? at[i][j] / abs[i] : 0) : at[i][j], itemStyle: { opacity: op(sel, c) * (c === d.partial ? PART : 1), borderRadius: outer[i].includes(j) ? radius(at[i][j], hz) : 0 } }))
        })),
        // 柱顶的合计：挂在一条看不见的线上，正负混合时也在最上面
        ...(labels && !pctMode ? [{ name: '合计', type: 'line', silent: true, showSymbol: true, symbolSize: 1, lineStyle: { opacity: 0 }, itemStyle: { color: 'transparent' }, tooltip: { show: false }, label: valueLabel(C, true, hz ? 'right' : 'top', p => f(tot[p.dataIndex], m)), labelLayout: { hideOverlap: true }, data: hz ? pos.map((v, i) => [v, cats[i]]) : pos }] : [])
      ],
      legend: { ...lg.legend, data: sers }
    }
  };
}

/** 左右两根轴的刻度：有负数时让两边的 0 在同一条线上，格数也一样，免得柱和线对错位 */
export function dualTicks(a: [number, number], b: [number, number]): [object, object] {
  const box = [a, b].map(([lo, hi]) => [Math.min(0, lo), Math.max(0, hi)]);
  let best: { up: number; down: number; steps: number[]; waste: number } | null = null;
  for (let down = 1; down <= 4; down++) for (let up = 0; up <= 5 - down; up++) {
    if (!up && box.some(x => x[1] > 0)) continue;
    const steps = box.map(([lo, hi]) => niceUp(Math.max(up ? hi / up : 0, -lo / down) || 1)), waste = box.reduce((t, [lo, hi], i) => t + 1 - (hi - lo) / (steps[i] * (up + down)), 0) + (up + down < 4 ? 0.3 : 0);
    if (!best || waste < best.waste) best = { up, down, steps, waste };
  }
  const [x, y] = best!.steps.map(s => ({ min: -best!.down * s, max: best!.up * s, interval: s }));
  return [x, y];
}

/** 组合图：柱和线，左右两根轴。单位和第一个指标不同的画成线、放右轴；单位都一样时，第一个画柱、其余画线 */
export function combo(x: ChartInput): ChartSpec {
  const { e, w, d, sel, C, f } = x, ds = e.dsOf(w), k = d.level!, time = isTime(k) ? (k as Grain) : undefined, ms = w.measures!, unit = (m: string) => (isPct(ds, m) ? '%' : ds.measures[m]?.unit ?? '');
  const other = ms.filter(m => unit(m) !== unit(ms[0])), right = (w.right ?? other).filter(m => ms.includes(m)), isLine = new Set(w.lines ?? (other.length ? other : ms.slice(1)));
  const cats = d.rows.map(r => String(r[k] ?? '')), rest = d.rows.map(r => !!r._other), n = cats.length, get = (m: string): Vals => d.rows.map(r => (r[m] ?? null) as number | null);
  const cB = measureColors(e, C, w, ms), cL = measureColors(e, C, w, ms, true), color = (m: string) => (isLine.has(m) ? cL : cB)[ms.indexOf(m)], sides = [ms.filter(m => !right.includes(m)), right].map(xs => xs.flatMap(get));
  if (!n) return nothing();
  // 只有线、波动又很小的轴（如各月的利润率 48%–52%）不从 0 开始
  const near = [ms.filter(m => !right.includes(m)), right].map((xs, i) => (xs.length > 0 && xs.every(m => isLine.has(m)) ? nearAxis(extent(sides[i])) : null));
  const st = w.style?.axis, fixed = st && (st.min != null || st.max != null || st.right), minus = sides.some(v => extent(v)[0] < 0) && right.length > 0 && !fixed && !near.some(Boolean), [ta, tb] = minus ? dualTicks(extent(sides[0]), extent(sides[1])) : [axisRange(st, sides[0]), { alignTicks: !near[1] || 'scale' in near[1], ...axisRange(st?.right, sides[1]) }];
  const left = ms.find(m => !right.includes(m)) ?? ms[0], tl = tickFmt(f, w, ds, left, sides[0]), tr = right.length ? tickFmt(f, w, ds, right[0], sides[1]) : tl, labels = !!w.style?.labels, partial = n > 1 && d.partial === cats[n - 1] ? d.partial : undefined;
  const lg = legendLayout(w, true), grid = { ...lg.grid, top: lg.grid.top + (labels ? 12 : 0), right: right.length ? 4 : 20 }, nm = (m: string) => `${nameOf(d, m, ds)}${right.includes(m) && right.length < ms.length ? '（右轴）' : ''}`, order = [...ms.filter(m => !isLine.has(m)), ...ms.filter(m => isLine.has(m))];
  const tipAt = (i: number) => tip(catText(cats[i], time), [...order.map((m): TipRow => ({ c: rest[i] && !isLine.has(m) ? C.mute : color(m), line: isLine.has(m), n: nameOf(d, m, ds), v: f(d.rows[i][m], m) })), ...extraTips(x, d.rows[i])], cats[i] === d.partial ? untilText(e, ds) : undefined);
  const bars = order.filter(m => !isLine.has(m)).length, owner: string[] = [];
  const series = order.flatMap((m): object[] => {
    const yAxisIndex = right.includes(m) ? 1 : 0, vals = get(m), label = valueLabel(C, labels, 'top', p => f(p.value, m));
    owner.push(m);
    if (!isLine.has(m)) return [{
      name: nm(m), type: 'bar', yAxisIndex, barMaxWidth: 48, barGap: '10%', barCategoryGap: n > 40 ? '20%' : bars > 1 ? '30%' : '40%', itemStyle: { color: color(m) }, label, labelLayout: { hideOverlap: true },
      data: vals.map((v, i) => ({ value: v, label: { position: outside(v ?? 0, false) }, itemStyle: { borderRadius: radius(v ?? 0, false), opacity: op(sel, cats[i]) * (cats[i] === d.partial ? PART : 1), ...(rest[i] && { color: C.mute }) } }))
    }];
    const line = { name: nm(m), type: 'line', yAxisIndex, z: 4, symbol: 'circle', symbolSize: 7, itemStyle: { color: color(m), borderColor: C.card, borderWidth: 1.5 }, label, labelLayout: { hideOverlap: true } }, main = { ...line, showSymbol: n <= 31 || needSymbols(vals), lineStyle: { width: 2, color: color(m) } };
    if (!partial || !finite(vals[n - 1])) return [{ ...main, data: vals }];
    owner.push(m);
    return [{ ...main, data: [...vals.slice(0, -1), null] }, { ...line, showSymbol: true, lineStyle: { width: 2, color: color(m), type: [4, 4] }, data: vals.map((v, i) => (i === n - 1 ? { value: v, itemStyle: hollow(C, color(m)) } : i === n - 2 ? { value: v, symbol: 'none', label: { show: false } } : null)) }];
  });
  const valueW = axisWidth(tl, sides[0]), fit = fitCategories({ w, C, cats, time, partial: d.partial, minBand: time ? 3 + 3 * bars : 24 + 12 * bars, grid: { ...grid, right: right.length ? axisWidth(tr, sides[1]) + 8 : grid.right }, valueW });
  return {
    pickOf: p => (p.componentType === 'series' && owner[p.seriesIndex] && !rest[p.dataIndex] ? hit(k, cats[p.dataIndex], owner[p.seriesIndex]) : null),
    pickAt: i => (cats[i] != null && !rest[i] ? hit(k, cats[i]) : null),
    nav: { n, text: i => plain(tipAt(i)) },
    fit: box => { const x = fit(box); return labels ? deepMerge(x, { series: owner.map(m => ({ label: { formatter: fitLabel(f, m, get(m), (box.width - valueW * 2) / n + 4) } })) }) : x; },
    option: {
      ...lg, legend: { ...lg.legend, data: order.map(nm) }, grid,
      tooltip: { axisPointer: shadow(C), formatter: (ps: any[]) => tipAt(ps[0].dataIndex) },
      xAxis: catAxis(C, cats), yAxis: [valAxis(C, tl, { ...near[0], ...ta }), ...(right.length ? [valAxis(C, tr, { splitLine: { show: false }, ...near[1], ...tb })] : [])],
      series
    }
  };
}

/** 瀑布图：每一步从上一步的终点接着画。全是增加时只用一种蓝色；有增有减时用涨跌色，文字带正负号，不只靠颜色 */
export function waterfall({ e, w, d, sel, C, f }: ChartInput): ChartSpec {
  const ds = e.dsOf(w), rows = d.rows, k = d.level, m = w.measures![0], cats = rows.map((r, i) => (r._total ? '合计' : String(r.step ?? i))), minus = rows.some(r => !r._total && r.value < 0), up = e.settings.trendColor !== 'intl';
  if (!rows.length) return nothing();
  const labels = w.style?.labels !== false, text = (r: Row) => (r._total ? f(r.value, m) : `${r.value > 0 ? '+' : ''}${f(r.value, r.m)}`), color = (r: Row) => (r._total ? C.s[0] : !minus ? fade(C.s[0], 0.5) : (r.value < 0) === up ? C.down : C.up);
  const vals = rows.flatMap(r => [r.from, r.to]), total = rows.at(-1)!.value, tick = tickFmt(f, w, ds, m, vals), grid = { top: labels ? 24 : 12, bottom: 4, left: 4, right: 16 };
  const tipAt = (i: number) => { const r = rows[i]; return tip(cats[i], r._total ? [{ c: color(r), n: nameOf(d, m, ds), v: f(r.value, m) }] : [{ c: color(r), n: '增减', v: text(r), ...(!minus && total && { x: share(r.value, total) }) }, { n: '累计到这一步', v: f(r.to, m), muted: true }]); };
  return {
    pickOf: p => (k && p.componentType === 'series' && !rows[p.dataIndex]?._total && !rows[p.dataIndex]?._other ? hit(k, cats[p.dataIndex], m) : null),
    pickAt: i => (k && rows[i] && !rows[i]._total ? hit(k, cats[i], m) : null),
    nav: { n: rows.length, text: i => plain(tipAt(i)) },
    fit: fitCategories({ w, C, cats, minBand: 34, grid, valueW: axisWidth(tick, vals) }),
    option: {
      legend: { show: false }, grid, graphic: zeroNote(C, vals.every(v => !v), '数值都是 0'),
      tooltip: { axisPointer: shadow(C), formatter: (ps: any[]) => tipAt(ps[0].dataIndex) },
      xAxis: catAxis(C, cats), yAxis: valAxis(C, tick, { boundaryGap: [vals.some(v => v < 0) && labels ? '10%' : 0, labels ? '8%' : 0], ...axisRange(w.style?.axis, vals) }),
      series: [{
        type: 'custom', clip: true, encode: { x: 0, y: [1, 2] }, data: rows.map((r, i) => [i, r.from, r.to]),
        renderItem: (p: any, api: any) => {
          const i = p.dataIndex, r = rows[i];
          if (!finite(api.value(1))) return undefined;
          const band = api.size([1, 0])[0], bw = Math.min(48, band * 0.62), [cx, y0] = api.coord([i, r.from]), y1 = api.coord([i, r.to])[1], y = Math.min(y0, y1), h = Math.max(1.5, Math.abs(y1 - y0)), down = r.value < 0, t = text(r);
          return {
            type: 'group', children: [
              { type: 'rect', shape: { x: cx - bw / 2, y, width: bw, height: h, r: 2 }, style: { fill: color(r), opacity: op(sel, cats[i]) } },
              // 连到下一根柱子的细线
              ...(i < rows.length - 1 ? [{ type: 'line', silent: true, shape: { x1: cx + bw / 2, y1, x2: cx + band - bw / 2, y2: y1 }, style: { stroke: C.mute, lineWidth: 1, lineDash: [3, 3] } }] : []),
              ...(labels && textWidth(t, 11) <= band + 6 ? [{ type: 'text', silent: true, style: { text: t, x: cx, y: down ? y + h + 4 : y - 4, textAlign: 'center', textVerticalAlign: down ? 'top' : 'bottom', fill: C.ink2, font: `11px ${C.font}` } }] : [])
            ]
          };
        }
      }]
    }
  };
}
