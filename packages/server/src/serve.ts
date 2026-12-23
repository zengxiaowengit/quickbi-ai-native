// 正式运行：一个 Node 进程同时提供页面和接口。静态文件、页面的安全头、优雅退出。
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { Settings } from '@anbi/core';
import type { Api } from './api';
import { sleep } from './util';

interface ServeOptions {
  api: Api;
  /** 页面文件所在的目录（打包结果，运行期间不变） */
  root: string;
  port: number;
  /** 挂在哪个路径下，如 /anbi。默认根路径 */
  base?: string;
  /** 现在生效的系统设置（repo.settings）：哪些网站能显示在页面里（embedHosts）、能把页面放进 iframe（frameHosts）。默认都只允许同源 */
  settings?(): Settings;
  /** 收到退出信号后，等多久再停收新请求（毫秒），默认 5000：负载均衡要先发现这个副本不接请求了 */
  drain?: number;
  /** 停收以后，最多等在途请求多久，默认 30000 */
  grace?: number;
  log?(message: string): void;
}
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json'
};
const zip = promisify(gzip);
/** 图片、网页组件只能来自系统设置里允许的网站，能把页面放进 iframe 的也是 */
function policy(s?: Settings) {
  const from = (hosts: string[] = []) => hosts.flatMap(h => [`https://${h}`, `http://${h}`]).join(' '), sites = from(s?.embedHosts);
  return `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${sites}; font-src 'self' data:; connect-src 'self' data: blob:; frame-src 'self' blob: ${sites}; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self' ${from(s?.frameHosts)}`.replace(/ +(;|$)/g, '$1');
}

export async function serve(o: ServeOptions) {
  const base = (o.base ?? '').replace(/\/+$/, ''), log = o.log ?? console.log;
  const safe = (): Record<string, string> => ({
    'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin',
    // 图表和组件会写行内样式，所以样式放开行内；脚本只认自己的文件
    'content-security-policy': policy(o.settings?.())
  });
  const files = new Map<string, Promise<{ body: Buffer; packed?: Buffer } | null>>();
  /** 读一次就留在内存里，文字类的顺便压缩好 */
  const load = (path: string) => {
    let f = files.get(path);
    if (!f) files.set(path, f = readFile(path).then(async body => ({ body, ...(/\.(html|js|css|json|svg)$/.test(path) && body.length > 1024 && { packed: await zip(body) }) }), () => { files.delete(path); return null; }));
    return f;
  };
  async function page(req: IncomingMessage, res: ServerResponse, path: string) {
    const plain = (status: number) => { res.writeHead(status, safe()); res.end(); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(405);
    let p: string;
    try { p = normalize(decodeURIComponent(path)); } catch { return plain(400); }
    const target = join(o.root, p);
    if (target !== o.root && !target.startsWith(o.root.replace(/[\\/]+$/, '') + sep)) return plain(403);
    // 没有这个文件时给首页；带扩展名的是要文件，明确说没有
    const file = p === '/' || p === sep ? null : await load(target), html = file ? null : extname(p) ? null : await load(join(o.root, 'index.html')), hit = file ?? html;
    if (!hit) return plain(404);
    const packed = hit.packed && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')) ? hit.packed : null, body = packed ?? hit.body;
    res.writeHead(200, { ...safe(), 'content-type': html ? TYPES['.html'] : TYPES[extname(target)] ?? 'application/octet-stream', 'cache-control': file && p.startsWith(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache', 'content-length': body.length, ...(hit.packed && { vary: 'accept-encoding' }), ...(packed && { 'content-encoding': 'gzip' }) });
    res.end(req.method === 'HEAD' ? undefined : body);
  }
  const server = createServer((req, res) => {
    const url = req.url ?? '/', i = url.search(/[?#]/), path = i < 0 ? url : url.slice(0, i);
    // 停收以后，还连着的客户端发来新请求时让它换一个连接
    if (closing) res.setHeader('connection', 'close');
    // 探针直接连到副本上，不用知道挂在哪个路径下
    if (path === '/health' || path === '/ready' || path === '/metrics') return void o.api(req, res, path);
    if (base && path === base) { res.writeHead(301, { ...safe(), location: `${base}/` }); return void res.end(); }
    if (base && !path.startsWith(`${base}/`)) { res.writeHead(404, safe()); return void res.end(); }
    const rest = path.slice(base.length);
    if (rest === '/api' || rest.startsWith('/api/')) return void o.api(req, res, url.slice(base.length + 4) || '/');
    page(req, res, rest).catch(e => { log(`页面文件出错：${(e as Error).message}`); if (!res.headersSent) res.writeHead(500, safe()); res.end(); });
  });
  // 比常见代理的空闲时间（60 秒）长：代理刚好用上一个正在关的连接时会报 502
  server.keepAliveTimeout = 65_000;
  let closing = false, stopping: Promise<void> | null = null;
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(o.port, ok); });
  /** 退出：先让 /ready 不可用，等负载均衡不再分请求过来；再停收、断开推送、等在途的做完 */
  const stop = () => (stopping ??= (async () => {
    log('准备退出，不再接新请求');
    o.api.health.stopping();
    await sleep(o.drain ?? 5000);
    closing = true;
    const done = new Promise<void>(r => server.close(() => r()));
    o.api.disconnect();
    // 在途请求做完后，它的连接还会空着等下一个请求：不断清掉，不然要等到空闲超时才退得出去
    const sweep = setInterval(() => server.closeIdleConnections(), 100), late = setTimeout(() => { log('还有请求没做完，不等了'); server.closeAllConnections(); }, o.grace ?? 30_000);
    await done;
    clearTimeout(late); clearInterval(sweep);
  })());
  return { port: (server.address() as AddressInfo).port, stop };
}
