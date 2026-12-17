// 数据可视化服务端 HTTP 接口（Node 内置 http，不依赖框架；Express / Koa / Vite 中间件都能挂）。
// 挂在 /api 下时的路由：
//   GET  /health                               免登录健康检查     GET  /me                 当前用户、能否编辑、全局设置
//   GET  /config                               配置快照           POST /config/commit      提交改动（乐观锁，冲突 409）
//   GET  /config/history?key=                  文档历史           GET  /config/version?key=&v=  某个版本
//   GET  /config/deleted?kind=                 回收站             GET|POST /config/releases   发布标签
//   GET  /config/audit?limit=&before=          操作审计           GET  /config/events      变更推送（SSE）
//   GET|PUT /prefs                             个人偏好
//   POST /data/date-range|values|query|detail|columns              查询服务
//   GET  /tools、POST /tools/<命令>             给脚本 / 智能体用的命令接口（会话头 x-litebi-session）
//   POST /mcp                                  MCP（Streamable HTTP），给 Claude Code 等客户端用
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { BIError, builtinCommands, ConflictError, DOC_KINDS, type CommandDef, type ConfigEvent, type DocKind, type Settings, type User, type WidgetType } from '@litebi/core';
import type { DataService } from './data';
import { handleMcp } from './mcp';
import type { Repo } from './repo';
import { createSessions, type Sessions } from './sessions';

export type Action = 'edit' | 'ai';
export interface ApiOptions {
  repo: Repo;
  data: DataService;
  /** 认证：从请求里拿当前用户（会话 Cookie、网关注入的头、Bearer 令牌……）。返回 null 时回复 401 */
  auth(req: IncomingMessage): User | null | Promise<User | null>;
  /** 授权：谁能改配置（edit）、谁能用 AI 接口（ai）。默认都可以；数据权限不在这里，由 StarRocks 控制 */
  authorize?(user: User, action: Action, req?: IncomingMessage): boolean | Promise<boolean>;
  widgetTypes?: Record<string, WidgetType>;
  commands?: Record<string, CommandDef>;
  settings?: Partial<Settings>;
  sessions?: Sessions;
  /** 允许跨域调用 MCP 的来源（浏览器发起时校验 Origin，防 DNS 重绑定）。默认只允许同源 */
  allowedOrigins?: string[];
  /** 请求体上限，默认 2 MB */
  maxBody?: number;
  version?: string;
  onError?(err: unknown, req: IncomingMessage): void;
}

class HttpError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

function readJson(req: IncomingMessage, limit: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const tooBig = () => { discard(req, limit); reject(new HttpError(413, `请求体超过 ${Math.round(limit / 1024)} KB`)); };
    if (Number(req.headers['content-length'] ?? 0) > limit) return tooBig();
    const chunks: Buffer[] = [];
    let size = 0, over = false;
    req.on('data', (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > limit) { over = true; chunks.length = 0; tooBig(); } else chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      if (!size) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, '请求体不是合法的 JSON')); }
    });
    req.on('error', reject);
  });
}
/** 读掉超限请求体的剩余部分再回复，客户端才收得到 413；实在太大就断开连接 */
function discard(req: IncomingMessage, limit: number) {
  let n = 0;
  req.on('data', (c: Buffer) => { n += c.length; if (n > limit * 8) req.destroy(); });
  req.resume();
}
const hostOf = (origin: string) => { try { return new URL(origin).host; } catch { return null; } };
function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  if (res.headersSent) return;
  const s = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(s);
}

export function createApi(o: ApiOptions) {
  const limit = o.maxBody ?? 2 * 1024 * 1024, version = o.version ?? '0.1.0';
  const commands = { ...builtinCommands, ...o.commands }, titles = Object.fromEntries(Object.entries(commands).map(([k, c]) => [k, { kind: c.kind, title: c.title }]));
  const can = async (u: User, a: Action, req: IncomingMessage) => (o.authorize ? o.authorize(u, a, req) : true);
  const sessions = o.sessions ?? createSessions({ repo: o.repo, data: o.data, widgetTypes: o.widgetTypes, commands: o.commands, settings: o.settings, canEdit: u => (o.authorize ? o.authorize(u, 'edit') : true) });
  const clients = new Set<ServerResponse>();
  o.repo.subscribe((ev: ConfigEvent) => { const line = `data: ${JSON.stringify(ev)}\n\n`; for (const c of clients) c.write(line); });
  const beat = setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25_000);
  beat.unref?.();

  async function route(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams, user: User) {
    const m = req.method ?? 'GET', body = () => readJson(req, limit), need = async (a: Action) => { if (!(await can(user, a, req))) throw new HttpError(403, a === 'edit' ? '当前用户没有修改配置的权限' : '当前用户不能使用 AI 接口'); };
    const r = o.repo;
    switch (`${m} ${path}`) {
      case 'GET /me': return send(res, 200, { user, canEdit: await can(user, 'edit', req), canAi: await can(user, 'ai', req), settings: o.settings ?? {} });
      case 'GET /config': return send(res, 200, await r.load());
      case 'POST /config/commit': {
        await need('edit');
        const b = await body();
        return send(res, 200, await r.commit(user, b.changes, b.meta ?? {}));
      }
      case 'GET /config/history': return send(res, 200, { items: await r.history(q.get('key') ?? '', Number(q.get('limit') ?? 50)) });
      case 'GET /config/version': return send(res, 200, { body: await r.version(q.get('key') ?? '', Number(q.get('v'))) });
      case 'GET /config/deleted': {
        const kind = (q.get('kind') ?? 'dashboard') as DocKind;
        if (!DOC_KINDS.includes(kind)) throw new HttpError(400, 'kind 应为 dashboard 或 dataset');
        return send(res, 200, { items: await r.deleted(kind) });
      }
      case 'GET /config/releases': return send(res, 200, { items: await r.releases() });
      case 'POST /config/releases': { await need('edit'); const b = await body(); return send(res, 200, await r.createRelease(user, b.name, b.note ?? '')); }
      case 'GET /config/audit': return send(res, 200, { items: await r.audit(Number(q.get('limit') ?? 50), q.get('before') ? Number(q.get('before')) : undefined) });
      case 'GET /config/events': {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write(`retry: 5000\ndata: ${JSON.stringify({ revision: await r.revision(), keys: [], by: '', actor: 'system', text: 'hello' })}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      case 'GET /prefs': return send(res, 200, { prefs: await r.getPrefs(user) });
      case 'PUT /prefs': await r.setPrefs(user, await body()); return send(res, 200, { ok: true });
      case 'GET /tools': await need('ai'); return send(res, 200, { tools: await sessions.tools(user) });
      case 'POST /mcp': return mcp(req, res, user, await body());
      case 'GET /mcp': return send(res, 405, { message: '本服务只支持 POST（JSON 响应模式）' }, { allow: 'POST, DELETE' });
      case 'DELETE /mcp': { const sid = req.headers['mcp-session-id']; if (typeof sid === 'string') sessions.end(sid); return send(res, 200, { ok: true }); }
    }
    if (m === 'POST' && path.startsWith('/data/')) {
      const src = o.data.forUser(user), b = await body();
      switch (path) {
        case '/data/date-range': return send(res, 200, await src.dateRange(b.dataset));
        case '/data/values': return send(res, 200, { values: await src.values(b.dataset, b.field) });
        case '/data/query': return send(res, 200, await src.query(b));
        case '/data/detail': return send(res, 200, await src.detail(b));
        case '/data/columns': await need('edit'); return send(res, 200, { columns: await src.columns!(b.table) });
      }
    }
    if (m === 'POST' && path.startsWith('/tools/')) {
      await need('ai');
      const name = decodeURIComponent(path.slice(7)), sid = String(req.headers['x-litebi-session'] ?? `api:${user.id}`);
      if (!Object.hasOwn(titles, name)) throw new HttpError(404, `没有命令 ${name}`);
      const result = await sessions.call(sid, user, name, await body(), String(req.headers['x-litebi-actor'] ?? 'ai'));
      return send(res, 200, { result }, { 'x-litebi-session': sid });
    }
    throw new HttpError(404, `没有接口 ${m} ${path}`);
  }

  async function mcp(req: IncomingMessage, res: ServerResponse, user: User, msg: any) {
    if (!(await can(user, 'ai', req))) throw new HttpError(403, '当前用户不能使用 AI 接口');
    const origin = req.headers.origin;
    if (origin && !(o.allowedOrigins ?? []).includes(origin) && hostOf(origin) !== req.headers.host) throw new HttpError(403, `不允许来自 ${origin} 的 MCP 请求`);
    const given = req.headers['mcp-session-id'], init = !Array.isArray(msg) && msg?.method === 'initialize';
    const sid = init ? randomUUID() : typeof given === 'string' && given ? given : `mcp:${user.id}`;
    const ctx = { user, session: sid, sessions, titles, version };
    const out = Array.isArray(msg) ? (await Promise.all(msg.map(x => handleMcp(x, ctx)))).filter(Boolean) : await handleMcp(msg, ctx);
    const headers = init ? { 'mcp-session-id': sid } : ({} as Record<string, string>);
    if (out == null || (Array.isArray(out) && !out.length)) { res.writeHead(202, headers); res.end(); return; }
    send(res, 200, out, headers);
  }

  /** Node 请求处理函数。path 是去掉挂载前缀后的路径（如 /config）。返回 Promise，出错已处理 */
  async function handle(req: IncomingMessage, res: ServerResponse, path = req.url ?? '/') {
    const u = new URL(path, 'http://x');
    try {
      // 健康检查不需要登录：负载均衡、容器探针直接调
      const p = u.pathname.replace(/\/+$/, '') || '/';
      if (p === '/health' && req.method === 'GET') return send(res, 200, { ok: true, revision: await o.repo.revision(), sessions: sessions.size() });
      const user = await o.auth(req);
      if (!user) throw new HttpError(401, '请先登录');
      await route(req, res, p, u.searchParams, user);
    } catch (e) {
      const err = e as Error & { status?: number; docs?: unknown };
      const status = e instanceof ConflictError ? 409 : e instanceof HttpError ? e.status : e instanceof BIError ? err.status ?? 400 : typeof err.status === 'number' ? err.status : 500;
      if (status >= 500) o.onError?.(e, req);
      send(res, status, { message: status >= 500 && !(e instanceof BIError) ? '服务出错了，请稍后重试' : err.message, ...(e instanceof ConflictError && { docs: err.docs }) });
    }
  }
  return Object.assign(handle, { sessions, close() { clearInterval(beat); for (const c of clients) c.end(); clients.clear(); sessions.close(); } });
}
