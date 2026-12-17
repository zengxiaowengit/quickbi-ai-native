// 生产启动：一个 Node 进程同时提供页面（dist/）和接口（/api）。
//   pnpm build && PORT=8080 LITEBI_DB=/data/litebi.db pnpm start
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDemoApp } from './app';

// 当前目录有 .env.local 时读进来（已经设置的环境变量优先）
if (existsSync('.env.local')) process.loadEnvFile('.env.local');

const port = Number(process.env.PORT ?? 8080);
// 页面默认取 dist-server 旁边的 dist，从哪个目录启动都一样
const root = resolve(process.env.LITEBI_STATIC ?? fileURLToPath(new URL('../dist', import.meta.url)));
const app = await createDemoApp({ db: process.env.LITEBI_DB ?? '.data/litebi.db' });
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json'
};
// 默认只允许同源页面用 iframe 嵌入；LITEBI_FRAME 填允许嵌入的站点（空格分隔）后改用 frame-ancestors
const FRAME: Record<string, string> = process.env.LITEBI_FRAME ? { 'content-security-policy': `frame-ancestors 'self' ${process.env.LITEBI_FRAME}` } : { 'x-frame-options': 'SAMEORIGIN' };
const SECURITY = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', ...FRAME };

function file(res: ServerResponse, path: string, cache: string) {
  res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': cache, ...SECURITY });
  createReadStream(path).pipe(res);
}

const server = createServer((req, res) => {
  const url = req.url ?? '/';
  if (url === '/api' || url.startsWith('/api/')) return void app.api(req, res, url.slice(4) || '/');
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, SECURITY); return void res.end(); }
  let p: string;
  try { p = normalize(decodeURIComponent(new URL(url, 'http://x').pathname)); } catch { res.writeHead(400, SECURITY); return void res.end(); }
  const target = join(root, p);
  if (!target.startsWith(root)) { res.writeHead(403, SECURITY); return void res.end(); }
  if (p !== '/' && existsSync(target) && statSync(target).isFile()) return file(res, target, p.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  file(res, join(root, 'index.html'), 'no-cache');
});
server.listen(port, () => console.log(`数据可视化已启动：http://localhost:${port}/  （MCP：http://localhost:${port}/api/mcp）`));
const stop = () => server.close(async () => { await app.close(); process.exit(0); });
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
