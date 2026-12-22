// 生产拼装：缺的环境变量一次列全；用假的数据库驱动把整个服务拼起来跑一遍。
import { afterEach, describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { serve } from '@anbi/server';
import { execute, fakeMysql, later, rsa, sign } from '../../../packages/server/test/fixtures';
import { createProductionApp, publicUrls, reader, rolesFrom } from '../server/production';

const key = rsa(), SERVICE = 's'.repeat(40);
const ENV = {
  ANBI_PUBLIC_URL: 'https://bi.example.com/anbi/', ANBI_MYSQL_HOST: 'db', ANBI_MYSQL_USER: 'u', ANBI_MYSQL_PASSWORD: 'p', ANBI_MYSQL_DATABASE: 'anbi', ANBI_IAM_ISSUER: 'https://iam.example.com', ANBI_IAM_CLIENT_ID: 'anbi',
  ANBI_JWT_ISSUER: 'https://iam.example.com', ANBI_JWT_AUDIENCE: 'agent', ANBI_JWT_PUBLIC_KEY: key.publicKey.export({ type: 'spki', format: 'pem' }) as string, ANBI_JWT_USERNAME_TEMPLATE: '{employee_id}',
  ANBI_ADMIN_USERS: 'boss', ANBI_EDITOR_USERS: 'lisi, wangwu', ANBI_SR_HOST: 'fe1:9030', ANBI_SR_SERVICE_USER: 'anbi_svc', ANBI_SR_SERVICE_PASSWORD: 'p2', ANBI_SR_PUBLIC_USER: 'anbi_public', ANBI_SERVICE_TOKENS: `ops=${SERVICE}@/access-log,/metrics`
};
const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); });

/** 假的 mysql2：配置库用 SQLite 顶替，StarRocks 记下每个连接用的账号和语句 */
function driver() {
  const my = fakeMysql(), sr: { user: string; sqls: string[]; closed: boolean }[] = [];
  return {
    my, sr,
    createPool: () => my.pool,
    async createConnection(o: object) {
      const c = { user: (o as { user: string }).user, sqls: [] as string[], closed: false };
      sr.push(c);
      return { async query(sql: string) { c.sqls.push(sql); return [/SELECT/.test(sql) ? await execute(sql.replace(/^\/\*.*\*\/\n/, '')) : [], null]; }, destroy() { c.closed = true; } };
    }
  };
}

describe('环境变量', () => {
  test('用到的变量在 deploy/env.example 里都有说明，说明里没有多余的', () => {
    const text = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8'), names = (s: string) => [...new Set(s.match(/ANBI_[A-Z0-9_]*[A-Z0-9]/g))].sort();
    expect(names(text('../../../deploy/env.example'))).toEqual(names(['app', 'main', 'production'].map(f => text(`../server/${f}.ts`)).join('\n')));
  });
  test('缺的和不对的一次列全，不带值里的密码', async () => {
    const e = await createProductionApp({ PORT: '8080', ANBI_MYSQL_PORT: 'abc', ANBI_JWT_ISSUER: 'https://iam.example.com', ANBI_MENU_URL: 'https://menu.example.com', ANBI_DICT_URL: 'https://dict.example.com' }, driver()).catch(e => (e as Error).message);
    for (const k of ['ANBI_PUBLIC_URL', 'ANBI_MYSQL_HOST', 'ANBI_MYSQL_PORT：应为数字', 'ANBI_MYSQL_USER', 'ANBI_MYSQL_PASSWORD', 'ANBI_MYSQL_DATABASE', 'ANBI_IAM_ISSUER', 'ANBI_IAM_CLIENT_ID', 'ANBI_SR_HOST', 'ANBI_SR_SERVICE_USER', 'ANBI_ADMIN_USERS', 'ANBI_JWT_AUDIENCE', 'ANBI_JWT_PUBLIC_KEY 或 ANBI_JWT_JWKS_URL', 'ANBI_MENU_APP_CODE', 'ANBI_MENU_SECRET', 'ANBI_DICT_APP_CODE', 'ANBI_DICT_SECRET']) expect(e).toContain(k);
  });
  test('公开地址写页面的或接口的都行；必须是 https，本机除外', () => {
    const of = (u: string) => { const r = reader({ ANBI_PUBLIC_URL: u }); return { ...publicUrls(r), bad: r.missing }; };
    for (const u of ['https://bi.example.com/anbi', 'https://bi.example.com/anbi/', 'https://bi.example.com/anbi/api', 'https://bi.example.com/anbi/api/']) expect(of(u)).toEqual({ page: 'https://bi.example.com/anbi/', api: 'https://bi.example.com/anbi/api', path: '/anbi/', bad: [] });
    expect(of('https://bi.example.com')).toMatchObject({ page: 'https://bi.example.com/', api: 'https://bi.example.com/api', path: '/' });
    expect(of('http://localhost:8080')).toMatchObject({ page: 'http://localhost:8080/', bad: [] });
    expect([of('http://bi.example.com').bad.length, of('bi').bad.length]).toEqual([1, 1]);
  });
  test('名单：管理员什么都能做，编辑名单决定能不能编辑，其余没写名单时按编辑权限', () => {
    const { authorize: can } = rolesFrom(reader({ ANBI_ADMIN_USERS: 'boss', ANBI_EDITOR_USERS: 'lisi，wangwu', ANBI_SHARED_ACCOUNT_USERS: 'lisi', ANBI_EXPORT_USERS: '*' })), u = (id: string) => ({ id, name: id });
    expect([can(u('boss'), 'admin'), can(u('boss'), 'shared-account'), can(u('lisi'), 'admin'), can(u('wangwu'), 'edit'), can(u('zhao'), 'edit'), can(u('zhao'), 'ai')]).toEqual([true, true, false, true, false, true]);
    // 没写名单返回 undefined，由接口按默认规则（能编辑就能做）处理
    expect([can(u('wangwu'), 'publish'), can(u('wangwu'), 'shared-account'), can(u('zhao'), 'export')]).toEqual([undefined, false, true]);
  });
});

test('StarRocks 连不上时：/ready 不可用，说清影响，不带内部地址', async () => {
  const d = driver(), app = await createProductionApp(ENV, { ...d, createConnection: async () => { throw Object.assign(new Error('connect ECONNREFUSED fe1:9030'), { code: 'ECONNREFUSED' }); } });
  closers.push(() => app.close());
  const r = await app.api.health.ready();
  expect([r.status, r.checks.map(c => [c.id, c.status])]).toEqual(['down', [['db', 'ok'], ['starrocks', 'down']]]);
  expect(JSON.stringify(r)).not.toContain('fe1');
});

test('整个服务拼起来：没登录去 IAM；带令牌能建看板、用自己的账号查数；服务令牌只读指定接口', async () => {
  const d = driver(), app = await createProductionApp(ENV, d), s = await serve({ api: app.api, root: '/nowhere', port: 0, base: app.base, drain: 0, log: () => {} }), at = `http://127.0.0.1:${s.port}/anbi/api`;
  closers.push(async () => { await s.stop(); await app.close(); });
  const token = (employee_id: string) => sign({ iss: 'https://iam.example.com', aud: 'agent', exp: later(), employee_id, user_name: '李四' }, key.privateKey);
  const call = async (path: string, auth?: string, body?: object) => { const r = await fetch(at + path, { ...(body && { method: 'POST', body: JSON.stringify(body) }), headers: { ...(auth && { authorization: `Bearer ${auth}` }), 'content-type': 'application/json' } }), t = await r.text(); return { status: r.status, body: /json/.test(r.headers.get('content-type') ?? '') ? JSON.parse(t) : t }; };
  expect(await call('/ready')).toMatchObject({ status: 200, body: { status: 'ok', checks: [{ id: 'db' }, { id: 'starrocks' }] } });
  expect(await call('/me')).toMatchObject({ status: 401, body: { login: '/auth/login' } });
  expect((await call('/me', token('lisi'))).body).toMatchObject({ user: { id: 'lisi', name: '李四' }, canEdit: true, canAdmin: false, canSharedAccount: true, logout: '/auth/logout' });
  expect((await call('/me', token('zhao'))).body).toMatchObject({ canEdit: false, canExport: true });

  const { config } = (await call('/config', token('lisi'))).body;
  expect(config.dashboards).toEqual({});
  const saved = await call('/config/commit', token('lisi'), { changes: [{ kind: 'dataset', id: 'a', base: 0, body: { id: 'a', title: '手续费', table: 'dw.fee', dateField: 'dt', dims: { area: { label: '区域' } }, measures: { fee: { label: '手续费', unit: '元' } } } }], meta: { command: 'create_dataset', text: '新建数据集' } });
  expect(saved.status).toBe(200);
  expect(await call('/data/query', token('lisi'), { dataset: 'a', dims: ['area'], measures: ['fee'], filters: [], range: { from: '2026-01-01', to: '2026-01-31' } })).toMatchObject({ status: 200 });
  const last = d.sr.findLast(c => c.sqls.length > 1)!;
  expect([last.user, last.sqls[0], last.closed]).toEqual(['anbi_svc', "EXECUTE AS 'lisi'@'%' WITH NO REVERT", true]);
  expect(await call('/metrics')).toMatchObject({ status: 200, body: expect.stringContaining('anbi_starrocks_fe_down 0') });

  const log = await call('/access-log', SERVICE);
  expect([log.status, log.body.items.some((x: { user: string }) => x.user === 'lisi')]).toEqual([200, true]);
  expect([(await call('/config', SERVICE)).status, (await call('/access-log', 'x'.repeat(40))).status]).toEqual([403, 401]);
});
