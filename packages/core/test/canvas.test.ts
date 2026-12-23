// 画布操作：几个组件一起移动、拖到别的页签、粘贴、复制的落点；看明细和外部链接。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, createEngine, createMemoryStore, fitGap, layoutRects, moveRects, overlaps, type BIConfig, type Dashboard, type Dataset, type DataSource, type Rects, type Settings, type WidgetDef } from '../src';

const A: Dataset = {
  id: 'a', title: '甲', table: 'dw.a', dateField: 'dt', dims: { area: { label: '区域', values: ['华东', '华南'] }, cust: { label: '客户' } },
  measures: { fee: { label: '手续费', unit: '元' }, cnt: { label: '笔数', unit: '笔' }, avg: { label: '笔均', ratio: ['fee', 'cnt'] } }
};
const W = (id: string, o: Partial<WidgetDef> = {}): WidgetDef => ({ id, type: 'bar', title: id, w: 6, h: 200, dims: ['area'], measures: ['fee'], ...o });
const source: DataSource = {
  async dateRange() { return { from: '2025-01-01', to: '2026-03-31' }; }, async values(_d, f) { return f === 'area' ? ['华东', '华南'] : ['10 23', '10024']; },
  async query() { return { rows: [] }; }, async detail() { return { rows: [{ day: '2026-03-01', area: '华东', fee: 1 }], total: 1 }; }
};
const boot = (d: Dashboard, o: object = {}, settings?: Partial<Settings>) => {
  const conf: BIConfig = { menu: [{ id: 'm', title: '目录', items: ['d', 'x'] }], dashboards: { d, x: { title: '另一个', dataset: 'a', widgets: [] } }, datasets: { a: A }, published: {}, settings };
  return createEngine({ store: createMemoryStore(conf, { types: builtinWidgets }), source, ...o });
};
const clean = (rs: Rects) => { const all = [...rs.values()]; return all.every((a, i) => all.every((b, j) => i >= j || !overlaps(a, b))); };
const R = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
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
  test('新组件没写宽度：按类型取，最后一行有空位就补满；给了宽度照给的来', async () => {
    const add = async (ws: WidgetDef[], o: object) => { const e = await boot({ title: 'x', dataset: 'a', widgets: ws }), { id: _i, w: _w, h: _h, ...def } = W('n'); const r = await e.run('add_widget', { widget: { ...def, ...o } }); return at(e.rects(), r.widget); };
    const trend = { type: 'trend', dims: undefined };
    expect((await add([], trend)).slice(0, 3)).toEqual([0, 0, 8]);
    expect((await add([W('a')], trend)).slice(0, 3)).toEqual([6, 0, 6]);
    expect((await add([W('a')], { ...trend, w: 8 })).slice(0, 3)).toEqual([0, 200, 8]);
    // 前一个有固定位置：新的写上位置，高度和它对齐
    expect(await add([W('a', { x: 0, y: 0, h: 320 })], trend)).toEqual([6, 0, 6, 320]);
    expect((await add([W('a', { x: 0, y: 0, w: 12 })], trend)).slice(0, 3)).toEqual([0, 200, 8]);
    // 空位太窄就另起一行
    expect((await add([W('a', { w: 10 })], trend)).slice(0, 3)).toEqual([0, 200, 8]);
  });
  test('空位：拖进来的正好补满，旁边更高时接在已有组件下面', () => {
    const rs: Rects = new Map([['a', R(0, 0, 6, 400)], ['b', R(6, 0, 6, 200)], ['c', R(0, 400, 12, 200)]]), size = { w: 8, h: 336 };
    expect(fitGap(new Map([['a', R(0, 0, 6, 400)]]), { x: 9, y: 100 }, size)).toEqual(R(6, 0, 6, 400));
    expect(fitGap(rs, { x: 9, y: 300 }, size)).toEqual(R(6, 200, 6, 336));
    expect(fitGap(rs, { x: 3, y: 100 }, size)).toBeNull();
    expect(fitGap(rs, { x: 3, y: 700 }, size)).toBeNull();
    // 空位比它宽得多：保持本来的宽度，跟着指针
    expect(fitGap(new Map([['a', R(0, 0, 4, 336)]]), { x: 9, y: 100 }, { w: 4, h: 336 })).toEqual(R(7.5, 0, 4, 336));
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

test('看明细：带上点中的条件和先按哪个指标排', async () => {
  const e = await boot({ title: 'x', dataset: 'a', widgets: [W('a')] });
  await e.run('show_detail', { widget: 'a', filters: [{ field: 'area', values: ['华东'] }], sort: { key: 'fee', desc: true } });
  expect(e.state.dialog).toMatchObject({ widget: 'a', mode: 'rows', filters: [{ field: 'area', values: ['华东'] }], sort: { key: 'fee', desc: true } });
});

describe('外部链接', () => {
  const d = (o: Partial<WidgetDef> = {}): Dashboard => ({ title: 'x', dataset: 'a', widgets: [W('a', { filters: [{ field: 'cust', values: ['10024'] }], ...o })] });
  test('外部链接：换上点中的取值并转义；只允许指定的网站', async () => {
    const href = 'https://crm.example.com/c/{cust}?a={area}', settings = { embedHosts: ['*.example.com'] };
    const e = await boot(d({ href, filters: [{ field: 'cust', values: ['10 23'] }] }), {}, settings);
    expect(await e.run('open_link', { widget: 'a', values: { area: '华东' } })).toMatchObject({ url: 'https://crm.example.com/c/10%2023?a=%E5%8D%8E%E4%B8%9C' });
    await expect(e.run('open_link', { widget: 'a' })).rejects.toThrow(/区域/);
    await expect((await boot(d({ href }))).run('open_link', { widget: 'a', values: { area: '华东' } })).rejects.toThrow(/允许/);
  });
});
