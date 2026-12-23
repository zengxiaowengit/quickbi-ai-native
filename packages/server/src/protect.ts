// 接口防护：每人每分钟的请求数上限、浏览器请求的来源检查、系统之间用的服务令牌。
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { sha256 } from './util';

/**
 * 每人（没登录的按来源地址）每分钟的请求数上限。令牌桶：平时攒着，突然打开一个组件很多的看板不会被挡。
 * 只在本机计数：有几个副本，总上限就是几倍，用来挡失控的脚本足够了。
 */
export function createLimiter(limit: () => number) {
  const m = new Map<string, { left: number; at: number }>();
  return {
    /** 放行返回 0；超过上限返回要等多少秒 */
    take(key: string, now = Date.now()): number {
      const perMinute = limit(), rate = perMinute / 60_000;
      if (!perMinute) return 0;
      // 攒满了的不用再记
      if (m.size > 20_000) for (const [k, b] of m) if (b.left + (now - b.at) * rate >= perMinute) m.delete(k);
      const b = m.get(key) ?? { left: perMinute, at: now };
      b.left = Math.min(perMinute, b.left + (now - b.at) * rate); b.at = now;
      m.set(key, b);
      if (b.left < 1) return Math.ceil((1 - b.left) / rate / 1000);
      b.left--;
      return 0;
    }
  };
}

/** 请求来自哪个地址。代理会把真实来源加在 X-Forwarded-For 的最后，前面的可以随便伪造 */
export const clientIp = (req: IncomingMessage, trustProxy = false) => (trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim()) || req.socket.remoteAddress || '';

/** 会改东西的请求能不能接受：浏览器带的 Origin 是本站或允许的站点；没有 Origin 的，带着 Cookie 时要能看出不是别的网站发起的 */
export function trustedOrigin(req: IncomingMessage, allowed: (string | undefined)[]): boolean {
  const { origin, host, cookie, authorization } = req.headers, parse = (x?: string) => { try { return x ? new URL(x) : null; } catch { return null; } };
  if (!origin) return !cookie || !!authorization || ['same-origin', 'none'].includes(String(req.headers['sec-fetch-site'])) || !!req.headers['x-anbi-session'];
  const from = parse(origin);
  return !!from && (from.host === host || allowed.some(a => parse(a)?.origin === from.origin));
}

// ———————————————— 服务令牌 ————————————————
// 公司其他系统（中台拉血缘、推表，采集访问记录和指标）用的固定令牌，只能调指定的几个接口，不代表任何人。

/** 能开放给系统的接口。别的接口都要登录人的身份。/spaces 只用来推表：POST /spaces/<空间>/tables */
const SERVICE_PATHS = ['/lineage', '/access-log', '/metrics', '/spaces'];
/** 这个令牌能不能调这个接口 */
export const serviceCan = (t: ServiceToken, method: string, path: string) => (PUSH.test(path) ? method === 'POST' && t.paths.includes('/spaces') : method === 'GET' && path !== '/spaces' && t.paths.includes(path));
export const PUSH = /^\/spaces\/([^/]+)\/tables$/;
export interface ServiceToken { name: string; /** 令牌的 SHA-256，不留明文 */ hash: string; paths: string[] }

/**
 * 解析 ANBI_SERVICE_TOKENS。每行（或用分号隔开）一个：名称=令牌@路径,路径。
 * 例：lineage=<至少 32 位的随机串>@/lineage
 */
export function parseServiceTokens(text: string | undefined): ServiceToken[] {
  return (text ?? '').split(/[;\n]/).map(x => x.trim()).filter(Boolean).map((x, i) => {
    const m = /^([\w-]{1,32})=([^@\s]+)@(\/\S*)$/.exec(x), at = `ANBI_SERVICE_TOKENS 第 ${i + 1} 个`;
    // 报错里不带原文，免得令牌进日志
    if (!m) throw new Error(`${at}写法不对，应为 名称=令牌@路径,路径`);
    if (m[2].length < 32) throw new Error(`${at}（${m[1]}）令牌太短，至少 32 位随机字符`);
    const paths = m[3].split(',').map(p => p.trim()).filter(Boolean), bad = paths.find(p => !SERVICE_PATHS.includes(p));
    if (bad) throw new Error(`${at}（${m[1]}）不能开放 ${bad}，只能是 ${SERVICE_PATHS.join('、')}`);
    return { name: m[1], hash: sha256(m[2]), paths };
  });
}
/** 请求带的是哪个服务令牌；不是服务令牌返回 null */
export function serviceOf(req: IncomingMessage, tokens: ServiceToken[]): ServiceToken | null {
  const given = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
  if (!given || !tokens.length) return null;
  const h = Buffer.from(sha256(given));
  return tokens.find(t => timingSafeEqual(h, Buffer.from(t.hash))) ?? null;
}
