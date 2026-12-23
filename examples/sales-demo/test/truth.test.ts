// 对数测试：随机组合维度、指标、合并方式、筛选，把查询服务的结果和“按定义逐行算”的结果比。
// 逐行算的写法不看 SQL 生成的代码，只照口径定义写，两边一致才说明 SQL 是对的。
import { describe, expect, test } from 'vitest';
import { checkDataset, derived, evalExpr, NULL_LABEL, periodOf, timeAggOf, type Dataset, type Filter, type QueryRequest, type Row, type TimeAgg } from '@anbi/core';
import { createDataService, type DataServiceOptions } from '@anbi/server';
import { fixedRepo, openDb, ownSpace, runOn } from '../server/mock-warehouse';

const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const r = rng(42), int = (n: number) => Math.floor(r() * n), pick = <T,>(xs: T[]) => xs[int(xs.length)], some = <T,>(xs: T[], n: number) => [...xs].sort(() => r() - 0.5).slice(0, n), chance = (p: number) => r() < p;
const db = openDb();
const table = (name: string, cols: string[], rows: Row[]) => {
  db.exec(`CREATE TABLE demo.${name} (${cols.join(', ')})`);
  const s = db.prepare(`INSERT INTO demo.${name} VALUES (${cols.map(() => '?').join(', ')})`);
  for (const x of rows) s.run(...cols.map(c => (Array.isArray(x[c]) ? JSON.stringify(x[c]) : x[c]) as never));
  return rows;
};

// ———— 三张表：按日（有缺的日子、NULL、空字符串）、实时按分钟、按月 ————
const DAYS = Array.from({ length: 150 }, (_, i) => { const d = new Date(2025, 10, 10 + i); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }).filter((_, i) => i % 7 < 5 && i !== 82);
const BR: [string, string][] = [['东', 'b1'], ['东', 'b2'], ['南', 'b3'], ['南', 'b4'], ['北', 'b5']], KIND = ['甲', '乙'];
const day = table('fz_day', ['d', 'area', 'branch', 'kind', 'tag', 'lvl', 'amount', 'equity', 'uid', 'price', 'uv', 'bm'], DAYS.flatMap(d => BR.flatMap(([area, branch]) => KIND.flatMap(kind => (branch === 'b5' && d > '2026-02-10') || chance(0.12) ? [] : [{
  d, area, branch, kind, tag: pick(['x', 'y', '', null]), lvl: int(4), amount: chance(0.1) ? null : Math.round((r() * 200 - 40) * 100) / 100, equity: 1000 + int(900), uid: chance(0.1) ? null : `u${int(12)}`, price: 5 + int(50) / 10, uv: int(30), bm: some(['1', '2', '3', '4', '5', '6'], int(4))
}]))));
const TIMES = ['2026-04-01', '2026-04-02', '2026-04-03'].flatMap(d => ['09:00', '09:01', '09:31', '10:00', '10:01', '13:15', '14:59'].map(t => ({ d, t: `${d} ${t}:00` })));
const live = table('fz_live', ['d', 't', 'sector', 'side', 'lots', 'oi'], TIMES.flatMap(x => ['黑色', '农产品'].flatMap(sector => ['买', '卖'].map(side => ({ ...x, sector, side, lots: int(100), oi: 500 + int(300) })))));
const month = table('fz_month', ['m', 'area', 'branch', 'income', 'bal', 'rate'], ['2025-10-31', '2025-11-30', '2025-12-31', '2026-01-31', '2026-02-28', '2026-03-31'].flatMap(m => BR.map(([area, branch]) => ({ m, area, branch, income: int(1000), bal: int(5000), rate: int(100) / 100 }))));

const DAY: Dataset = checkDataset({
  id: 'day', title: '按日', table: 'demo.fz_day', dateField: 'd', grain: ['branch', 'kind'],
  dims: { area: { label: '大区' }, branch: { label: '营业部', parent: 'area' }, kind: { label: '类型' }, tag: { label: '标签' }, lvl: { label: '等级', type: 'number' } },
  measures: {
    amount: { label: '发生额' }, equity: { label: '权益', nature: 'stock' }, n: { label: '笔数', agg: 'count', column: 'uid' }, users: { label: '去重人数', agg: 'distinct', column: 'uid' }, big: { label: '最大一笔', agg: 'max', column: 'amount' }, small: { label: '最小一笔', agg: 'min', column: 'amount' }, mean: { label: '平均一笔', agg: 'avg', column: 'amount' },
    price: { label: '均价', nature: 'rate' }, uv: { label: '算好的去重数', additive: false }, bits: { label: '位图去重', agg: 'distinct', column: 'bm', sketch: 'bitmap' }, per: { label: '人均', ratio: ['amount', 'users'] }, mix: { label: '收益率', expr: '(amount - n) / equity' }
  }
});
const SQLDS: Dataset = checkDataset({ ...DAY, id: 'viasql', title: 'SQL 数据集', table: undefined, sql: 'SELECT d, area, branch, kind, tag, lvl, amount, equity, uid, price, uv, bm FROM demo.fz_day' });
const LIVE: Dataset = checkDataset({ id: 'live', title: '实时', table: 'demo.fz_live', dateField: 'd', timeField: 't', realtime: true, grain: ['sector', 'side'], dims: { sector: { label: '板块' }, side: { label: '方向' } }, measures: { lots: { label: '手数' }, oi: { label: '持仓', nature: 'stock' }, turn: { label: '换手', ratio: ['lots', 'oi'] } } });
const MONTH: Dataset = checkDataset({ id: 'month', title: '按月', table: 'demo.fz_month', dateField: 'm', timeGrain: 'month', grain: ['branch'], dims: { area: { label: '大区' }, branch: { label: '营业部' } }, measures: { income: { label: '收入' }, bal: { label: '余额', nature: 'stock' }, rate: { label: '佣金率', nature: 'rate' } } });
const RAW: Record<string, Row[]> = { day, viasql: day, live, month }, SETS = { day: DAY, viasql: SQLDS, live: LIVE, month: MONTH } as Record<string, Dataset>;

const log: string[] = [], ME = { id: 'u', name: 'u' };
const serve = (o: Partial<DataServiceOptions> = {}) => createDataService(fixedRepo({ menu: [], dashboards: {}, published: {}, datasets: SETS, space: ownSpace(ME, ['demo.fz_day', 'demo.fz_live', 'demo.fz_month']) }), { execute: async sql => { log.push(sql); return runOn(db, sql); }, mergeMs: 0, ...o }).forUser(ME, { space: 'main' });
const src = serve();

// ———— 按定义算 ————
const GRAIN = ['minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];
const val = (ds: Dataset, x: Row, k: string): unknown => {
  const t = ds.timeField && String(x[ds.timeField]);
  if (k === 'minute') return t!.slice(0, 16);
  if (k === 'hour') return `${t!.slice(0, 13)}:00`;
  return GRAIN.includes(k) ? periodOf(x[ds.dateField], k as 'day') : x[ds.dims[k].column ?? k];
};
const show = (v: unknown) => (v == null || v === '' ? NULL_LABEL : String(v));
function hit(ds: Dataset, x: Row, f: Filter): boolean {
  if (f.op === 'tree') return f.paths!.some(p => p.every((v, i) => show(val(ds, x, f.levels![i])) === v));
  const v = val(ds, x, f.field);
  if (f.op === 'range') return v != null && (f.min == null || Number(v) >= f.min) && (f.max == null || Number(v) <= f.max);
  if (f.op === 'contains') return v != null && f.values.some(y => String(v).includes(y));
  return f.values.includes(show(v)) !== (f.op === 'not');
}
const agg = (a: string, vs: unknown[]): number | null => {
  const xs = vs.filter(v => v != null) as number[];
  if (a === 'count') return xs.length;
  if (a === 'distinct') return new Set((vs as unknown[][]).flatMap(v => (Array.isArray(v) ? v : v == null ? [] : [v]))).size;
  if (!xs.length) return null;
  return a === 'max' ? Math.max(...xs) : a === 'min' ? Math.min(...xs) : xs.reduce((s, v) => s + v, 0) / (a === 'avg' ? xs.length : 1);
};
function value(ds: Dataset, k: string, rows: Row[], all: Row[], grain: string | undefined, time: Record<string, TimeAgg>): number | null {
  const m = ds.measures[k], e = derived(m);
  if (e) return evalExpr(e, x => value(ds, x, rows, all, grain, time)) as number | null;
  const col = m.column ?? k, a = m.agg ?? 'sum', t = timeAggOf(m, time[k]), solid = m.nature === 'rate' || m.additive === false, snap = !!ds.timeField && (m.nature === 'stock' || m.nature === 'rate');
  const unit = (x: Row) => String(x[snap ? ds.timeField! : ds.dateField]), on = (u: string) => rows.filter(x => unit(x) === u), vals = (xs: Row[]) => xs.map(x => x[col]);
  if (t === 'sum') return agg(a, vals(rows));
  if (t === 'days') return new Set(rows.filter(x => (a === 'count' || a === 'distinct' ? x[col] != null && x[col]?.length !== 0 : x[col] != null && x[col] !== 0)).map(x => x[ds.dateField])).size;
  const units = [...new Set(rows.map(unit))].sort(), each = units.map(u => agg(a, vals(on(u))));
  if (snap) { const xs = units.map((u, i) => [u, each[i]] as const).filter(x => x[1] != null); if (t === 'end') return xs.at(-1)?.[1] ?? null; if (t === 'begin') return xs[0]?.[1] ?? null; }
  // 期末、日均按整张表在这一期里有数据的日子算，不是这一组自己有数据的日子
  const p = grain && rows.length ? periodOf(rows[0][ds.dateField], grain as 'day') : '', calendar = [...new Set(all.map(x => String(x[ds.dateField])))].filter(d => !grain || periodOf(d, grain as 'day') === p).sort();
  if (t === 'end') return agg(a, vals(on(calendar.at(-1)!)));
  if (t === 'begin') return agg(a, vals(on(calendar[0])));
  if (t === 'avg') { const xs = each.filter((x): x is number => x != null); return !xs.length ? null : solid ? agg('avg', vals(rows)) : a === 'sum' || a === 'count' || a === 'distinct' ? (snap ? agg('avg', each) : xs.reduce((s, x) => s + x, 0) / calendar.length) : agg('avg', each); }
  return agg(t, each);
}
function truth(ds: Dataset, q: QueryRequest): Map<string, Row> {
  const grainOf = (dims: string[]) => GRAIN.find(g => dims.includes(g)), lo = ds.timeGrain === 'month' ? q.range.from.slice(0, 7) : q.range.from, hi = ds.timeGrain === 'month' ? `${q.range.to.slice(0, 7)}-99` : q.range.to;
  const all = RAW[ds.id].filter(x => x[ds.dateField] >= lo && x[ds.dateField] <= hi), key = (x: Row, dims: string[]) => dims.map(k => show(val(ds, x, k))).join('|');
  const groups = (xs: Row[], dims: string[]) => { const g = new Map<string, Row[]>(); for (const x of xs) { const k = key(x, dims); g.set(k, [...(g.get(k) ?? []), x]); } if (!dims.length && !g.size) g.set('', []); return g; };
  let rows = all.filter(x => (!q.until || String(x[ds.timeField!]).slice(11, 16) <= q.until) && q.filters.every(f => hit(ds, x, f)));
  if (q.having) {
    const by = q.having.by, ok = new Set([...groups(rows, by)].filter(([, xs]) => q.having!.filters.every(f => { const v = value(ds, f.field, xs, all, grainOf(by), q.time ?? {}); return v != null && (f.min == null || v >= f.min) && (f.max == null || v <= f.max); })).map(([k]) => k));
    rows = rows.filter(x => ok.has(key(x, by)));
  }
  return new Map([...groups(rows, q.dims)].map(([k, xs]) => [k, { ...Object.fromEntries(q.measures.map(m => [m, value(ds, m, xs, all, grainOf(q.dims), q.time ?? {})])), _none: !xs.length }]));
}
const near = (a: number | null, b: number | null) => (a == null || b == null ? (a ?? null) === (b ?? null) : Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b)));

/** 逐格比较。blocked 是给了原因、没有出数的指标 */
async function compare(q: QueryRequest) {
  const ds = SETS[q.dataset], n = log.length, got = await src.query(q), want = truth(ds, q), at = () => `${JSON.stringify(q)}\n${log.slice(n).join('\n')}`;
  const off = new Set(Object.keys(got.notes ?? {})), hidden = (k: string): boolean => off.has(k) || (!!derived(ds.measures[k]) && [...off].some(x => JSON.stringify(ds.measures[k]).includes(x)));
  // 只查期末时，期末那天没有数据的组不列出来（值本来就是空的）；其他情况一行都不能少
  const have = new Set(got.rows.map(x => q.dims.map(k => show(x[k])).join('|')));
  if (have.size !== got.rows.length) expect.fail(`有重复的行\n${at()}`);
  for (const [k, w] of want) if (!have.has(k) && q.measures.some(m => w[m] && !hidden(m))) expect.fail(`少了一行 ${k} ${JSON.stringify(w)}\n${at()}`);
  for (const x of got.rows) {
    const w = want.get(q.dims.map(k => show(x[k])).join('|'));
    if (!w) expect.fail(`多出一行 ${JSON.stringify(x)}\n${at()}`);
    for (const k of q.measures) if (hidden(k) ? x[k] != null : !near(w!._none ? x[k] || null : x[k], w!._none ? w![k] || null : w![k])) expect.fail(`${k}：${x[k]}，应为 ${hidden(k) ? '空' : w![k]}  ${JSON.stringify(x)}\n${at()}`);
  }
}
function request(ds: Dataset): QueryRequest {
  const xs = [...new Set(RAW[ds.id].map(x => String(x[ds.dateField])))].sort(), i = int(xs.length), j = chance(0.15) ? i : i + int(xs.length - i), grains = ds.timeField ? ['minute', 'hour', 'day'] : ds.timeGrain === 'month' ? ['month', 'quarter', 'year'] : ['day', 'week', 'month', 'quarter', 'year'];
  const names = Object.keys(ds.dims), dims = [...some(names, int(3)), ...(chance(0.5) ? [pick(grains)] : [])], measures = some(Object.keys(ds.measures), 1 + int(Math.min(4, Object.keys(ds.measures).length))), base = Object.keys(ds.measures).filter(k => !derived(ds.measures[k]));
  const time = Object.fromEntries(base.filter(() => chance(0.35)).map(k => [k, pick(['sum', 'avg', 'end', 'begin', 'max', 'min', 'days'] as TimeAgg[])]));
  const of = (k: string) => [...new Set(RAW[ds.id].map(x => show(x[k])))], filters: Filter[] = [];
  if (chance(0.35)) { const k = pick(names); filters.push(ds.dims[k].type === 'number' ? { field: k, op: 'range', values: [], min: int(3) } : { field: k, values: some(of(k), 1 + int(2)), ...(chance(0.3) && { op: 'not' as const }) }); }
  if (chance(0.15) && ds.dims.area) filters.push({ field: 'area', op: 'tree', values: [], levels: ['area', 'branch'], paths: pick([[['东']], [['东'], ['南', 'b3']], [['北', 'b5']], [['南', 'b3'], ['南', 'b4']]]) });
  if (chance(0.1)) filters.push({ field: names[0], op: 'contains', values: [of(names[0])[0].slice(0, 1)] });
  const by = dims.filter(k => names.includes(k)), hb = chance(0.5) ? by : some(names, 1 + int(2)), hk = pick(base.filter(k => k !== 'price' && k !== 'uv' && k !== 'rate'));
  return { dataset: ds.id, dims, measures, range: { from: xs[i], to: xs[j] }, filters, ...(Object.keys(time).length && { time }), ...(chance(0.3) && hb.length && { having: { by: hb, filters: [{ field: hk, op: 'range' as const, values: [], min: pick([0, 5, 50, 900]) }] } }), ...(ds.timeField && chance(0.3) && { until: '10:00' }) };
}

describe('随机组合和逐行计算一致', () => {
  for (const [id, n] of [['day', 1500], ['viasql', 200], ['live', 500], ['month', 300]] as const) test(`${SETS[id].title}：${n} 组`, async () => { for (let i = 0; i < n; i++) await compare(request(SETS[id])); }, 60_000);
});
