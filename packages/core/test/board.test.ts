// 看板结构：画布排版、查询控件的作用范围和字段对应、模板、换数据集、草稿与发布、页签。
import { describe, expect, test } from 'vitest';
import {
  autoLayout, boardControls, builtinWidgets, checkConfig, createEngine, createMemoryStore, expandControl, fromTemplate, inScope, layoutRects, mapField, moveRects, overlaps, swapDataset, TEMPLATES,
  type BIConfig, type Dashboard, type Dataset, type DataSource, type TemplateId, type WidgetDef
} from '../src';

const A: Dataset = {
  id: 'a', title: '甲', table: 'dw.a', dateField: 'dt',
  dims: { area: { label: '区域', values: ['华东', '华南'] }, branch: { label: '营业部', parent: 'area' }, kind: { label: '类型', values: ['个人', '机构'] } },
  measures: { fee: { label: '手续费', unit: '元' }, cnt: { label: '笔数', unit: '笔' } }
};
const B: Dataset = { id: 'b', title: '乙', table: 'dw.b', dateField: 'dt', dims: { region: { label: '大区' }, kind: { label: '类型', values: ['个人', '机构'] } }, measures: { fee: { label: '手续费', unit: '元' }, amt: { label: '成交额', unit: '元' } } };
const W = (id: string, o: Partial<WidgetDef> = {}): WidgetDef => ({ id, type: 'bar', title: id, w: 6, dims: ['area'], measures: ['fee'], ...o });
const conf = (d: Dashboard): BIConfig => ({ menu: [{ id: 'm', title: '目录', items: ['d'] }], dashboards: { d }, datasets: { a: A, b: B }, published: { d: structuredClone(d) } });
const source: DataSource = {
  async dateRange() { return { from: '2025-01-01', to: '2026-03-31' }; },
  async values() { return ['华东', '华南']; },
  async query(q) { return { rows: [Object.fromEntries([...q.dims.map(k => [k, k === 'month' ? '2026-01' : '华东']), ...q.measures.map(k => [k, 1])])] }; },
  async detail() { return { rows: [], total: 0 }; }
};
const boot = (d: Dashboard, o: object = {}) => createEngine({ store: createMemoryStore(conf(d), { types: builtinWidgets }), source, ...o });

describe('画布', () => {
  test('没有位置的组件按顺序排，放不下换行；同一行没写高度的一样高', () => {
    const r = layoutRects([W('a', { h: 200 }), W('b'), W('c', { w: 8 })], builtinWidgets);
    expect([r.get('a')!.y, r.get('b')!.y, r.get('b')!.x]).toEqual([0, 0, 6]);
    expect(r.get('c')!.y).toBeGreaterThanOrEqual(r.get('b')!.h);
  });
  test('拖动时其他组件让开，不重叠；自由画布可以叠放', () => {
    const ws = [W('a', { x: 0, y: 0, h: 200 }), W('b', { x: 6, y: 0, h: 200 }), W('c', { x: 0, y: 200, w: 12, h: 200 })];
    const rs = moveRects(layoutRects(ws, builtinWidgets), new Map([['c', { y: 0 }]])), all = [...rs.values()];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(overlaps(all[i], all[j])).toBe(false);
    expect(rs.get('c')!.y).toBe(0);
    const free = moveRects(layoutRects(ws, builtinWidgets, 'free'), new Map([['b', { x: 1, y: 40 }]]), 'free');
    expect(free.get('b')).toMatchObject({ x: 1, y: 40 });
    expect(free.get('a')).toMatchObject({ x: 0, y: 0 });
  });
  test('自动排版：指标卡在最上面，表格在最下面，每行占满', () => {
    const ws = autoLayout([W('t', { type: 'cross', w: 4 }), W('b1'), W('k', { type: 'kpi', w: 3, dims: undefined }), W('b2')], builtinWidgets), r = layoutRects(ws, builtinWidgets);
    expect(r.get('k')!.y).toBe(0);
    expect(r.get('t')!.y).toBe(Math.max(...[...r.values()].map(x => x.y)));
    const rows = new Map<number, number>();
    for (const x of r.values()) rows.set(x.y, (rows.get(x.y) ?? 0) + x.w);
    expect([...rows.values()].every(x => x === 12)).toBe(true);
  });
});

describe('查询控件', () => {
  const d: Dashboard = { title: 'x', dataset: 'a', controls: ['date', { id: 'area', kind: 'select', field: 'area', map: { b: 'region' }, only: ['w1', 'w2'] }], tabs: [{ id: 't1', title: '一', controls: ['kind'] }], widgets: [W('w1'), W('w2', { dataset: 'b', tab: 't1', dims: ['region'] })] };
  test('简写展开；页签里的控件只管这个页签', () => {
    expect(expandControl('date')).toMatchObject({ id: 'date', kind: 'date', tab: null });
    const cs = boardControls(d);
    expect(cs.map(c => [c.id, c.tab])).toEqual([['date', null], ['area', null], ['t1.kind', 't1']]);
    expect(inScope(cs[2], d.widgets[0])).toBe(false);
    expect(inScope(cs[2], d.widgets[1])).toBe(true);
    expect(inScope(cs[1], W('w9'))).toBe(false);
  });
  test('字段对应：先按控件里写的，再按同名；都没有就不影响', () => {
    const dss = { a: A, b: B }, c = boardControls(d)[1];
    expect(mapField(d, dss, 'area', 'a', 'b', c)).toBe('region');
    expect(mapField(d, dss, 'kind', 'a', 'b')).toBe('kind');
    expect(mapField(d, dss, 'branch', 'a', 'b')).toBeNull();
  });
  test('条件作用到用另一个数据集的组件上', async () => {
    const e = await boot(d);
    await e.run('set_query', { filters: [{ field: 'area', values: ['华东'] }] });
    expect(e.conditions(e.widget('w1')).filters).toMatchObject([{ field: 'area', values: ['华东'] }]);
    expect(e.conditions(e.widget('w2')).filters).toMatchObject([{ field: 'region', values: ['华东'] }]);
  });
});

describe('模板和换数据集', () => {
  test.each(Object.keys(TEMPLATES) as TemplateId[])('模板 %s 生成的看板能通过校验', id => {
    for (const ds of [A, B]) expect(() => checkConfig(conf({ title: 'x', dataset: ds.id, ...fromTemplate(id, ds) }), builtinWidgets)).not.toThrow();
  });
  test('换数据集：按对应关系改字段，用不上的字段报出来', async () => {
    const d: Dashboard = { title: 'x', dataset: 'a', controls: ['date', 'kind'], widgets: [W('w1')] };
    expect(swapDataset(structuredClone(d), 'a', 'b', { area: 'region' }).widgets[0].dims).toEqual(['region']);
    const e = await boot(d);
    await expect(e.run('swap_dataset', { to: 'b' })).rejects.toThrow(/area|区域/);
    await e.run('swap_dataset', { to: 'b', map: { area: 'region' } });
    expect(e.board()).toMatchObject({ dataset: 'b', widgets: [{ dims: ['region'] }] });
  });
});

describe('草稿和发布', () => {
  const d: Dashboard = { title: '原来的', dataset: 'a', widgets: [W('w1')] };
  test('修改只改草稿；发布后看的人才看到；放弃草稿回到已发布的内容', async () => {
    const e = await boot(d);
    await e.run('update_dashboard', { title: '改过的' });
    expect(e.state.layout.edit).toBe(true);
    expect(e.board().title).toBe('改过的');
    expect(e.publishState()).toBe('changed');
    await e.run('set_layout', { edit: false });
    expect(e.board().title).toBe('原来的');
    await e.run('publish_dashboard', {});
    expect(e.board().title).toBe('改过的');
    expect(e.publishState()).toBe('published');
    await e.run('update_dashboard', { title: '又改了' });
    await e.run('discard_draft', {});
    expect(e.conf.dashboards.d.title).toBe('改过的');
  });
  test('没有发布权限的人不能发布', async () => {
    const e = await boot(d, { canPublish: false });
    await e.run('update_dashboard', { title: '改过的' });
    await expect(e.run('publish_dashboard', {})).rejects.toThrow(/发布/);
  });
});

describe('页签', () => {
  test('加页签、切页签、删页签时把组件移走', async () => {
    const e = await boot({ title: 'x', dataset: 'a', widgets: [W('w1'), W('w2')] });
    const t1 = (await e.run('add_tab', { title: '分析', widgets: ['w1'] })).tab, t2 = (await e.run('add_tab', { title: '明细', widgets: ['w2'] })).tab;
    await e.run('set_tab', { tab: t2 });
    expect(e.state.tab).toBe(t2);
    await e.run('remove_tab', { tab: t2, moveTo: t1 });
    expect(e.board().widgets.map(w => [w.id, w.tab])).toEqual([['w1', t1], ['w2', t1]]);
    // 不写 moveTo 时里面的组件一起删掉，可以撤销
    const t3 = (await e.run('add_tab', { title: '其他', widgets: ['w2'] })).tab;
    await e.run('remove_tab', { tab: t3 });
    expect(e.board().widgets.map(w => w.id)).toEqual(['w1']);
    await e.run('undo');
    expect(e.board().widgets.map(w => w.id)).toEqual(['w1', 'w2']);
  });
});
