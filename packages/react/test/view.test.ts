// 看数时的说明：取数失败怎么说、数据范围怎么说、点中的取值怎么变成明细的条件。
import { describe, expect, test } from 'vitest';
import { BIError, type Dataset } from '@anbi/core';
import { explain, sameAsk } from '../src/data';
import { cellQuery } from '../src/pick';
import { denied, scopeBrief, type Scope } from '../src/scope';

const scope = (x: Partial<Scope>): Scope => ({ dataset: 'fund', title: '营业部资金', by: 'self', account: '你的账号', rules: [], ...x });
const rule = (label: string, values: 'all' | string[]) => ({ table: 't', dim: label, label, values });

describe('取数失败怎么说', () => {
  test('按原因说人话；没有权限的可以去申请', () => {
    expect(explain(new TypeError('Failed to fetch')).title).toBe('连不上数据服务');
    expect(explain(new BIError('查询超过 60 秒没有返回，已经停止', 504)).title).toBe('查询超时了');
    expect(explain(new BIError('你的账号没有查看表 a.b 的权限', 403))).toMatchObject({ deny: true, hint: '你的账号没有查看表 a.b 的权限' });
    expect(explain(new BIError('登录失效', 401)).retry).toBe(false);
  });
  test('英文的权限报错换成下一步，不原样给看的人', () => expect(explain(new BIError('Access denied for table', 403)).hint).toBe('需要的话请申请数据权限。'));
  test('只是自动刷新时认得出是同一个请求', () => {
    const ask = (n: number, range = 'a') => JSON.stringify(['w', range, [], null, n]);
    expect(sameAsk(ask(1), ask(2))).toBe(true);
    expect(sameAsk(ask(1), ask(2, 'b'))).toBe(false);
    expect(sameAsk('', ask(1))).toBe(false);
  });
});

describe('数据范围怎么说', () => {
  test('全部、一部分、一点都看不到', () => {
    expect(scopeBrief([scope({ rules: [rule('分公司', 'all')] })])).toEqual({ text: '全部', level: 'all' });
    expect(scopeBrief([scope({ rules: [rule('分公司', ['上海', '江苏', '浙江'])] })])).toEqual({ text: '分公司：上海、江苏 等 3 个', level: 'part' });
    expect(scopeBrief([scope({ rules: [rule('分公司', [])] })]).level).toBe('none');
    expect(scopeBrief([scope({ by: 'platform' })]).text).toBe('大家看到的都一样');
  });
  test('读不到权限说明的不当成没有权限', () => {
    const none = scope({ rules: [rule('分公司', [])] });
    expect(denied([none, scope({ rules: [rule('分公司', [])], error: '读不到' }), scope({})])).toEqual([none]);
    expect(denied(null)).toEqual([]);
  });
});

describe('点中的一格换成明细的条件', () => {
  const ds = { id: 'd', title: 'D', dims: { area: { label: '区域', values: ['华东', '华北'] }, cust: { label: '客户' } }, measures: {} } as unknown as Dataset;
  test('时间换成起止日期，几个时间取交集', () => {
    expect(cellQuery(ds, [{ field: 'month', value: '2026-02' }, { field: 'area', value: '华东' }])).toEqual({ filters: [{ field: 'area', values: ['华东'] }], range: { from: '2026-02-01', to: '2026-02-28' }, merged: false });
    expect(cellQuery(ds, [{ field: 'month', value: '2026-02' }, { field: 'day', value: '2026-02-03' }]).range).toEqual({ from: '2026-02-03', to: '2026-02-03' });
  });
  test('“其他”是合并出来的，不能当条件', () => expect(cellQuery(ds, [{ field: 'cust', value: '其他' }])).toEqual({ filters: [], merged: true }));
});
