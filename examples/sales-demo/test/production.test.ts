// 生产拼装：缺的环境变量一次列全；用假的数据库驱动把整个服务拼起来跑一遍。
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { serve } from '@anbi/server';
import { execute, fakeMysql, later, permits, rsa, sign } from '../../../packages/server/test/fixtures';
import { createProductionApp, publicUrls, reader, spaceAccounts } from '../server/production';

const key = rsa(), SERVICE = 's'.repeat(40);
const ENV = {
  ANBI_PUBLIC_URL: 'https://bi.example.com/anbi/', ANBI_MYSQL_HOST: 'db', ANBI_MYSQL_USER: 'u', ANBI_MYSQL_PASSWORD: 'p', ANBI_MYSQL_DATABASE: 'anbi', ANBI_IAM_ISSUER: 'https://iam.example.com', ANBI_IAM_CLIENT_ID: 'anbi',
  ANBI_JWT_ISSUER: 'https://iam.example.com', ANBI_JWT_AUDIENCE: 'agent', ANBI_JWT_PUBLIC_KEY: key.publicKey.export({ type: 'spki', format: 'pem' }) as string, ANBI_JWT_USERNAME_TEMPLATE: '{employee_id}',
  ANBI_ADMIN_USERS: 'boss', ANBI_SR_HOST: 'fe1:9030', ANBI_SR_SERVICE_USER: 'anbi_svc', ANBI_SR_SERVICE_PASSWORD: 'p2', ANBI_SR_SPACE_ACCOUNTS: 'anbi_main=p=3@x@数据中台;anbi_dept=p4@数据集市', ANBI_SR_RULES_USER: 'anbi_rules', ANBI_SR_RULES_PASSWORD: 'p5',
  ANBI_SERVICE_TOKENS: `ops=${SERVICE}@/access-log,/metrics,/spaces`
};
const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); });

/** 假的 mysql2：配置库用 SQLite 顶替，StarRocks 记下每个连接用的账号和语句。权限表里 dw.fee 按区域过滤，赵能看华东 */
function driver() {
  const permit = permits({ rules: [{ table: 'dw.fee', dim: 'area', col: 'area' }], grants: { zhao: [{ dim: 'area', value: '华东' }] } }), my = fakeMysql(), sr: { user: string; sqls: string[]; closed: boolean }[] = [];
  return {
    my, sr,
    createPool: () => my.pool,
    async createConnection(o: object) {
      const c = { user: (o as { user: string }).user, sqls: [] as string[], closed: false };
      sr.push(c);
      return { async query(sql: string) { c.sqls.push(sql); const s = sql.replace(/^\/\*.*\*\/\n/, ''); return [!/SELECT/.test(s) ? [] : c.user === 'anbi_rules' ? await permit.read(s) : await execute(s), null]; }, destroy() { c.closed = true; } };
    }
  };
}

describe('环境变量', () => {
  test('用到的变量在 deploy/env.example 里都有说明，说明里没有多余的', () => {
    const text = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8'), names = (s: string) => [...new Set(s.match(/ANBI_[A-Z0-9_]*[A-Z0-9]/g))].sort();
    expect(names(text('../../../deploy/env.example'))).toEqual(names(['app', 'main', 'production'].map(f => text(`../server/${f}.ts`)).join('\n')));
  });
  test('缺的和不对的一次列全，不带值里的密码', async () => {
    const e = await createProductionApp({ PORT: '8080', ANBI_MYSQL_PORT: 'abc', ANBI_JWT_ISSUER: 'https://iam.example.com', ANBI_CONSOLE_URL: 'https://console.example.com', ANBI_SR_RULES_USER: 'anbi_rules', ANBI_SR_SPACE_ACCOUNTS: '没有等号的秘密串', ANBI_DICT_URL: 'https://dict.example.com' }, driver()).catch(e => (e as Error).message);
    for (const k of ['ANBI_PUBLIC_URL', 'ANBI_MYSQL_HOST', 'ANBI_MYSQL_PORT：应为数字', 'ANBI_MYSQL_USER', 'ANBI_MYSQL_PASSWORD', 'ANBI_MYSQL_DATABASE', 'ANBI_IAM_ISSUER', 'ANBI_IAM_CLIENT_ID', 'ANBI_SR_HOST', 'ANBI_SR_SERVICE_USER', 'ANBI_ADMIN_USERS', 'ANBI_JWT_AUDIENCE', 'ANBI_JWT_PUBLIC_KEY 或 ANBI_JWT_JWKS_URL', 'ANBI_CONSOLE_APP_CODE', 'ANBI_CONSOLE_SECRET', 'ANBI_SR_RULES_PASSWORD', 'ANBI_SR_SPACE_ACCOUNTS：第 1 个写法不对', 'ANBI_DICT_APP_CODE', 'ANBI_DICT_SECRET']) expect(e).toContain(k);
    expect(e).not.toContain('秘密串');
  });
  test('公开地址写页面的或接口的都行；必须是 https，本机除外', () => {
    const of = (u: string) => { const r = reader({ ANBI_PUBLIC_URL: u }); return { ...publicUrls(r), bad: r.missing }; };
    for (const u of ['https://bi.example.com/anbi', 'https://bi.example.com/anbi/', 'https://bi.example.com/anbi/api', 'https://bi.example.com/anbi/api/']) expect(of(u)).toEqual({ page: 'https://bi.example.com/anbi/', api: 'https://bi.example.com/anbi/api', path: '/anbi/', bad: [] });
    expect(of('https://bi.example.com')).toMatchObject({ page: 'https://bi.example.com/', api: 'https://bi.example.com/api', path: '/' });
    expect(of('http://localhost:8080')).toMatchObject({ page: 'http://localhost:8080/', bad: [] });
    expect([of('http://bi.example.com').bad.length, of('bi').bad.length]).toEqual([1, 1]);
  });
  test('空间账号：分号或换行隔开，密码里可以有 = 和 @；写错的、重复的说明是第几个', () => {
    const of = (v: string) => { const r = reader({ ANBI_SR_SPACE_ACCOUNTS: v }); return { list: spaceAccounts(r), bad: r.missing }; };
    expect(of('a=p=1@x@数据中台\nb=p2@数据集市;')).toEqual({ list: [{ name: 'a', password: 'p=1@x', source: '数据中台' }, { name: 'b', password: 'p2', source: '数据集市' }], bad: [] });
    expect(of('a=p1@甲;a=p2@乙;b=p3;').bad).toEqual(['ANBI_SR_SPACE_ACCOUNTS：第 2 个的账号和前面的重复', 'ANBI_SR_SPACE_ACCOUNTS：第 3 个写法不对，应为 账号=密码@数据来源']);
  });
});

test('StarRocks 连不上时：/ready 不可用，说清影响，不带内部地址', async () => {
  const d = driver(), app = await createProductionApp(ENV, { ...d, createConnection: async () => { throw Object.assign(new Error('connect ECONNREFUSED fe1:9030'), { code: 'ECONNREFUSED' }); } });
  closers.push(() => app.close());
  const r = await app.api.health.ready();
  expect([r.status, r.checks.map(c => [c.id, c.status])]).toEqual(['down', [['db', 'ok'], ['starrocks', 'down']]]);
  expect(JSON.stringify(r)).not.toContain('fe1');
});

/** 起整个服务。call 的 auth 是令牌 */
async function start(env: Record<string, string>) {
  const d = driver(), app = await createProductionApp({ ...ENV, ...env }, d), s = await serve({ api: app.api, root: '/nowhere', port: 0, base: app.base, drain: 0, log: () => {} }), at = `http://127.0.0.1:${s.port}/anbi/api`;
  closers.push(async () => { await s.stop(); await app.close(); });
  const token = (employee_id: string) => sign({ iss: 'https://iam.example.com', aud: 'agent', exp: later(), employee_id, user_name: { boss: '管理员', lisi: '李四', zhao: '小赵' }[employee_id] ?? employee_id }, key.privateKey);
  const call = async (path: string, auth?: string, body?: object, method = body ? 'POST' : 'GET') => { const r = await fetch(at + path, { method, ...(body && { body: JSON.stringify(body) }), headers: { ...(auth && { authorization: `Bearer ${auth}` }), 'content-type': 'application/json' } }), t = await r.text(); return { status: r.status, body: /json/.test(r.headers.get('content-type') ?? '') ? JSON.parse(t) : t }; };
  return { d, token, call };
}
const FEE = { id: 'a', title: '手续费', table: 'dw.fee', dateField: 'dt', dims: { area: { label: '区域' } }, measures: { fee: { label: '手续费', unit: '元' } } }, ASK = { dataset: 'a', dims: ['area'], measures: ['fee'], filters: [], range: { from: '2026-01-01', to: '2026-01-31' } };

test('从空库开始：平台管理员指定超管，数据平台推表，超管建看板发布给用户角色，看报表的人按自己的权限看', async () => {
  // 管理控制台：销售里有小赵
  const boards = new Map<string, object>(), console0 = createServer(async (req, res) => {
    let text = ''; for await (const x of req) text += x;
    const { pathname: p, searchParams: q } = new URL(req.url!, 'http://x'), b = text ? JSON.parse(text) : null;
    if (p === '/boards' && b) boards.set(`${b.space}/${b.id}`, b);
    const out = p === '/roles' ? { roles: [{ id: 'sales', name: '销售', people: 1 }] } : p === '/roles/count' ? { people: 1 } : p === '/users' ? { users: [{ user: q.get('q'), name: '某人' }] } : p.startsWith('/users/') ? { roles: p.includes('/zhao/') ? ['sales'] : [] } : { boards: [] };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
  await new Promise<void>(r => console0.listen(0, '127.0.0.1', r)); closers.push(async () => { console0.closeAllConnections(); console0.close(); });
  const { d, token, call } = await start({ ANBI_CONSOLE_URL: `http://127.0.0.1:${(console0.address() as AddressInfo).port}`, ANBI_CONSOLE_APP_CODE: 'anbi', ANBI_CONSOLE_SECRET: 's3' });

  expect(await call('/ready')).toMatchObject({ status: 200, body: { status: 'ok', checks: [{ id: 'db' }, { id: 'starrocks' }, { id: 'console' }] } });
  expect(await call('/me')).toMatchObject({ status: 401, body: { login: '/auth/login' } });
  expect((await call('/me', token('lisi'))).body).toMatchObject({ user: { id: 'lisi', name: '李四' }, admin: false, logout: '/auth/logout' });
  // 第一次启动就有统一空间，还没有人能搭
  expect((await call('/spaces', token('boss'))).body).toMatchObject({ spaces: [{ id: 'main', title: '统一空间', account: 'anbi_main', source: '数据中台', boards: 0 }], accounts: [{ name: 'anbi_main', source: '数据中台' }, { name: 'anbi_dept', source: '数据集市' }] });
  expect(JSON.stringify((await call('/spaces', token('boss'))).body)).not.toContain('p4');
  expect((await call('/config/commit', token('lisi'), { changes: [{ kind: 'dataset', id: 'a', base: 0, body: FEE }] })).status).toBe(403);
  expect((await call('/spaces/main', token('lisi'), { patch: { owners: [{ user: 'lisi', name: '李四' }] } }, 'PUT')).status).toBe(403);
  expect((await call('/spaces/main', token('boss'), { patch: { owners: [{ user: 'lisi', name: '李四' }] } }, 'PUT')).status).toBe(200);
  // 表由数据平台推过来，没推的不能用
  expect(await call('/config/commit', token('lisi'), { changes: [{ kind: 'dataset', id: 'a', base: 0, body: FEE }] })).toMatchObject({ status: 403, body: { message: expect.stringContaining('表由数据平台推过来') } });
  expect(await call('/spaces/main/tables', SERVICE, { add: ['dw.fee'] })).toMatchObject({ status: 200, body: { added: ['dw.fee'] } });

  const board = { title: '手续费', dataset: 'a', widgets: [{ id: 'w', type: 'bar', title: '区域', w: 12, dims: ['area'], measures: ['fee'] }] }, menu = (await call('/config', token('lisi'))).body.meta['menu:main'].version;
  expect(await call('/config/commit', token('lisi'), { changes: [{ kind: 'dataset', id: 'a', base: 0, body: FEE }, { kind: 'dashboard', id: 'b', base: 0, body: board }, { kind: 'menu', id: 'main', base: menu, body: [{ id: 'g1', title: '看板', items: ['b'] }] }], meta: { text: '新建看板' } })).toMatchObject({ status: 200 });
  expect((await call('/config', token('zhao'))).body.config.dashboards).toEqual({});
  expect(await call('/config/commit', token('lisi'), { changes: [{ kind: 'published', id: 'b', base: 0, body: { ...board, roles: ['sales'] } }], meta: { text: '发布' } })).toMatchObject({ status: 200 });
  expect(boards.get('main/b')).toEqual({ space: 'main', id: 'b', title: '手续费', roles: ['sales'] });

  // 看报表的人：空间账号查，SQL 里加了他的条件
  expect(await call('/data/query', token('zhao'), { ...ASK, board: 'b' })).toMatchObject({ status: 200 });
  const last = d.sr.findLast(c => c.sqls.some(s => s.includes('SUM(')))!;
  expect([last.user, last.sqls.some(s => s.startsWith('EXECUTE AS')), last.closed]).toEqual(['anbi_main', false, true]);
  expect(last.sqls.at(-1)).toContain("WHERE area = '华东'");
  // 不在角色里的人打不开
  expect((await call('/data/query', token('qian'), { ...ASK, board: 'b' })).status).toBe(404);

  expect(await call('/metrics')).toMatchObject({ status: 200, body: expect.stringContaining('anbi_starrocks_fe_down 0') });
  const log = await call('/access-log', SERVICE);
  expect([log.status, log.body.items.some((x: { user: string }) => x.user === 'zhao')]).toEqual([200, true]);
  expect([(await call('/config', SERVICE)).status, (await call('/access-log', 'x'.repeat(40))).status]).toEqual([403, 401]);
});

test('没有接管理控制台：登录的人能看全部已发布的看板；搭建人预览用自己的账号', async () => {
  const { d, token, call } = await start({}), at = '2026-03-02';
  await call('/spaces/main', token('boss'), { patch: { owners: [{ user: 'lisi', name: '李四' }] } }, 'PUT'); await call('/spaces/main/tables', SERVICE, { add: ['dw.fee'] });
  const { config, meta } = (await call('/config', token('lisi'))).body, board = { title: '手续费', dataset: 'a', widgets: [{ id: 'w', type: 'bar', title: '区域', w: 12, dims: ['area'], measures: ['fee'] }] };
  expect((await call('/config/commit', token('lisi'), { changes: [{ kind: 'space', id: 'main', base: meta['space:main'].version, body: { ...config.space, members: [...config.space.members, { user: 'wangwu', name: '王五', role: 'builder', tables: ['dw.fee'] }] } }, { kind: 'dataset', id: 'a', base: 0, body: FEE }, { kind: 'dashboard', id: 'b', base: 0, body: board }, { kind: 'menu', id: 'main', base: meta['menu:main'].version, body: [{ id: 'g1', title: '看板', items: ['b'] }] }] })).status).toBe(200);
  expect((await call('/config/commit', token('lisi'), { changes: [{ kind: 'published', id: 'b', base: 0, body: { ...board, roles: [] } }] })).status).toBe(200);
  expect(Object.keys((await call('/config', token('qian'))).body.config.dashboards)).toEqual(['b']);
  expect(await call('/config/commit', token('lisi'), { changes: [{ kind: 'dataset', id: 'a', base: 1, body: { ...FEE, view: 'same', viewBy: '李四', viewAt: at } }] })).toMatchObject({ status: 422, body: { message: expect.stringContaining('还没有接管理控制台') } });

  expect(await call('/data/query', token('wangwu'), ASK)).toMatchObject({ status: 200 });
  const last = d.sr.findLast(c => c.sqls.some(s => s.includes('SUM(')))!;
  expect([last.user, last.sqls[0], last.closed]).toEqual(['anbi_svc', "EXECUTE AS 'wangwu'@'%' WITH NO REVERT", true]);
});
