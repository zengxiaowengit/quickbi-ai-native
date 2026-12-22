import type { DocKey, DocMeta, Grain, PresetKey, Range } from './types';

/** 业务错误：消息直接展示给人，也原样返回给 AI，所以要写清楚可用的取值，方便自我修正。status 是对应的 HTTP 状态码 */
export class BIError extends Error {
  override name = 'BIError';
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
/** 保存冲突：别人已经改过这些文档。docs 是它们的最新修改信息 */
export class ConflictError extends BIError {
  override name = 'ConflictError';
  readonly docs: (DocMeta & { key: DocKey })[];
  constructor(message: string, docs: (DocMeta & { key: DocKey })[] = []) { super(message, 409); this.docs = docs; }
}
/** 用 function 声明，TypeScript 才能据此收窄类型 */
export function fail(message: string): never {
  throw new BIError(message);
}

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const clone = <T>(o: T): T => JSON.parse(JSON.stringify(o));
export const list = (xs: Iterable<string>, max = 60) => {
  const a = [...xs];
  return a.slice(0, max).join('、') + (a.length > max ? ` 等 ${a.length} 项` : '');
};

// ———————————————————— 日期（YYYY-MM-DD 字符串，按本地日历计算） ————————————————————

const pad = (n: number) => String(n).padStart(2, '0');
export const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDay = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
export const addDays = (s: string, n: number) => {
  const d = parseDay(s);
  d.setDate(d.getDate() + n);
  return iso(d);
};
/** 加减整年，2 月 29 日落到 2 月 28 日 */
export const addYears = (s: string, n: number) => {
  const [y, m, d] = s.split('-').map(Number);
  return `${y + n}-${pad(m)}-${pad(Math.min(d, new Date(y + n, m, 0).getDate()))}`;
};
export const spanDays = (r: Range) => Math.round((parseDay(r.to).getTime() - parseDay(r.from).getTime()) / 864e5) + 1;
export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && iso(parseDay(s)) === s;
/** 所在周的周一 */
export const weekStart = (s: string) => {
  const d = parseDay(s);
  return addDays(s, -((d.getDay() + 6) % 7));
};
/** 加减月份，日期超出当月天数时落到月末 */
export const addMonths = (s: string, n: number) => {
  const [y, m, d] = s.split('-').map(Number), t = new Date(y, m - 1 + n, 1), last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(Math.min(d, last))}`;
};
export const monthEnd = (s: string) => { const [y, m] = s.split('-').map(Number); return iso(new Date(y, m, 0)); };

/** 从细到粗 */
export const GRAINS: Grain[] = ['minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];
export const GRAIN_NAME: Record<Grain, string> = { minute: '分钟', hour: '小时', day: '日', week: '周', month: '月', quarter: '季', year: '年' };
export const isWeekend = (day: string) => [0, 6].includes(parseDay(day).getDay());
/** 日期所在的时间点。日 YYYY-MM-DD，周为当周周一，月 YYYY-MM，季 YYYY-Q1，年 YYYY。小时和分钟要用 timeField，这里按日处理 */
export function periodOf(day: string, g: Grain): string {
  if (g === 'week') return weekStart(day);
  if (g === 'month') return day.slice(0, 7);
  if (g === 'quarter') return `${day.slice(0, 4)}-Q${Math.ceil(+day.slice(5, 7) / 3)}`;
  if (g === 'year') return day.slice(0, 4);
  return day;
}
/** 时间点覆盖的日期区间 */
export function periodRange(v: string, g: Grain): { from: string; to: string } {
  if (g === 'year') return { from: `${v}-01-01`, to: `${v}-12-31` };
  if (g === 'quarter') { const y = v.slice(0, 4), q = +v.slice(6), from = `${y}-${pad(q * 3 - 2)}-01`; return { from, to: monthEnd(addMonths(from, 2)) }; }
  if (g === 'month') return { from: `${v}-01`, to: monthEnd(`${v}-01`) };
  if (g === 'week') return { from: v, to: addDays(v, 6) };
  return { from: v.slice(0, 10), to: v.slice(0, 10) };
}
/** 前后第 n 个时间点 */
export function shiftPeriod(v: string, g: Grain, n: number): string {
  if (g === 'minute' || g === 'hour') {
    const d = parseDay(v.slice(0, 10));
    d.setHours(+v.slice(11, 13), +v.slice(14, 16) + (g === 'minute' ? n : n * 60));
    return `${iso(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const from = periodRange(v, g).from;
  if (g === 'day' || g === 'week') return addDays(from, g === 'day' ? n : n * 7);
  return periodOf(addMonths(from, n * { month: 1, quarter: 3, year: 12 }[g]), g);
}
/** 去年同期的时间点；周按 52 周前对齐 */
export const lastYearOf = (v: string, g: Grain) =>
  g === 'week' ? addDays(v, -364) : g === 'minute' || g === 'hour' ? addYears(v.slice(0, 10), -1) + v.slice(10) : g === 'day' ? addYears(v, -1) : `${+v.slice(0, 4) - 1}${v.slice(4)}`;
/** 区间内的全部时间点。时间轴按它补齐，没有数据的点显示为空，不会被跳过 */
export function periods(r: Range, g: Grain, max = 1500): string[] {
  const out: string[] = [];
  if (g === 'minute' || g === 'hour') {
    const end = `${r.to} 23:59`;
    for (let v = `${r.from} 00:00`; v <= end && out.length < max; v = shiftPeriod(v, g, 1)) out.push(v);
    return out;
  }
  const last = periodOf(r.to, g);
  for (let v = periodOf(r.from, g); v <= last && out.length < max; v = shiftPeriod(v, g, 1)) out.push(v);
  return out;
}

export const PRESETS: Record<PresetKey, string> = {
  last1: '最近一个数据日', last7: '最近 7 天', last30: '最近 30 天', last90: '最近 90 天', week: '本周', month: '本月', lastMonth: '上月',
  quarter: '本季度', lastQuarter: '上季度', year: '本年', lastYear: '去年', last12m: '最近 12 个月', last365: '最近一年', all: '全部'
};

/** 快捷区间，以数据的最后一天为“今天”。first 是数据的第一天，只有 all 用到 */
export function presetRange(p: PresetKey, last: string, first = '2000-01-01'): Range {
  const m1 = `${last.slice(0, 7)}-01`, q1 = periodRange(periodOf(last, 'quarter'), 'quarter').from, y = last.slice(0, 4);
  const [from, to = last] = ({
    last1: [last], last7: [addDays(last, -6)], last30: [addDays(last, -29)], last90: [addDays(last, -89)],
    week: [weekStart(last)], month: [m1], quarter: [q1], year: [`${y}-01-01`],
    lastMonth: [addMonths(m1, -1), addDays(m1, -1)], lastQuarter: [addMonths(q1, -3), addDays(q1, -1)], lastYear: [`${+y - 1}-01-01`, `${+y - 1}-12-31`],
    last12m: [addMonths(m1, -11)], last365: [addDays(addYears(last, -1), 1)], all: [first]
  } satisfies Record<PresetKey, string[]>)[p];
  return { from, to, preset: p };
}

// ———————————————————— 数字格式（中文习惯：万 / 亿） ————————————————————

export const num = (v: number | null | undefined, d = 2): string => {
  if (v == null || !isFinite(v)) return '--';
  const a = Math.abs(v), f = (x: number) => x.toFixed(d).replace(/\.?0+$/, '');
  // 很小的非零值保留两位有效数字，不显示成 0
  if (a > 0 && a < 0.5 * 10 ** -d) return String(+v.toPrecision(2));
  return a >= 1e12 ? f(v / 1e12) + '万亿' : a >= 1e8 ? f(v / 1e8) + '亿' : a >= 1e4 ? f(v / 1e4) + '万' : a >= 1000 ? Math.round(v).toLocaleString('zh-CN') : f(v);
};
/** 紧凑写法，用在热力图格子等放不下长数字的地方：最多 1 位小数，换算后 ≥ 100 时不带小数（3228.8万 → 3229万） */
export const short = (v: number | null | undefined): string => {
  if (v == null || !isFinite(v)) return '--';
  const a = Math.abs(v), [s, u] = a >= 1e12 ? [1e12, '万亿'] : a >= 1e8 ? [1e8, '亿'] : a >= 1e4 ? [1e4, '万'] : [1, ''], x = v / s;
  return Math.abs(x) >= 100 ? (u ? Math.round(x) + u : Math.round(x).toLocaleString('zh-CN')) : num(v, 1);
};
export const pct = (v: number | null | undefined, d = 1) => (v == null || !isFinite(v) ? '--' : (v * 100).toFixed(d) + '%');
export const growth = (a: number, b: number | null | undefined) => (b ? (a - b) / Math.abs(b) : null);
