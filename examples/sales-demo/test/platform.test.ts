// 和平台的对接：数据网关、平台字典、SR 的权限表。网关用模拟的（同样的协议），断线、会话过期、流式返回在它外面包一层来造。
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { createEngine, draftDataset, resolveSettings, type BIConfig, type Dataset, type SpaceDoc, type User } from '@anbi/core';
import { createDataService, createGatewayMeta, createHttpDict, createRules, fileCopy, type DataServiceOptions, type GatewayOptions } from '@anbi/server';
import { createMockGateway } from '../server/mock-gateway';
import { CLIENT_TABLE, CONTACT_TABLE, createMockExecute, fixedRepo, FUND_TABLE, mockDict, MONTH_TABLE, ownSpace, TABLES, WECOM_TABLE } from '../server/mock-warehouse';
import { fund, seedConfig } from '../server/seed';

const me: User = { id: 'demo', name: '示例用户' }, east: User = { id: 'east', name: '华东负责人' }, newcomer: User = { id: 'newcomer', name: '新同事' }, partner: User = { id: 'partner', name: '合作方' };
const dir = await mkdtemp(join(tmpdir(), 'anbi-'));
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('数据网关', () => {
  const url = 'http://gateway.demo/mcp';
  /** broken 返回要替换成什么；返回 undefined 时照常 */
  function gateway(broken: (req: any, n: number) => Response | Error | undefined = () => undefined, o: Partial<GatewayOptions> = {}) {
    const real = createMockGateway(), log: { method: string; tool?: string; headers: Headers }[] = [];
    const f = (async (u: string, init: RequestInit) => {
      const req = JSON.parse(String(init.body)), x = broken(req, log.length);
      log.push({ method: req.method, tool: req.params?.name, headers: new Headers(init.headers) });
      if (x instanceof Error) throw x;
      return x ?? real(u, init);
    }) as typeof fetch;
    return { meta: createGatewayMeta({ url, token: u => u.id, fetch: f, ...o }), log, tools: () => log.filter(x => x.tool).map(x => x.tool) };
  }
  test('找表：按业务名称找，命中字段的归到表上，权威表在前；不写时列出全部', async () => {
    const { meta, log } = gateway(), r = await meta.search('活跃客户数 权益', me);
    expect(r[0]).toMatchObject({ name: FUND_TABLE, title: '营业部资金日汇总', status: 'authoritative', access: true, owner: '零售业务数据组' });
    expect(r.find(t => t.name === MONTH_TABLE)!.matched).toContain('活跃客户数');
    expect(new Set(r.map(t => t.name)).size).toBe(r.length);
    expect((await meta.search('', me)).find(t => t.name === CONTACT_TABLE)!.access).toBe(false);
    expect(log[0]).toMatchObject({ method: 'initialize' }); expect(log[0].headers.get('x-agent-id')).toBe('anbi'); expect(log[0].headers.get('authorization')).toBe('Bearer demo');
    expect(log.filter(x => x.method === 'initialize')).toHaveLength(1);
  });
  test('表详情：中文名、单位、枚举、分区、口径、说明都带出来；没登记的返回空', async () => {
    const { meta } = gateway(), t = (await meta.table(FUND_TABLE, me))!;
    expect(t).toMatchObject({ name: FUND_TABLE, dateField: 'stat_date', partitions: ['stat_date'], grain: '每天每个营业部每种客户类型一行', joins: [{ table: 'demo.dim_branch' }], metrics: [{ name: '风险度', sql: expect.stringMatching(/stat_date = :to$/) }, { name: '手续费收入', sql: expect.stringMatching(/BETWEEN :from AND :to$/) }] });
    expect(t.columns.find(c => c.name === 'client_type')).toMatchObject({ label: '客户类型', values: [{ value: 'P', label: '自然人' }, { value: 'G', label: '法人' }, { value: 'S', label: '特殊法人' }] });
    expect(t.notes!.join()).toContain('active_clients：当天去重算好的'); expect(await meta.table('demo.nope', me)).toBeNull();
    const c = (await meta.table(CONTACT_TABLE, me))!; expect(c.access).toBe(false); expect(c.notes!.join()).toContain('可以先申请权限'); expect(c.columns.find(x => x.name === 'phone')!.masked).toBe(true);
  });
  test('流式返回：跳过进度通知，取自己那一条', async () => {
    const real = createMockGateway(), meta = createGatewayMeta({ url, token: u => u.id, fetch: (async (u: string, init: RequestInit) => {
      const r = await real(u, init), t = await r.text();
      return t && /tools\/call/.test(String(init.body)) ? new Response(`event: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\r\n\r\n: ping\n\nevent: message\ndata: ${t}\n\n`, { headers: { 'content-type': 'text/event-stream' } }) : new Response(t || null, r);
    }) as typeof fetch });
    expect((await meta.table(FUND_TABLE, me))!.title).toBe('营业部资金日汇总');
  });
  test('会话过期自动重连；没登录、网关不让用，说清楚原因', async () => {
    const a = gateway((_q, n) => (n === 2 ? new Response('', { status: 404 }) : undefined)); // 第三个请求：第一次调工具
    expect((await a.meta.table(FUND_TABLE, me))!.columns.length).toBeGreaterThan(5); expect(a.log.filter(x => x.method === 'initialize')).toHaveLength(2);
    await expect(gateway(undefined, { token: () => undefined }).meta.search('x', me)).rejects.toMatchObject({ status: 401, message: expect.stringContaining('重新登录') });
    await expect(gateway(() => new Response('', { status: 403 })).meta.search('x', me)).rejects.toMatchObject({ status: 403 });
  });
  test('网关断了：用上次读到的说明并标出时间，重启后用本地的一份；从没读过的报错', async () => {
    let off = false; const copy = fileCopy(join(dir, 'gw')), a = gateway(() => (off ? new Error('ECONNREFUSED') : undefined), { copy, ttl: 0 });
    await a.meta.table(FUND_TABLE, me); await vi.waitFor(async () => { if (!(await copy.load(JSON.stringify(['demo', 'get_table_detail', { table: FUND_TABLE }])))) throw new Error('还没写完'); });
    off = true;
    for (const m of [a.meta, gateway(() => new Error('x'), { copy }).meta]) { const t = (await m.table(FUND_TABLE, me))!; expect(t.asOf).toMatch(/^\d{4}-/); expect(t.notes![0]).toContain('暂时连不上'); expect(t.columns.length).toBeGreaterThan(5); }
    await expect(gateway(() => new Error('x')).meta.table(FUND_TABLE, me)).rejects.toMatchObject({ status: 503 });
  });
  test('申请权限：断了不重复提交；用 ANBI 自己的令牌时不标权限、也不能申请', async () => {
    const ask = { table: CONTACT_TABLE, purpose: '回访', days: 30 }, a = gateway(), b = gateway(q => (q.params?.name === 'request_access' ? new Error('x') : undefined));
    expect(await a.meta.requestAccess!(ask, me)).toMatchObject({ status: 'pending', id: 'REQ-1001', approver: '客户数据组负责人' }); expect(await a.meta.requestAccess!({ ...ask, table: FUND_TABLE }, me)).toMatchObject({ status: 'not_needed' });
    await expect(b.meta.requestAccess!(ask, me)).rejects.toThrow('连不上'); expect(b.tools()).toEqual(['request_access']);
    const s = gateway(undefined, { as: 'service', token: () => 'svc' }); expect(s.meta.requestAccess).toBeUndefined(); expect((await s.meta.search('客户联系', me))[0].access).toBeUndefined();
  });
  test('核对数字：用登记的参考 SQL 真的算一遍；数据集写错列时查得出来', async () => {
    const { meta } = gateway(), run = async (board: string, conf = seedConfig) => (await createEngine({ config: conf, source: service({ meta }, conf).forUser(me, HERE) }, board)).run('reconcile') as Promise<{ ok: boolean; note?: string; items: { widget: string; by: string; diffs?: { measure: string; board: number; ref: number; sql: string }[] }[] }>;
    for (const b of ['branch', 'clients', 'company']) { const r = await run(b); expect(r, b).toMatchObject({ ok: true }); expect(r.note).toBeUndefined(); expect(r.items.find(x => x.widget === 'kpi')!.by).toBe('登记的口径'); }
    // “大家看一样的”：打开人只能看一部分时，不拿他自己的数去比
    const part = await (await createEngine({ config: seedConfig, source: service({ meta }).forUser(east, HERE) }, 'company')).run('reconcile') as { ok: boolean; items: { by: string }[] }; expect(part.ok).toBe(true); expect(part.items.every(x => x.by === '分组相加')).toBe(true);
    const bad = structuredClone(seedConfig); bad.datasets.fund.measures.fee.column = 'fee_target';
    const x = (await run('branch', bad)).items.find(i => i.widget === 'kpi')!; expect(x.diffs!.map(d => d.measure)).toEqual(['手续费收入']); expect(x.diffs![0].sql).toMatch(/BETWEEN '\d{4}-\d\d-\d\d' AND '/); expect(x.diffs![0].ref).toBeGreaterThan(0);
  });
  test('选表建数据集：编码换名称、时点值、算好的比率改成公式、去重用 BITMAP；算出来和底表一致', async () => {
    const { meta } = gateway(), d = draftDataset((await meta.table(MONTH_TABLE, me))!), ds = d.dataset;
    expect(ds).toMatchObject({ timeGrain: 'month', dateField: 'stat_month', owner: '零售业务数据组', grain: ['branch_id', 'client_type'] });
    expect(ds.measures).toMatchObject({ total_clients: { nature: 'stock' }, active_clients: { additive: false }, active_bm: { agg: 'distinct', sketch: 'bitmap' }, active_rate: { ratio: ['active_bm', 'total_clients'] }, fee_rate: { ratio: ['fee', 'turnover'] } });
    expect(d.notes.join()).toContain('已经改成 活跃客户 ÷ 客户总数'); expect(d.notes.find(n => n.startsWith('按名称判断为发生额'))).not.toContain('活跃客户数'); expect(d.notes.join()).not.toContain('按名称判断为比率');
    const raw = draftDataset((await meta.table(CLIENT_TABLE, me))!).dataset, data = createDataService(fixedRepo({ menu: [], dashboards: {}, published: {}, datasets: { m: { ...ds, id: 'm' }, c: { ...raw, id: 'c' } }, space: ownSpace(me, Object.keys(TABLES)) }), { execute: createMockExecute(), dict: mockDict }).forUser(me, HERE);
    const range = { from: '2026-01-01', to: '2026-03-31' }, q = (dataset: string, measures: string[]) => data.query({ dataset, dims: ['company_id'], measures, filters: [], range }), sort = (rows: any[]) => rows.sort((a, b) => a.company_id.localeCompare(b.company_id));
    const a = sort((await q('m', ['active_bm', 'fee', 'fee_rate'])).rows), b = sort((await q('c', ['client_cnt', 'fee', 'turnover'])).rows);
    expect(a.map(r => r.active_bm)).toEqual(b.map(r => r.client_cnt)); a.forEach((r, i) => { expect(r.fee).toBeCloseTo(b[i].fee, 1); expect(r.fee_rate).toBeCloseTo(b[i].fee / b[i].turnover, 8); });
  });
});

describe('平台字典', () => {
  test('签名、取值、停用；一天同步一次，过期先用旧的；断了用本地的', async () => {
    let off = false, name = '上海营业部'; const calls: { path: string; h: Headers }[] = [], copy = fileCopy(join(dir, 'dict'));
    const make = () => createHttpDict({ url: 'https://dict.example.com/', appCode: 'anbi', secret: 's3', copy, fetch: (async (u: string, init: RequestInit) => {
      calls.push({ path: new URL(u).pathname, h: new Headers(init.headers) });
      if (off) throw new Error('x');
      return u.endsWith('nope') ? new Response('', { status: 404 }) : Response.json({ values: [{ code: 1, name, parent: 'A' }, { code: '2', name: '老营业部', status: '已停用' }] });
    }) as typeof fetch });
    const d = make(); expect(await d('branch')).toEqual([{ code: '1', name: '上海营业部', parent: 'A' }, { code: '2', name: '老营业部', disabled: true }]);
    const { path, h } = calls[0]; expect(path).toBe('/open/v1/dicts/branch'); expect(h.get('x-signature')).toBe(createHmac('sha256', 's3').update(`GET${path}${h.get('x-timestamp')}`).digest('hex'));
    await d('branch'); expect(calls).toHaveLength(1); await expect(d('nope')).rejects.toThrow('平台上没有字典 nope');
    const saved = () => copy.load('branch').then(x => (x?.v as { name: string }[] | undefined)?.[0].name), within = { timeout: 5000 };
    await vi.waitFor(async () => expect(await saved()).toBe('上海营业部'), within);
    vi.useFakeTimers({ now: Date.now() + 90_000_000, toFake: ['Date'] });
    try { name = '新名称'; expect((await d('branch'))[0].name).toBe('上海营业部'); await vi.waitFor(async () => expect((await d('branch'))[0].name).toBe('新名称'), within); } finally { vi.useRealTimers(); }
    await vi.waitFor(async () => expect(await saved()).toBe('新名称'), within);
    off = true; expect((await make()('branch'))[0].name).toBe('新名称'); await expect(make()('other')).rejects.toMatchObject({ status: 503 });
  });
  test('字典读不到时照常出数：先显示编码并说明；按名称找不到时是 0 行', async () => {
    const data = service({ dict: async () => { throw new Error('x'); } }).forUser(me, HERE), q = { dataset: 'fund', dims: ['branch'], measures: ['fee'], filters: [], range: { from: '2026-03-02', to: '2026-03-06' } }, r = await data.query(q);
    expect(r.rows.map(x => x.branch)).toContain('3101'); expect(Object.values(r.notes!).join()).toContain('平台字典暂时读不到，“营业部”先显示编码');
    expect((await service().forUser(me, HERE).query({ ...q, filters: [{ field: 'branch', op: 'contains', values: ['没有这个'] }] })).rows).toEqual([]);
  });
});

const HERE = { space: 'main' }, SPACE: SpaceDoc = { ...ownSpace(me, Object.keys(TABLES)), account: 'anbi_space_main', members: [{ user: me.id, name: me.name, role: 'owner' }] };
/** 示例用户是空间超管，其他人看报表。没有接管理控制台，已发布的看板都能打开 */
const service = (o: Partial<DataServiceOptions> = {}, conf: BIConfig = seedConfig) => {
  const execute = o.execute ?? createMockExecute();
  return createDataService(fixedRepo({ ...conf, space: SPACE }), { execute, dict: mockDict, rules: createRules({ read: sql => createMockExecute()(sql) }), settings: () => resolveSettings({ applyUrl: 'https://apply.example.com' }), ...o });
};

describe('数据范围', () => {
  const DAYS = { from: '2026-03-02', to: '2026-03-06' }, wecom: Dataset = { id: 'wecom', title: '企微私域', table: WECOM_TABLE, dateField: 'stat_date', dims: { area: { label: '区域' } }, measures: { gmv: { label: '成交金额' } } };
  /** 多一个用企微私域表的看板：这张表没有登记过滤方式 */
  const more: BIConfig = { ...seedConfig, datasets: { ...seedConfig.datasets, wecom }, published: { ...seedConfig.published, wecom: { title: '企微私域', dataset: 'wecom', widgets: [{ id: 'a', type: 'bar', title: '区域', w: 12, dims: ['area'], measures: ['gmv'] }] } } };
  test('各看各的：说清按什么过滤、能看哪些、来自哪里，最近到期的也列出来', async () => {
    const r = await service().forUser(east, HERE).scope('fund');
    expect(r).toMatchObject({ by: 'rules', view: 'each', account: '空间账号', applyUrl: 'https://apply.example.com', summary: '按分公司过滤，你能看：上海分公司、江苏分公司、浙江分公司' });
    expect(r.rules).toEqual([{ table: FUND_TABLE, dim: 'org', label: '分公司', values: ['31 上海', '32 江苏', '33 浙江'].map(x => ({ value: x.slice(0, 2), label: `${x.slice(3)}分公司`, source: '用户角色：大区负责人' })), expired: [{ value: '44', label: '广东分公司', source: '审批 A-1102', until: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) }] }]);
    expect((await service().forUser(partner, HERE).scope('sales')).summary).toMatch(/^按大区过滤，你能看：华南（\d{4}-\d\d-\d\d 到期）$/);
    expect(await service().forUser(east, HERE).scope('trade')).toMatchObject({ rules: [], summary: '你能看全部数据' });
  });
  test('大家看一样的：打开的人看到的都一样；空间超管默认看全部，可以换成按自己的权限', async () => {
    const s = service(), q = { dataset: 'fund', dims: ['company'], measures: ['fee'], filters: [], range: DAYS };
    expect((await s.forUser(east, HERE).query(q)).rows.map(r => r.company).sort()).toEqual(['上海分公司', '江苏分公司', '浙江分公司'].sort());
    expect((await s.forUser(east, HERE).query({ ...q, dataset: 'fund_company' })).rows.length).toBeGreaterThan(5);
    const same = await s.forUser(east, HERE).scope('fund_company'); expect(same).toMatchObject({ by: 'space', view: 'same', summary: '能打开这个看板的人，看到的都一样' }); expect(same.applyUrl).toBeUndefined();
    expect(await s.forUser(me, HERE).scope('fund')).toMatchObject({ by: 'space', summary: '正在用空间账号看全部数据' }); expect(await s.forUser(me, HERE).scope('fund', { mine: true })).toMatchObject({ by: 'rules', rules: [{ values: 'all' }], summary: '你能看全部数据' });
  });
  test('一行都没有时说明是权限原因，不是表里没有数据', async () => {
    const e = service().forUser(newcomer, HERE), said = '你还没有“分公司”的数据权限，所以这里没有数据'; expect(await e.scope('fund')).toMatchObject({ zero: true, summary: said });
    await expect(e.dateRange('fund')).rejects.toThrow(said);
  });
  test('分不清的不查：表没有登记、权限表读不到、还没有接权限表', async () => {
    const q = { dataset: 'fund', dims: ['company'], measures: ['fee'], filters: [], range: DAYS }, off = service({ rules: createRules({ read: async () => { throw new Error('connect ECONNREFUSED'); } }) }).forUser(east, HERE);
    await expect(service({}, more).forUser(east, HERE).query({ ...q, dataset: 'wecom', dims: ['area'], measures: ['gmv'] })).rejects.toMatchObject({ status: 422, message: `${WECOM_TABLE} 还没有登记过滤方式，请联系空间超管（示例用户）` });
    await expect(off.query(q)).rejects.toMatchObject({ status: 503 }); expect((await off.scope('fund')).error).toContain('暂时读不到你的权限'); await expect(service({ rules: undefined }).forUser(east, HERE).query(q)).rejects.toMatchObject({ status: 503 });
    // 大家看一样的不用读权限表，照常出数
    expect((await off.query({ ...q, dataset: 'fund_company' })).rows.length).toBeGreaterThan(5);
  });
  test('敏感字段写明会打码；经对照表过滤的也能算对', async () => {
    const { published, ...rest } = seedConfig, t: Dataset = { ...fund, id: 't', table: CONTACT_TABLE, dims: { branch: fund.dims.branch }, measures: { n: { label: '客户数', agg: 'distinct', column: 'client_name' } } };
    const s = service({ meta: createGatewayMeta({ url: 'http://x', token: u => u.id, fetch: createMockGateway() }) }, { ...rest, datasets: { t }, published: { t: { title: 't', dataset: 't', widgets: [{ id: 'a', type: 'bar', title: 'a', w: 12, dims: ['branch'], measures: ['n'] }] } } });
    expect(await s.forUser(east, HERE).scope('t')).toMatchObject({ masked: ['客户数'], rules: [{ table: CONTACT_TABLE, title: '客户联系方式', label: '分公司' }] });
  });
  test('命令：查数据范围、申请权限；没有权限的表预览时说清楚', async () => {
    const meta = createGatewayMeta({ url: 'http://x', token: u => u.id, fetch: createMockGateway() }), boot = async (u: User, space: SpaceDoc) => createEngine({ config: { ...seedConfig, space }, user: u, source: createDataService(fixedRepo({ ...seedConfig, space }), { execute: createMockExecute(), dict: mockDict, meta }).forUser(u, HERE) }, 'branch');
    const e = await boot(me, SPACE); expect((await e.run('get_data_scope', { dataset: 'fund' })).datasets[0].summary).toBe('正在用空间账号看全部数据');
    expect(await e.run('request_access', { table: CONTACT_TABLE, purpose: '客户回访', days: 30 })).toMatchObject({ status: 'pending' }); await expect(e.run('request_access', { table: CONTACT_TABLE, purpose: ' ', days: 30 })).rejects.toThrow('用途');
    // 搭建人用自己的账号预览
    await expect((await boot(me, ownSpace(me, Object.keys(TABLES)))).run('preview_data', { table: CONTACT_TABLE })).rejects.toThrow('你的 SR 账号还没有');
  });
});
