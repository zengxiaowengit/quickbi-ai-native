// 看数时的说明：取数失败怎么说、数据范围怎么说、点中的取值怎么变成明细的条件。
import { describe, expect, test } from 'vitest';
import { BIError, type Dataset } from '@anbi/core';
import { explain, sameAsk } from '../src/data';
import { cellQuery } from '../src/pick';
import { viewNotes } from '../src/edit/dataset/View';
import { expires } from '../src/edit/SharePanel';
import { scopeSaid } from '../src/export/content';
import { seesOf } from '../src/Publish';
import { dimsOf, isPart, saidOf, scopeLines, type Scope } from '../src/scope';

const scope = (x: Partial<Scope>): Scope => ({ dataset: 'fund', title: '资金', view: 'each', by: 'rules', account: 'a', rules: [], tables: [], ...x });
const rule = (dim: string, values: 'all' | string[], table = 't') => ({ table, dim, label: dim, values: values === 'all' ? values : values.map(v => ({ value: v, label: v })) });

describe('取数失败怎么说', () => {
  test('按原因说人话；没有权限的可以去申请', () => {
    expect(explain(new TypeError('Failed to fetch')).title).toBe('连不上数据服务');
    expect(explain(new BIError('查询超过 60 秒没有返回，已经停止', 504)).title).toBe('查询超时了');
    expect(explain(new BIError('你的账号没有查看表 a.b 的权限', 403))).toMatchObject({ deny: true, hint: '你的账号没有查看表 a.b 的权限' });
    expect(explain(new BIError('登录失效', 401)).retry).toBe(false);
  });
  test('读不到权限、表没有登记、没有打开明细，各有各的说法，都不说成没有数据或没有权限', () => {
    expect(explain(new BIError('暂时读不到你的权限，所以先不出数。请过几分钟再试', 503))).toMatchObject({ title: '暂时读不到你的权限', hint: expect.stringContaining('过几分钟再试') });
    const none = explain(new BIError('a.b 还没有登记过滤方式，请联系数据平台', 422));
    expect(none).toMatchObject({ title: '这份数据查不出数', retry: false });
    expect(none.hint).toContain('没有登记');
    const rows = explain(new BIError('「行情」是“大家看一样的”，这个看板没有打开明细和导出。需要的话请联系空间超管', 403));
    expect(rows.title).toBe('这个看板不能看明细');
    expect(rows.deny).toBeFalsy();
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
  test('说法一样的合成一句；有要过滤的就不提“大家看一样的”；查不出数的写在前面', () => {
    const mine = '按分公司过滤，你能看：上海', open = scope({ dataset: 'daily', view: 'same', by: 'space', summary: '能打开这个看板的人，看到的都一样' });
    expect(scopeLines([open, scope({ summary: mine }), scope({ dataset: 'b', summary: mine })])).toMatchObject([{ level: 'info', text: mine, sets: [{ dataset: 'fund' }, { dataset: 'b' }] }]);
    expect(scopeLines([open])).toMatchObject([{ level: 'info', text: open.summary }]);
    expect(scopeLines([scope({ summary: mine }), scope({ zero: true, summary: '还没有数据权限' }), scope({ error: '暂时读不到你的权限' })]).map(l => l.level)).toEqual(['bad', 'none', 'info']);
  });
  test('0 行、读不到权限和空数据分得清：读不到时不说“只能看到一部分”', () => {
    expect(isPart(scope({ rules: [rule('分公司', ['上海'])] }))).toBe(true);
    expect(isPart(scope({ rules: [rule('分公司', 'all')] }))).toBe(false);
    expect(isPart(scope({ rules: [rule('分公司', [])], error: '读不到' }))).toBe(false);
    expect(saidOf(scope({ zero: true, summary: '没有权限', error: '读不到' }))).toBe('读不到');
  });
  test('几张表按同一个字段过滤时只说一次', () => expect(dimsOf([rule('分公司', ['上海'], 'a'), rule('分公司', ['上海'], 'b'), rule('客户', 'all')]).map(r => r.dim)).toEqual(['分公司', '客户']));
  test('写进导出文件时不说“你”，写明是谁的范围', () => {
    expect(scopeSaid('孙悦', scope({ rules: [rule('分公司', ['上海', '江苏']), rule('客户', 'all')] }))).toBe('按 孙悦 的权限查，分公司：上海、江苏；客户：全部');
    expect(scopeSaid('孙悦', scope({ by: 'space', view: 'same' }))).toBe('全部数据，能打开看板的人看到的都一样');
    expect(scopeSaid('孙悦', scope({ by: 'self' }))).toBe('用 孙悦 自己的账号查');
  });
});

describe('改之前说清楚影响', () => {
  const impact = { filtered: [{ table: 'a.b', labels: ['分公司', '客户'] }], unregistered: ['a.c'], boards: [{ id: 'x', title: '甲', roles: ['经理'] }, { id: 'y', title: '乙', roles: ['经理', '总部'] }], people: 12 };
  test('改成“大家看一样的”：哪些表本来要过滤、影响谁、以后也不过滤', () => {
    const { lines, danger } = viewNotes('same', impact);
    expect(danger).toBe(true);
    expect(lines).toEqual(['a.b 登记了按分公司、客户过滤。改了以后，这个数据集不再过滤。', '马上影响 2 个已发布的看板：「甲」「乙」。能打开的有 12 人（经理、总部），都会看到全部数据。', '以后新建的看板用到它，也不过滤。']);
  });
  test('改回“各看各的”：没有范围的人 0 行，没登记的表查不出数；人数查不到就直说', () => {
    expect(viewNotes('each', { ...impact, people: undefined }).lines).toEqual(['马上影响 2 个已发布的看板：「甲」「乙」。能打开的是经理、总部，人数暂时查不到，每个人只看到自己范围内的数据，没有范围的人看到 0 行。', 'a.c 没有登记过滤方式，改了以后查不出数，用到它的看板也不能发布。']);
    expect(viewNotes('same', { filtered: [], unregistered: [], boards: [] })).toEqual({ danger: false, lines: ['还没有已发布的看板用到它。', '以后新建的看板用到它，也不过滤。'] });
  });
  test('发布时写每种角色能看到什么', () => {
    const each = { title: '资金' }, same = { title: '行情', view: 'same' as const };
    expect(seesOf({ sees: '上海、江苏' }, [each])).toBe('上海、江苏');
    expect(seesOf({}, [each])).toBe('自己范围内的数据');
    expect(seesOf({ sees: '上海' }, [same])).toBe('全部数据，大家看一样的');
    expect(seesOf({ sees: '上海' }, [each, same])).toBe('「行情」看全部，其余看上海');
  });
  test('分享有效期不超过系统设置的上限，没有永久有效', () => {
    expect(expires(90)).toEqual([7, 30, 90]);
    expect(expires(365)).toEqual([7, 30, 90]);
    expect(expires(60)).toEqual([7, 30, 60]);
    expect(expires(30)).toEqual([7, 30]);
    expect(expires(3)).toEqual([3]);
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
