// 服务端各模块共用的小工具。
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac } from 'node:crypto';
import type { Decision } from './decide';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** 定时执行：上一次没跑完就跳过这一次，出错只上报，不影响下一次，也不挡住进程退出。返回停止函数 */
export function every(ms: number, fn: () => Promise<unknown>, onError?: (e: unknown) => void): () => void {
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (e) { onError?.(e); } finally { busy = false; }
  }, ms);
  t.unref?.();
  return () => clearInterval(t);
}

/** 最多等这么久，超时按出错处理（原来的操作不会被取消） */
export function within<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error(message)), ms); })]).finally(() => clearTimeout(t));
}

/** 公司内部平台的应用签名（待确认）：HMAC-SHA256(密钥, 方法 + 路径 + 毫秒时间 + 请求体)。path 带上查询参数 */
export function appHeaders(o: { appCode: string; secret: string }, method: string, path: string, body = ''): Record<string, string> {
  const time = String(Date.now());
  return { 'x-app-code': o.appCode, 'x-timestamp': time, 'x-signature': createHmac('sha256', o.secret).update(method + path + time + body).digest('hex') };
}

/** 截到最多 n 个字符，空的返回 null。库里的列有长度上限，超长会整条写不进去 */
export const clip = (v: unknown, n: number): string | null => (v == null || v === '' ? null : String(v).slice(0, n));

// ———————————————— 一次请求的上下文 ————————————————
// 审计要知道从哪里来的、有没有真的查库。跟着异步调用走，中间各层不用传参。

/** web 页面；api 命令接口；mcp 外部智能体；ask 服务端问数 */
export type Channel = 'web' | 'api' | 'mcp' | 'ask';
interface CallInfo {
  /** 请求编号：出错时给用户看，日志里能找到同一个编号 */
  id: string;
  channel: Channel;
  /** 这次取数真正执行了几条 SQL；0 表示用的缓存 */
  sqls: number;
  /** 一次取很多行明细，按导出记 */
  exporting?: boolean;
  /** 这次取数是怎么定的：用哪个账号、什么范围 */
  decided?: Decision;
}
const als = new AsyncLocalStorage<CallInfo>();
export const callInfo = (): CallInfo | undefined => als.getStore();
export const withCall = <T>(patch: Partial<CallInfo>, fn: () => T): T => als.run({ id: '', channel: 'web', exporting: false, ...als.getStore(), decided: undefined, ...patch, sqls: 0 }, fn);
