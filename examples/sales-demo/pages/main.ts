// 在线预览的入口：先把发往 ./api 的请求转给 SharedWorker 里的服务端，再打开和 pnpm dev 一样的页面。
import type { Ask, Reply, ToWorker } from './worker';

const NAME = `anbi-${__BUILD__}`, port = connect(), waiting = new Map<number, (r: Reply) => void>();
/** 安卓的 Chrome 没有 SharedWorker，退回到每个页面一个，窗口之间不同步，别的一样 */
function connect(): MessagePort | Worker {
  if (typeof SharedWorker === 'undefined') return new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: NAME });
  return new SharedWorker(new URL('./worker.ts', import.meta.url), { type: 'module', name: NAME }).port;
}
const resetting = new URLSearchParams(location.search).has('reset');
port.onmessage = (e: MessageEvent<Reply>) => {
  if (!('reload' in e.data)) waiting.get(e.data.id)?.(e.data);
  else if (resetting) location.replace(location.pathname);
  else location.reload();
};
const post = (m: ToWorker) => port.postMessage(m);

const API = new URL('./api', location.href).href, native = globalThis.fetch.bind(globalThis);
let n = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href), signal = init?.signal;
  if (!url.href.startsWith(API)) return native(input, init);
  const id = ++n, gone = () => new DOMException('aborted', 'AbortError');
  return new Promise<Response>((ok, no) => {
    if (signal?.aborted) return no(gone());
    let out: ReadableStreamDefaultController<Uint8Array>;
    const text = new TextEncoder(), finish = () => { waiting.delete(id); signal?.removeEventListener('abort', stop); };
    const stop = () => { finish(); post({ id, stop: true }); no(gone()); try { out.error(gone()); } catch { /* 已经读完 */ } };
    const body = new ReadableStream<Uint8Array>({ start: c => { out = c; }, cancel: stop });
    waiting.set(id, r => {
      if ('status' in r) ok(new Response([204, 304].includes(r.status) ? null : body, { status: r.status, headers: r.headers }));
      else if ('chunk' in r) out.enqueue(text.encode(r.chunk));
      else { finish(); out.close(); }
    });
    signal?.addEventListener('abort', stop, { once: true });
    post({ id, method: init?.method ?? 'GET', path: url.href.slice(API.length) || '/', base: API, headers: Object.fromEntries(new Headers(init?.headers)), ...(typeof init?.body === 'string' && { body: init.body }) } satisfies Ask);
  });
};

// 地址带 ?reset：清掉修改，回到初始内容；开着的其他窗口一起重新打开
if (resetting) post({ reset: true });
else await import('../src/main');
