// 用示例数据集和看板跑通内核与命令：界面操作和 AI 操作走的是同一批命令。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, createEngine, createMemoryStore, type Engine, type WidgetDef } from '@anbi/core';
import { seedConfig } from '../server/seed';
import { createMockSource } from '../server/mock-warehouse';

const source = createMockSource(seedConfig.datasets);
const boot = (dash?: string) => createEngine({ config: seedConfig, source, settings: { controls: ['date', 'area', 'type', 'channel', 'level'] } }, dash);
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(Math.abs(b) * 1e-9 + 1e-6);
const sumOf = (rows: Record<string, any>[], k: string) => rows.reduce((s, r) => s + (r[k] ?? 0), 0);
const data = (e: Engine, id: string) => e.widgetData(e.widget(id));

describe('取数与组件', () => {
  test('所有看板的每个组件、每个页签都能取到数据', async () => {
    const e = await boot();
    for (const id of Object.keys(e.conf.dashboards)) {
      await e.run('open_dashboard', { dashboard: id });
      for (const w of e.board().widgets) for (let v = 0; v < (w.variants?.length ?? 1); v++) {
        if (w.variants) await e.run('set_widget_view', { widget: w.id, variant: v });
        const d = await e.widgetData(w);
        // 文字、网页没有数据行：看内容在不在，{{…}} 有没有全部换掉
        if (e.types[w.type].still) { expect(d.text, `${id}/${w.id}`).toBeTruthy(); expect(d.text).not.toMatch(/\{\{|--/); continue; }
        expect(d.rows.length, `${id}/${w.id}`).toBeGreaterThan(0);
        expect(d.sql).toMatch(/SELECT/);
      }
    }
  });

  test('各维度汇总与总计一致，比率先汇总再相除', async () => {
    const e = await boot(), range = e.state.range, q = (dims: string[]) => source.query({ dataset: 'sales', range, filters: [], dims, measures: ['amount', 'profit', 'rate'] });
    const all = (await q([])).rows[0];
    for (const d of ['area', 'province', 'city', 'type', 'sub', 'level', 'channel', 'day', 'week', 'month']) near(sumOf((await q([d])).rows, 'amount'), all.amount);
    near(all.rate, all.profit / all.amount);
  });

  test('从实时看板切回按天的看板，不把“今天”带过去（当天的数往往还没有）', async () => {
    const e = await boot('overview'), daily = e.state.range;
    await e.run('open_dashboard', { dashboard: 'live' });
    expect(e.state.range.from).toBe(e.state.range.to);
    await e.run('open_dashboard', { dashboard: 'overview' });
    expect(e.state.range).toEqual(daily);
  });

  test('筛选、联动、下钻会改变取数；源组件不受自身联动影响', async () => {
    const e = await boot(), total = async (id: string) => sumOf((await data(e, id)).rows, 'amount');
    const mix0 = await total('mix'), area0 = await total('area');
    await e.run('link_widget', { widget: 'area', value: '华东' });
    expect(await total('mix')).toBeLessThan(mix0);
    near(await total('area'), area0);
    await e.run('link_widget', { widget: 'area' });
    near(await total('mix'), mix0);
    await e.run('drill_widget', { widget: 'area', value: '华东' });
    expect((await data(e, 'area')).rows.map(r => r.province)).toEqual(['浙江', '江苏', '山东']);
    await e.run('set_query', { filters: [{ field: 'type', values: ['技术产品'] }] });
    expect((await data(e, 'mix')).rows).toHaveLength(1);
  });

  test('跳转后返回会恢复原条件', async () => {
    const e = await boot();
    await e.run('set_query', { filters: [{ field: 'level', values: ['高级'] }] });
    await e.run('open_dashboard', { dashboard: 'detail', filters: [{ field: 'area', values: ['华南'] }] });
    expect(e.state.filters).toHaveLength(2);
    const d = await data(e, 'list');
    expect(d.rows.every(r => r.area === '华南' && r.level === '高级')).toBe(true);
    expect(d.cols[0]).toEqual({ key: 'order_id', label: '订单编号' });
    await e.run('go_back');
    expect(e.state.dash).toBe('overview');
    expect(e.state.filters).toHaveLength(1);
  });

  test('交叉表：列维度透视、总计和按小计排序', async () => {
    const e = await boot('region'), d = await data(e, 'pivot'), r = d.rows[0];
    near(r['技术产品|amount'] + r['办公用品|amount'] + r['家具产品|amount'], r['合计|amount']);
    near(sumOf(d.rows, '合计|amount'), d.foot!['合计|amount']);
    near(r['合计|rate'], r['合计|amount'] ? (await source.query({ dataset: 'sales', range: e.state.range, filters: [{ field: 'province', values: [r.province] }], dims: [], measures: ['rate', 'profit', 'amount'] })).rows[0].rate : 0);
    await e.run('open_dashboard', { dashboard: 'overview' });
    await e.run('set_widget_view', { widget: 'cross', sort: { key: 'amount' } });
    const rows = (await data(e, 'cross')).rows, areas = [...new Set(rows.map(x => x.area))];
    expect(areas).toHaveLength(7);
    const sub = areas.map(a => sumOf(rows.filter(x => x.area === a), 'amount'));
    expect([...sub].sort((a, b) => b - a)).toEqual(sub);
  });

  test('指标卡给出环比、同比；目标完成率 = 实际 / (去年同期 × growth)', async () => {
    const e = await boot();
    await e.run('set_query', { range: { preset: 'last30' } });
    const k = (await data(e, 'kpi')).rows.find(r => r.key === 'amount')!;
    expect(k.pop).not.toBeNull();
    expect(k.yoy).not.toBeNull();
    await e.run('open_dashboard', { dashboard: 'region' });
    const g = (await data(e, 'goal')).rows[0];
    near(g.done, g.cur / g.goal);
  });
});

describe('AI 编写看板', () => {
  test('新建、加、改、移、删、撤销、重做', async () => {
    const e = await boot();
    const r = await e.run('create_dashboard', { title: '渠道分析', widgets: [{ type: 'bar', title: '渠道金额', w: 6, dims: ['channel'], measures: ['amount'], link: true }, { type: 'pie', title: '等级占比', w: 6, dims: ['level'], measures: ['qty'] }] }, 'ai');
    expect(e.state.dash).toBe(r.dashboard);
    expect(e.board().dataset).toBe('sales');
    expect(r.widgets.map((w: WidgetDef) => w.id)).toEqual(['bar1', 'pie1']);
    expect(e.conf.menu.find(g => g.items.includes(r.dashboard))?.title).toBe('经营分析');
    await e.run('add_widget', { widget: { type: 'rank', title: '城市排行', dims: ['city'], measures: ['profit'] }, after: 'bar1' }, 'ai');
    await e.run('update_widget', { widget: 'rank1', patch: { top: 5 } }, 'ai');
    expect((await data(e, 'rank1')).rows).toHaveLength(5);
    await e.run('move_widget', { widget: 'rank1', index: 0 }, 'ai');
    expect(e.board().widgets[0].id).toBe('rank1');
    await e.run('remove_widget', { widget: 'rank1' }, 'ai');
    expect(e.board().widgets).toHaveLength(2);
    await e.run('undo');
    expect(e.board().widgets).toHaveLength(3);
    await e.run('redo');
    expect(e.board().widgets).toHaveLength(2);
    expect(e.log.filter(l => l.by === 'ai')).toHaveLength(5);
  });

  test('错误配置会被拒绝，且不改动现有看板', async () => {
    const e = await boot(), before = JSON.stringify(e.conf);
    const bad = (n: string, a: Record<string, unknown>, re: RegExp) => expect(e.run(n, a, 'ai')).rejects.toThrow(re);
    await bad('add_widget', { widget: { type: 'bar', title: 'x', dims: ['region'], measures: ['amount'] } }, /region/);
    await bad('add_widget', { widget: { type: 'bar', title: 'x', dims: ['area'], measures: ['amount', 'rate'] } }, /单位不同/);
    await bad('add_widget', { widget: { type: 'bar', title: 'x', dims: ['area'], measures: ['amount', 'qty'] } }, /单位不同/);
    await bad('add_widget', { widget: { type: 'stack', title: 'x', dims: ['area'], series: 'city', measures: ['qty'] } }, /series，可用：area、type、level、channel/);
    await bad('add_widget', { widget: { type: 'radial', title: 'x' } }, /type/);
    await bad('create_dashboard', { title: 'x', widgets: [{ type: 'pie', title: 'ok', dims: ['type'], measures: ['amount'] }, { type: 'pie', title: 'x', dims: [], measures: ['amount'] }] }, /维度/);
    await bad('create_dashboard', { title: 'x', dataset: 'hr', widgets: [{ type: 'pie', title: 'ok', dims: ['type'], measures: ['amount'] }] }, /没有数据集 hr/);
    await bad('update_widget', { widget: 'mix', patch: { sql: 'DROP TABLE t' } }, /不支持/);
    await bad('set_query', { filters: [{ field: 'area', values: ["华东' OR 1=1"] }] }, /没有取值/);
    await bad('set_query', { range: { from: '2026-02-30', to: '2026-03-01' } }, /日期/);
    await bad('constructor', {}, /没有命令/);
    await bad('__proto__', {}, /没有命令/);
    expect(JSON.stringify(e.conf)).toBe(before);
  });

  test('工具定义可直接给函数调用 / MCP 使用', async () => {
    const t = (await boot()).tools();
    expect(t.length).toBeGreaterThan(20);
    for (const x of t) {
      expect(x.name).toMatch(/^[a-z_]+$/);
      expect(x.inputSchema.type).toBe('object');
      expect(x.description.length).toBeGreaterThan(4);
      expect(JSON.stringify(x.inputSchema).length).toBeLessThan(8192);
    }
  });

  test('describe_data 给出系列维度和取值，供 AI 编写看板', async () => {
    const d = await (await boot()).run('describe_data', {}, 'ai');
    expect(d.seriesDims).toEqual(['area', 'type', 'level', 'channel']);
    expect(d.dims.province.values).toContain('浙江');
    expect(d.dims.day).toEqual({ label: '日期', time: true });
  });
});

describe('配置库', () => {
  test('修改会保存进配置库并留下版本；重新打开能读到', async () => {
    const store = createMemoryStore(seedConfig, { types: builtinWidgets }), e1 = await createEngine({ store, source });
    await e1.run('update_dashboard', { dashboard: 'overview', title: '总览 2' });
    await e1.whenSaved();
    expect(e1.meta['dashboard:overview'].version).toBe(2);
    const e2 = await createEngine({ store, source });
    // 没发布前，看的人看到的还是原来的
    expect(e2.board('overview').title).toBe('经营总览');
    expect(e2.publishState('overview')).toBe('changed');
    await e1.run('publish_dashboard', { dashboard: 'overview' });
    await e1.whenSaved();
    expect((await createEngine({ store, source })).board('overview').title).toBe('总览 2');
    const h = await store.history('dashboard:overview');
    expect(h.map(x => x.version)).toEqual([2, 1]);
    expect(h[0].text).toMatch(/修改看板/);
  });
});
