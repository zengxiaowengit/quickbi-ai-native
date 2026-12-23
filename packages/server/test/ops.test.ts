// 访问记录、导出管控、服务令牌、限流、来源检查、错误信息、健康检查、指标。
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import { resolveSettings } from '@anbi/core';
import { createAudit, createHealth, openSqlite, createRepo, parseServiceTokens } from '../src';
import type { Decision } from '../src/decide';
import { admin, board, cleanTemp, conf, execute, live, query, replica } from './fixtures';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const f of closers.splice(0).reverse()) await f(); });
afterAll(cleanTemp);
const open = async (o: Parameters<typeof replica>[0] = {}) => { const a = await replica(o); closers.push(a.close); return a; };
describe('访问记录', () => {
  test('打开、查询、用缓存、被拦下、导出都有记录，分得清打开的人、执行的账号和当时的范围', async () => {
    const a = await open();
    await a.call('wang', 'POST', '/track', { type: 'open', board: 'one' });
    await a.call('wang', 'POST', '/data/query', query('a', { board: 'one', widget: 'w1' }));
    await a.call('wang', 'POST', '/data/query', query('a', { board: 'one', widget: 'w1' }));
    await a.call('li', 'POST', '/data/query', query('a', { board: 'one', widget: 'w1' }));
    await a.call('admin', 'POST', '/data/query', query('b', { board: 'two' }));
    await a.call('wang', 'POST', '/data/query', query('c'));
    await a.call('wang', 'POST', '/track', { type: 'export', board: 'one', widget: 'w1', format: 'xlsx', rows: 12 });
    const { body } = await a.call('admin', 'GET', '/access-log'), items = (body.items as Record<string, unknown>[]).reverse(), key = items[1].scopeKey, mine = '按区域过滤，你能看：华东大区';
    expect(items.map(x => [x.kind, x.user, x.board, x.account, x.runAs, x.ok, x.cached, x.rows, x.scope, x.scopeKey])).toEqual([
      ['open', 'wang', 'one', null, null, true, false, null, null, null],
      ['query', 'wang', 'one', 'rules', 'sr_main', true, false, 2, mine, key],
      // 用了缓存、没有执行 SQL，也要记下来
      ['query', 'wang', 'one', 'rules', 'sr_main', true, true, 2, mine, key],
      ['query', 'li', 'one', 'self', 'li', true, false, 2, '预览用你自己的 SR 账号，能看多少由 SR 决定', null],
      ['query', 'admin', 'two', 'space', 'sr_main', true, false, 2, '正在用空间账号看全部数据', null],
      // 没通过的没有查数，不写账号
      ['query', 'wang', null, null, null, false, false, 0, null, null],
      ['export', 'wang', 'one', null, null, true, false, 12, null, null]
    ]);
    expect(items[1]).toMatchObject({ space: 'main', channel: 'web', widget: 'w1', dataset: 'a', purpose: 'query', qid: expect.any(String), sql: expect.stringContaining("WHERE area = '华东'") });
    // 编号对应的完整条件存一份
    expect(await a.repo.db.all('SELECT id, body FROM anbi_scope')).toEqual([{ id: key, body: '{"dw.a":[{"col":"area","values":["华东"]}]}' }]);
    const get = async (q: string) => (await a.call('admin', 'GET', `/access-log?${q}`)).body.items.length;
    expect([await get('user=li'), await get('kind=export'), await get('ok=0'), await get('to=2020-01-01'), await get('limit=2'), await get(`before=${items[2].id}`), await get('space=main'), await get('space=hr')]).toEqual([1, 1, 1, 0, 2, 2, 7, 0]);
    expect((await a.call('admin', 'GET', '/access-log?from=abc')).status).toBe(400);
    expect((await a.call('li', 'GET', '/access-log')).body.message).toBe('平台管理员才能看全部访问记录');
  });
  test('AI 和分享链接的打开也记，渠道分得开', async () => {
    const a = await open(), id = (await a.call('li', 'POST', '/shares', { body: { title: 'x', board: 'one', range: { from: '', to: '', preset: 'year' }, filters: [] } })).body.id;
    await a.call('wang', 'GET', `/shares/${id}`);
    await a.tool('li', 'open_dashboard', { dashboard: 'two' }, 's');
    await a.tool('li', 'get_state', {}, 's');
    const items = (await a.audit.list({ kind: 'open' })).reverse();
    expect(items.map(x => [x.user, x.board, x.channel, x.space])).toEqual([['wang', 'one', 'web', 'main'], ['li', 'two', 'api', 'main']]);
    expect((await a.audit.list({ kind: 'share' })).map(x => [x.user, x.board, x.scope])).toEqual([['li', 'one', expect.stringMatching(/^x，\d{4}-\d\d-\d\d 到期$/)]]);
  });
  test('范围的完整条件只存一份；遇到死锁这一次没写进去，下次补上，不漏', async () => {
    const repo = await createRepo(openSqlite(':memory:'), { poll: 0 }), run = repo.db.run, errors: unknown[] = [], li = { id: 'li', name: '小李' };
    const d = (scope: string, col: string) => ({ ok: true, as: 'rules', account: 'sr', scope, said: '范围', guards: { 'dw.a': [{ col, values: ['x'] }] } }) as unknown as Decision;
    const audit = createAudit({ db: repo.db, flushMs: 100_000, onError: e => errors.push(e) }), rec = (x: Decision, purpose: 'query' | 'dates' = 'query') => audit.onQuery({ qid: 'q', user: li, space: 'main', as: 'rules', purpose, dataset: 'a', sql: 'SELECT 1', ms: 5, rows: 1, decided: x });
    closers.push(async () => { await audit.close(); await repo.close(); });
    let locked = 1;
    repo.db.run = (sql, ps) => (sql.includes('anbi_scope') && locked-- > 0 ? Promise.reject(Object.assign(new Error('Deadlock found'), { code: 'ER_LOCK_DEADLOCK' })) : run(sql, ps));
    rec(d('k1', 'a')); rec(d('k1', 'a')); rec(d('k2', 'b')); rec(d('k3', 'c'), 'dates');
    await expect(audit.flush()).rejects.toThrow('Deadlock');
    // 别的副本已经写过同一个编号
    await run('INSERT INTO anbi_scope (id, body, at) VALUES (?, ?, ?)', ['k2', '{}', '']);
    await audit.flush();
    expect([await repo.db.all('SELECT id FROM anbi_scope ORDER BY id'), (await audit.list({})).length]).toEqual([[{ id: 'k1' }, { id: 'k2' }], 3]);
  });
  test('库断开时留着，恢复后补写；过期的按天清理', async () => {
    const repo = await createRepo(openSqlite(':memory:'), { poll: 0 }), run = repo.db.run, errors: unknown[] = [];
    const audit = createAudit({ db: repo.db, flushMs: 10, settings: () => resolveSettings({ logDays: 30 }), onError: e => errors.push(e) });
    closers.push(async () => { await audit.close(); await repo.close(); });
    repo.db.run = () => Promise.reject(new Error('断了'));
    for (let i = 0; i < 250; i++) audit.track(admin, 'main', { type: 'open', board: `b${i}` });
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0));
    repo.db.run = run;
    await vi.waitFor(() => expect(audit.status().queued).toBe(0));
    expect((await audit.list({ limit: 500 })).map(x => x.board)).toEqual(Array.from({ length: 250 }, (_, i) => `b${249 - i}`));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * 86_400_000 });
    audit.track(admin, 'main', { type: 'open', board: '新的' });
    await audit.flush();
    await audit.purge();
    expect((await audit.list({})).map(x => x.board)).toEqual(['新的']);
  });
});

describe('导出', () => {
  const rows = (offset: number, limit: number) => ({ ...query('a', { board: 'one' }), offset, limit });
  test('行数上限服务端也拦，写进 SQL；取很多行明细按导出记', async () => {
    const a = await open({ settings: { exportLimit: 1000 } });
    expect((await a.call('wang', 'POST', '/data/detail', rows(0, 200))).status).toBe(200);
    a.ran.length = 0;
    expect((await a.call('li', 'POST', '/data/detail', rows(800, 5000))).status).toBe(200);
    expect(a.ran.map(r => r.sql).find(s => /LIMIT/.test(s) && !/COUNT/.test(s))).toMatch(/LIMIT 200 OFFSET 800|LIMIT 800, ?200/);
    expect((await a.call('li', 'POST', '/data/detail', rows(1000, 20))).body.message).toMatch(/最多导出前 1000 行/);
    expect((await a.audit.list({ user: 'li' })).filter(x => x.ok).every(x => x.purpose === 'export')).toBe(true);
    expect((await a.audit.list({ user: 'wang' })).map(x => x.purpose)).toEqual(['detail']);
    expect((await a.audit.list({ kind: 'export' })).map(x => x.user)).toEqual(['li']);
  });
  test('“大家看一样的”：看板没有打开明细时，只能看看板上放着的明细表；超管打开后都行', async () => {
    const c = conf(), table = { id: 'w2', type: 'detail', title: '明细', w: 12, dims: ['area'], measures: ['fee'] }, sheet = (detail?: boolean) => board('一', { widgets: [...board('一').widgets, table], ...(detail && { detail }) });
    Object.assign(c.datasets.a, { view: 'same', viewBy: '管理员', viewAt: '2026-01-01' });
    Object.assign(c.datasets.a.dims, { name: { label: '姓名' } }); c.datasets.a.detail = ['name'];
    c.dashboards.one = sheet(); c.published.one = live(sheet());
    c.dashboards.two = sheet(true); c.published.two = live(sheet(true));
    const a = await open({ config: c }), get = async (o: object, user = 'wang') => { const r = await a.call(user, 'POST', '/data/detail', { ...rows(0, 50), ...o }); return [r.status, r.body.message ?? 'ok']; };
    const no = [403, '「数据集a」是“大家看一样的”，这个看板没有打开明细和导出。需要的话请联系空间超管'];
    expect([await get({ widget: 'w2' }), await get({ widget: 'w1' }), await get({}), await get({ widget: 'w2', limit: 201 }), await get({ widget: 'w2', dims: ['area', 'name'] })]).toEqual([[200, 'ok'], no, no, no, no]);
    expect([await get({ board: 'two', limit: 5000 }), await get({ widget: 'w1' }, 'admin'), await get({ widget: 'w1' }, 'li')]).toEqual([[200, 'ok'], [200, 'ok'], [200, 'ok']]);
    // 各看各的不受这个限制
    const b = await open();
    expect((await b.call('wang', 'POST', '/data/detail', rows(0, 5000))).status).toBe(200);
  });
});

describe('服务令牌', () => {
  const T = 'x'.repeat(40), auth = { authorization: `Bearer ${T}` };
  test('只能调指定的接口，不能写别的、不能查数；拿到的是全部空间的', async () => {
    const a = await open({ services: parseServiceTokens(`zt=${T}@/access-log,/lineage`) });
    await a.tool('ops', 'create_space', { title: '人事部', id: 'hr', account: 'sr_hr', owners: ['zhou'] });
    await a.call('wang', 'POST', '/track', { type: 'open', board: 'one' });
    expect((await a.call(null, 'GET', '/access-log?kind=open', undefined, auth)).body.items).toHaveLength(1);
    const all = await a.call(null, 'GET', '/lineage', undefined, auth), t = all.body.tables.find((t: { table: string }) => t.table === 'dw.a');
    expect([all.status, all.body.version, all.body.tables.map((t: { table: string }) => t.table), t.datasets.map((d: { space: string; id: string }) => [d.space, d.id])]).toEqual([200, 1, ['dw.a', 'dw.b', 'dw.c'], [['main', 'a']]]);
    for (const [m, p] of [['GET', '/config'], ['GET', '/me'], ['GET', '/spaces'], ['POST', '/spaces'], ['POST', '/spaces/main/tables'], ['POST', '/data/query'], ['POST', '/config/commit'], ['POST', '/access-log'], ['POST', '/mcp']]) expect([p, (await a.call(null, m, p, m === 'POST' ? {} : undefined, auth)).status]).toEqual([p, 403]);
    expect((await a.call(null, 'GET', '/access-log', undefined, { authorization: `Bearer ${T}y` })).status).toBe(401);
  });
  test('推表：只有带 /spaces 的令牌能推，登录的人不能；只能推表，不能建空间、列空间', async () => {
    const a = await open({ services: parseServiceTokens(`dp=${T}@/spaces`) }), push = (body: object, id = 'main') => a.call(null, 'POST', `/spaces/${id}/tables`, body, auth);
    expect(await push({ add: ['dw.a', 'dw.new'], remove: ['dw.b'] })).toMatchObject({ status: 200, body: { added: ['dw.new'], existing: ['dw.a'], removed: ['dw.b'], unknown: [], boards: [{ id: 'two', title: '二' }] } });
    expect([(await push({ add: ['dw.new'] }, 'no')).status, (await push({ add: ['x'] })).status, (await push({})).status]).toEqual([404, 400, 400]);
    for (const [m, p] of [['GET', '/spaces/main/tables'], ['PUT', '/spaces/main'], ['POST', '/spaces'], ['GET', '/spaces'], ['GET', '/lineage']]) expect([m, p, (await a.call(null, m, p, m === 'GET' ? undefined : {}, auth)).status]).toEqual([m, p, 403]);
    for (const u of ['admin', 'ops', 'li']) expect((await a.call(u, 'POST', '/spaces/main/tables', { add: ['dw.z'] })).status).toBe(404);
    // 移出之后马上查不出数
    expect((await a.call('wang', 'POST', '/data/query', query('b', { board: 'two' }))).body.message).toMatch(/dw.b 已经不在「统一空间」里了/);
    expect((await a.repo.audit(1))[0]).toMatchObject({ user: '数据平台', command: 'push_tables' });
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
