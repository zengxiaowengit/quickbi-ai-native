// 组件取数结果的边界：缺数据的时间点、没有数据、固定取值的排行。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, createEngine, createMemoryStore, hasData, type DataSource, type Dataset, type Row, type WidgetDef } from '../src';

const ds: Dataset = {
  id: 'd', title: '数据', table: 'dw.d', dateField: 'dt', timeField: 'tm',
  dims: { area: { label: '区域', values: ['华东', '华南', '华北'] } }, measures: { fee: { label: '手续费', unit: '元' }, cost: { label: '成本', unit: '元' } }
};
type Fact = { day: string; time?: string; area: string; fee: number; cost: number };
/** 按 facts 汇总，时间粒度只用到分钟、日和月 */
const sourceOf = (facts: Fact[]): DataSource => ({
  async dateRange() { return { from: '2025-01-01', to: '2026-06-15' }; },
  async values() { return []; },
  async query(q) {
    const by = new Map<string, Row>(), key = (f: Fact, k: string) => (k === 'minute' ? `${f.day} ${f.time}` : k === 'month' ? f.day.slice(0, 7) : k === 'day' ? f.day : f.area);
    for (const f of facts.filter(f => f.day >= q.range.from && f.day <= q.range.to)) {
      const id = q.dims.map(k => key(f, k)).join(), r = by.get(id) ?? Object.fromEntries(q.dims.map(k => [k, key(f, k)]));
      for (const m of ['fee', 'cost'] as const) if (q.measures.includes(m)) r[m] = (r[m] ?? 0) + f[m];
      by.set(id, r);
    }
    const rows = [...by.values()];
    if (q.sort) rows.sort((a, b) => (a[q.sort!.key] - b[q.sort!.key]) * (q.sort!.desc ? -1 : 1));
    return { rows: q.dims.length || rows.length ? rows : [{ fee: null, cost: null }] };
  },
  async detail() { return { rows: [], total: 0 }; }
});
async function load(facts: Fact[], w: Partial<WidgetDef> & { type: string }, range = { from: '2026-01-01', to: '2026-06-15' }, set = ds) {
  const def = { id: 'w', title: 'w', w: 6, ...w } as WidgetDef, board = { title: '看板', dataset: 'd', widgets: [def] };
  const e = await createEngine({ store: createMemoryStore({ menu: [{ id: 'm', title: '目录', items: ['b'] }], dashboards: { b: board }, datasets: { d: set }, published: {} }, { types: builtinWidgets }), source: sourceOf(facts) });
  await e.run('set_query', { range });
  return e.widgetData(def);
}
const F = (day: string, area: string, fee: number, cost = 1): Fact => ({ day, area, fee, cost });

describe('组件取数', () => {
  test('指标卡的迷你走势按时间轴补齐：没有数据的月份是空的，不跳过；没过完的最后一期注明', async () => {
    const d = await load([F('2026-02-03', '华东', 10), F('2026-04-03', '华东', 20), F('2026-06-03', '华东', 5)], { type: 'kpi', measures: ['fee'] });
    expect(d.rows[0].spark).toEqual([null, 10, null, 20, null, 5]);
    expect(d.partial).toBe('2026-06');
  });
  test('排行榜按数值排名次，不按区域登记的顺序；柱图仍按登记的顺序', async () => {
    const facts = [F('2026-01-05', '华东', 1), F('2026-01-05', '华南', 9), F('2026-01-05', '华北', 5)];
    expect((await load(facts, { type: 'rank', dims: ['area'], measures: ['fee'] })).rows.map(r => r.area)).toEqual(['华南', '华北', '华东']);
    expect((await load(facts, { type: 'bar', dims: ['area'], measures: ['fee'] })).rows.map(r => r.area)).toEqual(['华东', '华南', '华北']);
  });
  test('年累计从有数据的那个月开始，之前是空的；中间缺的月份保持上一个累计值', async () => {
    const d = await load([F('2026-02-03', '华东', 10), F('2026-04-03', '华东', 20)], { type: 'trend', measures: ['fee'], calc: [{ fn: 'ytd' }], grain: 'month' });
    expect(d.rows.map(r => r['fee:ytd'])).toEqual([null, 10, 10, 30, 30, 30]);
  });
  test('分钟走势跨很多天：每一天都在轴上，同一天内缺的分钟补成空点，两天之间只留一个空点', async () => {
    const at = (day: string, time: string) => ({ ...F(day, '华东', 1), time }), d = await load([at('2026-01-05', '09:30'), at('2026-01-05', '09:33'), at('2026-01-06', '09:30'), at('2026-06-15', '23:59')], { type: 'trend', measures: ['fee'], grain: 'minute' });
    expect(d.axis).toEqual(['2026-01-05 09:30', '2026-01-05 09:31', '2026-01-05 09:32', '2026-01-05 09:33', '2026-01-05 09:34', '2026-01-06 09:30', '2026-01-06 09:31', '2026-06-15 23:59']);
    expect(d.rows.map(r => r.fee)).toEqual([1, null, null, 1, null, 1, null, 1]);
  });
  test('只在交易日出数的表：没有数据的周末、节假日不画；环比和上一个有数据的日子比，去年同期取最近一个有数据的日子', async () => {
    // 2026-06-05 周五到 06-15 周一，其中 06-10 周三放假；去年 06-08 是周日，前一个有数据的日子是 06-06 周五
    const days = ['2026-06-05', '2026-06-08', '2026-06-09', '2026-06-11', '2026-06-12', '2026-06-15'], facts = [...days.map((d, i) => F(d, '华东', i + 1)), F('2025-06-06', '华东', 100), F('2025-06-11', '华东', 50)];
    const range = { from: '2026-06-05', to: '2026-06-15' };
    const t = await load(facts, { type: 'trend', measures: ['fee'], grain: 'day' }, range);
    expect(t.axis).toEqual(days);
    expect(t.rows.map(r => r['fee:prev'])).toEqual([null, 100, 100, 50, 50, 50]);
    const b = await load(facts, { type: 'bar', dims: ['day'], measures: ['fee'], calc: [{ fn: 'pop' }] }, range);
    expect(b.rows.map(r => [r.day, r['fee:pop']])).toEqual(days.map((d, i) => [d, i ? 1 / i : null]));
  });
  test('平时周末也有数据的表：没有数据的日子照样留空，看得出缺了哪天', async () => {
    const d = await load(['2026-06-05', '2026-06-06', '2026-06-08', '2026-06-09'].map(x => F(x, '华东', 1)), { type: 'trend', measures: ['fee'], grain: 'day' }, { from: '2026-06-05', to: '2026-06-09' });
    expect(d.rows.map(r => r.fee)).toEqual([1, 1, null, 1, 1]);
    // 只有零星几天有数据：说明不了是交易日，也不跳过
    expect((await load([F('2026-06-01', '华东', 1), F('2026-06-12', '华东', 1)], { type: 'trend', measures: ['fee'], grain: 'day' }, { from: '2026-06-01', to: '2026-06-12' })).axis).toHaveLength(12);
  });
  test('只看周一：和上周五比，不和没有数据的周日比；去年的今天没有数据时也往前找', async () => {
    const d = await load([F('2026-06-15', '华东', 12), F('2026-06-12', '华东', 10), F('2025-06-13', '华东', 6)], { type: 'kpi', measures: ['fee'] }, { from: '2026-06-15', to: '2026-06-15' });
    expect(d.compare).toEqual({ pop: { from: '2026-06-12', to: '2026-06-12' }, yoy: { from: '2025-06-13', to: '2025-06-13' } });
    expect([d.rows[0].pop, d.rows[0].yoy]).toEqual([expect.closeTo(0.2), expect.closeTo(1)]);
  });
  test('只选了一天：走势图和指标卡的迷你走势画到这天为止的 30 天；能按小时看的表照样看当天', async () => {
    const facts = ['2026-05-16', '2026-05-17', '2026-06-14', '2026-06-15'].map((d, i) => ({ ...F(d, '华东', i + 1), time: '09:30' })), one = { from: '2026-06-15', to: '2026-06-15' }, { timeField: _, ...daily } = ds;
    const t = await load(facts, { type: 'trend', measures: ['fee'] }, one, daily);
    expect([t.axis!.length, t.axis![0], t.axis!.at(-1)]).toEqual([30, '2026-05-17', '2026-06-15']);
    const k = await load(facts, { type: 'kpi', measures: ['fee'] }, one, daily);
    expect([k.rows[0].value, k.rows[0].spark.length, k.recent]).toEqual([4, 30, { from: '2026-05-17', to: '2026-06-15' }]);
    expect((await load(facts, { type: 'trend', measures: ['fee'], grain: 'minute' }, one)).axis).toEqual(['2026-06-15 09:30']);
  });
  test('粒度只留画得出走势的：看一个月时按月只有一个点，改成按日；选年、选月时照样按月', async () => {
    const facts = ['2026-05-20', '2026-06-01', '2026-06-15'].map(d => F(d, '华东', 1)), w = { type: 'trend', measures: ['fee'], grain: 'month' as const };
    expect((await load(facts, w, { from: '2026-06-01', to: '2026-06-15' })).axis).toHaveLength(15);
    expect((await load(facts, w, { from: '2026-05-01', to: '2026-06-15' })).axis).toEqual(['2026-05', '2026-06']);
  });
  test('一行数据都没有：年累计趋势、多指标瀑布图也算没有数据，不画成 0', async () => {
    expect(hasData(await load([], { type: 'trend', measures: ['fee'], calc: [{ fn: 'ytd' }] }))).toBe(false);
    expect(hasData(await load([], { type: 'waterfall', measures: ['fee', 'cost'] }))).toBe(false);
  });
});
