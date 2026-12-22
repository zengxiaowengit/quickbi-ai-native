// ANBI 服务端 HTTP 接口（Node 内置 http，不依赖框架；Express / Koa / Vite 中间件都能挂）。
// 挂在 /api 下时的路由：
//   GET  /health                               免登录健康检查     GET  /me                 当前用户、能否编辑、全局设置
//   GET  /config                               配置快照           POST /config/commit      提交改动（乐观锁，冲突 409）
//   GET  /config/history?key=                  文档历史           GET  /config/version?key=&v=  某个版本
//   GET  /config/deleted?kind=                 回收站             GET|POST /config/releases   发布标签
//   GET  /config/audit?limit=&before=          操作审计           GET  /config/events      变更推送（SSE）
//   GET  /lineage?table=&column=&dataset=      血缘：库表字段 → 数据集 → 看板 → 图，给中台拉取
//   GET|PUT /prefs                             个人偏好           POST /track              记下打开看板、导出
//   POST /shares、GET /shares/<id>             分享链接：保存；打开（过期 410），返回要显示的看板和数据集
//   POST /data/date-range|values|tree|query|detail|scope           查询服务
//   POST /data/tables|table|preview                                建数据集：找表、表详情、预览（要编辑权限）
//   POST /data/access                          申请数据权限
//   GET  /tools?format=、POST /tools/<命令>     给脚本 / 智能体用的命令接口（会话头 x-anbi-session）；format=anthropic|openai 直接给出函数调用格式
//   GET  /openapi.json                         同一批命令的 OpenAPI 文档，Agent 平台一键导入
//   POST /mcp                                  MCP（Streamable HTTP），给支持 MCP 的客户端用
//   ask（MCP 工具，也是 POST /tools/ask）        服务端问数：配置了 llm 时提供，回答 + 结果页链接
//   POST /llm/chat/completions | /llm/v1/messages  页面助手的模型转发（配置了 llm 时，按上游格式二选一），Key 只在服务端
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AI_GUIDE, BIError, builtinCommands, ConflictError, DOC_KINDS, lineage, resolveShare, type CommandDef, type ConfigEvent, type DocKind, type Settings, type TrackEvent, type User, type WidgetType } from '@anbi/core';
import type { DataService } from './data';
import { ASK_TOOL, createAsk } from './ask';
import { createMcpStreams, handleMcp, MCP_VERSIONS } from './mcp';
import type { Repo } from './repo';
import { createSessions, shareUrl, type Sessions } from './sessions';
import { eventFor, viewOf } from './view';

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
  /** 页面助手的模型转发：浏览器请求 /llm/...，服务端转发给公司模型网关或模型厂商。配置后页面自动启用模型助手 */
  llm?: LlmProxy;
  /** 对外地址（如 https://bi.example.com/api），生成 OpenAPI 文档时用；不填按请求的 Host 推算 */
  publicUrl?: string;
  /** 页面地址（如 https://bi.example.com/），分享链接是 <页面地址>?s=<id>。不填时取接口地址的上一级（/api 所在的目录） */
  pageUrl?: string;
  /** 请求体上限，默认 2 MB（模型转发至少 16 MB） */
  maxBody?: number;
  version?: string;
  /** 页面上打开看板、导出数据时调用，用来记访问和导出 */
  onTrack?(user: User, ev: TrackEvent, req: IncomingMessage): void | Promise<void>;
  onError?(err: unknown, req: IncomingMessage): void;
}

export interface LlmProxy {
  /**
   * 上游接口格式。
   * openai：Chat Completions，通义千问、DeepSeek、智谱 GLM、Kimi、豆包、vLLM、Ollama 和大多数模型网关都支持；浏览器请求 /llm/chat/completions，转发到 <upstream>/chat/completions。
   * anthropic：Messages API（Claude）；浏览器请求 /llm/v1/messages，转发到 <upstream>/v1/messages。
   */
  protocol: 'openai' | 'anthropic';
  /** 上游地址。openai 写到版本号为止，如 https://dashscope.aliyuncs.com/compatible-mode/v1；anthropic 如 https://api.anthropic.com */
  upstream: string;
  /** 上游要的 Key（openai 以 Authorization: Bearer 发送，anthropic 以 x-api-key 发送）。网关自己注入 Key 时不填 */
  apiKey?: string;
  /** 页面助手用的模型。openai 必填（各家模型名不同）；anthropic 不填用适配器的默认模型 */
  model?: string;
  /** 只对 anthropic：上游不支持 beta 参数（服务端自动换模型）时设为 false */
  fallbacks?: boolean;
  /** 附加请求头：网关要识别用户时，从这里传身份或转发登录 Cookie */
  headers?(user: User, req: IncomingMessage): Record<string, string>;
  /** 服务端问数（MCP 的 ask）追加到系统提示词后面的业务说明，如口径约定 */
  instructions?: string;
}

class HttpError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

async function readJson(req: IncomingMessage, limit: number): Promise<any> {
  const b = await readBody(req, limit);
  if (!b.length) return {};
  try { return JSON.parse(b.toString('utf8')); } catch { throw new HttpError(400, '请求体不是合法的 JSON'); }
}
function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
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
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}
/** 读掉超限请求体的剩余部分再回复，客户端才收得到 413；实在太大就断开连接 */
function discard(req: IncomingMessage, limit: number) {
  let n = 0;
  req.on('data', (c: Buffer) => { n += c.length; if (n > limit * 8) req.destroy(); });
  req.resume();
}
/** 对方断开时触发，正在执行的问数跟着停 */
const goneOf = (res: ServerResponse) => { const c = new AbortController(); res.on('close', () => { if (!res.writableEnded) c.abort(); }); return c.signal; };
const hostOf = (origin: string) => { try { return new URL(origin).host; } catch { return null; } };
const first = (v: string | string[] | undefined) => String(Array.isArray(v) ? v[0] : v ?? '').split(',')[0].trim();
/** 对外地址：按反向代理的头和挂载前缀推算（/api/openapi.json → https://host/api） */
/** 页面地址：接口地址的上一级（接口挂在 /api 时就是站点根目录） */
const pageFrom = (api: string) => new URL('..', `${api.replace(/\/+$/, '')}/`).href;
function publicBase(req: IncomingMessage, path: string) {
  const proto = first(req.headers['x-forwarded-proto']) || ((req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http');
  const host = first(req.headers['x-forwarded-host']) || first(req.headers.host) || 'localhost';
  const full = new URL((req as { originalUrl?: string }).originalUrl ?? req.url ?? '/', 'http://x').pathname.replace(/\/+$/, '');
  return `${proto}://${host}${full.endsWith(path) ? full.slice(0, full.length - path.length) : ''}`;
}
type ToolDef = { name: string; description: string; inputSchema: object };
/** 工具定义的几种写法：默认是 MCP 的；anthropic、openai 是两家函数调用的格式，拿到就能直接放进请求 */
function toolFormat(tools: ToolDef[], format: string | null) {
  switch (format ?? 'mcp') {
    case 'mcp': return tools;
    case 'anthropic': return tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
    case 'openai': return tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  }
  throw new HttpError(400, 'format 只能是 mcp、anthropic、openai');
}
const ERR = { description: '出错：message 说明原因和可用的取值', content: { 'application/json': { schema: { type: 'object', properties: { message: { type: 'string' } } } } } };
/** 同一批命令的 OpenAPI 文档：每条命令一个 POST /tools/<命令>，请求体就是命令参数 */
function openapi(tools: ToolDef[], titles: Record<string, { kind: string; title: string }>, url: string, version: string) {
  return {
    openapi: '3.0.3',
    info: {
      title: 'ANBI 命令接口', version,
      // 规则说明和 MCP 的 instructions 是同一份：Agent 平台把它当作系统提示词即可
      description: `查数、看板浏览和编辑、数据集、版本回滚。和界面上的按钮是同一批命令，走同一套校验，修改实时出现在所有打开的页面上。同一个会话（请求头 x-anbi-session）保留当前看板和查询条件。\n\n${AI_GUIDE}`
    },
    servers: [{ url }],
    paths: Object.fromEntries(tools.map(t => [`/tools/${t.name}`, {
      post: {
        operationId: t.name, summary: titles[t.name]?.title ?? t.name, description: t.description, tags: [titles[t.name]?.kind ?? 'read'],
        parameters: [{ name: 'x-anbi-session', in: 'header', required: false, description: '会话 id。同一会话保留当前看板和查询条件；不传时每个用户一个默认会话', schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: t.inputSchema } } },
        responses: { 200: { description: '成功', content: { 'application/json': { schema: { type: 'object', properties: { result: { description: '命令的返回值' } } } } } }, default: ERR }
      }
    }]))
  };
}
function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  if (res.headersSent) return;
  const s = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(s);
}

export function createApi(o: ApiOptions) {
  const limit = o.maxBody ?? 2 * 1024 * 1024, version = o.version ?? '0.1.0', llmLimit = Math.max(limit, 16 * 1024 * 1024);
  const commands = { ...builtinCommands, ...o.commands }, titles: Record<string, { kind: string; title: string }> = Object.fromEntries(Object.entries(commands).map(([k, c]) => [k, { kind: c.kind, title: c.title }]));
  const can = async (u: User, a: Action, req: IncomingMessage) => (o.authorize ? o.authorize(u, a, req) : true);
  /** 浏览器发起的请求只接受同源或 allowedOrigins（防 DNS 重绑定和跨站调用） */
  const sameOrigin = (req: IncomingMessage) => { const origin = req.headers.origin; return !origin || (o.allowedOrigins ?? []).includes(origin) || hostOf(origin) === req.headers.host; };
  const sessions = o.sessions ?? createSessions({ repo: o.repo, data: o.data, widgetTypes: o.widgetTypes, commands: o.commands, settings: o.settings, canEdit: u => (o.authorize ? o.authorize(u, 'edit') : true) });
  // 服务端问数：配置了模型才提供 ask 工具
  const asker = o.llm ? createAsk({ llm: o.llm, sessions, repo: o.repo }) : null;
  if (asker) titles.ask = { kind: 'read', title: ASK_TOOL.title };
  const toolsFor = async (user: User) => [...(await sessions.tools(user)), ...(asker ? [{ name: ASK_TOOL.name, description: ASK_TOOL.description, inputSchema: ASK_TOOL.inputSchema }] : [])];
  const pageOf = (req: IncomingMessage, path: string) => o.pageUrl ?? pageFrom(o.publicUrl ?? publicBase(req, path));
  const clients = new Map<ServerResponse, { edit: boolean }>(), streams = createMcpStreams({ repo: o.repo, sessions });
  o.repo.subscribe((ev: ConfigEvent) => { for (const [c, v] of clients) { const x = eventFor(ev, v); if (x) c.write(`data: ${JSON.stringify(x)}\n\n`); } });
  const beat = setInterval(() => { for (const c of clients.keys()) c.write(': ping\n\n'); }, 25_000);
  beat.unref?.();

  async function route(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams, user: User) {
    const m = req.method ?? 'GET', body = () => readJson(req, limit), need = async (a: Action) => { if (!(await can(user, a, req))) throw new HttpError(403, a === 'edit' ? '当前用户没有修改配置的权限' : '当前用户不能使用 AI 接口'); };
    const r = o.repo;
    switch (`${m} ${path}`) {
      case 'GET /me': {
        const canAi = await can(user, 'ai', req);
        // assistant 不为空表示服务端配置了模型转发，页面据此启用模型助手（不需要重新打包前端）
        return send(res, 200, { user, canEdit: await can(user, 'edit', req), canAi, settings: o.settings ?? {}, assistant: o.llm && canAi ? { protocol: o.llm.protocol, path: '/llm', model: o.llm.model ?? null, fallbacks: o.llm.protocol === 'anthropic' && o.llm.fallbacks !== false } : null });
      }
      case 'GET /config': return send(res, 200, viewOf(await r.load(), { edit: await can(user, 'edit', req) }));
      case 'POST /config/commit': {
        await need('edit');
        const b = await body();
        return send(res, 200, await r.commit(user, b.changes, b.meta ?? {}));
      }
      case 'GET /config/history': await need('edit'); return send(res, 200, { items: await r.history(q.get('key') ?? '', Number(q.get('limit') ?? 50)) });
      case 'GET /config/version': await need('edit'); return send(res, 200, { body: await r.version(q.get('key') ?? '', Number(q.get('v'))) });
      case 'GET /config/deleted': {
        await need('edit');
        const kind = (q.get('kind') ?? 'dashboard') as DocKind;
        if (!DOC_KINDS.includes(kind)) throw new HttpError(400, 'kind 应为 dashboard 或 dataset');
        return send(res, 200, { items: await r.deleted(kind) });
      }
      case 'GET /config/releases': await need('edit'); return send(res, 200, { items: await r.releases() });
      case 'POST /config/releases': { await need('edit'); const b = await body(); return send(res, 200, await r.createRelease(user, b.name, b.note ?? '')); }
      case 'GET /config/audit': await need('edit'); return send(res, 200, { items: await r.audit(Number(q.get('limit') ?? 50), q.get('before') ? Number(q.get('before')) : undefined) });
      case 'GET /config/events': {
        const view = { edit: await can(user, 'edit', req) };
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write(`retry: 5000\ndata: ${JSON.stringify({ revision: await r.revision(), keys: [], by: '', actor: 'system', text: 'hello' })}\n\n`);
        clients.set(res, view);
        req.on('close', () => clients.delete(res));
        return;
      }
      // 给中台拉取：库表字段 → 数据集 → 看板 → 图。没有编辑权限的只看得到已发布的
      case 'GET /lineage': {
        const edit = await can(user, 'edit', req), c = viewOf(await r.load(), { edit }).config, s = (k: string) => q.get(k) || undefined;
        return send(res, 200, lineage(edit ? c : { ...c, published: c.dashboards }, { table: s('table'), column: s('column'), dataset: s('dataset') }));
      }
      case 'GET /prefs': return send(res, 200, { prefs: await r.getPrefs(user) });
      case 'PUT /prefs': await r.setPrefs(user, await body()); return send(res, 200, { ok: true });
      case 'POST /track': {
        const b = await body();
        if (!b || (b.type !== 'open' && b.type !== 'export') || typeof b.board !== 'string') throw new HttpError(400, '记录格式不正确：需要 { type: open | export, board }');
        const s = (x: unknown) => (typeof x === 'string' ? x.slice(0, 64) : undefined);
        await o.onTrack?.(user, { type: b.type, board: s(b.board)!, ...(s(b.widget) && { widget: s(b.widget) }), ...(s(b.format) && { format: s(b.format) }) } as TrackEvent, req);
        return send(res, 200, { ok: true });
      }
      case 'POST /shares': {
        const b = await body(), s = await r.createShare(user, b.body, b.expiresDays ?? null);
        return send(res, 200, { id: s.id, url: shareUrl(s.id, pageOf(req, path)), expiresAt: s.expiresAt });
      }
      // guide 是给 AI 的规则说明（和 MCP 的 instructions 同一份），放进自己 Agent 的系统提示词
      case 'GET /tools': await need('ai'); return send(res, 200, { tools: toolFormat(await toolsFor(user), q.get('format')), guide: AI_GUIDE });
      case 'GET /openapi.json': await need('ai'); return send(res, 200, openapi(await toolsFor(user), titles, o.publicUrl ?? publicBase(req, path), version));
      case 'POST /llm/v1/messages': await need('ai'); return llm(req, res, user, q, 'anthropic');
      case 'POST /llm/chat/completions': await need('ai'); return llm(req, res, user, q, 'openai');
      case 'POST /mcp': return mcp(req, res, user, await body());
      case 'GET /mcp': {
        await need('ai');
        if (!sameOrigin(req)) throw new HttpError(403, `不允许来自 ${req.headers.origin} 的 MCP 请求`);
        if (!String(req.headers.accept ?? '').includes('text/event-stream')) return send(res, 405, { message: '请求用 POST；GET 只用来打开事件流（Accept: text/event-stream）' }, { allow: 'POST, GET, DELETE' });
        return streams.open(req, res, user);
      }
      case 'DELETE /mcp': { const sid = req.headers['mcp-session-id']; if (typeof sid === 'string') sessions.end(sid); return send(res, 200, { ok: true }); }
    }
    // 打开分享链接：只要登录就能打开，数据照常按打开人的身份查
    if (m === 'GET' && path.startsWith('/shares/')) {
      const s = await r.getShare(decodeURIComponent(path.slice(8)));
      if (!s) throw new HttpError(404, '分享链接不存在');
      return send(res, 200, resolveShare(s, (await r.load()).config));
    }
    if (m === 'POST' && path.startsWith('/data/')) {
      // 浏览器断开（页面关了、条件变了）就停掉还在跑的查询
      const b = await body(), gone = new AbortController(), src = o.data.forUser(user, gone.signal);
      res.on('close', () => { if (!res.writableFinished) gone.abort(); });
      switch (path) {
        case '/data/date-range': return send(res, 200, await src.dateRange(b.dataset, b.board));
        case '/data/values': return send(res, 200, { values: await src.values(b.dataset, b.field, b.within, b.board) });
        case '/data/tree': return send(res, 200, { nodes: await src.tree(b.dataset, b.levels, b.board) });
        case '/data/query': return send(res, 200, await src.query(b));
        case '/data/detail': return send(res, 200, await src.detail(b));
        case '/data/scope': return send(res, 200, await src.scope(b.dataset, b.board));
        case '/data/access': return send(res, 200, await src.requestAccess(b));
        case '/data/tables': await need('edit'); return send(res, 200, { tables: await src.tables(b.q) });
        case '/data/table': await need('edit'); return send(res, 200, await src.table(b.name));
        case '/data/preview': await need('edit'); return send(res, 200, await src.preview({ table: b.table, sql: b.sql, dataset: b.dataset }, b.limit));
      }
    }
    if (m === 'POST' && path.startsWith('/tools/')) {
      await need('ai');
      const name = decodeURIComponent(path.slice(7)), sid = String(req.headers['x-anbi-session'] ?? `api:${user.id}`);
      if (!Object.hasOwn(titles, name)) throw new HttpError(404, `没有命令 ${name}`);
      if (name === 'ask' && asker) return send(res, 200, { result: await asker.ask(user, await body(), { req, page: pageOf(req, path), signal: goneOf(res) }) });
      const result = await sessions.call(sid, user, name, await body(), String(req.headers['x-anbi-actor'] ?? 'ai'), { page: pageOf(req, path) });
      return send(res, 200, { result }, { 'x-anbi-session': sid });
    }
    throw new HttpError(404, `没有接口 ${m} ${path}`);
  }

  /** 模型转发：请求体原样转给上游，流式结果原样写回。浏览器的假 Key 不转发，真 Key 只在服务端 */
  async function llm(req: IncomingMessage, res: ServerResponse, user: User, q: URLSearchParams, protocol: LlmProxy['protocol']) {
    const x = o.llm;
    if (!x) throw new HttpError(404, '服务端没有配置模型（llm）');
    if (x.protocol !== protocol) throw new HttpError(404, `服务端配置的模型接口是 ${x.protocol} 格式`);
    if (!sameOrigin(req)) throw new HttpError(403, `不允许来自 ${req.headers.origin} 的模型请求`);
    const body = await readBody(req, llmLimit), ctrl = new AbortController(), beta = first(req.headers['anthropic-beta']);
    res.on('close', () => ctrl.abort());
    const headers: Record<string, string> = protocol === 'openai'
      ? { 'content-type': 'application/json', accept: 'text/event-stream, application/json', ...(x.apiKey && { authorization: `Bearer ${x.apiKey}` }), ...x.headers?.(user, req) }
      : {
          'content-type': 'application/json', 'anthropic-version': first(req.headers['anthropic-version']) || '2023-06-01',
          ...(beta && { 'anthropic-beta': String(req.headers['anthropic-beta']) }), ...(x.apiKey && { 'x-api-key': x.apiKey }), ...x.headers?.(user, req)
        };
    const qs = q.toString(), target = `${x.upstream.replace(/\/+$/, '')}${protocol === 'openai' ? '/chat/completions' : '/v1/messages'}${qs ? `?${qs}` : ''}`;
    const up = await fetch(target, { method: 'POST', headers, body: new Uint8Array(body), signal: ctrl.signal })
      .catch((e: Error) => { if (!ctrl.signal.aborted) o.onError?.(e, req); throw new HttpError(502, '连不上模型服务，请检查服务端配置的模型地址'); });
    res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store', 'x-accel-buffering': 'no', ...Object.fromEntries(['request-id', 'x-request-id'].flatMap(h => up.headers.get(h) ? [[h, up.headers.get(h)!]] : [])) });
    try { if (up.body) for await (const c of up.body) res.write(c); } catch (e) { if (!ctrl.signal.aborted) o.onError?.(e, req); }
    res.end();
  }

  async function mcp(req: IncomingMessage, res: ServerResponse, user: User, msg: any) {
    if (!(await can(user, 'ai', req))) throw new HttpError(403, '当前用户不能使用 AI 接口');
    if (!sameOrigin(req)) throw new HttpError(403, `不允许来自 ${req.headers.origin} 的 MCP 请求`);
    const given = req.headers['mcp-session-id'], init = !Array.isArray(msg) && msg?.method === 'initialize';
    const sid = init ? randomUUID() : typeof given === 'string' && given ? given : `mcp:${user.id}`;
    const asked = req.headers['mcp-protocol-version'];
    if (!init && typeof asked === 'string' && !MCP_VERSIONS.includes(asked)) throw new HttpError(400, `不支持 MCP 协议版本 ${asked}，支持：${MCP_VERSIONS.join('、')}`);
    const page = pageOf(req, '/mcp'), ctx = { user, session: sid, sessions, titles, version, page, signal: goneOf(res), ...(asker && { ask: { tool: ASK_TOOL, run: (args: Record<string, unknown>, signal: AbortSignal) => asker.ask(user, args, { req, page, signal }) } }) };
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
      if (status >= 500 && !(e instanceof HttpError)) o.onError?.(e, req);
      send(res, status, { message: status >= 500 && !(e instanceof BIError || e instanceof HttpError) ? '服务出错了，请稍后重试' : err.message, ...(e instanceof ConflictError && { docs: err.docs }) });
    }
  }
  return Object.assign(handle, { sessions, close() { clearInterval(beat); for (const c of clients.keys()) c.end(); clients.clear(); streams.close(); sessions.close(); asker?.close(); } });
}
