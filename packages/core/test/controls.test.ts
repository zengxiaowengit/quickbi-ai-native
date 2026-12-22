// 查询控件的运行规则：级联取值、只清自己的条件、改设置时保留正在用的条件。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, createEngine, createMemoryStore, mapFilter, type BIConfig, type Dashboard, type Dataset, type DataSource, type Filter, type WidgetDef } from '../src';

const A: Dataset = {
  id: 'a', title: '甲', table: 'dw.a', dateField: 'dt',
  dims: { area: { label: '区域' }, branch: { label: '营业部' }, desk: { label: '柜台' }, kind: { label: '类型' } }, measures: { fee: { label: '手续费' } }
};
const B: Dataset = { ...A, id: 'b', title: '乙', table: 'dw.b' };
const W = (id: string, o: Partial<WidgetDef> = {}): WidgetDef => ({ id, type: 'bar', title: id, w: 6, dims: ['area'], measures: ['fee'], ...o });
/** 区域 → 营业部 → 柜台 */
const ROWS = [['华东', '东一', '东一甲'], ['华东', '东二', '东二甲'], ['华南', '南一', '南一甲']];
const asked: (Filter[] | undefined)[] = [];
const source: DataSource = {
  async dateRange() { return { from: '2025-01-01', to: '2026-03-31' }; },
  async values(_ds, field, within) {
    asked.push(within);
    const i = ['area', 'branch', 'desk'].indexOf(field);
    if (i < 0) return ['个人', '机构'];
    return [...new Set(ROWS.filter(r => (within ?? []).every(f => f.values.includes(r[['area', 'branch', 'desk'].indexOf(f.field)]))).map(r => r[i]))];
  },
  async query() { return { rows: [] }; },
  async detail() { return { rows: [], total: 0 }; }
};
const board: Dashboard = {
  title: 'x', dataset: 'a', widgets: [W('w1'), W('w2', { tab: 't1' })], tabs: [{ id: 't1', title: '一', controls: [{ id: 'k2', kind: 'select', field: 'kind' }, { id: 'd2', kind: 'date' }] }],
  controls: ['date', { id: 'desk', kind: 'select', field: 'desk', parent: 'branch' }, { id: 'branch', kind: 'select', field: 'branch', parent: 'area' }, 'area', 'kind']
};
const boot = () => createEngine({ store: createMemoryStore({ menu: [{ id: 'm', title: '目录', items: ['d'] }], dashboards: { d: board }, datasets: { a: A, b: B }, published: {} } as BIConfig, { types: builtinWidgets }), source, layout: { edit: true } });
const on = (e: Awaited<ReturnType<typeof boot>>) => Object.fromEntries(e.state.filters.map(f => [f.control ?? f.field, f.values]));

describe('级联', () => {
  test('可选的取值受全部上级限制，可以用还没提交的条件', async () => {
    const e = await boot(), desk = e.control('desk');
    await e.run('set_query', { filters: [{ field: 'area', values: ['华东'], control: 'area' }] });
    expect(await e.controlValues(desk)).toEqual(['东一甲', '东二甲']);
    expect(await e.controlValues(desk, [{ field: 'area', values: ['华南'], control: 'area' }])).toEqual(['南一甲']);
    // 取数层拿到的条件不带控件编号
    expect(asked.at(-1)).toEqual([{ field: 'area', values: ['华南'] }]);
  });
  test('取值太多时按输入的字去查', async () => {
    const e = await boot();
    await e.controlValues(e.control('branch'), [{ field: 'area', values: ['华东'], control: 'area' }], '东').catch(() => {});
    expect(asked.at(-1)).toEqual([{ field: 'area', values: ['华东'] }, { field: 'branch', values: ['东'], op: 'contains' }]);
  });
  test('上级改了，下级和下下级选不到的取值一起去掉（和控件的先后顺序无关）', async () => {
    const e = await boot();
    await e.run('set_query', { filters: [{ field: 'branch', values: ['东一'], control: 'branch' }, { field: 'desk', values: ['东一甲'], control: 'desk' }] });
    await e.run('set_query', { filters: [{ field: 'area', values: ['华南'], control: 'area' }] });
    expect(on(e)).toEqual({ area: ['华南'] });
  });
});

test('清一个控件的条件，不影响同字段的另一个控件；只写字段时都清掉', async () => {
  const e = await boot();
  const both = () => e.run('set_query', { filters: [{ field: 'kind', values: ['个人'], control: 'kind' }, { field: 'kind', values: ['机构'], control: 'k2' }] });
  await both();
  await e.run('set_query', { filters: [{ field: 'kind', values: [], control: 'k2' }] });
  expect(on(e)).toEqual({ kind: ['个人'] });
  await both();
  await e.run('set_query', { filters: [{ field: 'kind', values: [] }] });
  expect(on(e)).toEqual({});
});

test('改控件的名称、范围时保留正在用的条件；改默认值时按新的默认显示', async () => {
  const e = await boot();
  await e.run('set_query', { filters: [{ field: 'area', values: ['华东'], control: 'area' }] });
  await e.run('update_control', { control: 'area', patch: { label: '大区', only: ['w1'] } });
  await e.run('update_control', { control: 'area', index: 0 });
  expect(on(e)).toEqual({ area: ['华东'] });
  await e.run('update_control', { control: 'area', patch: { default: { values: ['华南'] } } });
  expect(on(e)).toEqual({ area: ['华南'] });
  await e.run('update_control', { control: 'date', patch: { default: { preset: 'last7' } } });
  expect(e.state.range).toMatchObject({ preset: 'last7', to: '2026-03-31' });
  await e.run('update_control', { control: 'd2', patch: { default: { preset: 'month' } } });
  expect(e.state.ranges.d2).toMatchObject({ preset: 'month', from: '2026-03-01' });
});

test('一次改几个日期控件', async () => {
  const e = await boot();
  await e.run('set_query', { ranges: { date: { preset: 'month' }, d2: { from: '2026-01-01', to: '2026-01-31' } } });
  expect(e.state.range.preset).toBe('month');
  expect(e.state.ranges.d2).toEqual({ from: '2026-01-01', to: '2026-01-31' });
  await expect(e.run('set_query', { ranges: { area: { preset: 'month' } } })).rejects.toThrow('不是日期控件');
});

test('树形控件也能设成不影响某个数据集', () => {
  const f: Filter = { field: 'area', values: [], op: 'tree', levels: ['area', 'branch'], paths: [['华东']] }, c = { id: 't', kind: 'tree' as const, levels: ['area', 'branch'] }, dss = { a: A, b: B };
  expect(mapFilter(board, dss, f, 'a', 'b', c)).toMatchObject({ field: 'area', levels: ['area'] });
  expect(mapFilter(board, dss, f, 'a', 'b', { ...c, map: { b: null } })).toBeNull();
});
test('数据集保存后重新取日期范围，取到之前仍然有旧的可用', async () => {
  const e = await boot(), old = source.dateRange; let hold = () => {};
  source.dateRange = async () => { await new Promise<void>(r => { hold = r; }); return { from: '2025-01-01', to: '2026-04-30' }; };
  try {
    const p = e.run('save_dataset', { dataset: { ...A, desc: '改了' } });
    await new Promise(r => setTimeout(r, 5));
    expect(e.dataRange('a').to).toBe('2026-03-31');
    hold(); await p;
    expect(e.dataRange('a').to).toBe('2026-04-30');
  } finally { source.dateRange = old; }
});
