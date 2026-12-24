// 按身份走一遍：起真的接口，每个演示身份各看看能进哪些空间、打开哪些看板、同一张图是什么数，再走发布、权限检查、推表。
// 数字用模拟数仓直接算出来对，不写死。
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createDemoApp, DEMO_TOKEN } from '../server/app';
import { CUSTOMER_TABLE, createMockExecute, FUND_TABLE, TABLE, WECOM_TABLE } from '../server/mock-warehouse';
import { USERS } from '../server/people';

let server: Server, base = '', app: Awaited<ReturnType<typeof createDemoApp>>;
beforeAll(async () => {
  app = await createDemoApp({ latency: 0, llm: null });
  server = createServer((req, res) => void app.api(req, res, (req.url ?? '/').slice(4)));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(async () => { server.closeAllConnections(); server.close(); await app.close(); });

type User = keyof typeof USERS;
async function call(user: User, path: string, body?: object, method = body ? 'POST' : 'GET', headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, { method, headers: { 'x-anbi-user': user, 'content-type': 'application/json', ...headers }, ...(body && { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
}
const config = async (user: User, space = 'main') => (await call(user, `/config?space=${space}`)).body;
const boards = async (user: User, space = 'main') => Object.keys((await config(user, space)).config?.dashboards ?? {}).sort();
const RANGE = { from: '2026-01-01', to: '2026-03-31' };
/** 一个指标的合计；打不开时是状态码，没有数据是 null */
async function total(user: User, dataset: string, measure: string, board: string, o: { space?: string; mine?: true } = {}) {
  const r = await call(user, `/data/query?space=${o.space ?? 'main'}`, { dataset, board, ...(o.mine && { mine: true }), dims: [], measures: [measure], filters: [], range: RANGE });
  return r.status === 200 ? (r.body.rows[0]?.[measure] ?? null) : { status: r.status };
}
const run = createMockExecute(), sum = async (table: string, col: string, where = '1 = 1') => Number((await run(`SELECT SUM(${col}) AS v FROM ${table} WHERE stat_date BETWEEN '${RANGE.from}' AND '${RANGE.to}' AND ${where}`))[0].v);

const LEAD = ['branch', 'channels', 'charts', 'clients', 'company', 'detail', 'live', 'overview', 'product', 'region'], REGIONAL = LEAD.filter(x => !['channels', 'charts'].includes(x)), DRAFTS = [...LEAD, 'wecom'].sort();

describe('能看到什么', () => {
  test.each<[User, string[], string[], string[]]>([
    ['demo', ['main:owner', 'retail:viewer'], DRAFTS, ['segment']],
    ['analyst', ['main:builder'], DRAFTS, []],
    ['viewer', ['main:viewer', 'retail:viewer'], LEAD, ['segment']],
    ['east', ['main:viewer'], REGIONAL, []],
    ['newcomer', ['main:viewer'], REGIONAL, []],
    ['region', ['retail:owner'], [], ['segment']],
    ['partner', ['main:viewer'], ['region'], []]
  ])('%s：能进的空间和看板', async (user, spaces, main, retail) => {
    expect((await call(user, '/spaces')).body.spaces.map((s: { id: string; role: string }) => `${s.id}:${s.role}`)).toEqual(spaces);
    expect([await boards(user), await boards(user, 'retail')]).toEqual([main, retail]);
  });
  test('打开时进自己的空间；进过哪个，下次从哪个开始', async () => {
    expect((await call('region', '/config')).body.space).toBe('retail');
    await call('viewer', '/config?space=retail'); expect((await call('viewer', '/config')).body.space).toBe('retail'); await call('viewer', '/config?space=main');
  });
  test('看报表的人拿不到草稿、成员名单、空间账号；目录里也没有打不开的', async () => {
    const { config: c } = await config('partner');
    expect(c.published).toEqual({}); expect(c.space).toMatchObject({ title: '统一空间', account: '', members: [], tables: [] });
    expect(c.menu.flatMap((g: { items: string[] }) => g.items)).toEqual(['region']); expect(Object.keys(c.datasets)).toEqual(['sales']);
    // 看板里没用到的字段不在里面，也查不了
    expect(c.datasets.sales.measures.cost).toBeUndefined();
    expect((await call('partner', '/data/query?space=main', { dataset: 'sales', board: 'region', dims: [], measures: ['cost'], filters: [], range: RANGE })).status).toBe(403);
  });
});

describe('同一张图，不同的人', () => {
  test('各看各的：全部、华东、华南、没有范围', async () => {
    const all = await sum(TABLE, 'amount'), of = (u: User) => total(u, 'sales', 'amount', 'region');
    expect([await of('demo'), await of('viewer')]).toEqual([expect.closeTo(all, 0), expect.closeTo(all, 0)]);
    expect(await of('east')).toBeCloseTo(await sum(TABLE, 'amount', "area = '华东'"), 0);
    expect(await of('partner')).toBeCloseTo(await sum(TABLE, 'amount', "area = '华南'"), 0);
    expect(await of('newcomer')).toBeNull();
    // 已经到期的广东分公司不算
    expect(await total('east', 'fund', 'fee', 'branch')).toBeCloseTo(await sum(FUND_TABLE, 'fee', "company_id IN ('31', '32', '33')"), 0);
  });
  test('大家看一样的：没有范围的人也看到全公司的数，但不能看明细、导出', async () => {
    const all = await sum(FUND_TABLE, 'fee'); for (const u of ['viewer', 'east', 'newcomer'] as const) expect(await total(u, 'fund_company', 'fee', 'company')).toBeCloseTo(all, 0);
    const rows = { dataset: 'fund_company', board: 'company', dims: ['company'], measures: ['fee'], filters: [], range: RANGE, limit: 20, offset: 0 };
    expect(await call('east', '/data/detail?space=main', rows)).toMatchObject({ status: 403, body: { message: expect.stringContaining('大家看一样的') } });
    expect((await call('demo', '/data/detail?space=main', rows)).status).toBe(200);
  });
  test('搭建人用自己的账号：只看到四家分公司；超管按自己的权限看是另一种查法', async () => {
    expect(await total('analyst', 'fund', 'fee', 'branch')).toBeCloseTo(await sum(FUND_TABLE, 'fee', "company_id IN ('31', '32', '33', '44')"), 0);
    expect((await call('demo', '/data/scope?space=main', { dataset: 'fund', board: 'branch' })).body).toMatchObject({ by: 'space' });
    expect((await call('demo', '/data/scope?space=main', { dataset: 'fund', board: 'branch', mine: true })).body).toMatchObject({ by: 'rules' });
  });
  test('没有权限的看板：打不开，也不说它存不存在；部门空间用自己的账号', async () => {
    expect(await total('partner', 'fund', 'fee', 'branch')).toEqual({ status: 404 }); expect(await total('viewer', 'wecom', 'gmv', 'wecom')).toEqual({ status: 404 });
    expect(await total('region', 'segment', 'gmv', 'segment', { space: 'retail' })).toBeCloseTo(await sum(CUSTOMER_TABLE, 'gmv'), 0); expect(await total('region', 'sales', 'amount', 'region')).toEqual({ status: 404 });
  });
});

describe('发布和检查', () => {
  const publish = async (user: User, id: string, roles: string[], space = 'main') => { const { config: c, meta } = await config(user, space); return call(user, `/config/commit?space=${space}`, { changes: [{ kind: 'published', id, body: { ...c.dashboards[id], roles }, base: meta[`published:${id}`]?.version ?? 0 }], meta: { command: 'publish_dashboard', text: '发布' } }); };
  test('表没有登记过滤方式：检查里写明原因和找谁，发布被拦下来', async () => {
    const said = '企微私域运营日汇总没有登记要不要按行过滤，“企微私域”查不出数';
    expect((await call('analyst', '/space/publish-check?space=main', { board: 'wecom', roles: ['lead'] })).body).toMatchObject({ errors: [{ text: said, how: expect.stringContaining('请数仓登记') }], people: 4 });
    expect(await publish('analyst', 'wecom', ['lead'])).toMatchObject({ status: 422, body: { message: expect.stringContaining(said) } }); expect(await boards('viewer')).toEqual(LEAD);
  });
  test('搭建人只能发布自己建的；选给别的角色后，那个角色的人马上能看到', async () => {
    expect(await publish('analyst', 'product', ['lead'])).toMatchObject({ status: 403, body: { message: expect.stringMatching(/示例用户建的/) } });
    expect(await boards('east')).not.toContain('channels');
    expect((await publish('analyst', 'channels', ['lead', 'area'])).status).toBe(200); expect(await boards('east')).toContain('channels');
    expect((await publish('analyst', 'channels', ['lead'])).status).toBe(200); expect(await boards('east')).not.toContain('channels');
  });
  test('大家看一样的：发布前说清楚会有多少人看到全部；别的部门的角色不能选', async () => {
    const r = (await call('demo', '/space/publish-check?space=main', { board: 'company', roles: ['lead', 'area', 'branch'] })).body;
    // 三个角色里有人重复，人数按去重算
    expect(r).toMatchObject({ errors: [], people: 11, confirm: expect.stringContaining('11 人') });
    expect((await call('region', '/space/roles')).body.roles.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(['retail', 'lead']));
    expect((await publish('region', 'segment', ['nope'], 'retail')).status).toBe(422);
  });
  test('权限检查：和本人真的打开时的结果一致，写明每一步', async () => {
    const check = async (user: string, board: string) => (await call('demo', '/space/access-check?space=main', { user, board })).body;
    const east = await check('east', 'branch');
    expect(east).toMatchObject({ result: 'yes', person: { name: '华东负责人' }, account: 'anbi_space_main', sql: expect.stringContaining("company_id IN ('31', '32', '33')") });
    expect(east.steps.map((s: { key: string }) => s.key)).toEqual(['who', 'board', 'data', 'account', 'scope', 'guard', 'run']); expect(east.rules[0].expired).toMatchObject([{ label: '广东分公司' }]);
    expect(await check('newcomer', 'branch')).toMatchObject({ result: 'zero', said: expect.stringContaining('还没有“分公司”的数据权限') });
    expect((await check('partner', 'branch')).result).toBe('no'); expect((await check('partner', 'branch')).steps.at(-1)).toMatchObject({ key: 'board', ok: false });
    expect((await call('analyst', '/space/access-check?space=main', { user: 'east', board: 'branch' })).status).toBe(403);
  });
  test('表怎么过滤、搭建人自己的账号能不能查', async () => {
    const { tables } = (await call('demo', '/space/tables?space=main&user=analyst')).body as { tables: { name: string; filter: unknown; usable?: boolean; dept?: string; level?: string }[] }, of = (n: string) => tables.find(t => t.name === n)!;
    expect(of(FUND_TABLE)).toMatchObject({ filter: [{ label: '分公司' }], usable: true, dept: '零售业务部', level: 'L2' }); expect(of(WECOM_TABLE).filter).toBe('none'); expect(of('demo.rt_trade_1m').filter).toBe('open'); expect(of('demo.dim_client_contact')).toMatchObject({ usable: false, level: 'L4' });
    expect((await call('analyst', '/space/tables?space=main')).body.tables).toHaveLength(4);
  });
});

describe('平台', () => {
  test('数据平台推表：重复推不报错，没有的空间说清楚；只有服务令牌能推', async () => {
    const push = (space: string, body: object, token = DEMO_TOKEN) => call('demo', `/spaces/${space}/tables`, body, 'POST', { authorization: `Bearer ${token}` });
    expect(await push('retail', { add: [WECOM_TABLE, CUSTOMER_TABLE] })).toMatchObject({ status: 200, body: { added: [WECOM_TABLE], existing: [CUSTOMER_TABLE] } });
    expect((await call('region', '/space/tables?space=retail')).body.tables.map((t: { name: string }) => t.name)).toEqual([CUSTOMER_TABLE, WECOM_TABLE]);
    expect(await push('retail', { remove: [WECOM_TABLE] })).toMatchObject({ status: 200, body: { removed: [WECOM_TABLE], boards: [] } });
    expect((await push('nope', { add: [TABLE] })).status).toBe(404); expect((await call('demo', '/spaces/retail/tables', { add: [TABLE] })).status).toBeGreaterThanOrEqual(400);
  });
  test('平台管理员看到全部空间和数据来源；新建空间后，超管进得去，别人进不去', async () => {
    const all = (await call('demo', '/spaces')).body; expect(all.spaces.map((s: { source: string }) => s.source)).toEqual(['数据中台', '数据集市']); expect(all.accounts).toHaveLength(2);
    expect((await call('viewer', '/spaces', { id: 'ops', patch: {} })).status).toBe(403);
    expect(await call('demo', '/spaces', { id: 'ops', patch: { title: '客户服务部', account: 'anbi_space_retail', owners: [{ user: 'east', name: '华东负责人' }] } })).toMatchObject({ status: 200, body: { id: 'ops', title: '客户服务部' } });
    expect((await call('east', '/spaces')).body.spaces.map((s: { id: string }) => s.id)).toEqual(['main', 'ops']); expect((await call('viewer', '/spaces')).body.spaces.map((s: { id: string }) => s.id)).toEqual(['main', 'retail']);
  });
  test('停用空间：里面的看板都打不开，启用后恢复', async () => {
    const set = (on: boolean) => call('demo', '/spaces/retail', { patch: { on } }, 'PUT');
    expect((await set(false)).status).toBe(200); expect(await total('viewer', 'segment', 'gmv', 'segment', { space: 'retail' })).toEqual({ status: 403 }); expect((await call('viewer', '/spaces')).body.spaces.map((s: { id: string }) => s.id)).toEqual(['main']);
    expect((await set(true)).status).toBe(200); expect(await total('viewer', 'segment', 'gmv', 'segment', { space: 'retail' })).toBeGreaterThan(0);
  });
  test('访问记录：写明用哪个账号、当时的范围；没查成的也有', async () => {
    const items = (await call('demo', '/space/log?space=main&limit=200')).body.items as { user: string; account?: string; scope?: string; error?: string }[];
    expect(items.find(x => x.user === 'east' && x.account === 'anbi_space_main' && x.scope)).toBeTruthy(); expect(items.some(x => x.user === 'partner' && x.error)).toBe(true);
    // 搭建人只看得到自己的操作，和别人打开他的看板
    const mine = (await call('analyst', '/space/log?space=main&limit=200')).body.items as { user: string; board?: string }[]; expect(mine.length).toBeGreaterThan(0); expect(mine.every(x => x.user === 'analyst' || ['channels', 'wecom'].includes(x.board!))).toBe(true);
  });
});
