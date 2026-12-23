// 页面登录：公司 IAM 的 OIDC 授权码 + PKCE，登录后建会话。
//   GET  /auth/login?to=<页面地址>  跳到 IAM
//   GET  /auth/callback            IAM 带着授权码回来：校验 state、换令牌、校验 id_token（签名、签发方、受众、有效期、nonce），建会话，回到原来的页面
//   GET|POST /auth/logout          退出：删掉会话，再到 IAM 退出
// 会话存在数据库里，哪个副本都认。Cookie 里是随机的会话号，库里只存它的哈希 —— 拿到库也伪造不出登录。
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DEFAULT_SETTINGS, type Settings, type User } from '@anbi/core';
import { AuthError, displayNameOf, jwksKeys, tokenOf, usernameOf, verifyJwt, withToken } from './auth-token';
import { isDown, type SqlDb } from './db';
import { every, sha256 } from './util';

interface CookieOptions { /** 只在 https 下发送 */ secure: boolean; /** 页面所在的路径 */ path: string }
const cookieOf = (req: IncomingMessage, name: string): string | undefined => {
  for (const x of (req.headers.cookie ?? '').split(';')) { const i = x.indexOf('='); if (i > 0 && x.slice(0, i).trim() === name) return x.slice(i + 1).trim(); }
  return undefined;
};
/** maxAge 为 0 时让浏览器删掉 */
const setCookie = (name: string, value: string, maxAge: number, c: CookieOptions) => `${name}=${value}; Path=${c.path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${c.secure ? '; Secure' : ''}`;

interface LoginSessionOptions {
  db: SqlDb;
  cookie: CookieOptions;
  /** 现在生效的系统设置（repo.settings）。每次用时取，管理员改了马上生效 */
  settings?(): Settings;
  onError?(e: unknown): void;
}
const SESSION_COOKIE = 'anbi_sid';
/** 多久回库里确认一次会话还在（别的副本上退出登录后，最多这么久失效） */
const RECHECK = 60_000;

export function createLoginSessions(o: LoginSessionOptions) {
  const { db } = o, ttl = () => (o.settings?.() ?? DEFAULT_SETTINGS).sessionHours * 3_600_000, cache = new Map<string, { user: User; expires: number; at: number }>();
  const stop = every(600_000, async () => {
    const now = Date.now();
    for (const [k, v] of cache) if (v.expires < now || now - v.at > 10 * RECHECK) cache.delete(k);
    const at = new Date(now).toISOString();
    await db.run('DELETE FROM anbi_session WHERE expires_at < ?', [at]);
    await db.run('DELETE FROM anbi_login WHERE expires_at < ?', [at]);
  }, o.onError);
  // 令牌用会话号派生的密钥加密：会话号只在用户的浏览器里，单看库解不开
  const keyOf = (sid: string) => Buffer.from(hkdfSync('sha256', sid, '', 'anbi-session-token', 32));
  function seal(sid: string, text: string) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', keyOf(sid), iv), body = Buffer.concat([c.update(text, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64'); }
  function unseal(sid: string, text: string) { const b = Buffer.from(text, 'base64'), d = createDecipheriv('aes-256-gcm', keyOf(sid), b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); }

  return {
    /** 新建会话，返回要写进浏览器的 Cookie。每次登录都换新的会话号 */
    async create(user: User): Promise<string> {
      const sid = randomBytes(32).toString('base64url'), id = sha256(sid), now = Date.now(), life = ttl(), t = tokenOf(user);
      await db.run('INSERT INTO anbi_session (id, user_id, user_name, token, at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [id, user.id, user.name, t ? seal(sid, t) : null, new Date(now).toISOString(), new Date(now + life).toISOString()]);
      cache.set(id, { user, expires: now + life, at: now });
      return setCookie(SESSION_COOKIE, sid, Math.floor(life / 1000), o.cookie);
    },
    /** 请求是谁发的；没登录、会话过期或已退出返回 null */
    async user(req: IncomingMessage): Promise<User | null> {
      const sid = cookieOf(req, SESSION_COOKIE);
      if (!sid || !/^[\w-]{43}$/.test(sid)) return null;
      const id = sha256(sid), now = Date.now(), hit = cache.get(id);
      if (hit && hit.expires > now && now - hit.at < RECHECK) return hit.user;
      let row: { user_id: string; user_name: string; token: string | null; expires_at: string } | undefined;
      try { [row] = await db.all('SELECT user_id, user_name, token, expires_at FROM anbi_session WHERE id = ?', [id]); }
      // 库断开时，本机认识的会话继续有效，到期为止
      catch (e) { if (isDown(e) && hit && hit.expires > now) { o.onError?.(e); return hit.user; } throw e; }
      const expires = row ? Date.parse(row.expires_at) : 0;
      if (!row || expires <= now) { cache.delete(id); return null; }
      const user = hit?.user ?? { id: row.user_id, name: row.user_name };
      if (!hit && row.token) try { withToken(user, unseal(sid, row.token)); } catch (e) { o.onError?.(e); }
      cache.set(id, { user, expires, at: now });
      return user;
    },
    /** 退出：删掉会话，返回清除 Cookie 的头 */
    async end(req: IncomingMessage): Promise<string> {
      const sid = cookieOf(req, SESSION_COOKIE);
      if (sid) { const id = sha256(sid); cache.delete(id); await db.run('DELETE FROM anbi_session WHERE id = ?', [id]); }
      return setCookie(SESSION_COOKIE, '', 0, o.cookie);
    },
    close: stop
  };
}
type LoginSessions = ReturnType<typeof createLoginSessions>;

// ———————————————— OIDC ————————————————

interface OidcOptions {
  db: SqlDb;
  sessions: LoginSessions;
  cookie: CookieOptions;
  /** IAM 地址，和它登记信息里的 issuer 完全一致 */
  issuer: string;
  clientId: string;
  /** 没有密钥的应用（只用 PKCE）不填 */
  clientSecret?: string;
  /** 页面地址，如 https://bi.example.com/anbi/。登录后只会回到这个地址下面 */
  pageUrl: string;
  /** 接口地址，如 https://bi.example.com/anbi/api。回调地址是它加 /auth/callback，要在 IAM 登记 */
  apiUrl: string;
  /** 默认 openid profile */
  scope?: string;
  /** 用户名怎么拼，默认 {preferred_username}{work_no} */
  username?: string;
  nameFields?: string[];
  /** 会话里留哪个令牌，供数据网关以登录人的身份查元数据，默认 id_token */
  keep?: 'id_token' | 'access_token' | 'none';
  /** 退出地址，IAM 的登记信息里没有时填 */
  logoutUrl?: string;
  fetch?: typeof fetch;
  onLogin?(user: User, kind: 'login' | 'logout', error?: string): void;
  onError?(e: unknown): void;
}
interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; end_session_endpoint?: string; token_endpoint_auth_methods_supported?: string[] }

/** 登录要在十分钟内完成 */
const PENDING = 600_000, PRE_COOKIE = 'anbi_pre';
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

export function createOidc(o: OidcOptions) {
  const get = o.fetch ?? fetch, page = new URL(o.pageUrl), callback = `${o.apiUrl.replace(/\/+$/, '')}/auth/callback`, issuer = o.issuer.replace(/\/+$/, '');
  if (!page.pathname.endsWith('/')) page.pathname += '/';
  let found: { at: number; v: Promise<Discovery> } | null = null;
  function discover(): Promise<Discovery> {
    if (found && Date.now() - found.at < 3_600_000) return found.v;
    const old = found, v = (async () => {
      const res = await get(`${issuer}/.well-known/openid-configuration`, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`IAM 登记信息返回 ${res.status}`);
      const d = (await res.json()) as Discovery;
      if (d.issuer?.replace(/\/+$/, '') !== issuer) throw new Error('IAM 登记信息里的 issuer 和配置的不一致');
      for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) if (!/^https?:\/\//.test(d[k] ?? '') || (issuer.startsWith('https:') && !d[k].startsWith('https:'))) throw new Error(`IAM 登记信息里的 ${k} 不正确`);
      return d;
    })();
    const mine = found = { at: Date.now(), v };
    // 取不到时沿用上一次的
    v.catch(e => { o.onError?.(e); if (found === mine) found = old && { ...old, at: Date.now() - 3_540_000 }; });
    return old ? v.catch(() => old.v) : v;
  }
  const keys = jwksKeys({ url: async () => (await discover()).jwks_uri, fetch: o.fetch, onError: o.onError });

  /** 登录后去哪：只能是本系统的页面，别的一律回首页 */
  function safeTo(to: string | null): string {
    try { const u = new URL(to ?? '', page); if (to && to.length < 2000 && u.origin === page.origin && u.pathname.startsWith(page.pathname) && !u.username) return u.href; } catch { /* 不是合法的地址 */ }
    return page.href;
  }
  const go = (res: ServerResponse, url: string, cookies: string[] = []) => { res.writeHead(302, { location: url, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...(cookies.length && { 'set-cookie': cookies }) }); res.end(); };
  function problem(res: ServerResponse, status: number, message: string) {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" });
    res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>没有登录成功</title><style>:root{color-scheme:light dark}body{font:15px/1.7 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;margin:0;padding:24px;text-align:center}h1{font-size:20px;margin:0 0 8px}a{color:#2f6bff}</style><h1>没有登录成功</h1><p>${esc(message)}</p><p><a href="${esc(o.apiUrl.replace(/\/+$/, ''))}/auth/login">重新登录</a></p></html>`);
  }

  async function login(req: IncomingMessage, res: ServerResponse, q: URLSearchParams) {
    const d = await discover(), state = randomBytes(32).toString('base64url'), nonce = randomBytes(24).toString('base64url'), verifier = randomBytes(48).toString('base64url');
    const given = cookieOf(req, PRE_COOKIE), pre = given && /^[\w-]{43}$/.test(given) ? given : randomBytes(32).toString('base64url');
    await o.db.run('INSERT INTO anbi_login (id, browser, body, expires_at) VALUES (?, ?, ?, ?)', [sha256(state), sha256(pre), JSON.stringify({ nonce, verifier, to: safeTo(q.get('to')) }), new Date(Date.now() + PENDING).toISOString()]);
    const u = new URL(d.authorization_endpoint);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: o.clientId, redirect_uri: callback, scope: o.scope ?? 'openid profile', state, nonce, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) u.searchParams.set(k, v);
    go(res, u.href, [setCookie(PRE_COOKIE, pre, PENDING / 1000, o.cookie)]);
  }
  /** 用授权码换令牌 */
  async function exchange(d: Discovery, code: string, verifier: string): Promise<{ id_token?: string; access_token?: string }> {
    const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: callback, client_id: o.clientId, code_verifier: verifier }), headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    // 规范里默认用 Basic；IAM 只登记了 post 时放在表单里
    const methods = d.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
    if (o.clientSecret && methods.includes('client_secret_basic')) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`).toString('base64')}`;
    else if (o.clientSecret) form.set('client_secret', o.clientSecret);
    const res = await get(d.token_endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), headers, body: form });
    const body = (await res.json().catch(() => ({}))) as { id_token?: string; access_token?: string; error?: string };
    if (!res.ok) throw new AuthError('登录没有完成，请重新登录', `换令牌返回 ${res.status} ${String(body.error ?? '').slice(0, 60)}`);
    return body;
  }
  async function finish(req: IncomingMessage, res: ServerResponse, q: URLSearchParams) {
    const state = q.get('state') ?? '', pre = cookieOf(req, PRE_COOKIE) ?? '', id = sha256(state);
    const [row] = await o.db.all<{ browser: string; body: string; expires_at: string }>('SELECT browser, body, expires_at FROM anbi_login WHERE id = ?', [id]);
    // 先删再用：同一个 state 只能用一次，两个请求同时来也只有一个删得到
    const first = row && (await o.db.run('DELETE FROM anbi_login WHERE id = ?', [id])).changes === 1;
    if (!first || row.expires_at < new Date().toISOString()) throw new AuthError('这次登录已经过期或用过了，请重新登录', 'state 不存在、用过或过期');
    if (row.browser !== sha256(pre)) throw new AuthError('这次登录不是在这个浏览器里发起的，请重新登录', 'state 和浏览器对不上');
    if (q.get('error')) throw new AuthError(q.get('error') === 'access_denied' ? '你没有这个系统的登录权限，请联系管理员' : '登录没有完成，请重新登录', `IAM 返回 ${q.get('error')!.slice(0, 60)}`);
    if (q.get('iss') && q.get('iss')!.replace(/\/+$/, '') !== issuer) throw new AuthError('登录没有完成，请重新登录', '回调的 iss 不对');
    const code = q.get('code');
    if (!code) throw new AuthError('登录没有完成，请重新登录', '回调里没有 code');
    const d = await discover(), { nonce, verifier, to } = JSON.parse(row.body) as { nonce: string; verifier: string; to: string }, t = await exchange(d, code, verifier);
    if (!t.id_token) throw new AuthError('登录没有完成，请重新登录', '没有返回 id_token');
    const c = await verifyJwt(t.id_token, keys, { issuer: d.issuer, audience: o.clientId, nonce });
    let name: string;
    try { name = usernameOf(c, o.username ?? '{preferred_username}{work_no}'); } catch (e) { throw new AuthError('登录信息里缺少用户名需要的字段，请联系管理员', (e as Error).message); }
    const user: User = withToken({ id: name, name: displayNameOf(c, o.nameFields ?? ['user_name', 'name'], name) }, o.keep === 'none' ? undefined : t[o.keep ?? 'id_token']);
    const cookie = await o.sessions.create(user);
    o.onLogin?.(user, 'login');
    go(res, safeTo(to), [cookie, setCookie(PRE_COOKIE, '', 0, o.cookie)]);
  }
  async function logout(req: IncomingMessage, res: ServerResponse) {
    // 别的网站放一个链接或图片就能让人退出登录，挡掉
    if (req.headers['sec-fetch-site'] === 'cross-site') return problem(res, 403, '请回到系统页面里退出登录。');
    const user = await o.sessions.user(req).catch(() => null), cookie = await o.sessions.end(req);
    if (user) o.onLogin?.(user, 'logout');
    const end = o.logoutUrl ?? (await discover().catch(() => null))?.end_session_endpoint;
    if (!end) return go(res, page.href, [cookie]);
    const u = new URL(end);
    u.searchParams.set('client_id', o.clientId);
    u.searchParams.set('post_logout_redirect_uri', page.href);
    go(res, u.href, [cookie]);
  }

  return {
    safeTo,
    /** 处理 /auth/ 下的地址；不是这里的返回 false */
    async handle(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams): Promise<boolean> {
      const m = req.method ?? 'GET', run = path === '/auth/login' && m === 'GET' ? login : path === '/auth/callback' && m === 'GET' ? finish : path === '/auth/logout' && (m === 'GET' || m === 'POST') ? logout : null;
      if (!run) return false;
      try { await run(req, res, q); } catch (e) {
        const known = e instanceof AuthError;
        o.onError?.(known ? new Error(`登录没有成功：${e.reason}`) : e);
        problem(res, known ? 400 : 502, known ? e.message : '登录服务暂时连不上，请稍后再试。');
      }
      return true;
    }
  };
}
