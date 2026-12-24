// 在线预览的“服务端”：和 pnpm dev 用的是同一个 createDemoApp，只是跑在浏览器的 SharedWorker 里。
// 同一个浏览器打开的几个窗口连着同一个，所以一边改、另一边马上看到。
import { Buffer } from './node/buffer';
import { clearFiles } from './node/files';
import { ready, stopSaving } from './node/sqlite';

/** 页面发来的请求 */
export interface Ask { id: number; method: string; path: string; base: string; headers: Record<string, string>; body?: string }
/** 发回页面的。stop 是页面不等了 */
/** reload 是内容已经重置，页面要重新打开 */
export type Reply = { reload: true } | { id: number; status: number; headers: Record<string, string> } | { id: number; chunk: string } | { id: number; end: true };
export type ToWorker = Ask | { id: number; stop: true } | { reset: true };
type Port = Pick<MessagePort, 'postMessage'>;

Object.assign(globalThis, { Buffer, process: { env: {}, memoryUsage: () => ({ rss: 0 }) } });
const DB = 'anbi.db';
const app = ready(DB).then(() => import('../server/app')).then(m => m.createDemoApp({ db: DB, llm: null }));

const lower = (h: Record<string, string>) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
/** 照 Node 的样子做一对请求和响应，接口层不知道自己不在 Node 里 */
function exchange(q: Ask, port: Port) {
  const closers: (() => void)[] = [], url = new URL(q.base);
  const req = {
    method: q.method, url: q.path, originalUrl: url.pathname.replace(/\/$/, '') + q.path, headers: { ...lower(q.headers), host: url.host, 'x-forwarded-proto': url.protocol.slice(0, -1) }, socket: { remoteAddress: '127.0.0.1' },
    on(ev: string, f: (x?: unknown) => void) { if (ev === 'data' && q.body) queueMicrotask(() => f(Buffer.from(q.body))); if (ev === 'end') setTimeout(f, 0); return req; }, resume() {}, destroy() {}
  };
  let headers: Record<string, string> = {}, done = false;
  const close = () => { if (!done) { done = true; closers.forEach(f => f()); } };
  const res = {
    statusCode: 200, headersSent: false, writableEnded: false,
    setHeader(k: string, v: string) { headers[k.toLowerCase()] = String(v); },
    writeHead(status: number, h: Record<string, string> = {}) { res.statusCode = status; headers = { ...headers, ...lower(h) }; res.headersSent = true; port.postMessage({ id: q.id, status, headers } satisfies Reply); return res; },
    write(chunk: string) { if (!res.headersSent) res.writeHead(res.statusCode); if (!done) port.postMessage({ id: q.id, chunk } satisfies Reply); return true; },
    end(chunk?: string) { if (chunk != null) res.write(chunk); else if (!res.headersSent) res.writeHead(res.statusCode); res.writableEnded = true; port.postMessage({ id: q.id, end: true } satisfies Reply); close(); },
    on(ev: string, f: () => void) { if (ev === 'close') closers.push(f); return res; }
  };
  return { req, res, close };
}

let queue: Promise<unknown> = Promise.resolve();
const ports = new Set<Port>();
/** 清掉存着的修改，让每个窗口重新打开，自己退出；下一个打开的窗口会启动新的一份 */
async function reset() {
  stopSaving(); await clearFiles();
  for (const p of ports) p.postMessage({ reload: true } satisfies Reply);
  close();
}
function serve(port: MessagePort | typeof globalThis) {
  const going = new Map<number, () => void>();
  ports.add(port as Port);
  port.onmessage = async (e: MessageEvent<ToWorker>) => {
    const q = e.data;
    if ('reset' in q) return void reset();
    if ('stop' in q) { going.get(q.id)?.(); going.delete(q.id); return; }
    const x = exchange(q, port as Port);
    going.set(q.id, () => x.close());
    // 事件流一直开着，不排队；其余的一个一个来，原因见 node/other.ts
    const run = async () => { try { await (await app).api(x.req as never, x.res as never, q.path); } catch (err) { if (!x.res.headersSent) x.res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' }); x.res.end(JSON.stringify({ message: `演示服务出错：${(err as Error).message}` })); } };
    if (q.path.startsWith('/config/events')) void run(); else queue = queue.then(run);
  };
}
if ('onconnect' in globalThis) (globalThis as unknown as { onconnect: (e: MessageEvent) => void }).onconnect = e => serve(e.ports[0]);
else serve(globalThis);
