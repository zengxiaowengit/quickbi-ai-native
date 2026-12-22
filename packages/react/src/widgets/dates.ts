// 时间点的中文写法。数据里的时间点是 2026-06、2026-06-18 这样的字符串，显示时换成“2026年6月”“6月18日”“第25周（6/15–6/21）”。
import { addDays, parseDay, periodOf, periodRange, shiftPeriod, spanDays, type Grain, type Range } from '@anbi/core';

const RE: Record<Grain, RegExp> = { minute: /^\d{4}-\d\d-\d\d \d\d:\d\d/, hour: /^\d{4}-\d\d-\d\d \d\d:\d\d/, day: /^\d{4}-\d\d-\d\d$/, week: /^\d{4}-\d\d-\d\d$/, month: /^\d{4}-\d\d$/, quarter: /^\d{4}-Q[1-4]$/, year: /^\d{4}$/ };
const QUARTER = ['一', '二', '三', '四'], WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];
/** 6月18日 */
export const dayText = (s: string) => `${+s.slice(5, 7)}月${+s.slice(8, 10)}日`;
/** 6/18 */
export const slash = (s: string) => `${+s.slice(5, 7)}/${+s.slice(8, 10)}`;
/** 当年第几周：周一到周日为一周，1 月 4 日所在的是第 1 周（国家标准 GB/T 7408）。返回 [年, 周] */
export function weekOf(monday: string): [number, number] {
  const mid = addDays(monday, 3), y = +mid.slice(0, 4);
  return [y, Math.floor((parseDay(mid).getTime() - new Date(y, 0, 1).getTime()) / 864e5 / 7 + 0.01) + 1];
}
const weekSpan = (v: string) => `${slash(v)}–${slash(addDays(v, 6))}`;

/** 完整写法，用在提示框、表格里。认不出的原样返回 */
export function periodText(v: unknown, g: Grain, year = true): string {
  const s = String(v ?? '');
  if (!RE[g].test(s)) return s;
  const y = year ? `${s.slice(0, 4)}年` : '';
  if (g === 'year') return `${s}年`;
  if (g === 'quarter') return `${y}${QUARTER[+s.slice(6) - 1]}季度`;
  if (g === 'month') return `${y}${+s.slice(5)}月`;
  if (g === 'week') { const [wy, n] = weekOf(s); return `${year ? `${wy}年` : ''}第${n}周（${weekSpan(s)}）`; }
  return g === 'day' ? `${y}${dayText(s)}` : `${y}${dayText(s)} ${s.slice(11, 16)}`;
}
/** 提示框标题：按日看时带上星期 */
export const periodTitle = (v: string, g: Grain) => (g === 'day' && RE.day.test(v) ? `${periodText(v, g)} 周${WEEKDAY[parseDay(v).getDay()]}` : periodText(v, g));

/** 坐标轴上的写法：第一行是这一期，第二行是它所在的年（或日期），只在变化时写一次。week 的第二行是起止日期，每个刻度都写 */
export function axisParts(xs: string[], g: Grain): { main(v: string): string; group(v: string): string; each: boolean } {
  const many = (n: number) => new Set(xs.map(x => x.slice(0, n))).size > 1, none = () => '';
  if (g === 'minute' || g === 'hour') return { main: v => v.slice(11, 16), group: many(10) ? dayText : none, each: false };
  if (g === 'week') return { main: v => `第${weekOf(v)[1]}周`, group: weekSpan, each: true };
  if (g === 'year') return { main: v => `${v}年`, group: none, each: false };
  return { main: v => periodText(v, g, false), group: many(4) ? v => `${v.slice(0, 4)}年` : none, each: false };
}

/** 日期区间：2026/1/1–2026/6/18，同一年时后面省略年份 */
export const rangeText = (r: Range) => { const f = (s: string) => `${s.slice(0, 4)}/${slash(s)}`; return r.from === r.to ? f(r.from) : `${f(r.from)}–${r.from.slice(0, 4) === r.to.slice(0, 4) ? slash(r.to) : f(r.to)}`; };

/**
 * 环比是和谁比：从月初（季初、年初）开始的区间说“比上月同期”，整月说“比上月”；一天说“比前一天”；其余说“比前 N 天”。
 * now 是当前区间，was 是对比区间；until 表示实时数据只比到同一时刻。
 */
export function popText(now: Range, was: Range, until = false): string {
  const n = spanDays(now);
  if (n === 1) { const day = was.to === addDays(now.from, -1) ? '前一天' : ` ${slash(was.to)}`; return `比${day}${until ? `${day[0] === ' ' ? ' ' : ''}同一时刻` : ''}`; }
  for (const [g, name] of [['month', '上月'], ['quarter', '上季度'], ['year', '去年']] as const) {
    const v = periodOf(now.from, g), p = periodRange(v, g);
    if (now.from === p.from && now.to <= p.to && was.from === periodRange(shiftPeriod(v, g, -1), g).from) return `比${name}${now.to === p.to ? '' : '同期'}`;
  }
  return `比前 ${n} 天`;
}
