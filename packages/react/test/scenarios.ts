// 边界场景：一个按明细行现算的内存数据源，加上每个场景一套数据集和看板（看板里放全部图表类型和主要的写法）。
// 单元测试（edge.test.ts）和截图页（examples/sales-demo/test/gallery.html）共用这份数据。
import { addDays, createEngine, periodOf, type BIConfig, type Dataset, type DataSource, type Grain, type Row, type WidgetDef } from '@anbi/core';
import type { Colors } from '../src/theme';

export interface Fact { day: string; /** 实时场景：HH:MM */ time?: string; region: string; channel: string; amt: number; cnt: number; profit: number }

/** 数据集的日期范围；默认时间区间“今年”= 2026-01-01 至 2026-12-15，同比是 2025 年同期 */
export const FROM = '2025-01-01', TO = '2026-12-15';
const REGIONS = ['华东', '华南', '华北', '华中', '西南', '西北', '东北'], CHANNELS = ['门店', '线上', '经销', '企业'];
const day = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}-10`;
const grid = (years: number[], months: number[], regions: string[], channels: string[], v: (y: number, m: number, r: number, c: number) => Omit<Fact, 'day' | 'region' | 'channel'> | null) =>
  years.flatMap(y => months.flatMap(m => regions.flatMap((region, r) => channels.flatMap((channel, c) => { const x = v(y, m, r, c); return x ? [{ day: day(y, m), region, channel, ...x }] : []; }))));
const M12 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const normal = (y: number, m: number, r: number, c: number) => {
  const amt = Math.round(820000 * (1 - r * 0.11) * (1 - c * 0.2) * (0.85 + 0.03 * m) * (y === 2026 ? 1.12 : 1));
  return { amt, cnt: Math.round(amt / 360), profit: Math.round(amt * (0.08 + 0.02 * ((r + c) % 4))) };
};

export interface Scenario { id: string; title: string; desc: string; facts: Fact[]; channels?: string[]; /** 实时表：有分钟，只看最近一天 */ live?: boolean }
export const SCENARIOS: Scenario[] = [
  { id: 'normal', title: '正常数据', desc: '7 个区域 × 4 个渠道 × 两年逐月数据，作为对照', facts: grid([2025, 2026], M12, REGIONS, CHANNELS, normal) },
  { id: 'empty', title: '没有数据', desc: '数据集有日期范围，但区间内一行数据都没有', facts: [] },
  { id: 'single', title: '只有一条', desc: '整个区间只有一天、一个区域、一个渠道有数据；没有去年同期', facts: [{ day: '2026-12-10', region: '华东', channel: '门店', amt: 4371800, cnt: 1200, profit: 520000 }] },
  { id: 'flat', title: '数值全部相同', desc: '3 个区域 × 3 个月，每个格子的数值都一样，同比都是 0', facts: grid([2025, 2026], [10, 11, 12], REGIONS.slice(0, 3), CHANNELS.slice(0, 1), () => ({ amt: 100000, cnt: 100, profit: 10000 })) },
  {
    id: 'negative', title: '有正有负', desc: '退款冲抵后部分区域金额为负、有的为 0，利润有正有负',
    facts: grid([2025, 2026], M12, REGIONS.slice(0, 6), CHANNELS.slice(0, 2), (y, _m, r, c) => {
      const amt = [52000, -12000, 8600, -3000, 26000, 0][r] * (c ? 0.5 : 1) * (y === 2026 ? 1 : 0.8);
      return { amt, cnt: Math.abs(Math.round(amt / 100)), profit: Math.round(amt * 0.3 - 4000) };
    })
  },
  { id: 'zeros', title: '全部为 0', desc: '有行但金额、订单数、利润都是 0，比率指标的分母为 0', facts: grid([2025, 2026], M12, REGIONS.slice(0, 5), CHANNELS, () => ({ amt: 0, cnt: 0, profit: 0 })) },
  {
    id: 'many', title: '类别很多、名称很长', desc: '40 个营业部，名称很长；8 个渠道', channels: ['门店', '线上', '经销', '企业', '团购', '直播', '小程序', '分销'],
    facts: grid([2025, 2026], M12, Array.from({ length: 40 }, (_, i) => `华东大区·上海浦东新区第${i + 1}营业部`), ['门店', '线上', '经销', '企业', '团购', '直播', '小程序', '分销'], (_y, m, r, c) => {
      const amt = Math.round(5e6 / (r + 1) / (c + 1) * (0.9 + 0.02 * m));
      return { amt, cnt: Math.round(amt / 300) + 1, profit: Math.round(amt * (0.05 + (r % 7) * 0.02)) };
    })
  },
  {
    id: 'huge', title: '极大和极小的数', desc: '金额从万亿级到 0.0003 混在一起', facts: grid([2025, 2026], [11, 12], REGIONS.slice(0, 5), CHANNELS.slice(0, 1), (y, _m, r) => {
      const amt = [1.2e12, 3.4e11, 5.6e9, 0.0003, 120][r] * (y === 2026 ? 1 : 0.5);
      return { amt, cnt: r === 3 ? 1 : Math.round(amt / 1e3) + 1, profit: amt * 0.1 };
    })
  },
  {
    id: 'sparse', title: '时间上有缺口', desc: '只有 1、2、5、8、9、10、12 月有数据，5 月和 12 月前后都没有数据；部分区域缺月',
    facts: grid([2026], [1, 2, 5, 8, 9, 10, 12], REGIONS, CHANNELS.slice(0, 2), (y, m, r, c) => ((r + m) % 4 === 0 ? null : normal(y, m, r, c)))
  },
  {
    id: 'live', title: '实时分钟数据', desc: '近 10 个交易日，每分钟一行，有午休和夜间的空档；最后一天到 14:26', live: true, channels: CHANNELS.slice(0, 2),
    facts: Array.from({ length: 14 }, (_, i) => addDays(TO, i - 13)).filter(d => new Date(d).getUTCDay() % 6).flatMap((d, k) => [[570, 690], [780, 900]].flatMap(([a, b]) => Array.from({ length: b - a }, (_, i) => a + i)).filter(t => d !== TO || t <= 866).flatMap(t => {
      const time = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`, wave = 1 + 0.35 * Math.sin(t / 37 + k) + 0.12 * Math.sin(t / 5) + (t < 590 ? 0.8 : 0);
      return CHANNELS.slice(0, 2).map((channel, c) => ({ day: d, time, region: REGIONS[(t + c) % 5], channel, amt: Math.round(42000 * wave * (1 - c * 0.45)), cnt: Math.round(60 * wave), profit: Math.round(3800 * wave * (c ? 0.7 : 1)) }));
    }))
  },
  {
    id: 'thousands', title: '三千个类别', desc: '3000 个客户，只有今年两个月的数据：看滚动、合并和表格是否流畅',
    facts: Array.from({ length: 3000 }, (_, i) => i).flatMap(i => [11, 12].map(m => { const amt = Math.round(3e6 / (i + 3) + (i % 17) * 40 + m); return { day: day(2026, m), region: `客户${String(i + 1).padStart(4, '0')}`, channel: CHANNELS[i % 4], amt, cnt: (i % 9) + 1, profit: Math.round(amt * (0.02 + (i % 11) * 0.01)) }; }))
  },
  { id: 'noprev', title: '没有去年同期', desc: '只有今年的数据：同比、目标完成率都算不出来', facts: grid([2026], M12, REGIONS, CHANNELS, normal) }
];

/** 每个场景看板里的组件：全部图表类型，有几种写法的都写上 */
export const WIDGETS: WidgetDef[] = [
  { id: 'kpi', type: 'kpi', title: '指标卡', w: 12, h: 160, measures: ['amt', 'profit', 'rate', 'cnt'] },
  { id: 'kpi6', type: 'kpi', title: '指标卡（六个指标、累计）', w: 6, h: 300, measures: ['amt', 'profit', 'rate', 'cnt', 'price', 'back'], calc: [{ fn: 'mtd', m: 'amt' }] },
  { id: 'gauge', type: 'gauge', title: '仪表盘（目标 = 去年同期 × 1.1）', w: 3, h: 300, measures: ['amt'] },
  { id: 'gauger', type: 'gauge', title: '仪表盘（比率）', w: 3, h: 300, measures: ['rate'] },
  { id: 'trend', type: 'trend', title: '趋势图', w: 6, h: 300, measures: ['amt'], style: { marks: true } },
  { id: 'trend2', type: 'trend', title: '趋势图（两个指标，去年同期）', w: 6, h: 300, measures: ['amt', 'profit'], lastYear: true },
  { id: 'trends', type: 'trend', title: '趋势图（按渠道）', w: 6, h: 300, measures: ['amt'], series: 'channel' },
  { id: 'trendz', type: 'trend', title: '趋势图（年累计、缩略轴）', w: 6, h: 300, measures: ['amt'], calc: [{ fn: 'ytd' }], lastYear: false, style: { zoom: true } },
  { id: 'area1', type: 'area', title: '面积图', w: 6, h: 300, measures: ['amt'] },
  { id: 'area', type: 'area', title: '堆积面积图', w: 6, h: 300, series: 'channel', measures: ['amt'] },
  { id: 'areap', type: 'area', title: '堆积面积图（占比）', w: 6, h: 300, series: 'channel', measures: ['amt'], percent: true },
  { id: 'bar', type: 'bar', title: '柱图', w: 6, h: 300, dims: ['region'], measures: ['amt'], link: true },
  { id: 'bar2', type: 'bar', title: '柱图（两个指标）', w: 6, h: 300, dims: ['region'], measures: ['amt', 'profit'] },
  { id: 'bars', type: 'bar', title: '柱图（按渠道并排）', w: 6, h: 300, dims: ['region'], series: 'channel', measures: ['amt'] },
  { id: 'bart', type: 'bar', title: '柱图（按月）', w: 6, h: 300, dims: ['month'], measures: ['amt'], style: { labels: true, ref: { value: 'avg' } } },
  { id: 'barh', type: 'bar', title: '横向柱图', w: 6, h: 300, dims: ['region'], measures: ['amt'], horizontal: true, style: { labels: true } },
  { id: 'stack', type: 'stack', title: '堆积柱图', w: 6, h: 300, dims: ['region'], series: 'channel', measures: ['amt'], style: { labels: true } },
  { id: 'stackp', type: 'stack', title: '堆积柱图（占比）', w: 6, h: 300, dims: ['region'], series: 'channel', measures: ['amt'], percent: true, style: { labels: true } },
  { id: 'combo', type: 'combo', title: '组合图（按月，量和率）', w: 6, h: 300, dims: ['month'], measures: ['amt', 'rate'] },
  { id: 'combo2', type: 'combo', title: '组合图（同一种单位）', w: 6, h: 300, dims: ['region'], measures: ['amt', 'profit'] },
  { id: 'fall', type: 'waterfall', title: '瀑布图', w: 6, h: 300, dims: ['region'], measures: ['profit'] },
  { id: 'fallm', type: 'waterfall', title: '瀑布图（有增有减）', w: 6, h: 300, measures: ['amt', 'back', 'profit'] },
  { id: 'pie', type: 'pie', title: '环图', w: 4, h: 300, dims: ['region'], measures: ['amt'] },
  { id: 'rose', type: 'pie', title: '玫瑰图', w: 4, h: 300, dims: ['region'], measures: ['amt'], rose: true },
  { id: 'funnel', type: 'funnel', title: '漏斗图', w: 4, h: 300, dims: ['region'], measures: ['amt'] },
  { id: 'tree1', type: 'treemap', title: '矩形树图（一层）', w: 6, h: 300, dims: ['region'], measures: ['amt'] },
  { id: 'tree', type: 'treemap', title: '矩形树图（两层）', w: 6, h: 300, dims: ['channel', 'region'], measures: ['amt'] },
  { id: 'radar', type: 'radar', title: '雷达图（渠道 × 区域）', w: 4, h: 320, dims: ['region'], series: 'channel', measures: ['amt'] },
  { id: 'radarm', type: 'radar', title: '雷达图（各指标换算）', w: 4, h: 320, dims: ['channel'], measures: ['amt', 'cnt', 'profit', 'rate', 'price'] },
  { id: 'rank', type: 'rank', title: '排行榜', w: 4, h: 320, dims: ['region'], measures: ['amt'], calc: [{ fn: 'yoy' }] },
  { id: 'sankey', type: 'sankey', title: '桑基图', w: 12, h: 360, dims: ['region', 'channel'], measures: ['amt'] },
  { id: 'scatter', type: 'scatter', title: '四象限散点图', w: 6, h: 300, dims: ['region'], measures: ['amt', 'rate'] },
  { id: 'bubble', type: 'scatter', title: '气泡图', w: 6, h: 300, dims: ['region'], measures: ['amt', 'rate', 'cnt'] },
  { id: 'heat', type: 'heat', title: '热力图', w: 6, h: 300, dims: ['region'], measures: ['amt'] },
  { id: 'heats', type: 'heat', title: '热力图（区域 × 渠道）', w: 6, h: 300, dims: ['region'], series: 'channel', measures: ['rate'] },
  { id: 'goal', type: 'goal', title: '目标完成率', w: 6, h: 300, dims: ['region'], measures: ['amt'] },
  { id: 'goalt', type: 'goal', title: '目标完成率（目标在表里）', w: 6, h: 300, dims: ['region'], measures: ['amt'], target: 'plan' },
  { id: 'cross', type: 'cross', title: '交叉表', w: 12, dims: ['region'], cols: 'channel', measures: ['amt', 'rate'], bar: 'amt', calc: [{ m: 'amt', fn: 'yoy' }] },
  { id: 'tree2', type: 'cross', title: '交叉表（分层、小计）', w: 12, dims: ['channel', 'region', 'month'], measures: ['amt', 'profit', 'rate', 'back'], subtotal: true, collapse: 2, calc: [{ m: 'amt', fn: 'share' }] },
  { id: 'detail', type: 'detail', title: '明细表', w: 12, dims: ['day', 'region', 'channel'], measures: ['amt', 'cnt'] }
];

const datasetOf = (s: Scenario): Dataset => ({
  id: s.id, title: s.title, desc: s.desc, table: `edge.${s.id}`, dateField: 'day', ...(s.live && { realtime: true, timeField: 'time' }),
  dims: { region: { label: '区域' }, channel: { label: '渠道', values: s.channels ?? CHANNELS } },
  measures: {
    amt: { label: '金额', unit: '元' }, cnt: { label: '订单数', unit: '单', decimals: 0 }, profit: { label: '利润', unit: '元' }, back: { label: '退款', unit: '元' }, plan: { label: '金额目标', unit: '元' },
    rate: { label: '利润率', ratio: ['profit', 'amt'], format: 'percent' }, price: { label: '客单价', ratio: ['amt', 'cnt'], unit: '元/单' }
  }
});

export const edgeConfig: BIConfig = {
  menu: [{ id: 'edge', title: '边界场景', items: SCENARIOS.map(s => s.id) }],
  datasets: Object.fromEntries(SCENARIOS.map(s => [s.id, datasetOf(s)])),
  dashboards: Object.fromEntries(SCENARIOS.map(s => [s.id, { title: s.title, dataset: s.id, widgets: WIDGETS }])),
  published: {}
};

/** 内存数据源：按请求的维度对明细行分组汇总，语义和 SQL 一致（没有维度时总返回一行，空集合的合计为 null） */
export function createScenarioSource(list = SCENARIOS): DataSource {
  const sets = new Map(list.map(s => [s.id, s.facts]));
  const facts = (id: string) => sets.get(id) ?? (() => { throw new Error(`没有场景 ${id}`); })();
  // 退款是金额的 6%（负数），目标是金额的一个比例：不用每个场景都写
  const val = (f: Fact, k: string) => (k === 'hour' || k === 'minute' ? `${f.day} ${k === 'hour' ? `${f.time?.slice(0, 2)}:00` : f.time}` : ['day', 'week', 'month', 'quarter', 'year'].includes(k) ? periodOf(f.day, k as Grain) : k === 'back' ? -Math.round(f.amt * 0.06) : k === 'plan' ? Math.round(f.amt * (0.86 + (f.region.length + f.region.charCodeAt(1)) % 5 * 0.08)) : (f as unknown as Row)[k]);
  const BASE = ['amt', 'cnt', 'profit', 'back', 'plan'], RATIO: Record<string, [string, string]> = { rate: ['profit', 'amt'], price: ['amt', 'cnt'] };
  const keep = (id: string, r: { range: { from: string; to: string }; until?: string; filters: { field: string; values: string[] }[] }) =>
    facts(id).filter(f => f.day >= r.range.from && f.day <= r.range.to && (!r.until || !f.time || f.time <= r.until) && r.filters.every(x => x.values.includes(String(val(f, x.field)))));
  const total = (rows: Fact[], ms: string[]) => {
    const o: Row = {};
    for (const m of BASE) if (ms.includes(m) || ms.some(x => RATIO[x]?.includes(m))) o[m] = rows.length ? rows.reduce((s, f) => s + val(f, m), 0) : null;
    for (const m of ms) if (RATIO[m]) { const [a, b] = RATIO[m]; o[m] = o[b] ? o[a] / o[b] : null; }
    return o;
  };
  const order = (rows: Row[], keys: string[], sort?: { key: string; desc: boolean }) => rows.sort((a, b) => {
    if (sort) { const x = a[sort.key], y = b[sort.key]; if (x !== y) return x == null ? 1 : y == null ? -1 : (x < y ? -1 : 1) * (sort.desc ? -1 : 1); }
    for (const k of keys) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
    return 0;
  });
  return {
    async dateRange(id) { return { from: FROM, to: TO, ...(list.find(s => s.id === id)?.live && { time: `${TO} 14:26` }) }; },
    async values(id, field) { return [...new Set(facts(id).map(f => String(val(f, field))))]; },
    async query(q) {
      const rows = keep(q.dataset, q), groups = new Map<string, Fact[]>();
      if (!q.dims.length) return { rows: [total(rows, q.measures)] };
      for (const f of rows) { const k = q.dims.map(d => val(f, d)).join('\u0001'), g = groups.get(k); g ? g.push(f) : groups.set(k, [f]); }
      const out = [...groups.values()].map(g => ({ ...Object.fromEntries(q.dims.map(d => [d, val(g[0], d)])), ...total(g, q.measures) }));
      return { rows: order(out, q.dims, q.sort).slice(0, q.limit ?? 5000) };
    },
    async detail(q) {
      const rows = order(keep(q.dataset, q).map(f => Object.fromEntries([...q.dims, ...q.measures].map(k => [k, val(f, k)]))), q.dims, q.sort ?? { key: 'day', desc: true });
      return { rows: rows.slice(q.offset, q.offset + q.limit), total: rows.length };
    }
  };
}

export const bootScenario = (id: string) => createEngine({ config: edgeConfig, source: createScenarioSource() }, id);

/** 浅色主题的颜色（与 base.css 一致），node 里没有 CSS 变量可读 */
export const LIGHT: Colors = {
  s: ['#2563eb', '#eea536', '#14a3b8', '#8b7cf6', '#a35a2a', '#6ebdf3', '#0a8470', '#872e78'], t: ['#2563eb', '#bc7a14', '#14a3b8', '#8b7cf6', '#a35a2a', '#3284d0', '#0a8470', '#872e78'],
  ink: '#1b2433', ink2: '#5b6678', line: '#e2e8f0', line2: '#edf1f6', card: '#fff', mute: '#8794aa', pri: '#2563eb', up: '#d9363e', down: '#16a34a',
  heat: ['#eff6ff', '#bfdbfe', '#60a5fa', '#2563eb', '#1e3a8a'], div: ['#b45309', '#f1f4f8', '#2563eb'], font: 'sans-serif'
};
