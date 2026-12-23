// 访问记录、导出管控、服务令牌、限流、来源检查、错误信息、健康检查、指标。
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import { resolveSettings } from '@anbi/core';
import { createAudit, createHealth, openSqlite, createRepo, parseServiceTokens } from '../src';
import { admin, board, cleanTemp, execute, query, replica } from './fixtures';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const f of closers.splice(0).reverse()) await f(); });
afterAll(cleanTemp);
const open = async (o: Parameters<typeof replica>[0] = {}) => { const a = await replica(o); closers.push(a.close); return a; };
/** 把看板 one 改成用公共账号并发布 */
const shareOne = async (a: Awaited<ReturnType<typeof replica>>) => { const b = board('一', { access: 'menu' }); await a.repo.commit(admin, [{ kind: 'dashboard', id: 'one', body: b, base: 1 }, { kind: 'published', id: 'one', body: b, base: 1 }]); };

describe('访问记录', () => {
  test('打开、查询、用缓存、被拦下、导出都有记录，分得清打开的人和执行的账号', async () => {
    const a = await open();
    await shareOne(a);
    await a.call('wang', 'POST', '/track', { type: 'open', board: 'one' });
    await a.call('wang', 'POST', '/data/query', query('a', { board: 'one', widget: 'w1' }));
    await a.call('li', 'POST', '/data/query', query('a', { board: 'one', widget: 'w1' }));
    await a.call('wang', 'POST', '/data/query', query('b', { board: 'two' }));
    await a.call('wang', 'POST', '/data/query', query('c'));
    await a.call('wang', 'POST', '/track', { type: 'export', board: 'one', widget: 'w1', format: 'xlsx', rows: 12 });
    const { body } = await a.call('admin', 'GET', '/access-log'), items = (body.items as Record<string, unknown>[]).reverse();
    expect(items.map(x => [x.kind, x.user, x.board, x.account, x.runAs, x.ok, x.cached, x.rows])).toEqual([
      ['open', 'wang', 'one', 'platform', 'anbi_public', true, false, null],
      ['query', 'wang', 'one', 'platform', 'anbi_public', true, false, 2],
      // 公共账号查过的，另一个人直接用缓存：没有执行 SQL，也要记下来
      ['query', 'li', 'one', 'platform', 'anbi_public', true, true, 2],
      ['query', 'wang', 'two', 'self', 'wang', true, false, 2],
      ['query', 'wang', null, 'self', 'wang', false, false, 0],
      ['export', 'wang', 'one', 'platform', 'anbi_public', true, false, 12]
    ]);
    expect(items[1]).toMatchObject({ channel: 'web', widget: 'w1', dataset: 'a', purpose: 'query', qid: expect.any(String), sql: expect.stringContaining('dw.a') });
    const get = async (q: string) => (await a.call('admin', 'GET', `/access-log?${q}`)).body.items.length;
    expect([await get('user=li'), await get('kind=export'), await get('ok=0'), await get('to=2020-01-01'), await get('limit=2'), await get(`before=${items[2].id}`)]).toEqual([1, 1, 1, 0, 2, 2]);
    expect((await a.call('admin', 'GET', '/access-log?from=abc')).status).toBe(400);
  });
  test('AI 和分享链接的打开也记，渠道分得开', async () => {
    const a = await open(), id = (await a.call('li', 'POST', '/shares', { body: { title: 'x', board: 'one', range: { from: '', to: '', preset: 'year' }, filters: [] } })).body.id;
    await a.call('wang', 'GET', `/shares/${id}`);
    await a.tool('li', 'open_dashboard', { dashboard: 'two' }, 's');
    await a.tool('li', 'get_state', {}, 's');
    const items = (await a.audit.list({ kind: 'open' })).reverse();
    expect(items.map(x => [x.user, x.board, x.channel])).toEqual([['wang', 'one', 'web'], ['li', 'two', 'api']]);
  });
  test('数据范围写进记录；取不到或太慢都不影响查询', async () => {
    const repo = await createRepo(openSqlite(':memory:'), { poll: 0 }), li = { id: 'li', name: '小李' };
    const audit = createAudit({ db: repo.db, flushMs: 10_000, scope: async (_u, ds) => { if (ds === 'b') throw new Error('读不到'); return { by: 'self', account: 'li', rules: [{ table: 'dw.a', dim: 'area', label: '区域', values: ['华东'] }] }; } });
    closers.push(async () => { await audit.close(); await repo.close(); });
    for (const dataset of ['a', 'b']) audit.onQuery({ qid: 'q', user: li, as: 'self', purpose: 'query', dataset, sql: 'SELECT 1', ms: 5, rows: 1 });
    audit.onQuery({ qid: 'q', user: li, as: 'self', purpose: 'dates', dataset: 'a', sql: 'SELECT MAX(dt)', ms: 5, rows: 1 });
    expect((await audit.list({})).map(x => [x.dataset, x.scope])).toEqual([['b', null], ['a', '区域：华东']]);
  });
  test('库断开时留着，恢复后补写；过期的按天清理', async () => {
    const repo = await createRepo(openSqlite(':memory:'), { poll: 0 }), run = repo.db.run, errors: unknown[] = [];
    const audit = createAudit({ db: repo.db, flushMs: 10, settings: () => resolveSettings({ logDays: 30 }), onError: e => errors.push(e) });
    closers.push(async () => { await audit.close(); await repo.close(); });
    repo.db.run = () => Promise.reject(new Error('断了'));
    for (let i = 0; i < 250; i++) audit.track(admin, { type: 'open', board: `b${i}` }, 'self');
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0));
    repo.db.run = run;
    await vi.waitFor(() => expect(audit.status().queued).toBe(0));
    expect((await audit.list({ limit: 500 })).map(x => x.board)).toEqual(Array.from({ length: 250 }, (_, i) => `b${249 - i}`));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * 86_400_000 });
    audit.track(admin, { type: 'open', board: '新的' }, 'self');
    await audit.flush();
    await audit.purge();
    expect((await audit.list({})).map(x => x.board)).toEqual(['新的']);
  });
});

describe('导出', () => {
  const rows = (offset: number, limit: number) => ({ ...query('a', { board: 'one' }), offset, limit });
  test('没有导出权限的人只能小批量看；行数上限服务端也拦，写进 SQL', async () => {
    const sqls: string[] = [], a = await open({ settings: { exportLimit: 1000 }, execute: s => { sqls.push(s); return execute(s); }, authorize: (u, x) => (x === 'export' ? u.id !== 'wang' : x !== 'admin') });
    expect((await a.call('wang', 'GET', '/me')).body).toMatchObject({ canExport: false });
    expect((await a.call('wang', 'POST', '/data/detail', rows(0, 200))).status).toBe(200);
    expect((await a.call('wang', 'POST', '/data/detail', rows(0, 201))).body.message).toBe('你没有导出权限，一次最多看 200 行明细');
    sqls.length = 0;
    expect((await a.call('li', 'POST', '/data/detail', rows(800, 5000))).status).toBe(200);
    expect(sqls.find(s => /LIMIT/.test(s) && !/COUNT/.test(s))).toMatch(/LIMIT 200 OFFSET 800|LIMIT 800, ?200/);
    expect((await a.call('li', 'POST', '/data/detail', rows(1000, 20))).body.message).toMatch(/最多导出前 1000 行/);
    expect((await a.audit.list({ user: 'li' })).filter(x => x.ok).every(x => x.purpose === 'export')).toBe(true);
  });
});

test('公共账号：权限没有单独规定时沿用编辑权限；规定了就在提交和发布时拦住', async () => {
  const change = { changes: [{ kind: 'dashboard', id: 'one', body: board('一', { access: 'menu' }), base: 1 }] };
  const a = await open();
  expect((await a.call('li', 'GET', '/me')).body).toMatchObject({ canEdit: true, canPublish: true, canSharedAccount: true, canAdmin: false });
  expect((await a.call('li', 'POST', '/config/commit', change)).status).toBe(200);
  const b = await open({ authorize: (u, x) => (x === 'shared-account' ? u.id === 'admin' : x !== 'admin') });
  expect((await b.call('li', 'GET', '/me')).body).toMatchObject({ canEdit: true, canSharedAccount: false });
  const no = await b.call('li', 'POST', '/config/commit', change);
  expect([no.status, no.body.message]).toEqual([403, expect.stringMatching(/能打开的人看到的都是公共账号能看的数.*没有设置它的权限/)]);
  await expect(b.tool('li', 'update_dashboard', { dashboard: 'one', access: 'menu' })).rejects.toThrow(/公共账号/);
  expect((await b.call('admin', 'POST', '/config/commit', change)).status).toBe(200);
  // 只能看的人不会因为单独给了这个权限就能编辑
  const c = await open({ authorize: (_u, x) => x === 'shared-account' || x === 'publish' });
  expect((await c.call('wang', 'GET', '/me')).body).toMatchObject({ canEdit: false, canPublish: false, canSharedAccount: false });
});

describe('服务令牌', () => {
  const T = 'x'.repeat(40), auth = { authorization: `Bearer ${T}` };
  test('只能读指定的接口，不能写、不能查数', async () => {
    const a = await open({ services: parseServiceTokens(`zt=${T}@/access-log,/lineage`) });
    await a.call('wang', 'POST', '/track', { type: 'open', board: 'one' });
    expect((await a.call(null, 'GET', '/access-log', undefined, auth)).body.items).toHaveLength(1);
    const all = await a.call(null, 'GET', '/lineage', undefined, auth);
    expect([all.status, all.body.version, ['one', 'two', 'draft'].map(id => JSON.stringify(all.body).includes(`"${id}"`))]).toEqual([200, 1, [true, true, true]]);
    for (const [m, p] of [['GET', '/config'], ['GET', '/me'], ['POST', '/data/query'], ['POST', '/config/commit'], ['POST', '/access-log'], ['POST', '/mcp']]) expect([p, (await a.call(null, m, p, m === 'POST' ? {} : undefined, auth)).status]).toEqual([p, 403]);
    expect((await a.call(null, 'GET', '/access-log', undefined, { authorization: `Bearer ${T}y` })).status).toBe(401);
  });
  test('写法不对时启动就报错，报错里没有令牌', () => {
    expect(parseServiceTokens('')).toEqual([]);
    expect(JSON.stringify(parseServiceTokens(`a=${T}@/metrics;\nb=${T}@/lineage`))).not.toContain(T);
    for (const [x, why] of [[`a=short@/lineage`, /太短/], [`a=${T}@/config`, /不能开放 \/config/], [`${T}`, /写法不对/]] as [string, RegExp][]) { expect(() => parseServiceTokens(x)).toThrow(why); try { parseServiceTokens(x); } catch (e) { expect((e as Error).message).not.toContain(T); } }
  });
});

describe('防护', () => {
  test('每人每分钟的请求数有上限，各算各的；探针不受限', async () => {
    const a = await open({ settings: { rateLimit: 100 } }), codes = await Promise.all(Array.from({ length: 102 }, async () => (await a.call('li', 'GET', '/prefs')).status));
    expect([codes.filter(x => x === 200).length, codes.filter(x => x === 429).length]).toEqual([100, 2]);
    const no = await a.call('li', 'GET', '/prefs');
    expect([Number(no.headers.get('retry-after')) > 0, no.body.message]).toEqual([true, expect.stringMatching(/请求太频繁，请 \d+ 秒后再试/)]);
    expect((await a.call('wang', 'GET', '/prefs')).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await a.call(null, 'GET', '/health')).status).toBe(200);
    expect((await a.call(null, 'GET', '/metrics')).body).toMatch(/anbi_rate_limited_total 3/);
  });
  test('写操作检查来源：别的网站发来的不收；只带 Cookie 又看不出来源的也不收', async () => {
    const put = async (h: Record<string, string | undefined>) => (await a.call('li', 'PUT', '/prefs', { favorites: [] }, h as Record<string, string>)).status, a = await open({ allowedOrigins: ['https://oa.example.com'], publicUrl: 'https://bi.example.com/anbi/api' });
    expect(await Promise.all([{}, { origin: new URL(a.base).origin }, { origin: 'https://oa.example.com' }, { origin: 'https://bi.example.com' }, { cookie: 'a=1', 'sec-fetch-site': 'same-origin' }, { cookie: 'a=1', authorization: 'Bearer x' }].map(put))).toEqual([200, 200, 200, 200, 200, 200]);
    expect(await Promise.all([{ origin: 'https://evil.example' }, { origin: 'null' }, { origin: 'http://bi.example.com' }, { cookie: 'a=1' }, { cookie: 'a=1', 'sec-fetch-site': 'cross-site' }].map(put))).toEqual([403, 403, 403, 403, 403]);
    expect((await a.call('li', 'GET', '/prefs', undefined, { origin: 'https://evil.example' })).headers.get('access-control-allow-origin')).toBeNull();
  });
  test('申请数据权限：要登录，别的网站发来的不收', async () => {
    const a = await open(), ask = async (user: string | null, h: Record<string, string> = {}) => (await a.call(user, 'POST', '/data/access', { table: 'dw.a', purpose: '看数' }, h)).status;
    expect([await ask(null), await ask('wang', { origin: 'https://evil.example' }), await ask('wang', { cookie: 'a=1' })]).toEqual([401, 403, 403]);
    // 过了检查才到数据网关这一步，测试环境没有接
    expect(await ask('wang')).toBe(400);
  });
  test('请求体太大 413；回复带安全头；内部错误只给编号，原文进日志', async () => {
    const a = await open({ maxBody: 1000, execute: async s => { if (/MAX|MIN/i.test(s)) return execute(s); throw new Error('Access denied for user anbi@10.8.1.2 (using password: YES)'); } });
    expect((await a.call('li', 'PUT', '/prefs', { favorites: ['x'.repeat(2000)] })).status).toBe(413);
    const e = await a.call('li', 'POST', '/data/query', query('a'));
    expect([e.status, e.body.message]).toEqual([500, expect.stringMatching(/^服务出错了，请稍后重试（编号 [0-9a-f]{8}）$/)]);
    expect(String(a.errors[0])).toContain('Access denied');
    const viaAi = await a.tool('li', 'query_data', { dataset: 'a', dims: ['area'], measures: ['fee'] }).catch(x => x.message);
    expect(viaAi).toMatch(/编号/);
    expect(viaAi).not.toContain('10.8.1.2');
    const h = (await a.call('li', 'GET', '/me')).headers;
    expect([h.get('x-content-type-options'), h.get('cache-control'), h.get('content-security-policy')]).toEqual(['nosniff', 'no-store', "default-src 'none'; frame-ancestors 'none'"]);
  });
});

describe('健康检查和指标', () => {
  test('启动后没连通过算不可用；连通过再断算降级，照常接请求；准备退出时不可用', async () => {
    let db = false, menu = true;
    const logs: string[] = [], h = createHealth({ ttl: 0, timeout: 50, onError: e => logs.push((e as Error).message), checks: [{ id: 'db', title: '配置库', effect: '能看不能改', run: async () => { if (!db) throw new Error('ECONNREFUSED 10.0.0.1'); } }, { id: 'menu', title: '菜单服务', run: () => (menu ? Promise.resolve() : new Promise(() => {})) }] });
    const a = await open({ health: h }), ready = () => a.call(null, 'GET', '/ready');
    expect((await ready())).toMatchObject({ status: 503, body: { status: 'down', checks: [{ id: 'db', ok: false, status: 'down', message: '连不上' }, { id: 'menu', ok: true }] } });
    db = true;
    expect((await ready())).toMatchObject({ status: 200, body: { status: 'ok' } });
    db = menu = false;
    const r = await ready();
    expect([r.status, r.body.status, r.body.checks.map((c: { message: string }) => c.message), r.body.checks[0].effect]).toEqual([200, 'degraded', ['连不上', '没有响应'], '能看不能改']);
    expect([JSON.stringify(r.body).includes('10.0.0.1'), logs.join()]).toEqual([false, expect.stringContaining('10.0.0.1')]);
    // 从代理外面来的只给结论
    expect((await a.call(null, 'GET', '/ready', undefined, { 'x-forwarded-for': '1.2.3.4' })).body).toEqual({ status: 'degraded' });
    h.stopping();
    expect((await ready()).status).toBe(503);
    expect((await a.call(null, 'GET', '/health')).status).toBe(200);
  });
  test('指标：请求、查询、缓存命中、错误；地址里的编号不进标签；从外面要服务令牌', async () => {
    const T = 'y'.repeat(32), a = await open({ services: parseServiceTokens(`prom=${T}@/metrics`) });
    await a.call('li', 'POST', '/data/query', query('a'));
    await a.call('li', 'POST', '/data/query', query('a'));
    await a.call('li', 'GET', '/shares/abc123');
    await a.call('li', 'GET', '/wp-login.php');
    const text = (await a.call(null, 'GET', '/metrics')).body as string;
    for (const x of ['anbi_http_requests_total{route="/data/query",method="POST",status="200"} 2', 'anbi_http_requests_total{route="/shares/*",method="GET",status="404"} 1', 'route="other"', 'anbi_queries_total{purpose="query",account="self",result="ok"} 1', 'anbi_query_cache_hits_total{purpose="query"} 1', 'anbi_query_seconds_count{purpose="query"} 1', '# TYPE anbi_http_request_seconds histogram', 'le="+Inf"']) expect(text).toContain(x);
    expect(text).not.toMatch(/abc123|wp-login/);
    const out = { 'x-forwarded-for': '1.2.3.4' };
    expect((await a.call(null, 'GET', '/metrics', undefined, out)).status).toBe(401);
    expect((await a.call(null, 'GET', '/metrics', undefined, { ...out, authorization: `Bearer ${T}` })).status).toBe(200);
  });
});
