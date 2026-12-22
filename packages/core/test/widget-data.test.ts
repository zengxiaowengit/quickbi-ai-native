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
async function load(facts: Fact[], w: Partial<WidgetDef> & { type: string }) {
  const def = { id: 'w', title: 'w', w: 6, ...w } as WidgetDef, board = { title: '看板', dataset: 'd', widgets: [def] };
  const e = await createEngine({ store: createMemoryStore({ menu: [{ id: 'm', title: '目录', items: ['b'] }], dashboards: { b: board }, datasets: { d: ds }, published: {} }, { types: builtinWidgets }), source: sourceOf(facts) });
  await e.run('set_query', { range: { from: '2026-01-01', to: '2026-06-15' } });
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
  test('一行数据都没有：年累计趋势、多指标瀑布图也算没有数据，不画成 0', async () => {
    expect(hasData(await load([], { type: 'trend', measures: ['fee'], calc: [{ fn: 'ytd' }] }))).toBe(false);
    expect(hasData(await load([], { type: 'waterfall', measures: ['fee', 'cost'] }))).toBe(false);
  });
});
