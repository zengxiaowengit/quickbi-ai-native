// 登录和令牌：本地起一个假的 IAM（自己生成的 RSA 密钥），走完整的授权码流程，再逐个试各种伪造和重放。
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createHash, createHmac, createSign, generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { bearerAuth, combineAuth, createLoginSessions, createOidc, jwksKeys, openSqlite, pemKey, tokenOf, type SqlDb } from '../src';
import { cleanTemp, replica, tempDb } from './fixtures';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const f of closers.splice(0).reverse()) await f(); });
afterAll(cleanTemp);
const b64 = (x: unknown) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
const rsa = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const sign = (claims: object, key: KeyObject, head: object = {}) => { const d = `${b64({ alg: 'RS256', typ: 'JWT', ...head })}.${b64(claims)}`; return `${d}.${createSign('RSA-SHA256').update(d).sign(key, 'base64url')}`; };
const later = (s = 600) => Math.floor(Date.now() / 1000) + s;

/** 假的 IAM。claims 改 id_token 的内容，mint 整个换掉签发方式 */
async function iam() {
  const st = { keys: [{ kid: 'k1', ...rsa() }], claims: {} as Record<string, unknown>, mint: null as null | ((c: object) => string), jwks: 0, down: false, methods: ['client_secret_basic'], last: { headers: {} as Record<string, unknown>, form: new URLSearchParams() } };
  const codes = new Map<string, { nonce: string; challenge: string; redirect: string }>();
  let issuer = '';
  const server = createServer(async (req, res) => {
    if (st.down) return void req.socket.destroy();
    const u = new URL(req.url!, issuer), json = (x: unknown, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
    if (u.pathname.endsWith('/.well-known/openid-configuration')) return json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, end_session_endpoint: `${issuer}/logout`, token_endpoint_auth_methods_supported: st.methods });
    if (u.pathname.endsWith('/jwks')) { st.jwks++; return json({ keys: st.keys.map(k => ({ ...k.publicKey.export({ format: 'jwk' }), kid: k.kid, use: 'sig', alg: 'RS256' })) }); }
    if (u.pathname.endsWith('/token')) {
      let b = '';
      for await (const c of req) b += c;
      const f = new URLSearchParams(b), c = codes.get(f.get('code') ?? '');
      st.last = { headers: req.headers, form: f };
      codes.delete(f.get('code') ?? '');
      if (!c || c.redirect !== f.get('redirect_uri') || c.challenge !== createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url')) return json({ error: 'invalid_grant' }, 400);
      const claims = { iss: issuer, aud: 'anbi', sub: '1', exp: later(), iat: later(0), nonce: c.nonce, preferred_username: 'zhangsan', work_no: '0123', user_name: '张三', ...st.claims };
      return json({ access_token: 'at-secret', id_token: st.mint ? st.mint(claims) : sign(claims, st.keys[0].privateKey, { kid: st.keys[0].kid }) });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/oauth2`;
  closers.push(() => { server.closeAllConnections(); return new Promise(r => server.close(r)); });
  /** 用户在 IAM 上点了同意：给出回调地址里的 code */
  const approve = (authorize: string) => { const q = new URL(authorize).searchParams, code = randomUUID(); codes.set(code, { nonce: q.get('nonce')!, challenge: q.get('code_challenge')!, redirect: q.get('redirect_uri')! }); return { code, state: q.get('state')! }; };
  return { st, issuer, approve };
}
type Iam = Awaited<ReturnType<typeof iam>>;
const PAGE = 'https://bi.example.com/anbi/', COOKIE = { secure: true, path: '/anbi/' };

/** 接了登录的副本，附带一个会存 Cookie 的假浏览器 */
async function site(m: Iam, file?: string, oidc: object = {}) {
  let auth!: { login: ReturnType<typeof createOidc>; sessions: ReturnType<typeof createLoginSessions> };
  const logs: string[] = [], onError = (e: unknown) => { logs.push(String((e as Error).message)); };
  const app = await replica({ file, auth: async req => auth.sessions.user(req), login: { handle: (...a) => auth.login.handle(...a) }, publicUrl: `${PAGE}api`, pageUrl: PAGE });
  const sessions = createLoginSessions({ db: app.repo.db, cookie: COOKIE, onError });
  auth = { sessions, login: createOidc({ db: app.repo.db, sessions, cookie: COOKIE, issuer: m.issuer, clientId: 'anbi', clientSecret: 'top-secret', pageUrl: PAGE, apiUrl: `${PAGE}api`, onLogin: (u, k, e) => app.audit.login(u, k, e), onError, ...oidc }) };
  closers.push(async () => { sessions.close(); await app.close(); });
  return { ...app, sessions, logs };
}
function browser() {
  const jar = new Map<string, string>(), attrs: string[] = [];
  return {
    jar, attrs,
    async go(app: { base: string }, path: string, init: RequestInit = {}) {
      const res = await fetch(app.base + path, { redirect: 'manual', ...init, headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...init.headers } });
      for (const c of res.headers.getSetCookie()) { attrs.push(c); const [k, v] = c.split(';')[0].split(/=(.*)/s); if (/Max-Age=0/.test(c)) jar.delete(k); else jar.set(k, v); }
      return res;
    }
  };
}
/** 走到 IAM，回来之前停下 */
const start = async (app: { base: string }, m: Iam, b = browser(), to = '') => { const r = await b.go(app, `/auth/login${to ? `?to=${encodeURIComponent(to)}` : ''}`); return { b, r, ...m.approve(r.headers.get('location')!) }; };
const back = (app: { base: string }, s: { b: ReturnType<typeof browser>; code: string; state: string }, extra = '') => s.b.go(app, `/auth/callback?code=${s.code}&state=${s.state}${extra}`);

describe('页面登录', () => {
  test('完整流程：带 PKCE、state、nonce 去 IAM，回来建会话，回到原来的页面；另一个副本也认；退出后都不认', async () => {
    const m = await iam(), file = tempDb(), a = await site(m, file), b2 = await site(m, file);
    expect((await a.call(null, 'GET', '/me')).body).toEqual({ message: '请先登录', login: '/auth/login' });
    const s = await start(a, m, browser(), `${PAGE}?s=abc`), q = new URL(s.r.headers.get('location')!).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({ response_type: 'code', client_id: 'anbi', redirect_uri: `${PAGE}api/auth/callback`, code_challenge_method: 'S256', scope: 'openid profile' });
    const r = await back(b2, s);
    expect([r.status, r.headers.get('location')]).toEqual([302, `${PAGE}?s=abc`]);
    const sid = s.b.attrs.find(c => c.startsWith('anbi_sid='))!;
    for (const x of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/anbi/']) expect(sid).toContain(x);
    const me = await (await s.b.go(a, '/me')).json();
    expect([me.user, me.logout]).toEqual([{ id: 'zhangsan0123', name: '张三' }, '/auth/logout']);
    // 库里没有会话号和令牌的明文
    const [row] = await a.repo.db.all<{ id: string; token: string }>('SELECT id, token FROM anbi_session');
    expect([row.id, row.token.length > 100]).toEqual([createHash('sha256').update(s.b.jar.get('anbi_sid')!).digest('hex'), true]);
    expect(row.token).not.toContain(b64({ alg: 'RS256' }).slice(0, 12));
    const user = await b2.sessions.user({ headers: { cookie: `anbi_sid=${s.b.jar.get('anbi_sid')}` } } as never);
    expect(tokenOf(user!)?.split('.')).toHaveLength(3);
    expect(JSON.stringify(user)).toBe('{"id":"zhangsan0123","name":"张三"}');
    // 密钥只在换令牌时用，走 Basic
    expect([m.st.last.headers.authorization, m.st.last.form.has('client_secret')]).toEqual([`Basic ${Buffer.from('anbi:top-secret').toString('base64')}`, false]);
    const out = await s.b.go(a, '/auth/logout'), end = new URL(out.headers.get('location')!);
    expect([end.pathname, end.searchParams.get('post_logout_redirect_uri'), s.b.jar.has('anbi_sid')]).toEqual(['/oauth2/logout', PAGE, false]);
    expect((await fetch(`${a.base}/me`, { headers: { cookie: `anbi_sid=${sid.split(';')[0].slice(9)}` } })).status).toBe(401);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
    expect((await fetch(`${b2.base}/me`, { headers: { cookie: sid.split(';')[0] } })).status).toBe(401);
    vi.useRealTimers();
    await vi.waitFor(async () => expect((await a.audit.list({ user: 'zhangsan0123' })).map(x => x.kind)).toEqual(['logout', 'login']));
  });

  test('登录后只回到自己的页面', async () => {
    const m = await iam(), a = await site(m);
    for (const to of ['https://evil.example/x', '//evil.example', 'javascript:alert(1)', 'https://bi.example.com/other/', 'https://bi.example.com@evil.example/anbi/', '/anbi/../admin', '\\\\evil.example'])
      expect([to, (await back(a, await start(a, m, browser(), to))).headers.get('location')]).toEqual([to, PAGE]);
    expect((await back(a, await start(a, m, browser(), '/anbi/?tab=2#x'))).headers.get('location')).toBe(`${PAGE}?tab=2#x`);
  });

  test('state 用过、过期、不是这个浏览器发起的、没有：都不行，页面给出重新登录的入口', async () => {
    const m = await iam(), a = await site(m), s = await start(a, m);
    expect((await back(a, s)).status).toBe(302);
    const again = await back(a, s), html = await again.text();
    expect([again.status, html]).toEqual([400, expect.stringMatching(/已经过期或用过了[\s\S]+href="https:\/\/bi\.example\.com\/anbi\/api\/auth\/login"/)]);
    const other = await start(a, m);
    expect((await back(a, { ...other, b: browser() })).status).toBe(400);
    // 试过一次就作废，换回原来的浏览器也不行
    expect((await back(a, other)).status).toBe(400);
    const old = await start(a, m);
    await a.repo.db.run("UPDATE anbi_login SET expires_at = '2020-01-01T00:00:00.000Z'");
    expect((await back(a, old)).status).toBe(400);
    expect((await browser().go(a, '/auth/callback?code=x')).status).toBe(400);
    const denied = await start(a, m);
    expect(await (await denied.b.go(a, `/auth/callback?error=access_denied&state=${denied.state}`)).text()).toContain('你没有这个系统的登录权限');
    expect(a.logs.join('\n')).not.toMatch(/top-secret|at-secret|eyJ/);
  });

  const wrong: [string, (m: Iam) => void, RegExp][] = [
    ['签名是别人的密钥', m => { const k = rsa(); m.st.mint = c => sign(c, k.privateKey, { kid: 'k1' }); }, /签名不对/],
    ['没有签名（alg none）', m => { m.st.mint = c => `${b64({ alg: 'none' })}.${b64(c)}.x`; }, /只接受 RS256/],
    ['拿公钥当 HMAC 密钥', m => { m.st.mint = c => { const d = `${b64({ alg: 'HS256', kid: 'k1' })}.${b64(c)}`; return `${d}.${createHmac('sha256', m.st.keys[0].publicKey.export({ type: 'spki', format: 'pem' }) as string).update(d).digest('base64url')}`; }; }, /只接受 RS256/],
    ['发给别的系统', m => { m.st.claims = { aud: 'crm' }; }, /不是发给本系统/],
    ['发给多方但不是我们申请的', m => { m.st.claims = { aud: ['anbi', 'crm'], azp: 'crm' }; }, /azp/],
    ['签发方不对', m => { m.st.claims = { iss: 'https://evil.example' }; }, /签发方/],
    ['已经过期', m => { m.st.claims = { exp: later(-120) }; }, /已过期/],
    ['nonce 不是这次的', m => { m.st.claims = { nonce: 'old' }; }, /nonce/],
    ['缺少工号', m => { m.st.claims = { work_no: undefined }; }, /没有 work_no/],
    ['用户名里有别的字符', m => { m.st.claims = { preferred_username: "a' OR '1" }; }, /格式不正确/]
  ];
  test.each(wrong)('id_token 不对：%s', async (_n, set, why) => {
    const m = await iam(), a = await site(m);
    set(m);
    const s = await start(a, m), r = await back(a, s);
    expect([r.status, s.b.jar.has('anbi_sid')]).toEqual([400, false]);
    expect(a.logs.join()).toMatch(why);
  });

  test('IAM 只登记了 post 方式时密钥放表单；没有密钥时只用 PKCE', async () => {
    const m = await iam();
    m.st.methods = ['client_secret_post'];
    const a = await site(m);
    expect((await back(a, await start(a, m))).status).toBe(302);
    expect([m.st.last.headers.authorization, m.st.last.form.get('client_secret')]).toEqual([undefined, 'top-secret']);
    const b = await site(m, undefined, { clientSecret: undefined });
    expect((await back(b, await start(b, m))).status).toBe(302);
    expect(m.st.last.form.has('client_secret')).toBe(false);
  });

  test('IAM 断了：新用户登录给出提示，登录过的人照常用', async () => {
    const m = await iam(), a = await site(m), s = await start(a, m);
    await back(a, s);
    m.st.down = true;
    const b = await site(m);
    const r = await browser().go(b, '/auth/login');
    expect([r.status, await r.text()]).toEqual([502, expect.stringContaining('登录服务暂时连不上')]);
    expect((await s.b.go(a, '/me')).status).toBe(200);
  });

  test('别的网站不能让人退出登录', async () => {
    const m = await iam(), a = await site(m), s = await start(a, m);
    await back(a, s);
    expect((await s.b.go(a, '/auth/logout', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await s.b.go(a, '/me')).status).toBe(200);
  });
});

describe('智能体平台的令牌', () => {
  const k = rsa(), claims = (o: object = {}) => ({ iss: 'https://iam.example.com', aud: 'agent', exp: later(), employee_id: 'lisi', staffno: '0456', user_name: '李四', ...o });
  const app = async (keys = pemKey(k.publicKey.export({ type: 'spki', format: 'pem' }) as string), db: SqlDb = openSqlite(':memory:')) => {
    const sessions = createLoginSessions({ db, cookie: COOKIE }), a = await replica({ db, auth: combineAuth(bearerAuth({ issuer: 'https://iam.example.com', audience: ['agent', 'deepsales'], keys }), sessions.user) });
    closers.push(async () => { sessions.close(); await a.close(); });
    return { ...a, sessions };
  };
  const me = (a: { base: string }, token: string, headers: object = {}) => fetch(`${a.base}/me`, { headers: { authorization: `Bearer ${token}`, ...headers } });

  test('带着用户身份查数、用 MCP；请求头里自己写的用户名不管用', async () => {
    const a = await app(), t = sign(claims(), k.privateKey);
    expect((await (await me(a, t, { 'x-user': 'admin', 'x-anbi-user': 'admin' })).json()).user).toEqual({ id: 'lisi0456', name: '李四' });
    expect((await (await me(a, sign(claims({ aud: ['x', 'deepsales'] }), k.privateKey))).json()).user.id).toBe('lisi0456');
    const mcp = await fetch(`${a.base}/mcp`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) });
    expect([mcp.status, mcp.headers.get('www-authenticate')]).toEqual([401, 'Bearer']);
    const tools = await (await fetch(`${a.base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json();
    expect(tools.result.tools.length).toBeGreaterThan(10);
  });
  test.each([
    ['别人的签名', () => sign(claims(), rsa().privateKey)], ['不是发给我们的', () => sign(claims({ aud: 'crm' }), k.privateKey)], ['签发方不对', () => sign(claims({ iss: 'x' }), k.privateKey)],
    ['过期', () => sign(claims({ exp: later(-61) }), k.privateKey)], ['没有有效期', () => sign(claims({ exp: undefined }), k.privateKey)], ['还没生效', () => sign(claims({ nbf: later(120) }), k.privateKey)], ['乱写的', () => 'abc.def.ghi'], ['太长', () => 'a'.repeat(20_000)]
  ])('拒绝：%s。带着登录 Cookie 也不会退回去认 Cookie', async (_n, make) => {
    const a = await app(), cookie = (await a.sessions.create({ id: 'admin', name: '管理员' })).split(';')[0];
    expect((await fetch(`${a.base}/me`, { headers: { cookie } })).status).toBe(200);
    expect([401, 431]).toContain((await me(a, make(), { cookie })).status);
  });
  test('公钥被压成一行、带着字面的 \\n 也能用', async () => {
    const pem = k.publicKey.export({ type: 'spki', format: 'pem' }) as string;
    for (const x of [pem.replace(/\n/g, ''), pem.replace(/\n/g, '\\n'), pem.replace(/\n/g, ' ')]) expect((await me(await app(pemKey(x)), sign(claims(), k.privateKey))).status).toBe(200);
    expect(() => pemKey('abc')).toThrow(/PEM/);
  });

  describe('按 kid 取公钥', () => {
    let m: Iam, now: number;
    beforeEach(async () => { m = await iam(); now = Date.now(); });
    const get = () => jwksKeys({ url: `${m.issuer}/jwks`, now: () => now });
    test('缓存；没见过的 kid 才重新取，乱写的 kid 不会让我们一直去取', async () => {
      const keys = get();
      expect(await keys('k1')).toHaveLength(1);
      await keys('k1');
      expect(m.st.jwks).toBe(1);
      m.st.keys = [{ kid: 'k2', ...rsa() }];
      now += 31_000;
      expect(await keys('k2')).toHaveLength(1);
      expect(m.st.jwks).toBe(2);
      for (let i = 0; i < 20; i++) expect(await keys(`x${i}`)).toHaveLength(0);
      expect(m.st.jwks).toBe(2);
      // 换下来的旧密钥不再认
      expect(await keys('k1')).toHaveLength(0);
      now += 3_600_001;
      await Promise.all([keys('k2'), keys('k2'), keys('k2')]);
      expect(m.st.jwks).toBe(3);
    });
    test('IAM 断了沿用已有的公钥，超过一天就拒绝；一开始就取不到时说连不上', async () => {
      const keys = get();
      await keys('k1');
      m.st.down = true;
      now += 5 * 3_600_000;
      expect(await keys('k1')).toHaveLength(1);
      now += 24 * 3_600_000;
      await expect(keys('k1')).rejects.toThrow('登录服务暂时连不上');
      await expect(get()('k1')).rejects.toThrow('登录服务暂时连不上');
    });
  });
});
