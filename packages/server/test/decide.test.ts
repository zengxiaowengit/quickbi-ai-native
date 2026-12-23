// 查数前的七步判断：每一步停下时的状态码和给人看的话、用哪个账号、加什么条件、范围一样的人缓存一样。
import { describe, expect, test, vi } from 'vitest';
import type { BIConfig, Dataset, User } from '@anbi/core';
import { createRepo, createRoles, createRules, openSqlite } from '../src';
import { createDecide, must, type Ask } from '../src/decide';
import { admin, board, conf, console0, dataset, li, live, permits, sun, wang, zhou } from './fixtures';

type Setup = { config?: (c: BIConfig) => void; permits?: Parameters<typeof permits>[0]; console?: boolean; rules?: boolean };
async function open(o: Setup = {}) {
  const repo = await createRepo(openSqlite(':memory:'), { poll: 0 }), c = conf(), src = console0(), sr = permits(o.permits);
  o.config?.(c);
  await repo.seed(c);
  const roles = createRoles(repo, o.console === false ? undefined : src, { ttl: 0 }), rules = createRules({ read: sr.read }), decide = createDecide({ repo, roles, ...(o.rules !== false && { rules }) });
  return { repo, src, sr, rules, ask: (user: User, dataset: string | Dataset = 'a', x: Partial<Ask> = {}) => decide({ user, space: 'main', dataset, ...x }) };
}
const stop = (d: Awaited<ReturnType<Awaited<ReturnType<typeof open>>['ask']>>) => [d.steps.at(-1)!.key, d.status, d.why];
const same = (c: BIConfig, id = 'a') => { Object.assign(c.datasets[id], { view: 'same', viewBy: '管理员', viewAt: '2026-05-01' }); };

describe('走得通', () => {
  test('看报表的人：空间账号，按他的权限加条件', async () => {
    const x = await open(), d = await x.ask(wang, 'a', { board: 'one', fields: ['area', 'fee'] });
    expect(d).toMatchObject({ ok: true, role: 'viewer', as: 'rules', account: 'sr_main', board: 'one', view: 'each', guards: { 'dw.a': [{ col: 'area', values: ['华东'] }] }, rules: [{ table: 'dw.a', dim: 'area', label: '区域', values: [{ value: '华东', label: '华东大区', source: '岗位' }] }], said: '按区域过滤，你能看：华东大区' });
    expect([d.key, d.scope]).toEqual([expect.stringMatching(/^[0-9a-f]{12}$/), d.key]);
    expect(d.steps.map(s => [s.key, s.ok])).toEqual(['who', 'board', 'data', 'account', 'scope', 'guard', 'run'].map(k => [k, true]));
    // 不用过滤的表：不加条件，和看全部的人共用
    expect(await x.ask(wang, 'b')).toMatchObject({ ok: true, as: 'rules', guards: { 'dw.b': 'open' }, key: '*', said: '你能看全部数据' });
  });
  test('大家看一样的：空间账号不加条件，不读权限表', async () => {
    const x = await open({ config: c => same(c) }), d = await x.ask(wang);
    expect(d).toMatchObject({ ok: true, as: 'space', account: 'sr_main', view: 'same', guards: { 'dw.a': 'open' }, key: '*', rules: [], said: '能打开这个看板的人，看到的都一样' });
    expect([x.sr.sqls, d.scope]).toEqual([[], undefined]);
  });
  test('空间超管：默认看全部；切换成按我的权限后和看报表的人一样加条件', async () => {
    const x = await open();
    expect(await x.ask(admin)).toMatchObject({ ok: true, role: 'owner', as: 'space', account: 'sr_main', key: '*', said: '正在用空间账号看全部数据' });
    expect(await x.ask(admin, 'a', { mine: true })).toMatchObject({ ok: true, as: 'rules', guards: { 'dw.a': [{ values: ['华南'] }] }, said: '按区域过滤，你能看：华南' });
  });
  test('搭建人：自己的 SR 账号，不改 SQL；写了按我的权限也一样', async () => {
    const x = await open();
    for (const mine of [false, true]) expect(await x.ask(li, 'a', { mine })).toMatchObject({ ok: true, role: 'builder', as: 'self', guards: null, key: '@li', said: '预览用你自己的 SR 账号，能看多少由 SR 决定' });
    expect([(await x.ask(li)).account, x.sr.sqls]).toEqual([undefined, []]);
    // 大家看一样的也还是他自己的账号
    const y = await open({ config: c => same(c) });
    expect(await y.ask(li)).toMatchObject({ as: 'self', key: '@li' });
  });
  test('看报表的人自己写“按我的权限”“看全部”都不算数', async () => {
    const x = await open(), a = await x.ask(wang), b = await x.ask(wang, 'a', { mine: true }), c = await x.ask(wang, 'a', { mine: false });
    expect([b.key, c.key, b.guards]).toEqual([a.key, a.key, a.guards]);
  });
});

describe('停在哪一步', () => {
  test('看板权限：没发布、没选给他、只有草稿、停用、管理控制台断了', async () => {
    const x = await open(), no = ['board', 404, '打不开这个看板：你没有它的权限，或者它已经被删除。需要看的话请联系管理员开通'];
    for (const [u, b] of [[sun, 'one'], [wang, 'draft'], [wang, 'nothing'], [wang, '__proto__']] as const) expect(stop(await x.ask(u, 'a', { board: b }))).toEqual(no);
    x.src.of = async () => { throw new Error('断了'); };
    expect(stop(await x.ask({ id: 'zhao', name: '小赵' }, 'a', { board: 'one' }))).toEqual(['board', 503, '管理控制台暂时连不上，不能确认你能看哪些看板，请稍后再试']);
    // 空间的人不用问管理控制台
    expect((await x.ask(li)).ok).toBe(true);
    await x.repo.saveSpace(admin, 'main', { on: false });
    for (const u of [wang, li, admin]) expect(stop(await x.ask(u))).toEqual(['board', 403, '打不开这个看板：它所在的空间已经停用']);
  });
  test('数据集和表：不在他的看板里、字段没用到、表不在空间里、没分给搭建人', async () => {
    const x = await open({ config: c => { c.datasets.a.measures.cost = { label: '成本' }; c.datasets.a.dims.city = { label: '城市' }; c.dashboards.draft = board('没发布的', { dataset: 'c' }); } });
    expect(stop(await x.ask(wang, 'c'))).toEqual(['data', 403, '你能打开的看板都没有用到这个数据集，不能查询它']);
    expect(stop(await x.ask(wang, 'a', { fields: ['area', 'cost', 'city', 'fee'] }))).toEqual(['data', 403, '你能打开的看板里没有用到字段 cost、city，不能查询。能用的：area、fee']);
    expect(stop(await x.ask(wang, 'nope'))).toEqual(['data', 403, '你能打开的看板都没有用到这个数据集，不能查询它']);
    expect(stop(await x.ask(wang, 'constructor'))).toEqual(['data', 403, '你能打开的看板都没有用到这个数据集，不能查询它']);
    expect((await x.ask(li, 'a', { fields: ['cost', 'city'] })).ok).toBe(true);
    // 没保存的数据集：表要在空间里、也要分给他。看报表的人用不了
    expect(stop(await x.ask(zhou, dataset('new', { table: 'dw.a' })))).toEqual(['data', 403, '表 dw.a 没有分给你，请联系空间超管（管理员）分配']);
    expect(stop(await x.ask(li, dataset('new', { table: 'dw.z' })))).toEqual(['data', 422, '表 dw.z 不在「统一空间」里，表由数据平台推过来']);
    for (const o of [{}, { view: 'same' as const }]) expect(stop(await x.ask(wang, dataset('a', o))).slice(0, 2)).toEqual(['data', 403]);
    // 已有的数据集：没分给他的表也能查（用他自己的账号，由 SR 决定），不能改
    expect(await x.ask(zhou, 'a')).toMatchObject({ ok: true, as: 'self', key: '@zhou' });
    await x.repo.pushTables(admin, 'main', { remove: ['dw.a'] });
    for (const u of [wang, li, admin]) expect(stop(await x.ask(u))).toEqual(['data', 422, '用到的表 dw.a 已经不在「统一空间」里了，请联系空间超管（管理员）']);
  });
  test('行权限：没登记、没有接、读不到、放太久', async () => {
    const x = await open({ config: c => { c.dashboards.two = board('二', { dataset: 'c' }); c.published.two = live(c.dashboards.two); } });
    expect(stop(await x.ask(wang, 'c'))).toEqual(['scope', 422, 'dw.c 还没有登记过滤方式，请联系空间超管（管理员）']);
    const later = ['scope', 503, '暂时读不到你的权限，所以先不出数。请过几分钟再试'];
    expect(stop(await (await open({ rules: false })).ask(wang))).toEqual(later);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const go = (s: number) => vi.setSystemTime(Date.now() + s * 1000);
      expect((await x.ask(wang)).ok).toBe(true);
      x.sr.down = true;
      go(290);
      expect((await x.ask(wang)).ok).toBe(true);
      go(20);
      expect(stop(await x.ask(wang))).toEqual(later);
      x.sr.down = false;
      go(4);
      expect((await x.ask(wang)).ok).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  test('过滤条件：SQL 认不全、值太多、规则登记得不对', async () => {
    // 存的时候检查过，但早先存进来的、检查放宽过的也要在这里拦住
    const x = await open(), bad = { ...dataset('a'), table: undefined, sql: 'SELECT area, fee, dt FROM dw.a WHERE fee > (SELECT 1 FROM dw.a' } as unknown as Dataset;
    x.repo.in('main').load = async () => { const s = await x.repo.load(); return { ...s, config: { ...s.config, datasets: { ...s.config.datasets, a: bad } } }; };
    const d = await createDecide({ repo: { ...x.repo, in: () => ({ ...x.repo.in('main'), load: x.repo.in('main').load }) } as never, roles: createRoles(x.repo, x.src, { ttl: 0 }), rules: x.rules })({ user: wang, space: 'main', dataset: 'a' });
    expect(stop(d)).toEqual(['data', 422, '这个数据集的写法不能用，请联系建它的人']);
    const many = Array.from({ length: 1001 }, (_, i) => ({ dim: 'area', value: `v${i}` })), y = await open({ permits: { grants: { wang: many } } });
    expect(stop(await y.ask(wang))).toEqual(['guard', 422, '你能看的范围太大，这张表要换一种过滤方式，请联系空间超管（管理员）']);
    const z = await open({ permits: { rules: [{ table: 'dw.a', dim: 'area', col: 'area) OR (1=1' }] } });
    expect(stop(await z.ask(wang))).toMatchObject(['guard', 422, '这个数据集的写法不能用，请联系建它的人']);
  });
});

describe('能看多大范围', () => {
  const grants = (...g: { dim: string; value: string; until?: string }[]) => ({ permits: { rules: [{ table: 'dw.a', dim: 'area', col: 'area' }, { table: 'dw.a', dim: 'branch', col: 'cust', via: ['dw.map', 'cust_id', 'branch_id'] as [string, string, string] }, { table: 'dw.b', dim: 'open' }], grants: { wang: g } } });
  test('没有任何值：能查，0 行，说清楚是没有权限', async () => {
    const x = await open({ permits: { grants: {} } }), d = await x.ask(wang);
    expect(d).toMatchObject({ ok: true, zero: true, guards: { 'dw.a': [{ col: 'area', values: [] }] }, said: '你还没有“区域”的数据权限，所以这里没有数据' });
    expect(d.key).not.toBe('*');
  });
  test('按两个字段过滤：都要满足；* 是全部，那一个不加条件；对照表带上', async () => {
    const x = await open(grants({ dim: 'area', value: '*' }, { dim: 'branch', value: '01' }, { dim: 'branch', value: '02' })), d = await x.ask(wang);
    expect(d.guards).toEqual({ 'dw.a': [{ col: 'cust', values: ['01', '02'], via: { table: 'dw.map', key: 'cust_id', dim: 'branch_id' } }] });
    expect(d.said).toBe('按区域过滤，你能看：全部；按营业部过滤，你能看：01、02');
    const all = await (await open(grants({ dim: 'area', value: '*' }, { dim: 'area', value: '华东' }, { dim: 'branch', value: '*' }))).ask(wang);
    expect(all).toMatchObject({ guards: { 'dw.a': 'open' }, key: '*', said: '你能看全部数据' });
    const half = await (await open(grants({ dim: 'area', value: '华东' }))).ask(wang);
    expect(half).toMatchObject({ zero: true, said: '你还没有“营业部”的数据权限，所以这里没有数据' });
  });
  test('到期的马上不算，写明到期了；快到期的写日期；时间读不懂的按到期算；过期很久的不提', async () => {
    const x = await open(grants({ dim: 'area', value: '华东', until: '2026-05-31' }, { dim: 'area', value: '华南', until: '2026-07-01' }, { dim: 'area', value: '*', until: '2025-01-01' }, { dim: 'area', value: '华北', until: '不是日期' }, { dim: 'branch', value: '*' })), d = await x.ask(wang);
    expect(d.rules[0]).toMatchObject({ values: [{ value: '华南', until: '2026-07-01' }], expired: [{ value: '华东', label: '华东大区', until: '2026-05-31' }] });
    expect([d.guards, d.said]).toEqual([{ 'dw.a': [{ col: 'area', values: ['华南'] }] }, '按区域过滤，你能看：华南（2026-07-01 到期）；按营业部过滤，你能看：全部']);
    // 缓存着的时候到期：不用等缓存过期
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const y = await open(grants({ dim: 'area', value: '华东', until: '2026-06-02' }, { dim: 'branch', value: '*' }));
      y.sr.now = '2026-06-01 23:59:30';
      expect((await y.ask(wang)).zero).toBeUndefined();
      vi.setSystemTime(Date.now() + 31_000);
      expect([(await y.ask(wang)).zero, y.sr.sqls.filter(s => s.includes('v_bi_scope')).length]).toEqual([true, 1]);
    } finally { vi.useRealTimers(); }
  });
  test('同一张表又登记了规则、又写了不用过滤：按要过滤的算', async () => {
    for (const rules of [[{ table: 'dw.a', dim: 'open' }, { table: 'dw.a', dim: 'area', col: 'area' }], [{ table: 'dw.a', dim: 'area', col: 'area' }, { table: 'dw.a', dim: 'open' }]]) expect((await (await open({ permits: { rules } })).ask(wang)).guards).toEqual({ 'dw.a': [{ col: 'area', values: ['华东'] }] });
  });
  test('范围一样的人编号一样，和值的先后没关系；范围不一样、表不一样就不一样', async () => {
    const g = (...v: string[]) => v.map(value => ({ dim: 'area', value })), x = await open({ permits: { grants: { wang: g('华东', '华南'), zhao: g('华南', '华东'), qian: g('华东') } }, config: c => { c.datasets.b.table = 'mart.a'; c.space!.tables.push({ name: 'mart.a', at: '2026-01-01' }); } });
    x.src.of = async () => ['sales'];
    const key = async (id: string, ds = 'a') => (await x.ask({ id, name: id }, ds)).key, ks = [await key('wang'), await key('zhao'), await key('qian'), await key('wang', 'b')];
    expect(ks[0]).toBe(ks[1]);
    expect(new Set(ks).size).toBe(3);
  });
  test('工号里有引号也只当成一个值', async () => {
    const x = await open();
    x.src.of = async () => ['sales'];
    await x.ask({ id: "w' OR '1'='1", name: '坏人' });
    expect(x.sr.sqls.find(s => s.includes('v_bi_scope'))).toMatch(/user_key = 'w(''|\\') OR (''|\\')1(''|\\')=(''|\\')1' LIMIT/);
  });
});

describe('没有写看板', () => {
  test('找一个他能打开、又用到这个数据集的；分享的结果页也这样找', async () => {
    const x = await open();
    expect((await x.ask(wang, 'b')).board).toBe('two');
    expect((await x.ask(wang, 'b', { board: 'share-abc' })).board).toBe('two');
    // 写了的看板没用这个数据集：换一个用到的
    expect((await x.ask(wang, 'b', { board: 'one' })).board).toBe('two');
    expect(stop(await x.ask(sun, 'b', { board: 'share-abc' }))).toEqual(['data', 403, '你能打开的看板都没有用到这个数据集，不能查询它']);
    expect((await x.ask(li, 'b', { board: 'share-abc' })).board).toBeUndefined();
  });
});

test('权限检查：每一步写依据；看的看板没用到这个数据集就停', async () => {
  const x = await open(), d = await x.ask(wang, 'a', { board: 'one', explain: true });
  expect(d.steps[1].text).toBe('能打开。看板选给了用户角色“销售”，小王在里面。');
  expect(d.steps.find(s => s.key === 'scope')!.more).toEqual(['dw.a 按区域过滤：华东大区']);
  expect((await x.ask(sun, 'a', { board: 'one', explain: true })).steps.at(-1)!.text).toBe('看板选给了销售。小孙的用户角色：人事。');
  expect(stop(await x.ask(wang, 'b', { board: 'one', explain: true }))[0]).toBe('data');
  // 平时查数不写依据：不多说看板选给了谁
  expect((await x.ask(sun, 'a', { board: 'one' })).steps.at(-1)!.text).not.toMatch(/人事/);
  expect(() => must({ ...d, ok: false, why: '不行', status: 403 })).toThrow('不行');
});

test('没有接管理控制台：登录的人能打开已发布的，行权限照样按各看各的', async () => {
  const x = await open({ console: false });
  expect(await x.ask(sun, 'a', { board: 'one' })).toMatchObject({ ok: true, guards: { 'dw.a': [{ values: ['华南'] }] } });
  expect(stop(await x.ask(sun, 'a', { board: 'draft' }))[1]).toBe(404);
});
