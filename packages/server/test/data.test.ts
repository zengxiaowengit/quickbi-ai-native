// 查询服务：发给 StarRocks 的每一条 SQL 都带了条件、用对了账号；缓存不串到别的空间和别的范围；建数据集的几个接口。
import { afterEach, describe, expect, test } from 'vitest';
import type { BIConfig, Dataset, Row } from '@anbi/core';
import { QueryError } from '../src';
import { addDept, admin, board, conf, dataset, deptConf, execute, li, live, ops, permits, query, replica, sun, wang, zhou, type Replica, type ReplicaOptions } from './fixtures';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); });
const open = async (o: ReplicaOptions = {}, edit?: (c: BIConfig) => void) => { const config = o.config ?? conf(); edit?.(config); const a = await replica({ ...o, config }); closers.push(a.close); return Object.assign(a, { src: (u = wang, space = 'main') => a.data.forUser(u, { space }) }); };
const EAST = "(SELECT * FROM dw.a WHERE area = '华东') a", year = { from: '2026-01-01', to: '2026-03-31' };
/** 每一条里 dw.a 出现几次，就要有几次条件 */
const allGuarded = (sqls: string[], cond = "WHERE area = '华东')") => sqls.every(s => { const n = s.split('dw.a').length - 1; return n > 0 && s.split(cond).length - 1 === n; });

describe('每一条 SQL 都带条件', () => {
  /** 一个用到各种写法的数据集：期末指标要先取有数据的日期，明细、下拉、层级都有 */
  const rich = (c: BIConfig) => {
    c.datasets.a = dataset('a', { dims: { area: { label: '区域' }, city: { label: '城市', parent: 'area' } }, measures: { fee: { label: '手续费' }, bal: { label: '余额', time: 'end' }, rate: { label: '费率', expr: 'fee / bal' } } });
    const b = board('一', { widgets: [{ id: 'w1', type: 'cross', title: '表', w: 12, dims: ['area', 'city'], measures: ['fee', 'bal', 'rate'] }], controls: ['date', { id: 'c1', kind: 'tree', levels: ['area', 'city'] }] });
    c.dashboards.one = b; c.published.one = live(b);
  };
  test('图、期末和公式、同比要的日期、下拉、层级、明细和总行数、合计、对指标的筛选', async () => {
    const a = await open({}, rich), s = a.src(), q = { ...query('a', { board: 'one' }), range: year };
    await s.dateRange('a', { board: 'one' });
    await s.values('a', 'area', [], { board: 'one' });
    await s.values('a', 'city', [{ field: 'area', values: ['华东'] }], { board: 'one' });
    await s.tree('a', ['area', 'city'], { board: 'one' });
    await s.query({ ...q, dims: ['area'], measures: ['fee', 'bal', 'rate'] });
    await s.query({ ...q, dims: [], measures: ['fee'] });
    await s.query({ ...q, dims: ['city'], measures: ['fee'], having: { by: ['area'], filters: [{ field: 'fee', values: [], op: 'range', min: 1 }] } });
    await s.query({ ...q, dims: ['month'], measures: ['bal'] });
    await s.detail({ ...q, offset: 0, limit: 50 });
    expect(a.ran.length).toBeGreaterThan(9);
    expect(a.ran.filter(r => !allGuarded([r.sql])).map(r => r.sql)).toEqual([]);
    expect(new Set(a.ran.map(r => r.ctx.purpose))).toEqual(new Set(['dates', 'values', 'query', 'detail', 'count']));
    // 都用空间账号，注明是谁、什么范围
    const key = (await a.data.decide({ user: wang, space: 'main', dataset: 'a' })).key;
    expect(a.ran.every(r => r.ctx.as === 'rules' && r.ctx.account === 'sr_main' && r.ctx.user.id === 'wang' && r.ctx.space === 'main' && r.ctx.scope === key)).toBe(true);
  });
  test('手写 SQL 的数据集：里面的每一处表都加，包括子查询和关联的对照表', async () => {
    const sql = "SELECT x.dt, x.area, x.fee FROM dw.a x JOIN dw.b y ON x.area = y.area WHERE x.fee > (SELECT AVG(z.fee) FROM dw.a z)";
    const a = await open({}, c => { c.datasets.a = { ...dataset('a'), sql } as Dataset; delete c.datasets.a.table; });
    await a.src().query(query('a', { board: 'one' }));
    const got = a.ran.find(r => r.ctx.purpose === 'query')!.sql;
    expect(got).toContain("FROM (SELECT * FROM dw.a WHERE area = '华东') x JOIN dw.b y ON");
    expect(got).toContain("FROM (SELECT * FROM dw.a WHERE area = '华东') z)");
  });
  test('几个图合并成一条查：条件还在；不同的人不合并', async () => {
    const a = await open({ mergeMs: 20, permits: permits({ grants: { wang: [{ dim: 'area', value: '华东' }], sun: [{ dim: 'area', value: '华南' }] } }) }, c => { c.datasets.a.measures.cost = { label: '成本' }; c.published.one = live({ ...board('一'), widgets: ['fee', 'cost'].map((m, i) => ({ ...board('一').widgets[0], id: `w${i}`, measures: [m] })) }, 'sales', 'hr'); c.dashboards.one = { ...c.published.one }; delete (c.dashboards.one as { roles?: unknown }).roles; });
    await Promise.all([a.src().query(query('a', { widget: 'w0' })), a.src().query(query('a', { widget: 'w1', measures: ['cost'] })), a.src(sun).query(query('a', { widget: 'w0' }))]);
    const sqls = a.ran.filter(r => r.ctx.purpose === 'query');
    expect(sqls.map(r => [r.ctx.user.id, r.ctx.widget, /WHERE area = '(.+?)'/.exec(r.sql)![1]]).sort()).toEqual([['sun', 'w0', '华南'], ['wang', 'w0,w1', '华东']]);
  });
  test('页面上“查看 SQL”看到的就是实际发出去的', async () => {
    const a = await open(), r = await a.src().query(query('a'));
    expect(r.sql).toContain(EAST);
    expect(a.ran.some(x => x.sql === r.sql)).toBe(true);
    expect((await a.src().detail({ ...query('a'), offset: 0, limit: 10 })).sql).toContain(EAST);
  });
  test('看全部的（超管、大家看一样的）不加条件，搭建人原样发、用自己的账号', async () => {
    const a = await open();
    await a.src(admin).query(query('a')); await a.src(li).query(query('a'));
    expect(a.ran.filter(r => r.ctx.purpose === 'query').map(r => [r.ctx.as, r.ctx.account, r.ctx.scope, r.sql.includes('(SELECT * FROM')])).toEqual([['space', 'sr_main', undefined, false], ['self', undefined, undefined, false]]);
    await a.src(admin).query({ ...query('a'), mine: true });
    expect(a.ran.at(-1)).toMatchObject({ sql: expect.stringContaining("WHERE area = '华南'"), ctx: { as: 'rules' } });
  });
  test('判断不通过的一条也不发', async () => {
    const a = await open(), s = a.src(), no = async (p: Promise<unknown>) => (await p.then(() => 0, (e: { status: number }) => e.status));
    expect([await no(s.query(query('c'))), await no(s.query(query('a', { dims: ['dt2'] }))), await no(a.src(sun).query(query('a', { board: 'one' }))), await no(a.src(sun).values('a', 'area')), await no(a.src(sun).dateRange('a')), await no(a.src(sun).tree('a', ['area'])), await no(a.src(sun).detail({ ...query('a'), offset: 0, limit: 1 }))]).toEqual([403, 400, 404, 403, 403, 403, 403]);
    a.sr!.down = true; a.data.rules!.clear();
    expect(await no(s.query(query('a')))).toBe(503);
    expect(a.ran).toEqual([]);
  });
});

describe('0 行', () => {
  test('没有数据权限的，说清楚是权限的原因', async () => {
    const a = await open({ permits: permits({ grants: {} }), execute: async s => (/^SELECT DATE_FORMAT/.test(s) ? [{ d: null }] : []) });
    await expect(a.src().dateRange('a')).rejects.toThrow('你还没有“区域”的数据权限，所以这里没有数据');
    expect(a.ran.every(r => r.sql.includes('WHERE 1 = 0'))).toBe(true);
    const b = await open({ execute: async s => (/^SELECT DATE_FORMAT/.test(s) ? [{ d: null }] : []) });
    await expect(b.src().dateRange('a')).rejects.toThrow('数据集「数据集a」里没有查到数据。按区域过滤，你能看：华东大区');
  });
});

describe('缓存', () => {
  const runs = (a: Replica) => a.ran.filter(r => r.ctx.purpose === 'query').length;
  test('范围一样的人共用；范围不同、看全部的、搭建人各用各的', async () => {
    const east = [{ dim: 'area', value: '华东' }], a = await open({ permits: permits({ grants: { wang: east, zhao: east, sun: [{ dim: 'area', value: '华南' }] } }) }, c => { c.published.one = live(board('一'), 'sales', 'hr'); });
    a.source!.of = async u => (u.id === 'sun' ? ['hr'] : ['sales']);
    const zhao = { id: 'zhao', name: '小赵' }, q = query('a', { board: 'one' }), ask = async (u: typeof wang, o = {}) => { const n = runs(a); await a.src(u).query({ ...q, ...o }); return runs(a) - n; };
    expect([await ask(wang), await ask(wang), await ask(zhao), await ask(sun), await ask(admin), await ask(admin, { mine: true }), await ask(li), await ask(zhou), await ask(li)]).toEqual([1, 0, 0, 1, 1, 1, 1, 1, 0]);
    // 权限变了：范围编号跟着变，不会拿到以前的结果
    a.sr!.grants.wang = [{ dim: 'area', value: '华南' }]; a.data.rules!.clear();
    expect([await ask(wang), a.ran.at(-1)!.sql.includes("'华东'")]).toEqual([0, false]);
    a.sr!.grants.wang = [{ dim: 'area', value: '华北' }]; a.data.rules!.clear();
    expect(await ask(wang)).toBe(1);
  });
  test('同样的数据集、同样的 SQL，在两个空间里各查各的，用各自的空间账号', async () => {
    const a = await open({}, c => { Object.assign(c.datasets.a, { view: 'same', viewBy: '管理员', viewAt: '2026-01-01' }); }), c = deptConf();
    c.datasets.a = conf().datasets.a; c.datasets.a.view = 'same'; c.datasets.a.viewBy = '小周'; c.datasets.a.viewAt = '2026-01-01'; c.space!.tables = [{ name: 'dw.a', at: '2026-01-01' }];
    await addDept(a, c);
    await a.src(wang).query(query('a')); await a.src(sun, 'hr').query(query('a')); await a.src(wang).query(query('a')); await a.src(sun, 'hr').query(query('a'));
    await a.src(wang).values('a', 'area'); await a.src(sun, 'hr').values('a', 'area');
    expect(a.ran.filter(r => r.ctx.purpose === 'query').map(r => [r.ctx.space, r.ctx.account])).toEqual([['main', 'sr_main'], ['hr', 'sr_hr']]);
    expect(a.ran.filter(r => r.ctx.purpose === 'values').map(r => r.ctx.account)).toEqual(['sr_main', 'sr_hr']);
    // 统一空间的人看不到部门空间的
    await expect(a.src(wang, 'hr').query(query('a', { board: 'one' }))).rejects.toMatchObject({ status: 404 });
  });
  test('页面都关了才取消', async () => {
    let stop!: AbortSignal, done!: (r: Row[]) => void;
    const a = await open({ execute: async (s, c) => { if (c.purpose !== 'query') return execute(s); stop = c.signal!; return new Promise(r => { done = r; }); } }), x = new AbortController(), y = new AbortController();
    const one = a.src().query(query('a'), x.signal), two = a.src().query(query('a'), y.signal), gone = expect(one).rejects.toMatchObject({ status: 499 });
    await expect.poll(() => !!stop).toBe(true);
    x.abort();
    await gone;
    expect(stop.aborted).toBe(false);
    done([{ area: '华东', fee: 1 }]);
    expect((await two).rows).toHaveLength(1);
  });
});

describe('建数据集', () => {
  const meta = { search: async () => [{ name: 'dw.a', title: '手续费表' }, { name: 'dw.z', title: '别的空间的表' }], table: async (name: string) => (name === 'dw.a' ? { name, title: '手续费表', owner: '小钱', dateField: 'dt', columns: [{ name: 'area', type: 'varchar', masked: true }, { name: 'fee', type: 'double' }] } : null) };
  test('找表只给能用的；看表、预览用本人的账号；不是成员的不行', async () => {
    const a = await open({ meta: meta as never });
    expect([(await a.src(li).tables('')).map(t => [t.name, t.title]), (await a.src(zhou).tables('')).map(t => t.name)]).toEqual([[['dw.a', '手续费表'], ['dw.b', undefined], ['dw.c', undefined]], ['dw.b']]);
    await a.src(li).table('dw.b');
    expect(a.ran.at(-1)).toMatchObject({ sql: expect.stringMatching(/dw\.b/), ctx: { as: 'self', user: { id: 'li' }, purpose: 'meta' } });
    await a.src(li).preview({ table: 'dw.a' });
    await a.src(li).preview({ sql: 'SELECT area, SUM(fee) AS fee FROM dw.a GROUP BY area' });
    expect(a.ran.every(r => r.ctx.as === 'self' && !r.sql.includes('(SELECT * FROM'))).toBe(true);
    const code = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number; message: string }) => [e.status, e.message]);
    expect(await code(a.src(zhou).table('dw.a'))).toEqual([403, '表 dw.a 没有分给你，请联系空间超管（管理员）分配']);
    expect(await code(a.src(zhou).preview({ sql: 'SELECT b.area FROM dw.b b JOIN dw.a a ON a.area = b.area' }))).toEqual([403, '表 dw.a 没有分给你，请联系空间超管（管理员）分配']);
    expect(await code(a.src(li).preview({ table: 'dw.z' }))).toEqual([422, '表 dw.z 不在「统一空间」里，表由数据平台推过来']);
    for (const u of [wang, ops]) for (const f of [() => a.src(u).tables(''), () => a.src(u).table('dw.a'), () => a.src(u).preview({ table: 'dw.a' })]) expect(await code(f())).toEqual([403, '空间的成员才能找表、建数据集']);
  });
  test('空间超管预览：空间账号看全部', async () => {
    const a = await open();
    await a.src(admin).preview({ table: 'dw.a' });
    expect(a.ran.every(r => r.ctx.as === 'space' && r.ctx.account === 'sr_main')).toBe(true);
  });
  test('表或列找不到：说清是哪个数据集的哪个字段、找谁', async () => {
    const a = await open({ execute: async (s, c) => { if (c.purpose === 'query') throw new QueryError('no_column', '', { column: 'fee' }); return execute(s); } }, c => { c.datasets.a.owner = '小钱'; });
    await expect(a.src().query(query('a'))).rejects.toThrow('数据集「数据集a」的字段「手续费」用到的列 fee 在表 dw.a 里找不到了，可能是表结构改了。请联系数据集负责人 小钱处理');
  });
});

describe('说明口径', () => {
  test('看到的是什么范围；读不到、没登记的写明原因；打不开的报错', async () => {
    const a = await open({ settings: { applyUrl: 'https://apply.example.com' }, meta: { table: async (name: string) => ({ name, title: '手续费表', owner: '小钱', columns: [{ name: 'area', type: 'varchar', masked: true }] }) } as never });
    expect(await a.src().scope('a')).toMatchObject({ by: 'rules', account: '空间账号', view: 'each', summary: '按区域过滤，你能看：华东大区', rules: [{ table: 'dw.a', title: '手续费表', label: '区域', values: [{ value: '华东' }] }], tables: [{ name: 'dw.a', owner: '小钱' }], masked: ['区域'], applyUrl: 'https://apply.example.com' });
    expect(await a.src(li).scope('a')).toMatchObject({ by: 'self', account: '你的 SR 账号', rules: [] });
    expect(await a.src(admin).scope('a')).toMatchObject({ by: 'space', summary: '正在用空间账号看全部数据' });
    a.sr!.rules = []; a.data.rules!.clear();
    expect(await a.src().scope('a')).toMatchObject({ error: 'dw.a 还没有登记过滤方式，请联系空间超管（管理员）' });
    await expect(a.src(sun).scope('a')).rejects.toMatchObject({ status: 403 });
    expect(a.ran).toEqual([]);
  });
});
