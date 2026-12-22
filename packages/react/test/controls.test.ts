// 查询条件的计算：日历、树形勾选、草稿和条件的换算、每个条件管哪些图、换数据集时的字段对应、拖拽落点。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, createEngine, createMemoryStore, type BIConfig, type Dashboard, type Dataset, type DataSource, type WidgetDef } from '@anbi/core';
import { firstMonth, monthGrid, moveFocus, parseTyped, pickRange, presetGroups, rangeName, whole, yearGrid, years } from '../src/controls/calendar';
import { childrenOf, fromState, isEmpty, reach, summary, toFilter, valueKey } from '../src/controls/model';
import { buildTree, isAll, stateOf, toggle, visibleRows } from '../src/controls/tree';
import { insertAt, moveTo } from '../src/edit/drag';
import { below, levelChains } from '../src/edit/fields';
import { matchField, widgetFields } from '../src/edit/match';

const info = { from: '2025-03-10', to: '2026-06-18' };

describe('日历', () => {
  test('一个月固定 6 行、周一开头；没有数据的日期不能选', () => {
    const g = monthGrid('2026-06', info), days = g.flat();
    expect([g.length, g[0][0].key, days.filter(c => !c.out).length]).toEqual([6, '2026-06-01', 30]);
    expect(days.filter(c => !c.out && !c.off).at(-1)!.key).toBe('2026-06-18');
    expect(monthGrid('2026-02', info)[0][0]).toMatchObject({ key: '2026-01-26', out: true });
  });
  test('按月、季、年的格子：只要有一天有数据就能选', () => {
    expect(yearGrid('2025', 'month', info).map(c => c.off)).toEqual([true, true, ...Array(10).fill(false)]);
    expect(yearGrid('2026', 'quarter', info).map(c => c.off)).toEqual([false, false, true, true]);
    expect(years(info).filter(c => !c.off).map(c => c.key)).toEqual(['2025', '2026']);
  });
  test('点一格是一整段，再点一格连成一段；先点后面的也行；超出数据范围的截掉', () => {
    expect(pickRange(null, '2026-02', 'month', info)).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(pickRange('2026-06', '2026-02', 'month', info)).toEqual({ from: '2026-02-01', to: '2026-06-18' });
    expect(pickRange('2026-06-10', '2026-06-03', 'day', info)).toEqual({ from: '2026-06-03', to: '2026-06-10' });
    expect(pickRange(null, '2025-Q1', 'quarter', info)).toEqual({ from: '2025-03-10', to: '2025-03-31' });
  });
  test('方向键移动，不走出有数据的范围', () => {
    expect(moveFocus('2026-06-01', 'day', 'left', info)).toBe('2026-05-31');
    expect(moveFocus('2026-06-15', 'day', 'down', info)).toBe('2026-06-18');
    expect(moveFocus('2026-06-10', 'day', 'prev', info)).toBe('2026-05-10');
    expect(moveFocus('2026-01', 'month', 'left', info)).toBe('2025-12');
    expect(moveFocus('2025-Q1', 'quarter', 'left', info)).toBe('2025-Q1');
    expect(moveFocus('2026-06-10', 'day', 'home', info)).toBe('2026-06-08');
  });
  test('区间说成人话', () => {
    expect(rangeName({ from: '2026-01-01', to: '2026-03-31' }, 'month')).toBe('2026年1月 – 3月');
    expect(rangeName({ from: '2026-01-01', to: '2026-03-31' }, 'quarter')).toBe('2026年一季度');
    expect(rangeName({ from: '2025-12-01', to: '2026-01-31' }, 'month')).toBe('2025年12月 – 2026年1月');
    expect(rangeName({ from: '2026-01-02', to: '2026-03-31' }, 'month')).toBe('2026-01-02 至 03-31');
    expect(whole({ from: '2026-06-01', to: '2026-06-18' }, 'month', info)).toBe(true);
    expect(firstMonth({ from: '2026-01-01', to: '2026-06-18' }, true)).toBe('2026-05');
  });
  test('手写日期：几种写法都认，不存在的日期不认', () => {
    expect(['2026-6-1', '2026/06/01', '20260601', '2026年6月1日'].map(parseTyped)).toEqual(Array(4).fill('2026-06-01'));
    expect(['2026-02-30', '昨天', '2026-13-01'].map(parseTyped)).toEqual([null, null, null]);
  });
  test('按月选时只给整月以上的快捷区间', () => {
    expect(presetGroups('month').flatMap(g => g.keys)).not.toContain('last7');
    expect(presetGroups('day').map(g => g.title)).toEqual(['最近', '本期', '上期', '全部']);
  });
});

describe('树形', () => {
  const tree = buildTree([['华东', '江苏', '南京'], ['华东', '江苏', '苏州'], ['华东', '浙江', '杭州'], ['华南', '广东', '广州']]);
  test('选上级等于选下面全部；去掉其中一个时拆成其余的', () => {
    const a = toggle(tree, [], ['华东']);
    expect([stateOf(a, ['华东', '江苏', '南京']), stateOf(a, ['华南'])]).toEqual(['on', 'off']);
    const b = toggle(tree, a, ['华东', '江苏', '南京']);
    expect(b).toEqual([['华东', '江苏', '苏州'], ['华东', '浙江']]);
    expect(stateOf(b, ['华东'])).toBe('half');
  });
  test('下级都选上了就收成上级；顶层都选上等于不限', () => {
    let s = toggle(tree, [], ['华东', '江苏', '苏州']);
    s = toggle(tree, s, ['华东', '江苏', '南京']);
    expect(s).toEqual([['华东', '江苏']]);
    s = toggle(tree, s, ['华东', '浙江']);
    expect(s).toEqual([['华东']]);
    expect(isAll(tree, s)).toBe(false);
    expect(isAll(tree, toggle(tree, s, ['华南']))).toBe(true);
  });
  test('现在没有数据的节点不会被悄悄去掉', () => { expect(toggle(tree, [['西北', '陕西']], ['华南'])).toEqual([['华南'], ['西北', '陕西']]); });
  test('搜索只留匹配的和它的上级，并自动展开', () => {
    expect(visibleRows(tree, new Set(), '苏州').map(r => r.node.name)).toEqual(['华东', '江苏', '苏州']);
    expect(visibleRows(tree, new Set()).map(r => r.node.name)).toEqual(['华东', '华南']);
  });
});

const A: Dataset = {
  id: 'a', title: '成交', table: 'dw.a', dateField: 'dt',
  dims: { area: { label: '区域' }, branch: { label: '营业部', parent: 'area' }, desk: { label: '柜台', parent: 'branch' }, cust: { label: '客户名称', column: 'cust_nm' } }, measures: { fee: { label: '手续费' }, amt: { label: '成交金额（元）' } }
};
const B: Dataset = { id: 'b', title: '开户', table: 'dw.b', dateField: 'dt', dims: { region: { label: '区域' }, c: { label: '客户', column: 'cust_nm' } }, measures: { amount: { label: '成交金额' }, fee: { label: '手续费' } } };
const W = (id: string, o: Partial<WidgetDef> = {}): WidgetDef => ({ id, type: 'bar', title: id, w: 6, dims: ['area'], measures: ['fee'], ...o });
const board: Dashboard = {
  title: 'x', dataset: 'a', tabs: [{ id: 't1', title: '一', controls: ['date'] }, { id: 't2', title: '二' }],
  controls: ['date', { id: 'area', kind: 'select', field: 'area', only: ['w1', 'w2'] }, { id: 'branch', kind: 'select', field: 'branch', parent: 'area' }, { id: 'amt', kind: 'number', field: 'amt' }, { id: 'reg', kind: 'select', field: 'cust', map: { b: null } }],
  widgets: [W('w1', { tab: 't1' }), W('w2', { tab: 't1', dataset: 'b', dims: ['region'] }), W('w3', { range: { preset: 'last7' } }), W('k', { type: 'kpi', dims: undefined }), W('w4', { tab: 't2' })]
};
const source: DataSource = { async dateRange() { return info; }, async values() { return []; }, async query() { return { rows: [] }; }, async detail() { return { rows: [], total: 0 }; } };
const boot = () => createEngine({ store: createMemoryStore({ menu: [{ id: 'm', title: '目录', items: ['d'] }], dashboards: { d: board }, datasets: { a: A, b: B }, published: {} } as BIConfig, { types: builtinWidgets }), source });

describe('条件的草稿', () => {
  test('草稿和引擎的条件互相换算；清空时发空条件，只清自己', async () => {
    const e = await boot(), area = e.control('area'), amt = e.control('amt');
    expect(toFilter(area, { values: ['华东'] })).toEqual({ field: 'area', values: ['华东'], control: 'area' });
    expect(toFilter(area, {})).toEqual({ field: 'area', values: [], control: 'area' });
    expect(toFilter(amt, { min: 0 })).toEqual({ field: 'amt', values: [], control: 'amt', op: 'range', min: 0 });
    // 全部选中等于不限
    expect(isEmpty(area, { values: ['华东', '华南'], all: true })).toBe(true);
    expect(valueKey(area, { values: ['a', 'b'] })).toBe(valueKey(area, { values: ['b', 'a'] }));
    e.state.filters = [toFilter(amt, { min: 1, max: 9 }), { ...toFilter(area, { values: ['华东'] }), op: 'not' }];
    expect([summary(e, amt, fromState(e, amt)), summary(e, area, fromState(e, area))]).toEqual(['1 – 9', '不含 华东']);
  });
  test('级联的下游', async () => { expect(childrenOf('area', (await boot()).allControls()).map(c => c.id)).toEqual(['branch']); });
  test('每个条件管哪些图，管不到的说明原因', async () => {
    const e = await boot(), why = (id: string) => Object.fromEntries(reach(e, e.control(id)).miss.map(m => [m.w.id, m.why]));
    expect(e.visible().map(w => w.id).sort()).toEqual(['k', 'w1', 'w2', 'w3']);
    expect(why('area')).toEqual({ w3: '这个条件只管指定的图', k: '这个条件只管指定的图', w2: '数据集「开户」里没有对应的字段' });
    expect(why('reg').w2).toBe('设置了不影响这个数据集');
    expect(why('amt').k).toContain('没有按类别分组');
    expect(why('date')).toMatchObject({ w3: '它有自己的时间范围', w1: expect.stringContaining('页签自己的') });
    expect(reach(e, e.control('t1.date')).hit.map(w => w.id)).toEqual(['w1', 'w2']);
  });
});

test('换数据集时的字段对应：同名、名称相同、同一列、名称相近', () => {
  expect(matchField(A, B, 'fee')).toEqual({ to: 'fee', how: 'same' });
  expect(matchField(A, B, 'area')).toEqual({ to: 'region', how: 'label' });
  expect(matchField(A, B, 'cust')).toEqual({ to: 'c', how: 'column' });
  expect(matchField(A, B, 'amt')).toEqual({ to: 'amount', how: 'like' });
  expect(matchField(A, B, 'desk')).toEqual({ to: null, how: 'none' });
  expect(widgetFields(W('x', { sort: { key: 'amt', desc: true }, dims: ['month'], filters: [{ field: 'area', values: ['a'] }], text: '{{fee:yoy}}' }), A).sort()).toEqual(['amt', 'area', 'fee']);
});

test('登记了上下级的维度连成层级', () => {
  expect(levelChains(A)).toEqual([['area', 'branch', 'desk']]);
  expect(below(A, 'branch')).toEqual(['branch', 'desk']);
  expect(below(A, 'cust')).toEqual(['cust']);
});

test('拖拽落点：换行排列先看行再看左右，竖排看上下', () => {
  const r = (left: number, top: number) => ({ left, right: left + 100, top, bottom: top + 30 }), row = [r(0, 0), r(110, 0), r(0, 40)];
  expect([insertAt(row, 10, 10), insertAt(row, 90, 10), insertAt(row, 200, 10), insertAt(row, 300, 60)]).toEqual([0, 1, 2, 3]);
  expect([insertAt([r(0, 0), r(0, 40)], 50, 5), insertAt([r(0, 0), r(0, 40)], 50, 30), insertAt([r(0, 0), r(0, 40)], 50, 66)]).toEqual([0, 1, 2]);
  expect(moveTo(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'a', 'c']);
  expect(moveTo(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
});
