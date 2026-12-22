// 认人：校验 JWT（页面登录拿到的 id_token、智能体平台和其他产品带来的 Bearer 令牌），从里面拼出用户名和姓名。
// 只认 RS256。算法写死，不看令牌头里写的是什么，避免用 none 或拿公钥当 HMAC 密钥的伪造方式。
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { BIError, type User } from '@anbi/core';
import { within } from './util';

export type Claims = Record<string, unknown>;
/** 登录或令牌没通过。message 给用户看，不带令牌内容；reason 只写日志 */
export class AuthError extends Error {
  readonly reason: string;
  constructor(message: string, reason = message) { super(message); this.reason = reason; }
}
export interface JwtRules {
  issuer: string;
  /** 令牌是发给谁的，满足其中一个就行 */
  audience: string | string[];
  /** 登录时生成的随机值，防止把别处拿到的 id_token 塞进来 */
  nonce?: string;
  /** 两边时钟最多差多少秒，默认 60 */
  leeway?: number;
  now?(): number;
}
/** 按 kid 给出可以用来验签的公钥 */
export type KeySource = (kid: string | undefined) => Promise<KeyObject[]>;
const BAD = '登录信息无效或已过期，请重新登录', MAX_TOKEN = 16_384;
const bad = (reason: string): never => { throw new AuthError(BAD, reason); };
const json = (part: string): Claims => { try { const v = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : bad('令牌内容不是对象'); } catch (e) { return e instanceof AuthError ? bad(e.reason) : bad('令牌内容不是合法的 JSON'); } };

export async function verifyJwt(token: string, keys: KeySource, r: JwtRules): Promise<Claims> {
  if (token.length > MAX_TOKEN) bad('令牌太长');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(p => !/^[\w-]+$/.test(p))) bad('不是 JWT');
  const head = json(parts[0]), kid = typeof head.kid === 'string' ? head.kid : undefined;
  if (head.alg !== 'RS256') bad(`签名算法是 ${String(head.alg).slice(0, 20)}，只接受 RS256`);
  // 带有必须理解的扩展头时按规范要拒绝
  if (head.crit !== undefined) bad('令牌带有不支持的 crit 头');
  const data = Buffer.from(`${parts[0]}.${parts[1]}`), sig = Buffer.from(parts[2], 'base64url');
  if (!(await keys(kid)).some(k => verify('sha256', data, k, sig))) bad(`签名不对（kid ${kid ?? '无'}）`);
  const c = json(parts[1]), now = (r.now?.() ?? Date.now()) / 1000, slack = r.leeway ?? 60, want = [r.audience].flat(), aud = [c.aud].flat();
  if (c.iss !== r.issuer) bad('签发方不对');
  if (!want.some(a => aud.includes(a))) bad('令牌不是发给本系统的');
  // 发给多方的令牌要写明是哪一方申请的
  if (r.nonce !== undefined && (aud.length > 1 || c.azp !== undefined) && !want.includes(c.azp as string)) bad('令牌的 azp 不对');
  if (typeof c.exp !== 'number' || c.exp + slack <= now) bad('令牌已过期');
  if (typeof c.nbf === 'number' && c.nbf - slack > now) bad('令牌还没生效');
  if (typeof c.iat === 'number' && c.iat - slack > now) bad('令牌的签发时间在将来');
  if (r.nonce !== undefined && c.nonce !== r.nonce) bad('nonce 不对');
  return c;
}

/** 固定公钥（PEM）。平台注入环境变量时常把换行压掉、或写成 \n 两个字符，这里重新折行 */
export function pemKey(text: string): KeySource {
  const m = /-----BEGIN PUBLIC KEY-----([\s\S]+?)-----END PUBLIC KEY-----/.exec(text);
  if (!m) throw new Error('公钥应为 PEM 格式（-----BEGIN PUBLIC KEY----- 开头）');
  const key = createPublicKey(`-----BEGIN PUBLIC KEY-----\n${m[1].replace(/\\n|\s/g, '').replace(/(.{64})/g, '$1\n').trim()}\n-----END PUBLIC KEY-----\n`);
  if (key.asymmetricKeyType !== 'rsa') throw new Error('公钥应为 RSA');
  return async () => [key];
}

export interface JwksOptions {
  /** JWKS 地址，可以是函数（地址要先从 IAM 的登记信息里读） */
  url: string | (() => Promise<string>);
  fetch?: typeof fetch;
  now?(): number;
  onError?(e: unknown): void;
}
const TTL = 3_600_000, STALE = 86_400_000, COOLDOWN = 30_000;
/**
 * 从 JWKS 取公钥，按 kid 缓存 1 小时。遇到没见过的 kid 会再取一次（IAM 换了密钥），两次之间至少隔 30 秒，免得有人拿乱写的 kid 让我们一直去取。
 * IAM 连不上时沿用已有的公钥，最多 24 小时，再久就拒绝。
 */
export function jwksKeys(o: JwksOptions): KeySource {
  const now = () => o.now?.() ?? Date.now(), get = o.fetch ?? fetch;
  let keys: { kid?: string; key: KeyObject }[] = [], at = 0, tried = 0, loading: Promise<void> | null = null;
  async function load() {
    tried = now();
    const url = typeof o.url === 'string' ? o.url : await o.url(), res = await get(url, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`取公钥返回 ${res.status}`);
    const list = ((await res.json()) as { keys?: (JsonWebKey & { kid?: string; use?: string; alg?: string })[] }).keys ?? [];
    const next = list.filter(k => k.kty === 'RSA' && (k.use ?? 'sig') === 'sig' && (k.alg ?? 'RS256') === 'RS256').flatMap(k => { try { return [{ kid: k.kid, key: createPublicKey({ key: k, format: 'jwk' }) }]; } catch { return []; } });
    if (!next.length) throw new Error('取到的公钥列表里没有能用的 RSA 签名公钥');
    keys = next; at = now();
  }
  const refresh = () => (loading ??= within(load(), 8000, '取公钥超时').finally(() => { loading = null; }));
  return async kid => {
    const known = () => keys.filter(k => kid === undefined || k.kid === undefined || k.kid === kid).map(k => k.key), age = now() - at;
    if (!at || age > TTL || (!known().length && now() - tried > COOLDOWN)) {
      // 刚失败过就先不重试
      if (at || !tried || now() - tried > 2000 || loading) await refresh().catch(e => { o.onError?.(e); if (!at || now() - at > STALE) throw new AuthError('登录服务暂时连不上，请稍后再试', `取不到公钥：${(e as Error).message}`); });
      else throw new AuthError('登录服务暂时连不上，请稍后再试', '刚才取公钥失败，稍后再试');
    }
    return known();
  };
}

// ———————————————— 用户名 ————————————————

/** 用户名会当作 StarRocks 账号、写进 SQL 注释和审计，只允许这些字符 */
const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.\-]{0,63}$/;
const pick = (c: Claims, path: string): string => {
  const v = path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Claims)[k] : undefined), c);
  return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
};

/** 按模板拼用户名，如 {preferred_username}{work_no}。缺字段时只说缺哪个字段，不带出字段的值 */
export function usernameOf(claims: Claims, template: string): string {
  const missing: string[] = [], name = template.replace(/\{([^{}]+)\}/g, (_, k: string) => pick(claims, k.trim()) || (missing.push(k.trim()), ''));
  if (missing.length) throw new Error(`登录信息里没有 ${missing.join('、')}，拼不出用户名`);
  if (!NAME_RE.test(name)) throw new Error(`按模板 ${template} 拼出的用户名格式不正确：只能有字母、数字、下划线、点和短横线，最长 64 位`);
  return name;
}
/** 姓名：依次取这些字段里第一个有值的，都没有就用用户名 */
export const displayNameOf = (claims: Claims, fields: string[], fallback: string) => (fields.map(f => pick(claims, f)).find(Boolean) ?? fallback).slice(0, 64);

// 令牌不放进 User 对象：User 会被写进日志、返回给页面
const tokens = new WeakMap<User, string>();
/** 登录人的访问令牌（IAM 或接入平台发的）；没有时返回 undefined。只在服务端内部转发给数据网关用 */
export const tokenOf = (u: User): string | undefined => tokens.get(u);
export const withToken = (u: User, token: string | undefined): User => { if (token) tokens.set(u, token); return u; };
/** 会话里的用户对象是第一次调用时建的：每次调用把最新的令牌带过去 */
export const carryToken = (from: User, to: User) => { const t = tokens.get(from); if (t) tokens.set(to, t); else tokens.delete(to); };

// ———————————————— Authorization: Bearer ————————————————

export interface BearerOptions {
  issuer: string;
  audience: string | string[];
  keys: KeySource;
  /** 用户名怎么拼，默认 {employee_id}{staffno} */
  username?: string;
  /** 姓名取哪个字段，依次找，默认 user_name、name */
  nameFields?: string[];
  onError?(e: unknown): void;
}
export const bearerOf = (req: IncomingMessage) => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];

/** 返回认证函数。没带令牌返回 null；带了但不对直接拒绝，不会退回去认 Cookie */
export function bearerAuth(o: BearerOptions) {
  return async (req: IncomingMessage): Promise<User | null> => {
    const token = bearerOf(req);
    if (!token) return null;
    try {
      const c = await verifyJwt(token, o.keys, o), id = usernameOf(c, o.username ?? '{employee_id}{staffno}');
      return withToken({ id, name: displayNameOf(c, o.nameFields ?? ['user_name', 'name'], id) }, token);
    } catch (e) {
      o.onError?.(e instanceof AuthError ? new Error(`令牌没通过：${e.reason}`) : e);
      throw new BIError(e instanceof AuthError ? e.message : '登录信息里缺少用户名需要的字段，请联系管理员', 401);
    }
  };
}
/** 依次用几种方式认人，第一个认出来的算数 */
export const combineAuth = (...fns: ((req: IncomingMessage) => User | null | Promise<User | null>)[]) => async (req: IncomingMessage): Promise<User | null> => {
  for (const f of fns) { const u = await f(req); if (u) return u; }
  return null;
};
