// 服务端各模块共用的小工具。
import { createHash } from 'node:crypto';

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

/** 截到最多 n 个字符，空的返回 null。库里的列有长度上限，超长会整条写不进去 */
export const clip = (v: unknown, n: number): string | null => (v == null || v === '' ? null : String(v).slice(0, n));
