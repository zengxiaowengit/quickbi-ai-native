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
/** 区间内的全部时间点：日、周（当周周一）、月 YYYY-MM。时间轴按它补齐，没有数据的点显示为空，不会被跳过 */
export function periods(r: Range, g: Grain, max = 1000): string[] {
  const out: string[] = [];
  if (g === 'month') {
    let y = +r.from.slice(0, 4), m = +r.from.slice(5, 7);
    for (let k = r.from.slice(0, 7); k <= r.to.slice(0, 7) && out.length < max; k = `${y}-${pad(m)}`) {
      out.push(k);
      if (++m > 12) { m = 1; y++; }
    }
    return out;
  }
  for (let d = g === 'week' ? weekStart(r.from) : r.from; d <= r.to && out.length < max; d = addDays(d, g === 'week' ? 7 : 1)) out.push(d);
  return out;
}

export const PRESETS: Record<PresetKey, string> = {
  last7: '最近 7 天', last30: '最近 30 天', last90: '最近 90 天',
  month: '本月', quarter: '本季度', year: '本年', last365: '最近一年'
};

/** 快捷区间，以数据的最后一天为“今天” */
export function presetRange(p: PresetKey, last: string): Range {
  const [y, m] = last.split('-').map(Number);
  const from = {
    last7: addDays(last, -6), last30: addDays(last, -29), last90: addDays(last, -89),
    month: `${y}-${pad(m)}-01`, quarter: `${y}-${pad(m - ((m - 1) % 3))}-01`, year: `${y}-01-01`,
    last365: addDays(addYears(last, -1), 1)
  }[p];
  return { from, to: last, preset: p };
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
