// 数据集面板的计算：改用途、改编号、公式换算和试算、使用情况、找表排序。
import { checkDataset, createEngine, type Column, type Dataset, type DataSource, type Lineage, type SpaceDoc } from '@anbi/core';
import { describe, expect, test } from 'vitest';
import { boardsOf, datasetDiff, drop, exprToText, fieldRows, renameKey, setRole, textToExpr, tryMeasure, usesOf } from '../src/edit/dataset/model';
import { sortTables, sqlErr } from '../src/edit/dataset/Source';
import { setOpts } from '../src/edit/fields';

const ds: Dataset = {
  id: 'a', title: '权益', table: 't.a', dateField: 'dt', grain: ['area', 'branch'], detail: ['branch', 'fee'],
  dims: { area: { label: '大区' }, branch: { label: '营业部', parent: 'area' } },
  measures: { fee: { label: '手续费', unit: '元' }, cost: { label: '成本', column: 'cost_amt' }, rate: { label: '留存率', format: 'percent', ratio: ['fee', 'cost'] }, net: { label: '净收入', expr: '(fee - cost) / 2' } }
};
const cols: Column[] = [{ name: 'dt', type: 'DATE' }, { name: 'AREA', type: 'VARCHAR(20)' }, { name: 'branch', type: 'VARCHAR(20)' }, { name: 'fee', type: 'DECIMAL(18,2)' }, { name: 'cust_id', type: 'VARCHAR(32)', comment: '客户编号：资金账号' }, { name: 'kind', type: 'VARCHAR(2)', comment: '客户类型', values: [{ value: '1', label: '个人' }, { value: '2', label: '机构' }] }, { name: 'dau', type: 'INT', label: '活跃人数', additive: false, unit: '人' }];
const ok = (d: Dataset) => expect(() => checkDataset(JSON.parse(JSON.stringify(d)))).not.toThrow();

describe('字段', () => {
  test('用到的在前，没用到的列在后；日期列、公式不算列', () => {
    expect(fieldRows(ds, cols).map(r => [r.key, r.role, r.type])).toEqual([['area', 'dim', 'VARCHAR(20)'], ['branch', 'dim', 'VARCHAR(20)'], ['fee', 'measure', 'DECIMAL(18,2)'], ['cost', 'measure', undefined], ['cust_id', '', 'VARCHAR(32)'], ['kind', '', 'VARCHAR(2)'], ['dau', '', 'INT']]);
  });
  test('改用途：名称、单位、编码、不能相加都带上；文字列当指标默认去重计数', () => {
    const at = (d: Dataset, c: string) => fieldRows(d, cols).find(r => r.column === c)!;
    let d = setRole(ds, at(ds, 'cust_id'), 'measure');
    expect(d.measures.cust_id).toEqual({ label: '客户编号', agg: 'distinct', desc: '客户编号：资金账号' });
    d = setRole(d, at(d, 'kind'), 'dim');
    expect(d.dims.kind).toEqual({ label: '客户类型', values: ['个人', '机构'], codes: { 1: '个人', 2: '机构' } });
    d = setRole(d, at(d, 'dau'), 'measure');
    expect(d.measures.dau).toEqual({ label: '活跃人数', unit: '人', additive: false });
    ok(d);
    expect(setRole(d, at(d, 'area'), '')).toMatchObject({ grain: ['branch'], dims: { branch: { label: '营业部' } } });
  });
  test('去掉字段清掉上级、粒度、明细列；改编号时引用一起改，列名不变', () => {
    const d = drop(ds, 'area', 'dim');
    expect([d.dims.branch.parent, d.grain]).toEqual([undefined, ['branch']]);
    const r = renameKey(renameKey(ds, 'fee', 'income'), 'area', 'region');
    expect(r).toMatchObject({ detail: ['branch', 'income'], grain: ['region', 'branch'], dims: { region: { column: 'area' }, branch: { parent: 'region' } }, measures: { income: { column: 'fee' }, rate: { ratio: ['income', 'cost'] }, net: { expr: '(income - cost) / 2' } } });
    expect(renameKey(ds, 'cost', 'cost_amt').measures.cost_amt).toEqual({ label: '成本' });
    ok(r);
  });
});
describe('公式', () => {
  test('编号和名称互换；名称写错、绕回自己都说清楚', () => {
    expect(exprToText('(fee - cost) / 2', ds)).toBe('([手续费] - [成本]) / 2');
    expect(textToExpr('（[手续费] - [成本]）÷ 2', ds)).toEqual(['(fee - cost)/ 2', '']);
    expect(textToExpr('[利息] * 2', ds)[1]).toBe('没有叫「利息」的指标');
    expect(textToExpr('[净收入] + 1', ds, 'net')[1]).toContain('用到自己');
    expect(textToExpr('[净收入] + 1', ds, 'fee')[1]).toContain('用到自己');
    expect(textToExpr('[手续费] +', ds)[1]).not.toBe('');
    expect(textToExpr('', ds)[1]).not.toBe('');
  });
  test('用预览的几行试算：先加总再计算', () => {
    const rows = [{ fee: 10, cost_amt: 40 }, { fee: '20', cost_amt: 60 }];
    expect(tryMeasure(ds, 'rate', rows)).toBeCloseTo(0.3);
    expect(tryMeasure(ds, 'net', rows)).toBe(-35);
  });
});
test('用在哪里：几张表下的同一个看板只列一次，按字段数出用到的地方', () => {
  const b = { id: 'x', title: '总览', published: true, widgets: [{ id: 'w1', title: '走势', type: 'trend', fields: ['rate', 'fee', 'cost'] }], controls: [{ id: 'c', label: '大区', fields: ['area'] }] }, at = (table: string, x: typeof b) => ({ table, datasets: [{ id: 'a', title: '权益', owner: null, level: 'table' as const, fields: [], boards: [x] }] });
  // 关联两张表的 SQL 数据集：同一张图在两张表下各列出自己用到的字段
  const l: Lineage = { version: 1, tables: [at('t.a', { ...b, widgets: [{ ...b.widgets[0], fields: ['rate', 'fee'] }] }), at('t.b', { ...b, widgets: [{ ...b.widgets[0], fields: ['cost'] }], controls: [] })] };
  expect(boardsOf(l)).toEqual([b]);
  expect(usesOf([b], 'cost').map(u => u.name)).toEqual(['走势']);
  expect(usesOf([b], 'area').map(u => u.name)).toEqual(['查询条件「大区」']);
  expect(usesOf([b], 'branch')).toEqual([]);
});
test('找表：权威表在前，没权限的靠后，不建议用的最后', () => {
  expect(sortTables([{ name: 'd', status: 'deprecated' }, { name: 'n', access: false }, { name: 'm' }, { name: 'a', status: 'authoritative' }]).map(t => t.name)).toEqual(['a', 'm', 'n', 'd']);
  expect(sqlErr('SELECT a FROM t.b')).toBe('');
  expect(sqlErr('DELETE FROM t.b')).not.toBe('');
});
test('数据集两个版本的差别', () => {
  const { area: _a, ...dims } = ds.dims;
  expect(datasetDiff(ds, { ...ds, title: '新', dims: { ...dims, kind: { label: '类型' } }, measures: { ...ds.measures, fee: { label: '手续费', unit: '万元' } } })).toBe('加了 类型；去掉了 大区；改了 手续费；改了来源或说明');
  expect(datasetDiff(ds, ds)).toBe('');
});

test('搭报表时选数据集：表没有分到的排在后面、写明找谁；空间超管都能选', async () => {
  const space: SpaceDoc = { title: '一号', kind: 'dept', account: 'a', on: true, tables: ['t.a', 't.b'].map(name => ({ name, at: '2026-01-01' })), members: [{ user: 'o', name: '超管甲', role: 'owner' }, { user: 'b', name: '搭建乙', role: 'builder', tables: ['t.b'] }] };
  const opts = async (id: string) => setOpts(await createEngine({ config: { datasets: { a: ds, b: { ...ds, id: 'b', title: '成交', table: 't.b', view: 'same' } }, dashboards: {}, menu: [], published: {}, space }, source: {} as DataSource, user: { id, name: id } }), 'a');
  expect((await opts('b')).map(o => [o.value, o.off])).toEqual([['b', undefined], ['a', '表 t.a 没有分给你，请联系空间超管（超管甲）分配']]);
  expect((await opts('o')).map(o => [o.value, o.tag, o.off])).toEqual([['a', '看板默认', undefined], ['b', '大家看一样的', undefined]]);
});
