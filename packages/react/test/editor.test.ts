// 组件编辑器的计算：换图、换数据集、放字段后，配置仍然有效，能留的设置都留着。
import { builtinWidgets, CHART_COLORS, checkWidget, type BIConfig, type Dashboard, type Dataset, type WidgetDef } from '@anbi/core';
import { describe, expect, test } from 'vitest';
import { boardFields, matchFields, fieldsIn } from '../src/edit/match';
import { putColor, settingProblem } from '../src/edit/SettingsPanel';
import { tabCommands } from '../src/edit/tabs';
import { batchItems } from '../src/edit/widget/batch';
import { addField, autoTitle, fitDataset, fitType, restore, setSlot, toType, withStyle } from '../src/edit/widget/model';

const types = builtinWidgets, V = (n: number) => Array.from({ length: n }, (_, i) => `值${i}`);
const ds: Dataset = {
  id: 'a', title: '权益', table: 't.a', dateField: 'dt',
  dims: { area: { label: '大区', values: V(4) }, branch: { label: '营业部', parent: 'area' }, kind: { label: '类型', values: V(3) }, city: { label: '城市' } },
  measures: { fee: { label: '手续费', unit: '元' }, ret: { label: '返还', unit: '元' }, vol: { label: '成交量', unit: '手' }, rate: { label: '留存率', format: 'percent', ratio: ['fee', 'vol'] }, eq: { label: '权益', unit: '元', nature: 'stock' } }
};
const other: Dataset = { id: 'b', title: '新表', table: 't.b', dateField: 'dt', dims: { region: { label: '大区', values: V(4) }, kind: { label: '类型', values: V(3) } }, measures: { amount: { label: '手续费', unit: '元' }, cnt: { label: '笔数' } } };
const conf = { menu: [], published: {}, datasets: { a: ds, b: other }, dashboards: { d: { title: 'd', dataset: 'a', widgets: [] } } } as unknown as BIConfig;
const ok = (w: WidgetDef, dsId = 'a') => checkWidget(JSON.parse(JSON.stringify(w)), { types, conf }, dsId);
const bar: WidgetDef = { id: 'x', type: 'bar', title: '图', w: 6, dims: ['area'], measures: ['fee', 'ret'], drill: ['area', 'branch'], link: true, top: 5, other: true, sort: { key: 'fee', desc: true }, style: { labels: true, names: { fee: '费' }, formats: { fee: { decimals: 1 } } } };

describe('换图', () => {
  test('任意两种图之间换来换去都是有效的配置', () => {
    for (const a of Object.keys(types)) for (const b of Object.keys(types)) {
      const w = toType(toType(bar, a, types, ds), b, types, ds), full = b === 'web' ? { ...w, url: 'https://x.example.com' } : b === 'text' ? { ...w, text: '字' } : w;
      expect(() => ok(full), `${a} → ${b}`).not.toThrow();
    }
  });
  test('放不下的字段先去掉，马上换回来还在', () => {
    const pie = toType(bar, 'pie', types, ds);
    expect(pie.measures).toEqual(['fee']);
    expect(pie.style?.names).toEqual({ fee: '费' });
    expect(toType(restore(pie, bar), 'bar', types, ds)).toEqual(bar);
  });
  test('提前说明换过去会怎样', () => {
    expect(fitType(bar, 'pie', types, ds).state).toBe('drop');
    expect(fitType({ ...bar, measures: ['fee'] }, 'pie', types, ds)).toEqual({ state: 'ok', text: '现在的字段正好能用' });
    expect(fitType({ ...bar, measures: ['fee'] }, 'combo', types, ds).text).toBe('会补上 1 个指标');
    expect(fitType(bar, 'stack', types, { ...ds, dims: { city: { label: '城市' } } }).state).toBe('no');
  });
});
describe('放字段', () => {
  test('点字段放进合适的位置，再点去掉；放不下说明原因', () => {
    const w: WidgetDef = { id: 'x', type: 'bar', title: '图', w: 6, dims: ['area'], measures: ['fee'] };
    expect(addField(w, types.bar, ds, 'ret')).toMatchObject({ measures: ['fee', 'ret'] });
    expect(addField(w, types.bar, ds, 'vol')).toContain('单位不同');
    expect(addField(w, types.bar, ds, 'kind')).toMatchObject({ dims: ['area'], series: 'kind' });
    expect(addField(w, types.bar, ds, 'fee')).toContain('至少要 1 个');
    expect(addField({ ...w, type: 'detail' }, types.detail, ds, 'rate')).toContain('不能放比率');
    expect(addField({ ...w, type: 'trend', dims: undefined }, types.trend, ds, 'month')).toMatchObject({ grain: 'month' });
  });
  test('去掉字段时，引用它的设置一起收拾', () => {
    const w = withStyle({ ...bar, calc: [{ fn: 'share', m: 'fee' }], time: { fee: 'avg' } }, { rules: [{ m: 'fee:share', op: '>', value: 0.5, tone: 'good' }], formats: { fee: { decimals: 1 } } }), n = setSlot(w, 'measures', ['vol']);
    expect(n).toMatchObject({ measures: ['vol'] });
    for (const k of ['sort', 'calc', 'time'] as const) expect(n[k], k).toBeUndefined();
    expect(n.style?.rules).toBeUndefined();
    expect(() => ok(n)).not.toThrow();
  });
});
test('换数据集：名称相同的字段对应过去，对不上的去掉、缺的补上', () => {
  const w: WidgetDef = { ...bar, filters: [{ field: 'city', values: ['值1'] }, { field: 'kind', values: ['值1'] }], tips: ['eq'] }, ks = fieldsIn(w, ds), m = matchFields(ds, other, ks), n = fitDataset(w, Object.fromEntries(ks.map(k => [k, m[k].to])), types, other);
  expect(n).toMatchObject({ dims: ['region'], measures: ['amount'], filters: [{ field: 'kind', values: ['值1'] }], sort: { key: 'amount' }, style: { names: { amount: '费' } } });
  expect(n.drill ?? n.tips).toBeUndefined();
  expect(() => ok(n, 'b')).not.toThrow();
});
test('自动标题', () => {
  expect(autoTitle({ id: 'x', type: 'rank', title: '', w: 6, dims: ['branch'], measures: ['fee'] }, ds)).toBe('营业部手续费排行');
  expect(autoTitle({ id: 'x', type: 'trend', title: '', w: 6, series: 'kind', measures: ['fee'] }, ds)).toBe('手续费走势（按类型）');
  expect(autoTitle({ id: 'x', type: 'stack', title: '', w: 6, dims: ['branch'], series: 'kind', measures: ['fee'] }, ds)).toBe('各营业部手续费（按类型）');
});
test('文字：换过来默认不带卡片标题，换回图时外观复原', () => {
  const t = toType(bar, 'text', types, ds); expect(t.style?.look).toBe('plain');
  expect(toType({ ...t, style: { look: 'banner' } }, 'bar', types, ds).style?.look).toBeUndefined();
});
test('批量修改：只改支持的图，条件同字段的换成新的，没变化的不提交', () => {
  const ws: WidgetDef[] = [{ ...bar, filters: [{ field: 'kind', values: ['值1'] }, { field: 'area', values: ['值1'] }] }, { id: 't', type: 'text', title: '字', w: 12, text: '字' }, { id: 'c', type: 'cross', title: '表', w: 12, dims: ['area'], measures: ['fee'], filters: [{ field: 'kind', values: ['值2'] }] }];
  const items = batchItems(ws, { style: { labels: null, legend: 'bottom' }, filters: { mode: 'add', list: [{ field: 'kind', values: ['值2'] }] } }, types, 'a');
  expect(items).toEqual([{ widget: 'x', patch: { style: { labels: null, legend: 'bottom' }, filters: [{ field: 'area', values: ['值1'] }, { field: 'kind', values: ['值2'] }] } }]);
  const swap = batchItems(ws, { swap: { from: 'a', to: other, map: { area: 'region', fee: 'amount', ret: null, branch: null, kind: 'kind' } }, style: {}, filters: { mode: 'keep', list: [] } }, types, 'a');
  expect(swap.map(i => i.widget)).toEqual(['x', 'c']);
  expect(swap[1].patch).toMatchObject({ dataset: 'b', dims: ['region'], measures: ['amount'] });
  expect(batchItems(ws, { style: {}, filters: { mode: 'keep', list: [] } }, types, 'a')).toEqual([]);
});
test('改页签换算成命令：先加、再移除、最后改名和排序，结果和表单一致', () => {
  const before = [{ id: 'a', title: '甲' }, { id: 'b', title: '乙' }, { id: 'c', title: '丙' }];
  expect(tabCommands(before, before, [])).toEqual([]);
  expect(tabCommands(before, [{ id: 'c', title: '丙' }, { id: 'n', title: '新 ' }, { id: 'a', title: '甲甲' }], [{ id: 'b', title: '乙', to: 'n' }])).toEqual([
    ['add_tab', { id: 'n', title: '新' }], ['remove_tab', { tab: 'b', moveTo: 'n' }], ['update_tab', { tab: 'c', index: 0 }], ['update_tab', { tab: 'n', index: 1 }], ['update_tab', { tab: 'a', title: '甲甲' }]
  ]);
  expect(tabCommands(before, before.slice(0, 2), [{ ...before[2], to: null }])).toEqual([['remove_tab', { tab: 'c' }]]);
});
test('换看板的数据集：图和查询条件用到的字段都要对应，别的数据集的图不算', () => {
  const d = { title: 'd', dataset: 'a', controls: ['date', 'kind', { id: 'x', kind: 'tree', levels: ['area', 'branch'] }], tabs: [{ id: 't', title: 't', controls: ['city'] }], widgets: [{ id: 'x', type: 'bar', title: '', w: 6, dims: ['area'], measures: ['fee'] }, { id: 'y', type: 'bar', title: '', w: 6, dataset: 'b', dims: ['region'], measures: ['cnt'] }] } as Dashboard;
  expect(boardFields(d, ds).sort()).toEqual(['area', 'branch', 'city', 'fee', 'kind']);
  expect(boardFields(d, other).sort()).toEqual(['cnt', 'region']);
});

describe('系统设置', () => {
  test('公司配色：改一个颜色，其余 7 个不动；选它做默认要先填', () => {
    const a = putColor([], 1, '#C8102E');
    expect(a).toEqual(['#2563eb', '#c8102e', ...CHART_COLORS.slice(2)]);
    expect([settingProblem('palette', 'custom'), settingProblem('palette', 'custom', a)]).toEqual([expect.stringContaining('还没有填公司配色'), '']);
  });
  test('不对的值当场说原因，不重复这一项的名称', () => {
    expect([settingProblem('brand', ''), settingProblem('embedHosts', ['oa example']), settingProblem('exportLimit', 1), settingProblem('accent', '#c8102e')]).toEqual(['需要 1–20 字', expect.stringMatching(/^“oa example”不是域名/), '应在 100–50000', '']);
  });
});
