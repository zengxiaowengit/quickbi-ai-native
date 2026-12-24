// 配置化与版本管理：目录、看板、组件、数据集、提示信息都能用命令配置；每次修改有版本，可冲突检测、实时同步、回滚。
import { describe, expect, test, vi } from 'vitest';
import { builtinWidgets, clone, createEngine, createMemoryStore, resolveSettings, type BIConfig, type Dataset, type Engine, type Role } from '@anbi/core';
import { sales, seedConfig } from '../server/seed';
import { createMockSource } from '../server/mock-warehouse';

const A = { id: 'a', name: '张三' }, B = { id: 'b', name: '李四' };
const lookup = new Map<string, Dataset>();
const source = createMockSource(id => lookup.get(id) ?? (id === 'sales' ? sales : undefined));
const tick = () => new Promise(r => setTimeout(r, 0));
async function two(live = false) {
  const sa = createMemoryStore(seedConfig, { types: builtinWidgets, user: A }), sb = sa.as(B);
  const ea = await createEngine({ store: sa, source, user: A, live }, 'overview'), eb = await createEngine({ store: sb, source, user: B, live }, 'overview');
  return { sa, sb, ea, eb };
}
const boot = async (config: BIConfig = seedConfig, o: { role?: Role } = {}) => createEngine({ store: createMemoryStore(config, { types: builtinWidgets }), source, ...o }, 'overview');
const saved = async (e: Engine) => { await e.whenSaved(); expect(e.saveState).toBe('idle'); };

describe('多人编辑', () => {
  test('同一个看板先后修改：后提交的冲突，载入最新内容并说明是谁改的', async () => {
    const { ea, eb } = await two();
    await ea.run('update_dashboard', { dashboard: 'overview', title: '张三改的' });
    await saved(ea);
    const errors: string[] = [];
    eb.on((t, d) => { if (t === 'error') errors.push(String(d)); });
    await eb.run('update_dashboard', { dashboard: 'overview', title: '李四改的' });
    await eb.whenSaved();
    expect(eb.board('overview').title).toBe('张三改的');
    expect(errors[0]).toMatch(/经营总览|张三改的/);
    expect(errors[0]).toMatch(/张三/);
    expect(eb.undoStack).toHaveLength(0);
    // 改不同的看板互不影响
    await eb.run('update_dashboard', { dashboard: 'region', title: '区域 B' });
    await saved(eb);
  });

  test('别人的修改实时同步进来；涉及这些文档的撤销记录作废，其他的保留', async () => {
    const { ea, eb } = await two(true);
    // 平时看的是已发布的内容；进入编辑才看到别人改的草稿
    await ea.run('set_layout', { edit: true });
    await eb.run('update_dashboard', { dashboard: 'region', title: '区域 B' });
    await eb.run('update_dashboard', { dashboard: 'product', title: '产品 B' });
    await saved(eb);
    await tick();
    await ea.sync();
    expect(ea.board('product').title).toBe('产品 B');
    await ea.run('update_dashboard', { dashboard: 'product', title: '产品 A' });
    await saved(ea);
    await tick();
    await eb.sync();
    expect(eb.board('product').title).toBe('产品 A');
    expect(eb.undoStack.map(p => Object.keys(p.docs))).toEqual([['dashboard:region']]);
    await eb.run('undo');
    await saved(eb);
    expect(eb.board('region').title).toBe('区域分析');
    expect(eb.board('product').title).toBe('产品 A');
  });
});

describe('版本历史、回收站、快照', () => {
  test('历史版本、差别、恢复（恢复也是新版本）', async () => {
    const e = await boot();
    await e.run('update_widget', { widget: 'mix', patch: { title: '类型占比' } });
    await e.run('remove_widget', { widget: 'level' });
    await saved(e);
    const h = await e.run('list_versions', {});
    expect(h.items.map((x: { version: number }) => x.version)).toEqual([3, 2, 1]);
    const v = await e.run('get_version', { version: 1 });
    expect(v.diff).toMatch(/「类型占比」：标题/);
    expect(v.diff).toMatch(/删除「区域订单数量概览」/);
    await e.run('restore_version', { version: 1 });
    await saved(e);
    expect(e.board().widgets.map(w => w.id)).toContain('level');
    expect(e.meta['dashboard:overview'].version).toBe(4);
  });

  test('删掉的看板进回收站，可以找回', async () => {
    const e = await boot();
    await e.run('delete_dashboard', { dashboard: 'product' });
    await saved(e);
    expect((await e.run('list_deleted', {})).items.map((x: { id: string }) => x.id)).toEqual(['product']);
    await e.run('restore_version', { id: 'product' });
    await saved(e);
    expect(e.state.dash).toBe('product');
    expect(e.folderOf('product')?.title).toBeTruthy();
    expect((await e.run('list_deleted', {})).items).toHaveLength(0);
  });

  test('存快照后大改，可以整体回到那时的状态', async () => {
    const e = await boot();
    const r = await e.run('create_release', { name: 'v1 上线' });
    const before = clone(e.conf);
    const { folder } = await e.run('create_folder', { title: '实验' });
    const { dashboard } = await e.run('create_dashboard', { title: '临时看板', folder, widgets: [{ type: 'bar', title: '渠道', dims: ['channel'], measures: ['amount'] }] });
    await e.run('open_dashboard', { dashboard: 'overview' });
    await e.run('remove_widget', { widget: 'cross' });
    await saved(e);
    expect((await e.run('list_releases', {})).items[0]).toMatchObject({ id: r.release, name: 'v1 上线' });
    await e.run('restore_release', { release: r.release });
    await saved(e);
    expect(e.conf).toEqual(before);
    expect((await e.run('list_deleted', {})).items.map((x: { title: string }) => x.title)).toEqual(['临时看板']);
    await e.run('undo');
    await saved(e);
    expect(e.conf.dashboards[dashboard]?.title).toBe('临时看板');
  });
});

describe('目录、看板、组件', () => {
  test('新建、重命名、排序目录；看板移到其他目录；删除有看板的目录要指定去向', async () => {
    const e = await boot();
    const f = (await e.run('create_folder', { title: '财务' })).folder;
    await e.run('update_folder', { folder: f, title: '财务分析', index: 0 });
    expect(e.conf.menu.map(g => g.title)).toEqual(['财务分析', '组件示例', '经营分析', '营业部', '明细查询']);
    await e.run('update_dashboard', { dashboard: 'region', folder: f });
    await e.run('update_dashboard', { dashboard: 'product', folder: f, index: 0 });
    expect(e.conf.menu[0].items).toEqual(['product', 'region']);
    await expect(e.run('delete_folder', { folder: f })).rejects.toThrow(/moveTo/);
    await e.run('delete_folder', { folder: f, moveTo: 'query' });
    expect(e.conf.menu.find(g => g.id === 'query')!.items).toEqual(['detail', 'product', 'region']);
    await expect(e.run('create_folder', { title: '明细查询' })).rejects.toThrow(/已经有/);
    await saved(e);
  });

  test('复制看板和组件', async () => {
    const e = await boot();
    const c = await e.run('copy_dashboard', { dashboard: 'overview' });
    expect(e.state.dash).toBe(c.dashboard);
    expect(e.board().title).toBe('经营总览 副本');
    expect(e.board().widgets).toHaveLength(seedConfig.dashboards.overview.widgets.length);
    expect(e.conf.menu.find(g => g.id === 'analysis')!.items.indexOf(c.dashboard)).toBe(1);
    const w = await e.run('copy_widget', { widget: 'mix' });
    expect(e.board().widgets.find(x => x.id === w.widget)?.title).toBe('产品类型占比 副本');
    await saved(e);
  });

  test('提示信息 tips：一起查询，只在提示和数据视图里显示；不支持的类型、重复指标会被拒绝', async () => {
    const e = await boot();
    const id = (await e.run('add_widget', { widget: { type: 'bar', title: '区域', w: 6, dims: ['area'], measures: ['amount'], tips: ['profit', 'rate'] } })).widget;
    const d = await e.widgetData(e.widget(id));
    expect(d.cols.filter(c => c.tip).map(c => c.key)).toEqual(['profit', 'rate']);
    expect(d.rows[0].profit).toBeGreaterThan(0);
    expect(d.rows[0].rate).toBeCloseTo(d.rows[0].profit / d.rows[0].amount, 9);
    await expect(e.run('update_widget', { widget: 'cross', patch: { tips: ['qty'] } })).rejects.toThrow(/不支持提示信息/);
    await expect(e.run('update_widget', { widget: id, patch: { tips: ['amount'] } })).rejects.toThrow(/已经是组件指标/);
  });

  test('check_dashboard：逐个运行组件，报告错误、空数据、类别过多和布局留空', async () => {
    const e = await boot();
    await e.run('create_dashboard', { title: '调试', widgets: [{ type: 'bar', title: '城市', w: 6, dims: ['city'], measures: ['amount'] }] });
    const r = await e.run('check_dashboard', {});
    expect(r.widgets[0]).toMatchObject({ ok: true, rows: 40 });
    expect(r.problems.map((x: { rule: string }) => x.rule)).toEqual(['crowded', 'gap']);
    expect(r.problems[0]).toMatchObject({ how: expect.stringContaining('top'), fix: { command: 'update_widget' } });
    expect(r.summary).toMatch(/1 个建议修.*2 个能用 fix_dashboard/);
  });
});

describe('数据集', () => {
  test('基于同一张表新建数据集（字段映射到列），马上能建看板查数', async () => {
    const e = await boot();
    const cols = await e.run('describe_table', { table: 'demo.ads_sales_order_d' });
    expect(cols.columns.map((c: { name: string }) => c.name)).toContain('ship_cost');
    const ds: Dataset = {
      id: 'orders', title: '订单（简版）', table: 'demo.ads_sales_order_d', dateField: 'stat_date',
      dims: { region: { label: '大区', column: 'area', values: sales.dims.area.values } },
      measures: { gmv: { label: 'GMV', column: 'amount', unit: '元' }, orders: { label: '订单行数', agg: 'count' } }
    };
    lookup.set('orders', ds);
    await e.run('save_dataset', { dataset: ds }, 'ai');
    expect((await e.run('list_datasets', {})).map((d: { id: string }) => d.id)).toEqual([...Object.keys(seedConfig.datasets), 'orders']);
    await e.run('create_dashboard', { title: '简版', dataset: 'orders', widgets: [{ type: 'bar', title: '大区 GMV', w: 12, dims: ['region'], measures: ['gmv'] }] }, 'ai');
    const d = await e.widgetData(e.widget('bar1')), all = await source.query({ dataset: 'sales', range: e.state.range, filters: [], dims: ['area'], measures: ['amount'] });
    expect(new Map(d.rows.map(r => [r.region, r.gmv]))).toEqual(new Map(all.rows.map(r => [r.area, r.amount])));
    // 删掉被组件使用的字段会失败；在用的数据集不能删
    await expect(e.run('save_dataset', { dataset: { ...ds, measures: { orders: ds.measures.orders } } })).rejects.toThrow(/gmv/);
    await expect(e.run('delete_dataset', { dataset: 'orders' })).rejects.toThrow(/简版/);
    await expect(e.run('save_dataset', { dataset: { ...ds, id: 'x2', table: 'demo.t; DROP TABLE x' } })).rejects.toThrow(/table/);
    await saved(e);
  });
});

describe('空系统和权限', () => {
  test('一个看板都没有时：先建目录和看板', async () => {
    const e = await boot({ menu: [], dashboards: {}, datasets: { sales }, published: {} });
    expect(e.hasBoard()).toBe(false);
    expect((await e.run('get_state', {})).dashboard).toBeNull();
    await expect(e.run('add_widget', { widget: { type: 'kpi', title: 'x', measures: ['amount'] } })).rejects.toThrow(/create_dashboard/);
    const { dashboard } = await e.run('create_dashboard', { title: '第一个看板', dataset: 'sales' });
    expect(e.conf.menu).toEqual([{ id: 'f1', title: '我的看板', items: [dashboard] }]);
    await e.run('add_widget', { widget: { type: 'kpi', title: '核心指标', w: 12, measures: ['amount'] } });
    await e.run('delete_dashboard', { dashboard });
    expect(e.hasBoard()).toBe(false);
    await saved(e);
  });

  test('看报表的人：修改类命令被拒绝，查看类照常', async () => {
    const e = await boot(seedConfig, { role: 'viewer' });
    await expect(e.run('update_dashboard', { dashboard: 'overview', title: 'x' })).rejects.toThrow('空间的成员才能修改看板');
    await expect(e.run('set_layout', { edit: true })).rejects.toThrow(/权限/);
    await e.run('set_query', { filters: [{ field: 'area', values: ['华东'] }] });
    expect(e.state.filters).toHaveLength(1);
  });

  test('配置库自己也校验：绕过引擎提交坏配置会被拒绝', async () => {
    const store = createMemoryStore(seedConfig, { types: builtinWidgets });
    const bad = { ...seedConfig.dashboards.overview, widgets: [{ id: 'x', type: 'bar', title: 'x', w: 6, dims: ['nope'], measures: ['amount'] }] };
    await expect(store.commit([{ kind: 'dashboard', id: 'overview', body: bad, base: 1 }], { by: 'user', command: 'x', text: 'x' })).rejects.toMatchObject({ status: 422 });
    await expect(store.commit([{ kind: 'dashboard', id: 'overview', body: seedConfig.dashboards.overview, base: 0 }], { by: 'user', command: 'x', text: 'x' })).rejects.toMatchObject({ status: 409 });
  });
});

describe('主题', () => {
  test('每个用户自己选主题：存进个人偏好，下次打开还是这个主题，不影响别人', async () => {
    const { sa, ea, eb } = await two(true);
    expect(ea.theme).toBe('auto');
    await ea.run('set_theme', { theme: 'dark' }, 'ai');
    expect(ea.state.theme).toBe('dark');
    await tick();
    expect(await sa.loadPrefs()).toMatchObject({ theme: 'dark' });
    expect(eb.theme).toBe('auto');
    // 默认主题在系统设置里：没选过的人跟着变，选过的不变
    await ea.run('update_settings', { theme: 'light' });
    expect([ea.theme, resolveSettings(ea.conf.settings).theme]).toEqual(['dark', 'light']);
    await vi.waitFor(() => expect(eb.theme).toBe('light'));
    const again = await createEngine({ store: sa, source, user: A, live: false });
    expect(again.theme).toBe('dark');
    await expect(ea.run('set_theme', { theme: 'blue' })).rejects.toThrow(/auto、light、dark/);
    // 只读用户也能换主题；换主题不算修改看板，不进撤销
    const ro = await boot(seedConfig, { role: 'viewer' });
    await ro.run('set_theme', { theme: 'light' });
    expect([ro.state.theme, ro.undoStack.length]).toEqual(['light', 0]);
  });
});
