// 日历面板的计算：按日、周、月、季、年选时间，都换算成起止日期。界面只管画，这里可以单独测试。
import { addDays, addMonths, GRAIN_NAME, monthEnd, parseDay, periodOf, periodRange, PRESETS, spanDays, weekStart, type DateInfo, type PresetKey, type Range } from '@anbi/core';

export type PickGrain = 'day' | 'week' | 'month' | 'quarter' | 'year';
export const PICK_GRAINS: PickGrain[] = ['day', 'week', 'month', 'quarter', 'year'];
/** 日历里的一格。off：数据里没有这段时间，不能选 */
export interface Cell { key: string; label: string; from: string; to: string; off: boolean; /** 不属于这个月，占位用 */ out?: boolean }

const CN = ['一', '二', '三', '四'];
export const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const md = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8)}`;
/** 时间点的中文说法 */
export function periodName(v: string, g: PickGrain): string {
  if (g === 'year') return `${v}年`;
  if (g === 'quarter') return `${v.slice(0, 4)}年${CN[+v.slice(6) - 1]}季度`;
  if (g === 'month') return `${v.slice(0, 4)}年${+v.slice(5)}月`;
  if (g === 'week') return `${v.slice(0, 4)}年 ${md(v)}–${md(addDays(v, 6))}`;
  return v;
}
const cell = (key: string, g: PickGrain, label: string, info: DateInfo, out?: boolean): Cell => { const r = periodRange(key, g); return { key, label, ...r, off: r.to < info.from || r.from > info.to, ...(out && { out }) }; };

/** 一个月的日历，周一开头，固定 6 行，翻月时高度不跳 */
export function monthGrid(ym: string, info: DateInfo): Cell[][] {
  const first = weekStart(`${ym}-01`);
  return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => { const v = addDays(first, w * 7 + d); return cell(v, 'day', String(+v.slice(8)), info, v.slice(0, 7) !== ym); }));
}
/** 一年里的月或季 */
export const yearGrid = (y: string, g: 'month' | 'quarter', info: DateInfo): Cell[] =>
  Array.from({ length: g === 'month' ? 12 : 4 }, (_, i) => cell(g === 'month' ? `${y}-${String(i + 1).padStart(2, '0')}` : `${y}-Q${i + 1}`, g, g === 'month' ? `${i + 1}月` : `${CN[i]}季度`, info));
/** 数据覆盖的年份，至少 12 格 */
export function years(info: DateInfo): Cell[] {
  const last = +info.to.slice(0, 4), first = Math.min(+info.from.slice(0, 4), last - 11);
  return Array.from({ length: last - first + 1 }, (_, i) => cell(String(first + i), 'year', `${first + i}年`, info));
}

/** 起止日期截到有数据的范围里 */
export const clampRange = (r: { from: string; to: string }, info: DateInfo): Range => ({ from: r.from < info.from ? info.from : r.from, to: r.to > info.to ? info.to : r.to });
/** 选中一格：没有起点时选这一格；有起点时选两格之间的一段，先点后点都行 */
export const pickRange = (anchor: string | null, key: string, g: PickGrain, info: DateInfo): Range => {
  const a = periodRange(anchor ?? key, g), b = periodRange(key, g);
  return clampRange({ from: a.from < b.from ? a.from : b.from, to: a.to > b.to ? a.to : b.to }, info);
};
/** 方向键移动焦点：左右一格，上下一行；不走出有数据的范围 */
export function moveFocus(key: string, g: PickGrain, by: 'left' | 'right' | 'up' | 'down' | 'prev' | 'next' | 'home' | 'end', info: DateInfo): string {
  const d = periodRange(key, g).from, row = { day: 7, week: 1, month: 4, quarter: 4, year: 4 }[g], n = { left: -1, right: 1, up: -row, down: row, prev: 0, next: 0, home: 0, end: 0 }[by];
  let t = d;
  if (by === 'prev' || by === 'next') { const s = by === 'prev' ? -1 : 1; t = addMonths(d, s * (g === 'day' || g === 'week' ? 1 : g === 'year' ? 48 : 12)); }
  else if (by === 'home') t = g === 'day' ? weekStart(d) : `${d.slice(0, 4)}-01-01`;
  else if (by === 'end') t = g === 'day' ? addDays(weekStart(d), 6) : `${d.slice(0, 4)}-12-31`;
  else t = g === 'day' ? addDays(d, n) : g === 'week' ? addDays(d, n * 7) : addMonths(d, n * { month: 1, quarter: 3, year: 12 }[g]);
  const lo = periodOf(info.from, g), hi = periodOf(info.to, g), k = periodOf(t, g);
  return k < lo ? lo : k > hi ? hi : k;
}

/** 区间是不是正好由整的周、月、季、年组成（结尾截到数据截止日也算） */
export function whole(r: { from: string; to: string }, g: PickGrain, info?: DateInfo): boolean {
  if (g === 'day') return true;
  const a = periodRange(periodOf(r.from, g), g), b = periodRange(periodOf(r.to, g), g);
  return (r.from === a.from || r.from === info?.from) && (r.to === b.to || r.to === info?.to);
}
/** 区间的说法：按月选时是“2026年1月 – 3月”，按日就是起止日期 */
export function rangeName(r: { from: string; to: string }, g: PickGrain = 'day', info?: DateInfo): string {
  if (g === 'day' || !whole(r, g, info)) return r.from === r.to ? r.from : `${r.from} 至 ${r.to.slice(0, 4) === r.from.slice(0, 4) ? r.to.slice(5) : r.to}`;
  const a = periodOf(r.from, g), b = periodOf(r.to, g), x = periodName(a, g), y = periodName(b, g);
  return a === b ? x : `${x} – ${g !== 'year' && a.slice(0, 4) === b.slice(0, 4) ? y.replace(/^\d{4}年\s?/, '') : y}`;
}
export const rangeDays = (r: { from: string; to: string }) => `${spanDays(r as Range)} 天`;

/** 快捷区间，按意思分组。按月、季、年选的控件只给对得上整月、整季、整年的 */
export function presetGroups(g: PickGrain, realtime = false): { title: string; keys: PresetKey[] }[] {
  const all: [string, PresetKey[]][] = g === 'day' ? [['最近', ['last1', 'last7', 'last30', 'last90', 'last12m', 'last365']], ['本期', ['week', 'month', 'quarter', 'year']], ['上期', ['lastMonth', 'lastQuarter', 'lastYear']], ['全部', ['all']]]
    : g === 'week' ? [['本期', ['week']], ['全部', ['all']]]
    : g === 'month' ? [['最近', ['last12m']], ['本期', ['month', 'quarter', 'year']], ['上期', ['lastMonth', 'lastQuarter', 'lastYear']], ['全部', ['all']]]
    : g === 'quarter' ? [['本期', ['quarter', 'year']], ['上期', ['lastQuarter', 'lastYear']], ['全部', ['all']]] : [['本期', ['year']], ['上期', ['lastYear']], ['全部', ['all']]];
  return (realtime ? all.map(([t, ks]): [string, PresetKey[]] => [t, ks.filter(k => k !== 'all')]) : all).filter(([, ks]) => ks.length).map(([title, keys]) => ({ title, keys }));
}
export const presetName = (k: PresetKey, realtime = false) => (realtime && k === 'last1' ? '今天' : PRESETS[k]);

/** 手写的日期：2026-6-1、2026/06/01、20260601 都认，写错返回 null */
export function parseTyped(s: string): string | null {
  const m = s.trim().match(/^(\d{4})[-/.年]?(\d{1,2})[-/.月]?(\d{1,2})日?$/);
  if (!m) return null;
  const v = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`, d = parseDay(v);
  return d.getMonth() + 1 === +m[2] && d.getDate() === +m[3] ? v : null;
}
export const shiftMonth = (ym: string, n: number) => addMonths(`${ym}-01`, n).slice(0, 7);
/** 打开面板时左边显示哪个月：让结束日期落在右边那个月，两个月都看得到 */
export const firstMonth = (r: { from: string; to: string }, two: boolean) => { const a = r.from.slice(0, 7), b = r.to.slice(0, 7); return !two || a === b ? (two ? shiftMonth(b, -1) : b) : shiftMonth(b, -1); };
export const GRAIN_TABS = PICK_GRAINS.map(g => [g, `按${GRAIN_NAME[g]}`] as const);
export { monthEnd };
