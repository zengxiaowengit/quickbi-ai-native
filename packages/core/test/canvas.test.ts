// 画布操作：几个组件一起移动、拖到别的页签、粘贴、复制的落点；看明细和外部链接。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, createEngine, createMemoryStore, layoutRects, moveRects, overlaps, type BIConfig, type Dashboard, type Dataset, type DataSource, type DetailRequest, type Rects, type WidgetDef } from '../src';

const A: Dataset = {
  id: 'a', title: '甲', table: 'dw.a', dateField: 'dt', dims: { area: { label: '区域', values: ['华东', '华南'] }, cust: { label: '客户' } },
  measures: { fee: { label: '手续费', unit: '元' }, cnt: { label: '笔数', unit: '笔' }, avg: { label: '笔均', ratio: ['fee', 'cnt'] } }
};
const W = (id: string, o: Partial<WidgetDef> = {}): WidgetDef => ({ id, type: 'bar', title: id, w: 6, h: 200, dims: ['area'], measures: ['fee'], ...o });
const asked: DetailRequest[] = [];
const source: DataSource = {
  async dateRange() { return { from: '2025-01-01', to: '2026-03-31' }; }, async values(_d, f) { return f === 'area' ? ['华东', '华南'] : ['10 23', '10024']; },
  async query() { return { rows: [] }; }, async detail(q) { asked.push(q); return { rows: [{ day: '2026-03-01', area: '华东', fee: 1 }], total: 1 }; }
};
const boot = (d: Dashboard, o: object = {}) => {
  const conf: BIConfig = { menu: [{ id: 'm', title: '目录', items: ['d', 'x'] }], dashboards: { d, x: { title: '另一个', dataset: 'a', widgets: [] } }, datasets: { a: A }, published: {} };
  return createEngine({ store: createMemoryStore(conf, { types: builtinWidgets }), source, ...o });
};
const clean = (rs: Rects) => { const all = [...rs.values()]; return all.every((a, i) => all.every((b, j) => i >= j || !overlaps(a, b))); };
const at = (rs: Rects, id: string) => { const r = rs.get(id)!; return [r.x, r.y, r.w, r.h]; };

describe('一起移动', () => {
  const rs = layoutRects([W('a', { x: 0, y: 0 }), W('b', { x: 0, y: 200 }), W('c', { x: 6, y: 0 }), W('d', { x: 0, y: 400, w: 12 })], builtinWidgets);
  test('整块平移时别的组件不会插进中间', () => {
    const to = moveRects(rs, new Map([['a', { x: 0, y: 200 }], ['b', { x: 0, y: 400 }]]));
    expect(clean(to)).toBe(true);
    expect(to.get('b')!.y - to.get('a')!.y).toBe(200);
    const down = moveRects(rs, new Map([['a', { x: 0, y: 560 }], ['b', { x: 0, y: 760 }]]));
    expect(at(down, 'd')[1]).toBe(200);
    expect([at(down, 'a')[1], at(down, 'b')[1]]).toEqual([400, 600]);
  });
  test('左边一张大图、右边叠两张小图', () => {
    const base = layoutRects([W('big', { w: 8, h: 400 }), W('s1', { w: 4 }), W('s2', { w: 4 })], builtinWidgets);
    const r = moveRects(base, new Map([['s2', { x: 8, y: 200 }]]));
    expect([at(r, 'big'), at(r, 's1'), at(r, 's2')]).toEqual([[0, 0, 8, 400], [8, 0, 4, 200], [8, 200, 4, 200]]);
  });
  test('吸附到 0.5 栅格和 8 像素，不出边界', () => {
    const r = moveRects(rs, new Map([['c', { x: 11, y: -30, w: 3.3, h: 203 }]]), 'free').get('c')!;
    expect(r).toEqual({ x: 8.5, y: 0, w: 3.5, h: 200 });
  });
});

describe('摆放命令', () => {
  const tabs = [{ id: 't1', title: '一' }, { id: 't2', title: '二' }];
  test('拖到别的页签的指定位置，原来的组件让开，一步撤销', async () => {
    const e = await boot({ title: 'x', dataset: 'a', tabs, widgets: [W('a', { tab: 't1' }), W('b', { tab: 't1' }), W('c', { tab: 't2', w: 12 })] });
    await e.run('arrange_widgets', { items: [{ widget: 'a', tab: 't2', x: 0, y: 0 }] });
    const rs = e.rects('t2');
    expect([at(rs, 'a'), at(rs, 'c')]).toEqual([[0, 0, 6, 200], [0, 200, 12, 200]]);
    expect(e.rects('t1').size).toBe(1);
    await e.run('arrange_widgets', { items: [{ widget: 'a', tab: '' }] });
    expect(e.board().widgets.find(w => w.id === 'a')!.tab).toBeUndefined();
    await e.run('undo'); await e.run('undo');
    expect(e.board().widgets[0]).toEqual(W('a', { tab: 't1' }));
    await expect(e.run('arrange_widgets', { items: [{ widget: 'a', tab: 'nope' }] })).rejects.toThrow(/没有页签/);
  });
  test('添加时写了位置：放到那里，其余让开，不管原来有没有固定位置', async () => {
    const e = await boot({ title: 'x', dataset: 'a', widgets: [W('a'), W('b'), W('c', { w: 12 })] });
    const { id: _id, ...def } = W('n', { x: 0, y: 200, w: 12 }), r = await e.run('add_widget', { widget: def }), rs = e.rects();
    expect(at(rs, r.widget)).toEqual([0, 200, 12, 200]);
    expect([at(rs, 'a'), at(rs, 'b'), at(rs, 'c')]).toEqual([[0, 0, 6, 200], [6, 0, 6, 200], [0, 400, 12, 200]]);
  });
  test('粘贴几个组件：换掉重复的 id，保持相对位置，算一步', async () => {
    const e = await boot({ title: 'x', dataset: 'a', widgets: [W('a'), W('b')] }), n = e.undoStack.length;
    const r = await e.run('add_widgets', { widgets: [W('a', { x: 0, y: 200, jump: 'gone' }), W('b', { x: 6, y: 200 })] });
    expect(r.added).toHaveLength(2);
    expect(r.added).not.toContain('a');
    expect(r.added.map((id: string) => at(e.rects(), id).slice(0, 2))).toEqual([[0, 200], [6, 200]]);
    expect(e.widget(r.added[0]).jump).toBeUndefined();
    expect(e.undoStack.length).toBe(n + 1);
  });
  test('复制：摆过位置的放在原组件下面；自由摆放时错开一点', async () => {
    const e = await boot({ title: 'x', dataset: 'a', widgets: [W('a', { x: 0, y: 0 }), W('b', { x: 0, y: 200, w: 12 })] });
    const id = (await e.run('copy_widget', { widget: 'a' })).widget;
    expect([at(e.rects(), id)[1], at(e.rects(), 'b')[1]]).toEqual([200, 400]);
    await e.run('update_dashboard', { canvas: 'free' });
    const id2 = (await e.run('copy_widget', { widget: 'a' })).widget;
    expect(at(e.rects(), id2)).toEqual([0.5, 24, 6, 200]);
  });
});

describe('看明细和外部链接', () => {
  const d = (o: Partial<WidgetDef> = {}): Dashboard => ({ title: 'x', dataset: 'a', widgets: [W('a', { filters: [{ field: 'cust', values: ['10024'] }], ...o })] });
  test('明细带上组件自己的条件和点中的那一格；导出用同一份定义', async () => {
    const saved: WidgetDef[] = [], e = await boot(d());
    e.host = { save: async w => { saved.push(w); }, saveBoard: async () => {} };
    asked.length = 0;
    await e.detailRows({ widget: 'a', filters: [{ field: 'area', values: ['华东'] }], range: { from: '2026-02-01', to: '2026-02-28' }, fields: ['day', 'area', 'fee'] });
    expect(asked[0]).toMatchObject({ dims: ['day', 'area'], measures: ['fee'], range: { from: '2026-02-01', to: '2026-02-28' }, filters: [{ field: 'cust', values: ['10024'] }, { field: 'area', values: ['华东'] }] });
    await e.run('export_detail', { widget: 'a', filters: [{ field: 'area', values: ['华东'] }], range: { from: '2026-02-01', to: '2026-02-28' }, fields: ['day', 'area', 'fee'], sort: 'fee', format: 'xlsx' });
    expect(saved[0]).toMatchObject({ id: 'a', type: 'detail', dims: ['day', 'area'], measures: ['fee'], sort: { key: 'fee', desc: true } });
    // 导出时按这份定义重新算条件，结果和弹窗里一样
    expect(e.conditions(saved[0])).toMatchObject({ range: { from: '2026-02-01', to: '2026-02-28' }, filters: asked[0].filters });
    const no = await boot(d(), { canExport: false });
    await expect(no.run('export_detail', { widget: 'a', format: 'csv' })).rejects.toThrow(/导出权限/);
  });
  test('外部链接：换上点中的取值并转义；只允许指定的网站', async () => {
    const href = 'https://crm.example.com/c/{cust}?a={area}', settings = { embedHosts: ['*.example.com'] };
    const e = await boot(d({ href, filters: [{ field: 'cust', values: ['10 23'] }] }), { settings });
    expect(await e.run('open_link', { widget: 'a', values: { area: '华东' } })).toMatchObject({ url: 'https://crm.example.com/c/10%2023?a=%E5%8D%8E%E4%B8%9C' });
    await expect(e.run('open_link', { widget: 'a' })).rejects.toThrow(/区域/);
    await expect((await boot(d({ href }))).run('open_link', { widget: 'a', values: { area: '华东' } })).rejects.toThrow(/允许/);
  });
});
