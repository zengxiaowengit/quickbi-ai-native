// ECharts 配置生成：每种图表一个函数，输入组件数据和主题色，输出配置和“点击取值”函数。
// 样式（style）在这里生效：数据标签、图例位置、平滑曲线、辅助线、固定颜色、数值格式、滚动条。
// 和尺寸有关的部分（类别放不下时滚动、标签倾斜或截断、热力图格子大小）放在 fit 里，按图表实际宽高计算，改变大小时重新计算。
import type { Engine, Fmt, Row, WidgetData, WidgetDef } from '@anbi/core';
import type { Colors } from '../theme';
import { measureColors, valueColors } from './palette';

export interface ChartInput { e: Engine; w: WidgetDef; d: WidgetData; sel: string | null; C: Colors; f: Fmt }
/** 图形点击后得到的维度取值；null 表示这个位置不可点 */
export type Pick = { field: string; value: string } | null;
export interface Box { width: number; height: number }
export interface ChartSpec {
  option: Record<string, any>;
  pickOf(p: any): Pick;
  /** 按图表实际尺寸补充的配置，和 option 深合并。数组按下标合并，空数组表示清空（如不需要滚动条） */
  fit?(box: Box): Record<string, any>;
  /** 有数据但画不出来（如环图全是负数）时的说明，代替图表显示 */
  empty?: string;
}

const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const k2 = (a: unknown, b: unknown) => `${a}\u0001${b}`;
const op = (sel: string | null, v: unknown) => (sel && v !== sel ? 0.3 : 1);
const tl = (g: string, v: string) => (g === 'month' ? v : v.slice(5));
const isPct = (e: Engine, m: string) => e.dataset().measures[m]?.format === 'percent';
const finite = (v: unknown): v is number => typeof v === 'number' && isFinite(v);

/** 颜色：#rgb、#rrggbb、rgb()/rgba() → [r, g, b]；认不出时返回 null */
function rgb(c: string): [number, number, number] | null {
  const h = c.trim().match(/^#([\da-f]{3}|[\da-f]{6})$/i);
  if (h) { const x = h[1].length === 3 ? [...h[1]].map(d => d + d).join('') : h[1]; return [0, 2, 4].map(i => parseInt(x.slice(i, i + 2), 16)) as [number, number, number]; }
  const m = c.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  return m ? [+m[1], +m[2], +m[3]] : null;
}
/** 色阶上 t（0–1）处的颜色：各档等距、按 RGB 线性插值，和 ECharts visualMap 一致 */
function mix(ramp: string[], t: number): string {
  const x = Math.min(1, Math.max(0, t)) * (ramp.length - 1), i = Math.min(ramp.length - 2, Math.floor(x)), a = rgb(ramp[i]), b = rgb(ramp[i + 1]);
  if (!a || !b) return ramp[Math.round(x)];
  return `rgb(${a.map((v, j) => Math.round(v + (b[j] - v) * (x - i))).join(',')})`;
}
const luminance = ([r, g, b]: number[]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: number[], b: number[]) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** 两种颜色的对比度（WCAG，1–21）；认不出的颜色返回 0 */
export function contrastOf(a: string, b: string): number { const x = rgb(a), y = rgb(b); return x && y ? contrast(x, y) : 0; }
/**
 * 背景 bg 上的文字颜色：主题的两种文字颜色 a、b 里对比度更高的；两种都不到 4.5:1（色阶中段常见）时用纯白或纯黑，
 * 任何背景下都不低于 4.5:1
 */
export function readable(bg: string, a: string, b: string): string {
  const c = rgb(bg), x = rgb(a), y = rgb(b);
  if (!c || !x || !y) return a;
  const best = contrast(c, x) >= contrast(c, y) ? a : b;
  if (Math.max(contrast(c, x), contrast(c, y)) >= 4.5) return best;
  return contrast(c, [255, 255, 255]) >= contrast(c, [0, 0, 0]) ? '#fff' : '#000';
}
const axis = (f: Fmt, m: string) => (v: number) => f(v, m, 'axis');
const tipRow = (c: string, n: unknown, v: unknown) => `<div style="display:flex;align-items:center;gap:8px;line-height:22px"><i style="width:8px;height:8px;border-radius:2px;background:${esc(c)}"></i><span style="flex:1">${esc(n)}</span><b style="font-weight:600;margin-left:16px">${esc(v)}</b></div>`;
const tip = (t: unknown, rows: string[]) => `<div style="min-width:140px"><div style="margin-bottom:4px;font-weight:600">${esc(t)}</div>${rows.join('')}</div>`;
export const diffText = (e: Engine, v: number | null | undefined, m: string) =>
  v == null || !isFinite(v) ? '--' : `${v > 0 ? '▲' : v < 0 ? '▼' : ''}${Math.abs(v * 100).toFixed(1)}${isPct(e, m) ? 'pp' : '%'}`;

/** 数据标签默认显示的图表类型（散点图点多时默认不显示名称，热力图格子放不下时自动隐藏） */
export const DEFAULT_LABELS = new Set(['pie', 'scatter', 'heat']);

/** 估算文字宽度（px）：中文按字号，其他字符按 0.6 倍字号 */
export const textWidth = (s: unknown, size = 12) => { let w = 0; for (const ch of String(s ?? '')) w += ch.charCodeAt(0) > 0x2e80 ? size : size * 0.6; return w; };
/** 一组文字里最宽的那个，留出估算误差（实际字体略宽于估算） */
const widest = (xs: unknown[], size = 12) => Math.ceil(xs.reduce<number>((a, s) => Math.max(a, textWidth(s, size)), 0) * 1.06) + 4;

export interface Rect { x: number; y: number; width: number; height: number }
const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
/**
 * 散点的名称：默认在点的上方；超出绘图区或压住固定的文字（四角的象限名称）时，依次换到下方、右侧、左侧。
 * 都会压住时选绘图区里压得最少的位置，都超出绘图区才留在上方。名称之间的重叠仍由 hideOverlap 处理。
 * 位置从点的位置算，不用名称当前的位置：重新布局时名称可能还带着上一次的偏移。
 */
export function placeLabel(plot: Rect, blocked: Rect[]) {
  return (p: { rect: Rect; labelRect: Rect }) => {
    const r = p.rect, { width: w, height: h } = p.labelRect, cy = r.y + r.height / 2;
    const top = { x: r.x + r.width / 2 - w / 2, y: r.y - 5 - h };
    const inside = [top, { x: top.x, y: r.y + r.height + 5 }, { x: r.x + r.width + 5, y: cy - h / 2 }, { x: r.x - 5 - w, y: cy - h / 2 }]
      .filter(s => s.x >= plot.x && s.y >= plot.y && s.x + w <= plot.x + plot.width && s.y + h <= plot.y + plot.height)
      .map(s => ({ ...s, cost: blocked.reduce((a, b) => a + overlap({ ...s, width: w, height: h }, b), 0) }));
    const s = inside.find(s => !s.cost) ?? inside.sort((a, b) => a.cost - b.cost)[0] ?? top;
    return { hideOverlap: true, dx: s.x - top.x, dy: s.y - top.y };
  };
}
/**
 * 名称放不下时从中间省略：保留开头一小段和结尾，结尾往往是区分各项的部分（如“华东…第12营业部”）。
 * 悬停提示里仍是完整名称
 */
export function clip(s: unknown, max: number, size = 12) {
  const t = String(s ?? ''), cs = [...t], w = (c: string) => textWidth(c, size) * 1.06;
  if (cs.reduce((a, c) => a + w(c), 0) <= max) return t;
  const room = max - size;
  let i = 0, h = 0, j = cs.length, k = 0;
  while (i < cs.length && h + w(cs[i]) <= room / 4) h += w(cs[i++]);
  while (j > i && k + w(cs[j - 1]) <= room - h) k += w(cs[--j]);
  return `${cs.slice(0, i).join('')}…${cs.slice(j).join('')}`;
}

/** 深合并配置：对象逐层合并；数组按下标合并，空数组表示清空。和 ECharts 的 setOption 合并方式一致 */
export function deepMerge(a: any, b: any): any {
  if (Array.isArray(b)) return Array.isArray(a) && b.length ? Array.from({ length: Math.max(a.length, b.length) }, (_, i) => (i < b.length ? deepMerge(a[i], b[i]) : a[i])) : b;
  if (b && typeof b === 'object' && a && typeof a === 'object' && !Array.isArray(a)) { const o = { ...a }; for (const k in b) o[k] = deepMerge(a[k], b[k]); return o; }
  return b === undefined ? a : b;
}

/** style.colors 里固定的颜色（主题分类色序号 1–8） */
const pin = (w: WidgetDef | undefined, C: Colors, key: unknown) => { const i = w?.style?.colors?.[String(key)]; return i ? C.s[i - 1] : undefined; };


/** 快速计算列：显示在提示框和列表里 */
export const calcCols = (d: WidgetData) => d.cols.filter(c => c.ref?.includes(':'));
const calcTips = (e: Engine, d: WidgetData, r: Row | undefined, f: Fmt) => (r ? calcCols(d).map(c => tipRow('transparent', c.name ?? c.label, c.diff ? diffText(e, r[c.key], c.m!) : e.cell(c, r[c.key], r, f))) : []);
/** 提示信息（tips）：悬停时额外显示的指标，和图形一起查出来 */
const extraTips = (e: Engine, d: WidgetData, r: Row | undefined, f: Fmt) => (r ? d.cols.filter(c => c.tip).map(c => tipRow('transparent', c.label, e.cell(c, r[c.key], r, f))) : []);

export function baseOption(C: Colors) {
  return {
    color: C.s, backgroundColor: 'transparent', textStyle: { fontFamily: C.font, color: C.ink2, fontSize: 12 },
    animationDuration: reduced ? 0 : 300, animationDurationUpdate: reduced ? 0 : 300,
    grid: { left: 8, right: 20, top: 34, bottom: 4, containLabel: true },
    // 系列多时图例分页，不会挤出画布
    legend: { type: 'scroll', top: 0, left: 'center', icon: 'rect', itemWidth: 10, itemHeight: 10, itemGap: 16, textStyle: { color: C.ink2, fontSize: 12 }, pageIconColor: C.ink2, pageIconInactiveColor: C.line, pageIconSize: 10, pageTextStyle: { color: C.ink2 } },
    tooltip: { trigger: 'axis', confine: true, backgroundColor: C.card, borderColor: C.line, padding: [8, 10], textStyle: { color: C.ink, fontSize: 13 }, axisPointer: { type: 'line', lineStyle: { color: C.line } } }
  };
}
/** 窄的图表（手机、窄组件）字小一号、图例更紧凑；变宽后恢复。和 fit 一起在首次绘制和改变大小时合并 */
export const sizedText = ({ width }: Box) => {
  const s = width < 420, fs = s ? 11 : 12;
  return { textStyle: { fontSize: fs }, legend: { itemGap: s ? 10 : 16, itemWidth: s ? 8 : 10, itemHeight: s ? 8 : 10, textStyle: { fontSize: fs } }, tooltip: { textStyle: { fontSize: s ? 12 : 13 } } };
};
const catAxis = (C: Colors, data: unknown[], x: object = {}) => ({ type: 'category', data, axisLine: { lineStyle: { color: C.line } }, axisTick: { show: false }, axisLabel: { color: C.ink2, hideOverlap: true }, ...x });
const valAxis = (C: Colors, f: (v: number) => string, x: object = {}) => ({ type: 'value', splitLine: { lineStyle: { color: C.line2 } }, axisLabel: { color: C.ink2, formatter: f }, ...x });
const shadow = (C: Colors) => ({ type: 'shadow', shadowStyle: { color: C.line2, opacity: 0.6 } });
const label = (e: Engine, m: string) => e.dataset().measures[m]?.label ?? m;
const nothing = (empty = '当前条件下没有数据'): ChartSpec => ({ option: {}, pickOf: () => null, empty });

/** 图例位置：top（默认）、bottom、none；同时调整绘图区留白 */
function legendLayout(w: WidgetDef, show: boolean, top = 34) {
  const pos = w.style?.legend ?? 'top', on = show && pos !== 'none';
  return {
    legend: on ? (pos === 'bottom' ? { show: true, top: 'auto', bottom: 0 } : { show: true }) : { show: false },
    grid: { top: on && pos === 'top' ? top : 12, bottom: on && pos === 'bottom' ? 30 : 4 }
  };
}
/** 数据标签的公共样式 */
const valueLabel = (C: Colors, show: boolean, position: string, fmt: (p: any) => string) => ({ show, position, color: C.ink2, fontSize: 11, formatter: fmt });
/** 辅助线：固定值或平均值（平均值不含“其他”） */
function refLine(w: WidgetDef, C: Colors, f: Fmt, m: string, vals: (number | null | undefined)[], hz = false) {
  const r = w.style?.ref;
  if (!r) return undefined;
  const xs = vals.filter(finite), avg = r.value === 'avg';
  const v = avg ? (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null) : (r.value as number);
  if (v == null) return undefined;
  return {
    silent: true, symbol: 'none', lineStyle: { type: [6, 4], width: 1.5, color: C.ink2 },
    label: { color: C.ink2, fontSize: 11, position: hz ? 'end' : 'insideEndTop', formatter: `${r.label ?? (avg ? '平均' : '参考线')} ${f(v, m)}` },
    data: [hz ? { xAxis: v } : { yAxis: v }]
  };
}

/** 类别轴放不下时的滚动条：只能拖动，不能缩放，样式接近普通滚动条 */
function scrollbar(C: Colors, axisIndex: 'xAxisIndex' | 'yAxisIndex', shown: number, at: object) {
  const v = axisIndex === 'yAxisIndex';
  return {
    // filterMode empty：滚动时数值轴保持全部数据的刻度，不同位置的柱子高度可以直接比较
    type: 'slider', [axisIndex]: 0, orient: v ? 'vertical' : 'horizontal', startValue: 0, endValue: shown - 1, zoomLock: true, filterMode: 'empty',
    showDetail: false, brushSelect: false, showDataShadow: false, handleSize: 0, moveHandleSize: 0,
    borderColor: 'transparent', backgroundColor: C.line2, fillerColor: C.line, borderRadius: 4, ...(v ? { width: 8 } : { height: 8 }), ...at
  };
}
/**
 * 柱图、堆积柱图的类别轴按尺寸调整：
 * 每个类别至少 minBand 像素，放不下时出现滚动条（style.scroll=false 时全部挤在一屏，重叠的标签自动隐藏）；
 * 竖向柱的类别名比柱宽长时倾斜 40°，过长截断；横向柱的类别名最多占宽度的 30%，过长截断。悬停提示里有完整名称。
 */
function fitCategories(w: WidgetDef, C: Colors, cats: unknown[], hz: boolean, minBand: number, grid: { top: number; bottom: number; right: number }, valueW: number) {
  const lw = widest(cats), n = cats.length;
  return ({ width, height }: Box) => {
    const len = hz ? height - grid.top - grid.bottom - 24 : width - valueW - grid.right - 16;
    const cap = Math.max(1, Math.floor(len / minBand)), zoom = w.style?.scroll !== false && n > cap;
    const band = len / (zoom ? cap : n), tilt = !hz && lw > band - 6;
    const lim = hz ? Math.min(lw, Math.max(56, Math.floor(width * 0.3))) : tilt ? 84 : Math.max(lw, Math.floor(band));
    const axisLabel = { formatter: (v: string) => clip(v, lim), width: lim + 8, overflow: 'truncate', rotate: tilt ? 40 : 0, interval: tilt && band >= 16 ? 0 : 'auto' };
    return {
      dataZoom: zoom ? [scrollbar(C, hz ? 'yAxisIndex' : 'xAxisIndex', cap, hz ? { right: 4, top: grid.top, bottom: grid.bottom + 4 } : { left: 8 + valueW, right: grid.right, bottom: grid.bottom })] : [],
      grid: hz ? { right: grid.right + (zoom ? 16 : 0) } : { bottom: grid.bottom + (zoom ? 18 : 0) },
      [hz ? 'yAxis' : 'xAxis']: { axisLabel }
    };
  };
}
/** 数值都是 0 时柱子看不见，在绘图区中间注明，免得以为没画出来 */
const zeroNote = (C: Colors, show: boolean, text: string) => (show ? [{ type: 'text', left: 'center', top: 'middle', silent: true, style: { text, fill: C.ink2, font: `13px ${C.font}` } }] : []);
/** 数值轴标签的大致宽度 */
const valueAxisW = (f: Fmt, m: string, vals: unknown[]) => widest(vals.filter(finite).slice(0, 400).flatMap(v => [f(v, m, 'axis'), f(-Math.abs(v), m, 'axis')])) + 8;

/** 折线上孤立的点（前后都没有数据）不画圆点就看不见；有数据的点不超过 few 个时也画圆点 */
const needSymbols = (vals: (number | null | undefined)[], few = 12) => {
  const ok = vals.map(finite), n = ok.filter(Boolean).length;
  return (n > 0 && n <= few) || ok.some((x, i) => x && !ok[i - 1] && !ok[i + 1]);
};
/** 孤立的点没有线连着，画成实心、大一些的圆点 */
const lonely = (vals: (number | null)[], color: string) => vals.map((v, i) => (finite(v) && !finite(vals[i - 1]) && !finite(vals[i + 1]) ? { value: v, symbol: 'circle', symbolSize: 8, itemStyle: { color } } : v));

export const charts: Record<string, (x: ChartInput) => ChartSpec> = {
  bar({ e, w, d, sel, C, f }) {
    const k = d.level!, hz = !!w.horizontal, ms = w.measures!, multi = ms.length > 1, labels = !!w.style?.labels, lg = legendLayout(w, multi), mc = measureColors(e, C, w, ms);
    const cats = d.rows.map(r => r[k]), cat = catAxis(C, cats, { inverse: hz }), val = valAxis(C, axis(f, ms[0]));
    const grid = { ...lg.grid, top: lg.grid.top + (labels && !hz ? 10 : 0), right: labels && hz ? 64 : 20 };
    // 负值的柱子圆角朝下（横向朝左），数据标签放在柱子外侧
    const radius = (v: number) => (hz ? (v < 0 ? [4, 0, 0, 4] : [0, 4, 4, 0]) : v < 0 ? [0, 0, 4, 4] : [4, 4, 0, 0]);
    const outside = (v: number) => (hz ? (v < 0 ? 'left' : 'right') : v < 0 ? 'bottom' : 'top');
    return {
      pickOf: p => (p.componentType === 'series' && !p.data?.other ? { field: k, value: String(p.name) } : null),
      fit: fitCategories(w, C, cats, hz, hz ? 10 + 10 * ms.length : 12 + 12 * ms.length, grid, valueAxisW(f, ms[0], d.rows.flatMap(r => ms.map(m => r[m])))),
      option: {
        ...lg, grid, graphic: zeroNote(C, !d.rows.some(r => ms.some(m => finite(r[m]) && r[m] !== 0)), `${ms.map(m => label(e, m)).join('、')}${d.rows.some(r => ms.some(m => r[m] === 0)) ? '都是 0' : '没有数值'}`),
        tooltip: { axisPointer: shadow(C), formatter: (ps: any[]) => tip(ps[0].name, [...ps.map(p => tipRow(p.color, p.seriesName, f(p.value, ms[p.seriesIndex]))), ...calcTips(e, d, d.rows[ps[0].dataIndex], f), ...extraTips(e, d, d.rows[ps[0].dataIndex], f)]) },
        xAxis: hz ? val : cat, yAxis: hz ? cat : val,
        series: ms.map((m, j) => ({
          name: label(e, m), type: 'bar', barMaxWidth: 24, barGap: '25%', itemStyle: { color: mc[j] },
          label: valueLabel(C, labels, hz ? 'right' : 'top', p => f(p.value, m)), labelLayout: { hideOverlap: true },
          markLine: j === 0 ? refLine(w, C, f, m, d.rows.filter(r => !r._other).map(r => r[m]), hz) : undefined,
          data: d.rows.map(r => ({
            value: r[m], other: !!r._other, label: { position: outside(r[m]) },
            itemStyle: { borderRadius: radius(r[m]), opacity: op(sel, r[k]), ...(r._other ? { color: C.mute } : !multi && pin(w, C, r[k]) ? { color: pin(w, C, r[k]) } : {}) }
          }))
        }))
      }
    };
  },

  stack({ e, w, d, sel, C, f }) {
    const k = d.level!, s = w.series!, m = w.measures![0], hz = !!w.horizontal, pctMode = !!w.percent, labels = !!w.style?.labels, lg = legendLayout(w, true);
    const cats = [...new Set(d.rows.map(r => r[k]))], order = e.knownValues(s) ?? [...new Set(d.rows.map(r => r[s]))];
    const sers = order.filter(v => d.rows.some(r => r[s] === v)), raw = new Map(d.rows.map(r => [k2(r[k], r[s]), r[m] as number])), vc = valueColors(e, C, w, s, sers);
    const get = (c: unknown, v: unknown) => raw.get(k2(c, v)) || 0, tot = cats.map(c => sers.reduce<number>((a, v) => a + get(c, v), 0));
    // 占比的分母用绝对值之和：有负数时也不会超过 ±100%；合计为 0 时占比为 0
    const abs = cats.map(c => sers.reduce<number>((a, v) => a + Math.abs(get(c, v)), 0));
    // 提示信息按类别汇总（比率指标重新计算）
    const sums = new Map(d.cols.some(c => c.tip) ? cats.map(c => [c, e.sumRows(d.rows.filter(r => r[k] === c))] as const) : []);
    const cat = catAxis(C, cats, { inverse: hz }), val = valAxis(C, pctMode ? (v: number) => `${Math.round(v * 100)}%` : axis(f, m), pctMode ? { max: 1 } : {});
    const grid = { ...lg.grid, top: lg.grid.top + (labels && !hz && !pctMode ? 10 : 0), right: labels && hz && !pctMode ? 64 : 20 };
    // 数据标签：按数值时在柱顶显示合计；按占比时在色块里显示占比（太小的不显示）
    const lab = (last: boolean) => pctMode
      ? { show: labels, position: 'inside', fontSize: 11, color: C.ink, textBorderColor: C.card, textBorderWidth: 2, formatter: (p: any) => (Math.abs(p.value) >= 0.08 ? `${Math.round(p.value * 100)}%` : '') }
      : valueLabel(C, labels && last, hz ? 'right' : 'top', p => f(tot[p.dataIndex], m));
    return {
      pickOf: p => (p.componentType === 'series' ? { field: k, value: String(p.name) } : null),
      fit: fitCategories(w, C, cats, hz, hz ? 20 : 24, grid, pctMode ? 40 : valueAxisW(f, m, tot)),
      option: {
        ...lg, grid, graphic: zeroNote(C, abs.every(t => !t), `${label(e, m)}${d.rows.some(r => r[m] === 0) ? '都是 0' : '没有数值'}`),
        tooltip: {
          axisPointer: shadow(C),
          formatter: (ps: any[]) => { const i = ps[0].dataIndex, c = cats[i]; return tip(c, [...ps.map(p => tipRow(p.color, p.seriesName, pctMode ? `${(p.value * 100).toFixed(1)}% · ${f(get(c, p.seriesName), m)}` : f(p.value, m))), tipRow(C.mute, '合计', f(tot[i], m)), ...extraTips(e, d, sums.get(c), f)]); }
        },
        xAxis: hz ? val : cat, yAxis: hz ? cat : val,
        series: sers.map((v, j) => ({
          name: v, type: 'bar', stack: 'a', barMaxWidth: 24, label: lab(j === sers.length - 1), labelLayout: { hideOverlap: true },
          itemStyle: { color: vc[j], borderColor: C.card, borderWidth: 1, borderRadius: j === sers.length - 1 ? (hz ? [0, 4, 4, 0] : [4, 4, 0, 0]) : 0 },
          data: cats.map((c, i) => ({ value: pctMode ? (abs[i] ? get(c, v) / abs[i] : 0) : get(c, v), itemStyle: { opacity: op(sel, c) } }))
        }))
      }
    };
  },

  pie({ e, w, d, sel, C, f }) {
    const k = d.level!, m = w.measures![0], known = e.knownValues(k), many = !known || known.length > 4, labels = w.style?.labels !== false;
    let rows: { name: string; value: number; other?: boolean; row?: Row }[] = d.rows.filter(r => r[m] > 0).map(r => ({ name: r[k], value: r[m], row: r }));
    // 环图只能表示正数的构成：0 和负数不画，在中间注明
    const skipped = d.rows.filter(r => finite(r[m]) && r[m] <= 0).length;
    if (!rows.length) return nothing(skipped ? `${label(e, m)}都是 0 或负数，环图画不出构成，可以换成柱图查看` : undefined);
    if (many) {
      rows.sort((a, b) => b.value - a.value);
      if (rows.length > 4) { const rest = rows.splice(3); rows.push({ name: '其他', value: rest.reduce((s, r) => s + r.value, 0), other: true }); }
    }
    const total = rows.reduce((s, r) => s + r.value, 0), one = rows.length === 1;
    // 颜色跟着取值走（和看板上其他图表一致），不跟名次走；“其他”用灰色
    const named = rows.filter(r => !r.other).map(r => r.name), pc = valueColors(e, C, w, k, named);
    // 只有一项时不画外侧标签（占比必然是 100%），名称写在中间
    const show = labels && !one;
    return {
      pickOf: p => (p.componentType === 'series' && !p.data?.other ? { field: k, value: String(p.name) } : null),
      // 太小的图放不下外侧标签：只留中间的合计，悬停看明细
      // 外侧标签要放得下最长的名称：按宽度收小圆环，收到太小（中间的合计放不下）时不画外侧标签
      fit: ({ width, height }) => {
        const base = (Math.min(width, height) * 0.66) / 2, lw = widest(named.map(n => clip(n, 96)), 12), fitted = Math.min(base, width / 2 - lw - 26);
        const on = show && height >= 200 && fitted >= 56, r = on ? fitted : base;
        return { series: [{ radius: [r * 0.7, r], label: { show: on }, labelLine: { show: on } }] };
      },
      option: {
        legend: { show: false },
        title: [
          { text: f(total, m), subtext: one ? clip(rows[0].name, 84) : `${label(e, m)}合计`, left: 'center', top: '46%', itemGap: 4, textStyle: { color: C.ink, fontSize: 18, fontWeight: 600, fontFamily: C.font }, subtextStyle: { color: C.ink2, fontSize: 12 } },
          ...(skipped ? [{ text: `另有 ${skipped} 项为 0 或负数，没有画出`, left: 'center', bottom: 0, textStyle: { color: C.ink2, fontSize: 12, fontWeight: 400, fontFamily: C.font } }] : [])
        ],
        tooltip: { trigger: 'item', formatter: (p: any) => tip(p.name, [tipRow(p.color, label(e, m), f(p.value, m)), tipRow(p.color, '占比', p.percent.toFixed(1) + '%'), ...calcTips(e, d, p.data?.row, f), ...extraTips(e, d, p.data?.row, f)]) },
        series: [{
          type: 'pie', radius: ['46%', '66%'], center: ['50%', '54%'], avoidLabelOverlap: true, minShowLabelAngle: 4, itemStyle: { borderColor: C.card, borderWidth: rows.length > 1 ? 2 : 0 },
          label: { show, color: C.ink2, formatter: (p: any) => `${clip(p.name, 96)}\n${p.percent.toFixed(1)}%`, lineHeight: 16, minMargin: 4 },
          labelLine: { show, length: 8, length2: 10, lineStyle: { color: C.line } }, emphasis: { scaleSize: 4 },
          data: rows.map(r => ({ ...r, itemStyle: { color: r.other ? C.mute : pc[named.indexOf(r.name)], opacity: op(sel, r.name) } }))
        }]
      }
    };
  },

  trend({ e, w, d, C, f }) {
    const g = d.grain!, m = w.measures![0], col = (k: string) => d.cols.find(c => c.key === k) ?? { key: k, label: '' }, cur = col(m), prev = col(`${m}:prev`), yoy = col(`${m}:yoy`), labels = !!w.style?.labels, smooth = !!w.style?.smooth, lg = legendLayout(w, true), lc = measureColors(e, C, w, [m])[0];
    const now = d.rows.map(r => r[m] as number | null), old = d.rows.map(r => (r[prev.key] ?? null) as number | null), hasPrev = old.some(finite);
    if (!now.some(finite) && !hasPrev) return nothing();
    // 只有一个时间点时居中；点少或有孤立的点时画圆点；没有去年同期数据时不画这条线，也不放它的图例
    const one = d.rows.length === 1, dots = labels || needSymbols(now);
    return {
      pickOf: () => null,
      option: {
        ...lg, legend: { ...lg.legend, data: hasPrev ? [cur.label, prev.label] : [cur.label] }, grid: { ...lg.grid, top: lg.grid.top + (labels ? 10 : 0), right: 28 },
        tooltip: { formatter: (ps: any[]) => { const r = d.rows[ps[0].dataIndex]; return tip(g === 'week' ? `${r[g]} 当周` : r[g], [tipRow(lc, cur.label, f(r[m], m)), ...(hasPrev ? [tipRow(C.mute, prev.label, f(r[prev.key], m)), tipRow('transparent', yoy.label, diffText(e, r[yoy.key], m))] : [])]); } },
        xAxis: catAxis(C, d.rows.map(r => tl(g, r[g])), { boundaryGap: one }), yAxis: valAxis(C, axis(f, m)),
        series: [
          {
            name: cur.label, type: 'line', data: lonely(now, lc), smooth, showSymbol: dots, symbolSize: labels ? 5 : 6, lineStyle: { width: 2 }, itemStyle: { color: lc }, areaStyle: { color: lc, opacity: 0.1 },
            label: valueLabel(C, labels, 'top', p => f(p.value, m)), labelLayout: { hideOverlap: true }, markLine: refLine(w, C, f, m, now)
          },
          ...(hasPrev ? [{ name: prev.label, type: 'line', data: lonely(old, C.mute), smooth, showSymbol: needSymbols(old, 1), symbolSize: 5, lineStyle: { width: 1.5, color: C.mute }, itemStyle: { color: C.mute } }] : [])
        ]
      }
    };
  },

  area({ e, w, d, C, f }) {
    const g = d.grain!, s = w.series!, m = w.measures![0], smooth = !!w.style?.smooth;
    const xs = d.axis ?? ([...new Set(d.rows.map(r => r[g]))].sort() as string[]), order = e.knownValues(s) ?? [...new Set(d.rows.map(r => r[s]))];
    const sers = order.filter(v => d.rows.some(r => r[s] === v)), raw = new Map(d.rows.map(r => [k2(r[g], r[s]), r[m] as number])), vc = valueColors(e, C, w, s, sers);
    // 某个时间点有数据时，缺的系列按 0 堆叠；整个时间点都没有数据时留空（断开），不当成 0
    const has = new Set(d.rows.filter(r => r[m] != null).map(r => r[g])), val = (x: string, v: unknown) => (has.has(x) ? raw.get(k2(x, v)) ?? 0 : null);
    if (!has.size) return nothing();
    const dots = needSymbols(xs.map(x => (has.has(x) ? 1 : null)), 1);
    return {
      pickOf: () => null,
      option: {
        ...legendLayout(w, true),
        tooltip: { formatter: (ps: any[]) => { const x = xs[ps[0].dataIndex]; return tip(g === 'week' ? `${x} 当周` : x, [...ps.map(p => tipRow(p.color, p.seriesName, f(p.value, m))), tipRow(C.mute, '合计', f(has.has(x) ? ps.reduce((a, p) => a + (p.value || 0), 0) : null, m))]); } },
        xAxis: catAxis(C, xs.map(x => tl(g, x)), { boundaryGap: xs.length === 1 }), yAxis: valAxis(C, axis(f, m)),
        series: sers.map((v, j) => ({ name: v, type: 'line', stack: 'a', smooth, showSymbol: dots, symbolSize: 6, lineStyle: { width: 1.5 }, itemStyle: { color: vc[j] }, areaStyle: { opacity: 0.28 }, emphasis: { focus: 'series' }, data: lonely(xs.map(x => val(x, v)), vc[j]) }))
      }
    };
  },

  scatter({ e, w, d, sel, C, f }) {
    const k = d.level!, [mx, my] = w.measures!, rows = d.rows.filter(r => finite(r[mx]) && finite(r[my])), ms = e.dataset().measures, X = label(e, mx), Y = label(e, my);
    // 比率指标的分母为 0 时值为空，这样的点画不出来
    if (!rows.length) return nothing(d.rows.length ? `没有同时有${X}和${Y}的数据（比率指标的分母为 0 时为空）` : undefined);
    const avg = (m: string) => {
      const t = ms[m].ratio;
      if (!t) return rows.reduce((s, r) => s + r[m], 0) / rows.length;
      const b = rows.reduce((s, r) => s + r[t[1]], 0);
      return b ? rows.reduce((s, r) => s + r[t[0]], 0) / b : 0;
    };
    const ax = avg(mx), ay = avg(my);
    // 少于 3 个点，或某个指标全部相同时，象限没有意义：不分象限、不画平均线
    const varies = (m: string) => rows.some(r => r[m] !== rows[0][m]), quad = rows.length >= 3 && varies(mx) && varies(my);
    const Q: [string, string][] = [[`低${X} · 低${Y}`, C.s[2]], [`高${X} · 低${Y}`, C.s[3]], [`低${X} · 高${Y}`, C.s[1]], [`高${X} · 高${Y}`, C.s[0]]];
    const q = (r: Row) => (r[mx] >= ax ? 1 : 0) + (r[my] >= ay ? 2 : 0);
    // 绘图区位置固定（不用 containLabel），象限名称才能准确放在四个角里，不压住坐标轴
    const g = { left: valueAxisW(f, my, rows.map(r => r[my])) + 12, right: 28, top: 30, bottom: 48 };
    const corner = (t: string, pos: object, i: number) => ({ type: 'text', id: `q${i}`, ...pos, silent: true, style: { text: t, fill: C.ink2, font: `11px ${C.font}`, opacity: 0.6 } });
    // 点多时默认不显示名称（满屏文字难读，悬停可看）；style.labels 明确设置时以它为准
    const names = w.style?.labels ?? rows.length <= 30;
    // 两个平均值写在绘图区上方的一行说明里，不放在线的两端：线端的文字会和附近的点名称叠在一起
    const avgNote = quad ? `虚线为平均：${X} ${f(ax, mx)} · ${Y} ${f(ay, my)}` : '';
    return {
      pickOf: p => (p.componentType === 'series' && p.seriesType === 'scatter' ? { field: k, value: String(p.name) } : null),
      fit: ({ width, height }) => {
        // 四个角上象限名称占的位置（和 corner() 的摆放一致）
        const cw = (t: string) => widest([t], 11), ch = 14, b = height - g.bottom - 6 - ch;
        const plot = { x: g.left, y: g.top, width: width - g.left - g.right, height: height - g.top - g.bottom };
        // 绘图区放不下左右两个象限名称时（手机、窄组件）不显示，象限仍可从平均线和悬停提示看出
        const named = quad && plot.width >= Math.max(cw(Q[2][0]) + cw(Q[3][0]), cw(Q[0][0]) + cw(Q[1][0])) + 32 && plot.height >= ch * 4;
        const corners: Rect[] = named ? [
          { x: g.left + 8, y: g.top + 6, width: cw(Q[2][0]), height: ch }, { x: width - g.right - 8 - cw(Q[3][0]), y: g.top + 6, width: cw(Q[3][0]), height: ch },
          { x: g.left + 8, y: b, width: cw(Q[0][0]), height: ch }, { x: width - g.right - 8 - cw(Q[1][0]), y: b, width: cw(Q[1][0]), height: ch }
        ] : [];
        return {
          ...(quad && { title: { textStyle: { width: Math.max(60, plot.width) } }, graphic: [0, 1, 2, 3].map(i => ({ id: `q${i}`, invisible: !named })) }),
          series: [{ labelLayout: placeLabel(plot, corners) }]
        };
      },
      option: {
        grid: { ...g, containLabel: false },
        title: quad ? { text: avgNote, left: g.left, top: 8, textStyle: { color: C.ink2, fontSize: 11, fontWeight: 'normal', overflow: 'truncate' } } : undefined,
        tooltip: { trigger: 'item', formatter: (p: any) => (p.componentType !== 'series' || p.seriesType !== 'scatter' ? '' : tip(p.name, [tipRow(p.color, X, f(p.value[0], mx)), tipRow(p.color, Y, f(p.value[1], my)), ...extraTips(e, d, p.data.row, f), ...(quad ? [tipRow('transparent', '象限', Q[p.data.q][0])] : [])])) },
        xAxis: valAxis(C, axis(f, mx), { scale: true, name: X, nameLocation: 'middle', nameGap: 26, nameTextStyle: { color: C.ink2 } }),
        yAxis: valAxis(C, axis(f, my), { scale: true }),
        graphic: quad ? [corner(Q[2][0], { left: g.left + 8, top: g.top + 6 }, 0), corner(Q[3][0], { right: g.right + 8, top: g.top + 6 }, 1), corner(Q[0][0], { left: g.left + 8, bottom: g.bottom + 6 }, 2), corner(Q[1][0], { right: g.right + 8, bottom: g.bottom + 6 }, 3)] : [],
        series: [{
          type: 'scatter', symbolSize: 11, itemStyle: { borderColor: C.card, borderWidth: 2 },
          label: { show: names, formatter: (p: any) => clip(p.name, 96, 11), position: 'top', color: C.ink2, fontSize: 11 },
          labelLayout: { hideOverlap: true },
          emphasis: { scale: 1.3 },
          markLine: quad ? {
            silent: true, symbol: 'none', lineStyle: { type: [6, 4], width: 1.5, color: C.ink2 }, label: { show: false },
            data: [{ xAxis: ax }, { yAxis: ay }]
          } : undefined,
          data: rows.map(r => ({ name: r[k], value: [r[mx], r[my]], q: q(r), row: r, itemStyle: { color: quad ? Q[q(r)][1] : C.s[0], opacity: op(sel, r[k]) } }))
        }]
      }
    };
  },

  heat({ e, w, d, sel, C, f }) {
    const k = w.dims![0], m = w.measures![0], g = d.grain ?? 'month', order = e.knownValues(k) ?? [...new Set(d.rows.map(r => r[k]))];
    const cells = d.rows.filter(r => finite(r[m])), ys = order.filter(v => cells.some(r => r[k] === v));
    // 列是时间，按区间补齐：没有数据的日 / 周 / 月留一列空白，不跳过
    const xs = (d.axis ?? [...new Set(cells.map(r => r[g] as string))].sort()) as string[];
    if (!cells.length) return nothing();
    // 色阶：有正有负时用双向色（0 为中性灰，两端对称）；所有值相同时不显示色阶，格子用中间色
    const vals = cells.map(r => r[m] as number), lo = Math.min(...vals), hi = Math.max(...vals), same = lo === hi, div = lo < 0 && hi > 0, A = Math.max(-lo, hi);
    const [vmin, vmax] = div ? [-A, A] : same ? [lo - 1, hi + 1] : [lo, hi];
    // 格子里的文字：按格子实际的颜色选对比度更高的那种（深浅主题的色阶方向相反，不能只看数值大小）
    const ramp = div ? C.div : C.heat, ink = (v: number) => readable(mix(ramp, (v - vmin) / (vmax - vmin || 1)), C.ink, C.card);
    // 列名：月 → “12月”（跨年时“25-12”）；日、周 → “12-01”（周是当周周一），和趋势图一致
    const oneYear = new Set(xs.map(x => x.slice(0, 4))).size === 1;
    const xl = xs.map(x => (g !== 'month' ? tl(g, x) : oneYear ? `${+x.slice(5)}月` : x.slice(2))), xt = (x: string) => (g === 'week' ? `${x} 当周` : x);
    const yw = Math.min(widest(ys), 120), vw = widest(cells.map(r => f(r[m], m, 'short')), 10), labels = w.style?.labels !== false;
    const top = 8, xh = 24, legendH = same ? 0 : 36;
    return {
      pickOf: p => (p.componentType === 'series' ? { field: k, value: String(ys[p.value[1]]) } : null),
      // 格子大小按尺寸算：高最多 40px、宽最多 120px，从左上角排起，数据少时不会撑满整个组件；
      // 每行至少 18px、每列至少 24px，放不下时出现滚动条（style.scroll=false 时挤在一屏），列的滚动条默认停在最近的时间；
      // 数据标签默认显示，格子放不下数字时自动隐藏；色阶紧跟在格子下方
      fit: ({ width, height }) => {
        const scroll = w.style?.scroll !== false, left = yw + 16;
        let aw = width - left - 12, ah = height - top - xh - legendH;
        const zy = scroll && ah / ys.length < 18, zx = scroll && (aw - (zy ? 16 : 0)) / xs.length < 24;
        if (zy) aw -= 16;
        if (zx) ah -= 16;
        const ny = zy ? Math.max(1, Math.floor(ah / 18)) : ys.length, nx = zx ? Math.max(1, Math.floor(aw / 24)) : xs.length;
        const ch = Math.max(1, Math.min(40, ah / ny)), cw = Math.max(1, Math.min(120, aw / nx)), gw = Math.floor(cw * nx), gh = Math.floor(ch * ny);
        return {
          grid: { left, top, width: gw, height: gh, containLabel: false },
          yAxis: { axisLabel: { formatter: (v: string) => clip(v, yw), width: yw + 8, overflow: 'truncate' } },
          visualMap: { left, top: top + gh + xh + (zx ? 16 : 0) + 4, bottom: 'auto' },
          series: [{ label: { show: labels && cw - 4 >= vw && ch >= 16 } }],
          dataZoom: [
            ...(zy ? [scrollbar(C, 'yAxisIndex', ny, { left: left + gw + 6, top, height: gh })] : []),
            ...(zx ? [scrollbar(C, 'xAxisIndex', nx, { left, width: gw, top: top + gh + xh, startValue: xs.length - nx, endValue: xs.length - 1 })] : [])
          ]
        };
      },
      option: {
        // 格子不做入场动画：数字一出现就是最终状态。动画进行中图表被重设（如切换主题后马上打开看板）时，格子里的数字会停在透明
        animation: false,
        grid: { top, bottom: 44, left: 8, right: 12, containLabel: true },
        tooltip: { trigger: 'item', formatter: (p: any) => tip(`${ys[p.value[1]]} · ${xt(xs[p.value[0]])}`, [tipRow(p.color, label(e, m), f(p.value[2], m)), ...extraTips(e, d, p.data.row, f)]) },
        xAxis: catAxis(C, xl, { axisLine: { show: false } }),
        yAxis: catAxis(C, ys, { inverse: true, axisLine: { show: false } }),
        visualMap: { show: !same, min: vmin, max: vmax, calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemWidth: 12, itemHeight: 160, text: [f(vmax, m), f(vmin, m)], textGap: 8, textStyle: { color: C.ink2 }, inRange: { color: div ? C.div : C.heat } },
        series: [{
          type: 'heatmap', itemStyle: { borderColor: C.card, borderWidth: 2, borderRadius: 2 }, emphasis: { itemStyle: { borderColor: C.ink, borderWidth: 1 } },
          label: { show: labels, fontSize: 10, formatter: (p: any) => f(p.value[2], m, 'short') }, labelLayout: { hideOverlap: true },
          data: cells.map(r => ({ value: [xs.indexOf(r[g]), ys.indexOf(r[k]), r[m]], row: r, label: { color: ink(r[m]) }, itemStyle: { opacity: op(sel, r[k]) } }))
        }]
      }
    };
  }
};
