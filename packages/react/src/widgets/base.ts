// 图表的公共部件：取色和对比度、文字宽度、坐标轴、图例、提示框、滚动条、辅助线。各类图表（cartesian.ts、shapes.ts）用它们拼出 ECharts 配置。
// 和尺寸有关的部分（类别放不下时滚动、标签倾斜或截断、格子大小）放在 fit 里，按图表实际宽高计算，改变大小时重新计算。
import type { Dataset, Engine, Fmt, Grain, Row, WidgetData, WidgetDef } from '@anbi/core';
import type { Colors } from '../theme';
import { axisParts, dayText, periodText } from './dates';
import type { Cell, Hit } from './types';

export interface ChartInput { e: Engine; w: WidgetDef; d: WidgetData; sel: string | null; C: Colors; f: Fmt }
/** 图形点击后得到的维度取值；null 表示这个位置不可点 */
export type Pick = Hit | null;
export interface Box { width: number; height: number }
export interface ChartSpec {
  option: Record<string, any>;
  /** 点在图形上 */
  pickOf(p: any): Pick;
  /** 点在绘图区空白处：按第几个类别 / 时间点取值，不用正好点中线或柱子 */
  pickAt?(i: number): Pick;
  /** 键盘左右键逐个查看：共几个点，每个点怎么念 */
  nav?: { n: number; text(i: number): string };
  /** 按图表实际尺寸补充的配置，和 option 深合并。数组按下标合并，空数组表示清空（如不需要滚动条） */
  fit?(box: Box): Record<string, any>;
  /** 有数据但画不出来（如环图全是负数）时的说明，代替图表显示 */
  empty?: string;
}

/** 点中的图形：第一个取值用来联动和下钻，more 是其余的维度取值（如系列） */
export const hit = (field: string, value: unknown, measure?: string, more: Cell[] = []): Hit => ({ field, value: String(value), where: [{ field, value: String(value) }, ...more], ...(measure && { measure }) });
/** 数据集的最近一个数据日，用来说明没过完的那一期截至哪天 */
export const untilText = (e: Engine, ds: Dataset) => { try { return `未过完，截至${dayText(e.dataRange(ds.id).to)}`; } catch { return '未过完'; } };

const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const k2 = (a: unknown, b: unknown) => `${a}\u0001${b}`;
export const op = (sel: string | null, v: unknown) => (sel && String(v) !== sel ? 0.3 : 1);
export const finite = (v: unknown): v is number => typeof v === 'number' && isFinite(v);
/** 没有数值时显示“—” */
export const dash = (s: string) => (s === '--' ? '—' : s);

// ———————————————————— 颜色 ————————————————————

/** 颜色：#rgb、#rrggbb、rgb()/rgba() → [r, g, b]；认不出时返回 null */
function rgb(c: string): [number, number, number] | null {
  const h = c.trim().match(/^#([\da-f]{3}|[\da-f]{6})$/i);
  if (h) { const x = h[1].length === 3 ? [...h[1]].map(d => d + d).join('') : h[1]; return [0, 2, 4].map(i => parseInt(x.slice(i, i + 2), 16)) as [number, number, number]; }
  const m = c.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  return m ? [+m[1], +m[2], +m[3]] : null;
}
/** 色阶上 t（0–1）处的颜色：各档等距、按 RGB 线性插值，和 ECharts visualMap 一致 */
export function mix(ramp: string[], t: number): string {
  const x = Math.min(1, Math.max(0, t)) * (ramp.length - 1), i = Math.min(ramp.length - 2, Math.floor(x)), a = rgb(ramp[i]), b = rgb(ramp[i + 1]);
  if (!a || !b) return ramp[Math.round(x)];
  return `rgb(${a.map((v, j) => Math.round(v + (b[j] - v) * (x - i))).join(',')})`;
}
/** 半透明 */
export const fade = (c: string, a: number) => { const x = rgb(c); return x ? `rgba(${x.join(',')},${a})` : c; };
const luminance = ([r, g, b]: number[]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
/** 两种颜色的对比度（WCAG，1–21） */
export const contrast = (a: number[], b: number[]) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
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
/** style.colors 里固定的颜色（主题分类色序号 1–8） */
export const pin = (w: WidgetDef | undefined, C: Colors, key: unknown) => { const i = w?.style?.colors?.[String(key)]; return i ? C.s[i - 1] : undefined; };

// ———————————————————— 文字 ————————————————————

/** 估算文字宽度（px）：中文按字号，其他字符按 0.6 倍字号 */
export const textWidth = (s: unknown, size = 12) => { let w = 0; for (const ch of String(s ?? '')) w += ch.charCodeAt(0) > 0x2e80 ? size : size * 0.6; return w; };
/** 一组文字里最宽的那个，留出估算误差（实际字体略宽于估算） */
export const widest = (xs: unknown[], size = 12) => Math.ceil(xs.reduce<number>((a, s) => Math.max(a, textWidth(s, size)), 0) * 1.06) + 4;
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
/** 按宽度折行，最多 lines 行；英文单词、数字不从中间断开。各行尽量一样长，不让最后一行只剩一个字。放不下返回 null */
export function wrap(s: unknown, max: number, lines = 2, size = 12): string | null {
  const out = fold(s, max, lines, size);
  if (!out || out.length < 2) return out && out[0];
  for (let best = out; ;) { max -= size / 2; const next = fold(s, max, best.length, size); if (!next) return best.join('\n'); best = next; }
}
function fold(s: unknown, max: number, lines: number, size: number): string[] | null {
  const parts = String(s ?? '').match(/[\w.%+-]+|\s+|[^\w\s]/gu) ?? [], out = [''];
  for (const p of parts) {
    if (textWidth(out.at(-1)! + p, size) * 1.06 <= max) out[out.length - 1] += p;
    else if (textWidth(p.trim(), size) * 1.06 > max || out.length >= lines) return null;
    else out.push(p.trimStart());
  }
  return out.map(x => x.trim());
}

/** 深合并配置：对象逐层合并；数组按下标合并，空数组表示清空。和 ECharts 的 setOption 合并方式一致 */
export function deepMerge(a: any, b: any): any {
  if (Array.isArray(b)) return Array.isArray(a) && b.length ? Array.from({ length: Math.max(a.length, b.length) }, (_, i) => (i < b.length ? deepMerge(a[i], b[i]) : a[i])) : b;
  if (b && typeof b === 'object' && a && typeof a === 'object' && !Array.isArray(a)) { const o = { ...a }; for (const k in b) o[k] = deepMerge(a[k], b[k]); return o; }
  return b === undefined ? a : b;
}

// ———————————————————— 名称、数值 ————————————————————

export const isPct = (ds: Dataset, m?: string) => !!m && ds.measures[m]?.format === 'percent';
/** 指标在这个组件里的名称：改过显示名（style.names）的用改过的 */
export const nameOf = (d: WidgetData, k: string, ds: Dataset) => d.cols.find(c => c.key === k)?.label ?? ds.measures[k]?.label ?? k;
/** 指标为什么没有出数（WidgetData.notes 里以指标名开头的那一条） */
export const whyNot = (d: WidgetData, ds: Dataset, m: string | undefined) => (m ? d.notes?.find(n => n.startsWith(ds.measures[m]?.label ?? '\u0000')) : undefined);
/** 写出来是 0.0 的变化不算涨跌：不带箭头、不上色 */
const flat = (v: number) => Math.abs(v) < 0.0005;
export const diffText = (ds: Dataset, v: number | null | undefined, m: string) =>
  v == null || !isFinite(v) ? '—' : `${flat(v) ? '' : v > 0 ? '▲' : '▼'}${Math.abs(v * 100).toFixed(1)}${isPct(ds, m) ? 'pp' : '%'}`;
/** 涨跌的颜色类名：红涨绿跌，settings.trendColor = intl 时反过来 */
export const trendCls = (e: Engine, v: number | null | undefined) => (v == null || !isFinite(v) || flat(v) ? '' : v > 0 === (e.settings.trendColor !== 'intl') ? 'up' : 'down');

/** 数据标签默认显示的图表类型（散点图点多时默认不显示名称，热力图格子放不下时自动隐藏） */
export const DEFAULT_LABELS = new Set(['pie', 'scatter', 'heat', 'treemap', 'funnel', 'waterfall']);

/** 数值轴的刻度：同一根轴只用一个单位（都用万，或都用亿），按轴上最大的数选 */
export function tickFmt(f: Fmt, w: WidgetDef, ds: Dataset, m: string, vals: unknown[]): (v: number) => string {
  if (isPct(ds, m)) return v => f(v, m, 'axis');
  const sc = w.style?.formats?.[m]?.scale ?? 'auto', top = vals.reduce<number>((a, v) => (finite(v) ? Math.max(a, Math.abs(v)) : a), 0);
  const [k, u] = sc === '亿' || (sc === 'auto' && top >= 1e8 && top < 1e12) ? [1e8, '亿'] : sc === 'auto' && top >= 1e12 ? [1e12, '万亿'] : sc === '万' || (sc === 'auto' && top >= 1e4) ? [1e4, '万'] : [1, ''];
  // 全是 0 时只标一个 0，不标出没有意义的 0.25、0.5
  if (!top) return v => (v === 0 ? '0' : '');
  return v => (v === 0 ? '0' : (+(v / k).toPrecision(4)).toLocaleString('zh-CN', { maximumFractionDigits: 6 }) + u);
}
/** 不小于 v 的整齐的数，坐标轴要多留一点时用 */
export const niceUp = (v: number) => { if (!v) return 0; const a = Math.abs(v), p = 10 ** Math.floor(Math.log10(a)), n = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]; return v > 0 ? n.find(x => x * p >= a * 0.999999)! * p : -([...n].reverse().find(x => x * p <= a * 1.000001) ?? 1) * p; };

// ———————————————————— 提示框 ————————————————————

/** 提示框的一行：颜色、名称、数值，第三列是占比或同比。line 用短线作标记（折线），muted 是次要的行 */
export interface TipRow { c?: string; n: unknown; v: string; x?: string; cls?: string; line?: boolean; muted?: boolean }
export const tip = (title: unknown, rows: TipRow[], note?: string) => {
  const third = rows.some(r => r.x);
  return `<div class="tt"><p>${esc(title)}${note ? `<small>${esc(note)}</small>` : ''}</p><div class="${third ? 'tg t3' : 'tg'}">${rows.map(r =>
    `<i${r.c ? ` class="${r.line ? 'ln' : 'sq'}" style="background:${esc(r.c)}"` : ''}></i><span${r.muted ? ' class="mu"' : ''}>${esc(r.n)}</span><b${r.muted ? ' class="mu"' : ''}>${esc(dash(r.v))}</b>${third ? `<em class="${r.cls ?? ''}">${esc(r.x ?? '')}</em>` : ''}`).join('')}</div></div>`;
};
export const share = (v: number | null | undefined, total: number) => (finite(v) && total ? `${((v / total) * 100).toFixed(1)}%` : '');

/** 快速计算列：显示在提示框和列表里 */
export const calcCols = (d: WidgetData) => d.cols.filter(c => c.ref?.includes(':') && !c.tip);
export const calcTips = ({ e, w, d, f }: ChartInput, r: Row | undefined): TipRow[] => {
  const ds = e.dsOf(w);
  return r ? calcCols(d).map(c => { const v = r[c.key]; return { n: c.name ?? c.label, v: c.diff ? diffText(ds, v, c.m!) : e.cell(c, v, r, f, ds), muted: true }; }) : [];
};
/** 提示信息（tips）：悬停时额外显示的指标，和图形一起查出来 */
export const extraTips = ({ e, w, d, f }: ChartInput, r: Row | undefined): TipRow[] => (r ? d.cols.filter(c => c.tip).map(c => ({ n: c.label, v: e.cell(c, r[c.key], r, f, e.dsOf(w)), muted: true })) : []);
/** 提示框的 HTML 去掉标签，给读屏软件念 */
export const plain = (html: string) => html.replace(/<\/(p|b|em|span)>/g, ' ').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// ———————————————————— 公共样式 ————————————————————

/** 图例里的名称，太长时省略 */
export const legendName = (v: string) => clip(v, 160);
export function baseOption(C: Colors) {
  return {
    color: C.s, backgroundColor: 'transparent', textStyle: { fontFamily: C.font, color: C.ink2, fontSize: 12 },
    // 入场只有一下很短的动画；改变大小时不做动画（EChart.tsx）
    animationDuration: reduced ? 0 : 240, animationDurationUpdate: reduced ? 0 : 200, animationEasing: 'cubicOut',
    grid: { left: 4, right: 16, top: 34, bottom: 4, containLabel: true },
    // 系列多时图例分页，不会挤出画布
    legend: { type: 'scroll', top: 0, left: 0, icon: 'roundRect', itemWidth: 12, itemHeight: 8, itemGap: 14, textStyle: { color: C.ink2, fontSize: 12 }, formatter: legendName, pageIconColor: C.ink2, pageIconInactiveColor: C.line, pageIconSize: 10, pageTextStyle: { color: C.ink2 } },
    tooltip: { trigger: 'axis', confine: true, transitionDuration: 0.12, backgroundColor: C.card, borderWidth: 0, padding: [8, 12, 9], textStyle: { color: C.ink, fontSize: 13, fontFamily: C.font }, extraCssText: 'border-radius:var(--radius-s,6px);box-shadow:var(--shade,0 6px 24px rgba(15,23,42,.16))', axisPointer: { type: 'line', lineStyle: { color: C.mute, width: 1, type: 'solid' } } }
  };
}
/** 窄的图表（手机、窄组件）字小一号、图例更紧凑；变宽后恢复。和 fit 一起在首次绘制和改变大小时合并 */
export const sizedText = ({ width }: Box) => {
  const s = width < 420, fs = s ? 11 : 12;
  return { textStyle: { fontSize: fs }, legend: { itemGap: s ? 10 : 14, textStyle: { fontSize: fs } }, tooltip: { textStyle: { fontSize: s ? 12 : 13 } } };
};
/** 图例全部列出来时占多高：小图里翻页看不全，纸面上翻不了页。放不下一行时折行 */
export const LEGEND_GAP = 10;
export function legendHeight(names: string[], width: number) {
  let rows = 1, x = 0;
  for (const n of names) { const w = 18 + textWidth(n) + LEGEND_GAP; if (x && x + w > width - 10 + LEGEND_GAP) { rows++; x = 0; } x += w; }
  return rows * (12 + LEGEND_GAP);
}
export const catAxis = (C: Colors, data: unknown[], x: object = {}) => ({ type: 'category', data, axisLine: { lineStyle: { color: C.line } }, axisTick: { show: false }, axisLabel: { color: C.ink2, hideOverlap: true, lineHeight: 15 }, ...x });
export const valAxis = (C: Colors, fmt: (v: number) => string, x: object = {}) => ({ type: 'value', splitNumber: 4, axisLine: { show: false }, axisTick: { show: false }, splitLine: { lineStyle: { color: C.line, type: 'dashed', opacity: 0.6 } }, axisLabel: { color: C.ink2, formatter: fmt }, ...x });
/** 鼠标所在的那一格，垫在柱子下面（ECharts 默认盖在上面，柱子会变浅） */
export const shadow = (C: Colors) => ({ type: 'shadow', z: 0, shadowStyle: { color: C.line2, opacity: 0.8 } });
export const nothing = (empty = '没有数据'): ChartSpec => ({ option: {}, pickOf: () => null, empty });

/** 图例位置：top（默认）、bottom、none；同时调整绘图区留白 */
export function legendLayout(w: WidgetDef, show: boolean, top = 34) {
  const pos = w.style?.legend ?? 'top', on = show && pos !== 'none';
  return {
    legend: on ? (pos === 'bottom' ? { show: true, top: 'auto', bottom: 0 } : { show: true }) : { show: false },
    grid: { top: on && pos === 'top' ? top : 12, bottom: on && pos === 'bottom' ? 30 : 4 }
  };
}
/** 数据标签的公共样式 */
export const valueLabel = (C: Colors, show: boolean, position: string, fmt: (p: any) => string) => ({ show, position, color: C.ink2, fontSize: 11, formatter: fmt });

/** 数值轴范围：组件设置的（style.axis）优先；辅助线在数据之外时把它包进来 */
export function axisRange(a: { min?: number; max?: number } | undefined, vals: (number | null)[], ref?: number | null) {
  const xs = vals.filter(finite), hi = xs.length ? Math.max(...lim(xs, 1)) : 0, lo = xs.length ? Math.min(...lim(xs, -1)) : 0;
  return {
    ...(a?.min != null ? { min: a.min } : finite(ref) && ref < Math.min(0, lo) ? { min: niceUp(ref * 1.05) } : {}),
    ...(a?.max != null ? { max: a.max } : finite(ref) && ref > Math.max(0, hi) ? { max: niceUp(ref * 1.05) } : {})
  };
}
/** 大数组直接展开给 Math.max 会爆栈，先压缩成极值 */
const lim = (xs: number[], s: 1 | -1) => [xs.reduce((a, b) => (s * b > s * a ? b : a))];
export const extent = (xs: unknown[]): [number, number] => { let lo = Infinity, hi = -Infinity; for (const v of xs) if (finite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } return lo > hi ? [0, 0] : [lo, hi]; };

/**
 * 数值波动很小、又不从 0 开始的轴：至少留出数值 1% 的高度，免得把微小的变化放大成大起大落、刻度全是同一个数。
 * 不需要这样处理时返回 null（从 0 开始）
 */
export function nearAxis([lo, hi]: [number, number]): object | null {
  const big = Math.max(Math.abs(lo), Math.abs(hi)), span = hi - lo;
  if (lo * hi <= 0 || span / big >= 0.3) return null;
  if (span >= big * 0.01) return { scale: true };
  const step = niceUp((big * 0.01) / 4), min = Math.floor((lo + hi - big * 0.01) / 2 / step) * step;
  return { min, max: min + 5 * step, interval: step };
}
/** 数据标签：放得下时写完整，放不下时用短写法（1386.95万 → 1387万） */
export const fitLabel = (f: Fmt, m: string, vals: unknown[], room: number) => { const long = widest(vals.filter(finite).slice(0, 60).map(v => f(v, m)), 11) > room; return (p: any) => { const v = Array.isArray(p.value) ? p.value[1] : p.value; return finite(v) ? f(v, m, long ? 'short' : undefined) : ''; }; };

/** 辅助线：固定值或平均值。平均值不含“其他”和没过完的一期，由调用方去掉 */
export function refValue(w: WidgetDef, vals: (number | null | undefined)[]): number | null {
  const r = w.style?.ref, xs = vals.filter(finite);
  return !r ? null : r.value === 'avg' ? (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null) : r.value;
}
/** 辅助线的说明：名称和数值 */
export const refText = (w: WidgetDef, f: Fmt, m: string, v: number | null) => { const r = w.style?.ref; return !r || v == null ? null : [r.label ?? (r.value === 'avg' ? '平均' : '参考线'), f(v, m)]; };
/**
 * 说明默认写在线的外端，不压住柱子和数据标签（竖向柱图要在右边留出 refText 的宽度）。
 * 折线图的右边要写名称，传 vals（图上的数值）写在线的上方：右端的图形比线高、左端的比线低时放左端，否则放右端
 */
export function refLine(w: WidgetDef, C: Colors, f: Fmt, m: string, v: number | null, hz = false, vals?: unknown[]) {
  const text = refText(w, f, m, v), k = Math.ceil((vals?.length ?? 0) * 0.15);
  if (!text) return null;
  const position = !vals ? 'end' : extent(vals.slice(-k))[1] > v! && extent(vals.slice(0, k))[1] <= v! ? 'insideStartTop' : 'insideEndTop';
  return { [hz ? 'xAxis' : 'yAxis']: v, lineStyle: { type: [6, 4], width: 1.5, color: C.ink2 }, label: { show: true, color: C.ink2, fontSize: 11, lineHeight: 14, backgroundColor: C.card, padding: [2, 4], borderRadius: 3, position, formatter: text.join(vals || hz ? ' ' : '\n') } };
}
/** markLine：辅助线，加上联动时选中的时间点 */
export const lines = (...xs: (object | null | false | undefined)[]) => { const data = xs.filter(Boolean); return data.length ? { silent: true, symbol: 'none', animation: false, label: { show: false }, data } : undefined; };

/**
 * 类别轴放不下时的滚动条：只能拖动，不能缩放，样式接近普通滚动条。横向的也能直接按住图左右拖（手机上就是滑动）；
 * 纵向的不能，免得手指停在图上时整页滚不动。filterMode empty：滚动时数值轴保持全部数据的刻度，不同位置的柱子可以直接比较
 */
export function scrollbar(C: Colors, axisIndex: 'xAxisIndex' | 'yAxisIndex', from: number, to: number, at: object) {
  const v = axisIndex === 'yAxisIndex', range = { [axisIndex]: 0, orient: v ? 'vertical' : 'horizontal', startValue: from, endValue: to, zoomLock: true, filterMode: 'empty' };
  return [{
    type: 'slider', ...range, showDetail: false, brushSelect: false, showDataShadow: false, handleSize: 0, moveHandleSize: 0,
    borderColor: 'transparent', backgroundColor: C.line2, fillerColor: C.mute, fillerOpacity: 0.5, borderRadius: 4, ...(v ? { width: 6 } : { height: 6 }), ...at
  }, ...(v ? [] : [{ type: 'inside', ...range, ...DRAG }])];
}
/** 按住图左右拖；滚轮留给页面滚动，手指上下滑也不拦 */
const DRAG = { zoomOnMouseWheel: false, moveOnMouseWheel: false, preventDefaultMouseMove: false };
/** 缩略轴（style.zoom）：可以拖动两端缩放，下面有整体走势；按住 Ctrl 滚动滚轮、两指捏合也能缩放 */
function zoomBar(C: Colors, from: number, to: number, at: object) {
  const range = { xAxisIndex: 0, startValue: from, endValue: to, filterMode: 'empty' };
  return [{
    type: 'slider', ...range, height: 22, showDetail: false, brushSelect: false, moveHandleSize: 0, borderColor: 'transparent', borderRadius: 4,
    backgroundColor: C.line2, fillerColor: fade(C.pri, 0.12), dataBackground: { lineStyle: { color: C.mute, width: 1, opacity: 0.7 }, areaStyle: { color: C.mute, opacity: 0.15 } }, selectedDataBackground: { lineStyle: { color: C.pri, width: 1 }, areaStyle: { color: C.pri, opacity: 0.12 } },
    handleIcon: 'path://M2,0 h4 a2,2 0 0 1 2,2 v12 a2,2 0 0 1 -2,2 h-4 a2,2 0 0 1 -2,-2 v-12 a2,2 0 0 1 2,-2 z', handleSize: '78%', handleStyle: { color: C.card, borderColor: C.mute, borderWidth: 1 }, emphasis: { handleStyle: { borderColor: C.pri } }, ...at
  }, { type: 'inside', ...range, ...DRAG, zoomOnMouseWheel: 'ctrl' }];
}

/** 数值都是 0 时柱子看不见，在绘图区中间注明，免得以为没画出来 */
export const zeroNote = (C: Colors, show: boolean, text: string) => (show ? [{ type: 'text', left: 'center', top: 'middle', silent: true, style: { text, fill: C.ink2, font: `13px ${C.font}` } }] : []);
/** 数值轴标签的大致宽度 */
export const axisWidth = (fmt: (v: number) => string, vals: unknown[]) => { const [lo, hi] = extent(vals); return widest([hi, hi * 0.75, lo, lo * 0.75].map(v => fmt(+v.toPrecision(2)))) + 8; };

// ———————————————————— 类别轴、时间轴 ————————————————————

const STEPS = [1, 2, 3, 4, 5, 6, 7, 10, 12, 14, 15, 20, 30, 60, 90, 120, 180, 240, 365], MINUTES = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720];
/**
 * 时间轴的刻度：按每格宽度决定隔几个标一个，第二行写所在的年或日期，只在变化时写一次；没过完的那一期注明“未过完”。
 * 日、周、月从最后一期往前数，最近的一定标出来；小时、分钟标在整点上，跨很多天时只标日期。
 */
export function timeTicks(xs: string[], g: Grain, band: number, partial?: string) {
  const p = axisParts(xs, g), n = xs.length, text = new Map<string, string>(), clock = g === 'minute' || g === 'hour';
  const sample = [xs[0], xs[n >> 1], xs[n - 1]].filter(x => x != null), own = Math.max(widest(sample.map(p.main), 12), p.each ? widest(sample.map(p.group), 11) : 0), wide = Math.max(own + 6, partial ? (own + 36) / 2 + 6 : 0);
  if (clock) {
    const mins = (v: string) => +v.slice(11, 13) * 60 + +v.slice(14, 16), unit = g === 'hour' ? 60 : 1, days = [...new Set(xs.map(x => x.slice(0, 10)))], step = MINUTES.find(s => s >= unit && (s / unit) * band >= wide);
    if (days.length > 1 && (!step || (n / days.length) * band < wide * 2)) {
      const each = Math.max(1, Math.ceil((days.length * (wide + 8)) / Math.max(1, n * band))), keep = days.filter((_, i) => (days.length - 1 - i) % each === 0);
      for (const day of keep) text.set(xs.find(x => x.startsWith(day))!, dayText(day));
    } else { let last = ''; for (const v of xs) if (mins(v) % (step ?? 720) === 0 || n <= 3) { const h = p.group(v); text.set(v, h !== last ? `${p.main(v)}\n${h}` : p.main(v)); last = h; } }
  } else {
    const step = STEPS.find(s => s * band >= wide) ?? Math.ceil(wide / Math.max(band, 0.01));
    let last = '';
    for (let i = (n - 1) % step; i < n; i += step) {
      const v = xs[i], h = p.group(v), sub = v === partial ? '未过完' : p.each || h !== last ? h : '';
      last = h;
      text.set(v, sub ? `${p.main(v)}\n${sub}` : p.main(v));
    }
  }
  return { axisLabel: { interval: (_i: number, v: string) => text.has(v), formatter: (v: string) => text.get(v) ?? '', rotate: 0, hideOverlap: true } };
}
/** 滚动或缩放时看得见的刻度会变，每个刻度都写完整 */
const fullTicks = (g: Grain, oneDay: boolean, partial?: string) => ({ axisLabel: { interval: 'auto', formatter: (v: string) => (v === partial ? `${periodText(v, g, false)}\n未过完` : oneDay ? v.slice(11, 16) : g === 'day' || g === 'minute' || g === 'hour' ? periodText(v, g, false) : periodText(v, g).replace(/（.*/, '')), rotate: 0, hideOverlap: true } });

interface CatFit { w: WidgetDef; C: Colors; cats: string[]; hz?: boolean; time?: Grain; partial?: string; minBand: number; grid: { top: number; bottom: number; right: number }; valueW: number; /** 折线：类别不留边 */ edge?: boolean }
/**
 * 类别轴按尺寸调整：
 * 每个类别至少 minBand 像素，放不下时出现滚动条（style.scroll=false 时全部挤在一屏，重叠的标签自动隐藏），设了 style.zoom 时是可以缩放的缩略轴；
 * 竖向柱的类别名放不下时先折行，折不下再倾斜 40° 并从中间省略；横向柱的类别名最多占宽度的 30%，先折成两行。悬停提示里有完整名称。
 */
export function fitCategories({ w, C, cats, hz = false, time, partial, minBand, grid, valueW, edge }: CatFit) {
  const lw = widest(time ? [] : cats), n = cats.length;
  return ({ width, height }: Box) => {
    const len = Math.max(1, hz ? height - grid.top - grid.bottom - 24 : width - valueW - grid.right - 8), slider = !!w.style?.zoom && !hz && n > 2;
    const cap = Math.max(1, Math.floor(len / minBand)), scroll = !edge && w.style?.scroll !== false && n > cap, on = scroll || slider;
    const band = len / Math.max(1, (scroll ? cap : n) - (edge && n > 1 ? 1 : 0));
    let axisLabel: Record<string, any>, extra = 0;
    if (time && !hz) axisLabel = (on ? fullTicks(time, cats[0]?.length > 10 && cats[0].slice(0, 10) === cats.at(-1)!.slice(0, 10), partial) : timeTicks(cats, time, band, partial)).axisLabel;
    else if (hz) {
      const lim = Math.min(lw, Math.max(56, Math.floor(width * 0.3))), two = band >= 30;
      axisLabel = { formatter: (v: string) => (time ? periodText(v, time, new Set(cats.map(x => x.slice(0, 4))).size > 1) : lw <= lim ? v : (two && (wrap(v, lim) ?? wrap(clip(v, lim * 1.8), lim))) || clip(v, lim)), rotate: 0, interval: band >= 14 ? 0 : 'auto', lineHeight: 14 };
    } else {
      const rows = band >= 36 ? cats.map(c => wrap(c, band - 6, 3)) : [], fits = rows.length > 0 && rows.every(r => r != null), tilt = lw > band - 6 && !fits;
      // 倾斜的名称最多占绘图区四成高，矮的图里多省略几个字，给柱子留出地方
      const long = Math.min(84, Math.max(44, (height - grid.top - grid.bottom) * 0.6));
      axisLabel = { formatter: (v: string) => (fits ? wrap(v, band - 6, 3)! : clip(v, tilt ? long : Math.max(lw, band))), rotate: tilt ? 40 : 0, interval: tilt && band >= 16 ? 0 : fits ? 0 : 'auto', lineHeight: 15 };
    }
    // 时间停在最近的一段，类别从第一个开始
    const from = time ? Math.max(0, n - cap) : 0, bar = { left: 8 + valueW, right: grid.right, bottom: grid.bottom };
    if (on) extra = slider ? 30 : 16;
    return {
      dataZoom: slider ? zoomBar(C, scroll ? from : 0, scroll ? from + cap - 1 : n - 1, bar) : scroll ? scrollbar(C, hz ? 'yAxisIndex' : 'xAxisIndex', from, from + cap - 1, hz ? { right: 2, top: grid.top, bottom: grid.bottom + 4 } : bar) : [],
      grid: hz ? { right: grid.right + (scroll ? 14 : 0) } : { bottom: grid.bottom + extra },
      [hz ? 'yAxis' : 'xAxis']: { axisLabel }
    };
  };
}

/** 折线上孤立的点（前后都没有数据）不画圆点就看不见；有数据的点不超过 few 个时也画圆点 */
export const needSymbols = (vals: (number | null | undefined)[], few = 12) => {
  const ok = vals.map(finite), n = ok.filter(Boolean).length;
  return (n > 0 && n <= few) || ok.some((x, i) => x && !ok[i - 1] && !ok[i + 1]);
};
/** 孤立的点没有线连着，画成实心、大一些的圆点 */
export const lonely = (vals: (number | null)[], color: string) => vals.map((v, i) => (finite(v) && !finite(vals[i - 1]) && !finite(vals[i + 1]) ? { value: v, symbol: 'circle', symbolSize: 8, itemStyle: { color } } : v));

export interface Rect { x: number; y: number; width: number; height: number }
const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
/**
 * 散点的名称：默认在点的上方；超出绘图区，或压住固定的文字（四角的象限名称）、别的点、前面已经放好的名称时，依次换到下方、右侧、左侧。
 * 都会压住时选绘图区里压得最少的位置，都超出绘图区才留在上方。最后还叠在一起的名称由 hideOverlap 隐藏。
 * 位置从点的位置算，不用名称当前的位置：重新布局时名称可能还带着上一次的偏移。
 * dots 是每个点的数值和大小：知道两个点画在哪以后，其余的点在哪都能算出来。
 */
export function placeLabel(plot: Rect, blocked: Rect[], dots: { x: number; y: number; size: number }[] = []) {
  const at = new Map<number, Rect>(), put = new Map<number, Rect>();
  const scale = (k: 'x' | 'y') => {
    const mid = (r: Rect) => (k === 'x' ? r.x + r.width / 2 : r.y + r.height / 2), [i, a] = [...at][0] ?? [], other = [...at].find(([j]) => dots[j][k] !== dots[i!][k]);
    if (!a || !other) return null;
    const per = (mid(other[1]) - mid(a)) / (dots[other[0]][k] - dots[i!][k]);
    return (v: number) => mid(a) + (v - dots[i!][k]) * per;
  };
  return (p: { rect: Rect; labelRect: Rect; dataIndex?: number }) => {
    const i = dots[p.dataIndex!] ? p.dataIndex! : -1, r = p.rect, { width: w, height: h } = p.labelRect, cy = r.y + r.height / 2;
    if (i === 0) { at.clear(); put.clear(); }
    if (i >= 0) at.set(i, r);
    const sx = scale('x'), sy = scale('y'), around = sx && sy ? dots.map(o => ({ x: sx(o.x) - o.size / 2, y: sy(o.y) - o.size / 2, width: o.size, height: o.size })) : [...at.values()];
    const avoid = [...blocked, ...put.values(), ...around], top = { x: r.x + r.width / 2 - w / 2, y: r.y - 5 - h };
    const inside = [top, { x: top.x, y: r.y + r.height + 5 }, { x: r.x + r.width + 5, y: cy - h / 2 }, { x: r.x - 5 - w, y: cy - h / 2 }]
      .filter(s => s.x >= plot.x && s.y >= plot.y && s.x + w <= plot.x + plot.width && s.y + h <= plot.y + plot.height)
      .map(s => ({ ...s, cost: avoid.reduce((a, b) => a + overlap({ ...s, width: w, height: h }, b), 0) }));
    const s = inside.find(s => !s.cost) ?? inside.sort((a, b) => a.cost - b.cost)[0] ?? top;
    if (i >= 0) put.set(i, { x: s.x, y: s.y, width: w, height: h });
    return { hideOverlap: true, dx: s.x - top.x, dy: s.y - top.y };
  };
}
