// 浏览器（或任何 JS 环境）调用 ANBI 服务端的公共部分：超时、登录头、错误映射。
import { BIError, ConflictError } from './util';

export interface HttpOptions {
  /** 服务地址，如 /api */
  baseUrl: string;
  /** 每次请求附带的头，如登录令牌 */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  /** 超时毫秒，默认 30 秒 */
  timeout?: number;
  fetch?: typeof fetch;
}

export function httpClient(o: HttpOptions) {
  const f = o.fetch ?? fetch.bind(globalThis), base = o.baseUrl.replace(/\/$/, '');
  const url = (path: string) => base + path;
  async function call<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, timeout = o.timeout ?? 30_000, signal?: AbortSignal): Promise<T> {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), timeout), stop = () => ctrl.abort();
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    try {
      const res = await f(url(path), {
        method, signal: ctrl.signal, credentials: 'include',
        headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(await o.headers?.()) },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) throw new ConflictError(data.message || '配置已被别人修改', data.docs ?? []);
      if (!res.ok) throw new BIError(data.message || `服务返回 ${res.status}`, res.status);
      return data as T;
    } catch (e) {
      if (signal?.aborted) throw new BIError('查询已取消', 499);
      if ((e as Error).name === 'AbortError') throw new BIError('请求超时，请稍后重试；查数时可以缩小时间范围或减少维度', 504);
      if (e instanceof TypeError) throw new BIError(`连不上服务（${e.message}）`, 503);
      throw e;
    } finally { clearTimeout(t); signal?.removeEventListener('abort', stop); }
  }
  return { f, url, call, headers: async () => (await o.headers?.()) ?? {} };
}

/** 读 Server-Sent Events：用 fetch 而不是 EventSource，才能带登录头。断线后按 1、2、4…30 秒重连 */
export function readEvents(o: HttpOptions, path: string, on: (data: unknown) => void): () => void {
  const h = httpClient(o);
  let stop = false, ctrl: AbortController | null = null;
  (async () => {
    let delay = 1000;
    while (!stop) {
      ctrl = new AbortController();
      try {
        const res = await h.f(h.url(path), { headers: { accept: 'text/event-stream', ...(await h.headers()) }, signal: ctrl.signal, credentials: 'include' });
        if (!res.ok || !res.body) throw new Error(`事件流返回 ${res.status}`);
        delay = 1000;
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
            const data = buf.slice(0, i).split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
            buf = buf.slice(i + 2);
            if (data) try { on(JSON.parse(data)); } catch { /* 忽略坏数据 */ }
          }
        }
      } catch { /* 断线，稍后重连 */ }
      if (stop) return;
      await new Promise(r => setTimeout(r, delay));
      delay = Math.min(delay * 2, 30_000);
    }
  })();
  return () => { stop = true; ctrl?.abort(); };
}
