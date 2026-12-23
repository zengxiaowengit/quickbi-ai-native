// ANBI 服务端 HTTP 接口（Node 内置 http，不依赖框架；Express / Koa / Vite 中间件都能挂）。
// 挂在 /api 下时的路由：
//   GET  /health、/ready、/metrics              免登录：进程活着、依赖是否正常、运行指标（后两项经过外部代理时要服务令牌或只给结论）
//   GET  /auth/login|callback、/auth/logout     登录和退出（配置了 login 时）
//   下面的接口都按空间：地址里带 space=<空间 id>，不写时进他上次用的
//   GET  /me                                   当前用户
//   GET  /spaces                               能进的空间；平台管理员看到全部
//   POST /spaces、PUT /spaces/<id>              新建、修改空间（平台管理员）
//   POST /spaces/<id>/tables                   数据平台推表到空间（服务令牌）
//   GET  /space/tables|roles|people|view-impact|log、POST /space/publish-check|access-check   空间里的表、用户角色、找人、影响、访问记录、检查
//   GET  /config                               配置快照           POST /config/commit      提交改动（乐观锁，冲突 409）
//   GET  /config/history?key=                  文档历史           GET  /config/version?key=&v=  某个版本
//   GET  /config/deleted?kind=                 回收站             GET|POST /config/releases   快照
//   GET  /config/audit?limit=&before=          操作审计           GET  /config/events      变更推送（SSE）
//   GET  /lineage?table=&column=&dataset=      血缘：库表字段 → 数据集 → 看板 → 图。服务令牌拿到全部空间的
//   GET|PUT /prefs                             个人偏好           POST /track              记下打开看板、导出
//   GET  /access-log?user=&board=&kind=&from=&to=&ok=&before=&limit=   全部空间的访问记录（平台管理员；中台可以用服务令牌读）
//   POST /shares、GET /shares/<id>             分享链接：保存；打开（过期 410），返回要显示的看板和数据集
//   POST /data/date-range|values|tree|query|detail|scope           查询服务
//   POST /data/tables|table|preview                                建数据集：找表、表详情、预览（空间成员）
//   POST /data/access                          申请数据权限
//   GET  /tools?format=、POST /tools/<命令>     给脚本 / 智能体用的命令接口（会话头 x-anbi-session）；format=anthropic|openai 直接给出函数调用格式
//   GET  /openapi.json                         同一批命令的 OpenAPI 文档，Agent 平台一键导入
//   POST /mcp                                  MCP（Streamable HTTP），给支持 MCP 的客户端用
//   ask（MCP 工具，也是 POST /tools/ask）        服务端问数：配置了 llm 时提供，回答 + 结果页链接
//   POST /llm/chat/completions | /llm/v1/messages  页面助手的模型转发（配置了 llm 时，按上游格式二选一），Key 只在服务端
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { BIError, builtinCommands, ConflictError, DOC_KINDS, lineage, resolveShare, SHARE_PREFIX, usedSets, widgetFields, type BIConfig, type CommandDef, type DocKind, type Lineage, type Share, type SpaceAccount, type TrackEvent, type User, type WidgetType } from '@anbi/core';
import type { Audit, TrackNote } from './audit';
import type { DataService } from './data';
import { ASK_TOOL, createAsk } from './ask';
import { openFields } from './decide';
import { createMcpStreams, guideOf, handleMcp, MCP_VERSIONS } from './mcp';
import { createHealth, type Health, type Metrics } from './ops';
import { clientIp, createLimiter, PUSH, serviceCan, serviceOf, trustedOrigin, type ServiceToken } from './protect';
import { NO_BOARD, type Repo } from './repo';
import { createSessions } from './sessions';
import { createSpaces } from './spaces';
import { withCall, type Channel } from './util';
import { isAdmin, rightsOf, userStore, viewOf } from './view';

export interface ApiOptions {
  repo: Repo;
  data: DataService;
  /** 认证：从请求里拿当前用户（会话 Cookie、网关注入的头、Bearer 令牌……）。返回 null 时回复 401 */
  auth(req: IncomingMessage): User | null | Promise<User | null>;
  /** 页面登录：/auth/ 下的地址交给它处理（createLogin）。不传时登录由外面负责 */
  login?: { handle(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams): Promise<boolean> };
  /** 部署时配的平台管理员，和系统设置里填的合在一起算。空间里的角色在空间设置里，用户角色在管理控制台 */
  admin?(user: User): boolean;
  /** 服务器上配好的空间账号，新建空间时选 */
  accounts?: SpaceAccount[];
  widgetTypes?: Record<string, WidgetType>;
  commands?: Record<string, CommandDef>;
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
  /** 访问记录：打开、导出、查询、登录 */
  audit?: Audit;
  metrics?: Metrics;
  /** 依赖检查，给 /ready 用。不传时只看配置库 */
  health?: Health;
  /** 公司其他系统只读几个接口用的令牌 */
  services?: ServiceToken[];
  /** 前面有反向代理：来源地址从 X-Forwarded-For 里取 */
  trustProxy?: boolean;
  /** id 是给用户看的错误编号，写进日志便于对上 */
  onError?(err: unknown, req?: IncomingMessage, id?: string): void;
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
  /** 默认用哪个模型，系统设置里填了的优先。openai 必填（各家模型名不同）；anthropic 不填用适配器的默认模型 */
  model?: string;
  /** 只对 anthropic：上游不支持 beta 参数（服务端自动换模型）时设为 false */
  fallbacks?: boolean;
  /** 附加请求头：网关要识别用户时，从这里传身份或转发登录 Cookie */
  headers?(user: User, req: IncomingMessage): Record<string, string>;
}

class HttpError extends BIError { constructor(status: number, message: string) { super(message, status); } }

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
/** 角色编号的数组，别的写法按没选 */
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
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
function openapi(tools: ToolDef[], titles: Record<string, { kind: string; title: string }>, url: string, version: string, guide: string) {
  return {
    openapi: '3.0.3',
    info: {
      title: 'ANBI 命令接口', version,
      // 规则说明和 MCP 的 instructions 是同一份：Agent 平台把它当作系统提示词即可
      description: `查数、看板浏览和编辑、数据集、版本回滚。和界面上的按钮是同一批命令，走同一套校验，修改实时出现在所有打开的页面上。同一个会话（请求头 x-anbi-session）保留当前看板和查询条件。\n\n${guide}`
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
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...SAFE, ...headers });
  res.end(s);
}
/** 接口的回复不该被当成网页打开、也不该被别的站点引用 */
const SAFE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'", 'cross-origin-resource-policy': 'same-origin' };
/** 指标里的接口名：去掉地址里的编号，取值个数才有限 */
const routeOf = (p: string) => p.replace(/^\/(shares|tools|spaces)\/.+$/, '/$1/*');
const KNOWN = /^\/(health|ready|metrics|auth\/\w+|me|config(\/\w+)?|prefs|track|access-log|lineage|shares(\/\*)?|spaces(\/\*)?|space\/[\w-]+|data\/[\w-]+|tools(\/\*)?|openapi\.json|mcp|llm\/.+)$/;

export function createApi(o: ApiOptions) {
  const limit = o.maxBody ?? 2 * 1024 * 1024, version = o.version ?? '0.1.0', llmLimit = Math.max(limit, 16 * 1024 * 1024);
  const commands = { ...builtinCommands, ...o.commands }, titles: Record<string, { kind: string; title: string }> = Object.fromEntries(Object.entries(commands).map(([k, c]) => [k, { kind: c.kind, title: c.title }]));
  const spaces = createSpaces({ repo: o.repo, data: o.data, audit: o.audit, accounts: o.accounts }), rights = (u: User, space: string) => rightsOf({ repo: o.repo, roles: o.data.roles, admin: o.admin }, u, space);
  const track = (user: User, space: string, e: TrackNote) => o.audit?.track(user, space, e);
  const oops = (e: unknown, req?: IncomingMessage) => { const id = randomUUID().slice(0, 8); o.metrics?.error(); o.onError?.(e, req, id); return id; };
  const sessions = createSessions({ repo: o.repo, data: o.data, spaces, widgetTypes: o.widgetTypes, commands: o.commands, rights, onTrack: track, onError: oops });
  // 服务端问数：配置了模型才提供 ask 工具
  const asker = o.llm ? createAsk({ llm: o.llm, sessions }) : null;
  if (asker) titles.ask = { kind: 'read', title: ASK_TOOL.title };
  const toolsFor = (user: User) => [...sessions.tools(user), ...(asker ? [{ name: ASK_TOOL.name, description: ASK_TOOL.description, inputSchema: ASK_TOOL.inputSchema }] : [])];
  const pageOf = (req: IncomingMessage, path: string) => o.pageUrl ?? pageFrom(o.publicUrl ?? publicBase(req, path));
  const health = o.health ?? createHealth({ checks: [{ id: 'db', title: '配置库', run: () => o.repo.ping() }], onError: e => o.onError?.(e) }), limiter = createLimiter(() => o.repo.settings().rateLimit);
  // 变更推送。每 25 秒发一次心跳，顺便看看登录还在不在：退出登录后不能继续收
  const clients = new Map<ServerResponse, { req: IncomingMessage; off(): void }>(), streams = createMcpStreams({ repo: o.repo, sessions });
  const hold = (req: IncomingMessage, res: ServerResponse, off: () => void) => { clients.set(res, { req, off }); res.on('close', () => { off(); clients.delete(res); }); };
  const beat = setInterval(() => {
    for (const [res, c] of clients) {
      res.write(': ping\n\n');
      void Promise.resolve(o.auth(c.req)).then(u => { if (!u) res.end(); }, e => { if ((e as BIError).status === 401) res.end(); });
    }
  }, 25_000);
  beat.unref?.();
  const trusted = (req: IncomingMessage) => trustedOrigin(req, [o.publicUrl, o.pageUrl, ...(o.allowedOrigins ?? [])]);
  o.metrics?.gauge('anbi_event_clients', '在线接收变更推送的页面数', () => clients.size);
  o.metrics?.gauge('anbi_ai_sessions', '本机留着的 AI 会话数', () => sessions.size());
  if (o.audit) o.metrics?.gauge('anbi_access_log_queue', '等着写进数据库的访问记录数', () => o.audit!.status().queued);

  const list = async (q: URLSearchParams) => {
    if (!o.audit) throw new HttpError(404, '没有开启访问记录');
    const str = (k: string) => q.get(k) ?? undefined, day = (k: string) => { const v = str(k); if (v && Number.isNaN(Date.parse(v))) throw new HttpError(400, `${k} 应为日期或时间，如 2026-01-31`); return v && new Date(v).toISOString(); };
    return { items: await o.audit.list({ space: str('space'), user: str('user'), board: str('board'), kind: str('kind'), from: day('from'), to: day('to'), before: str('before'), ok: q.has('ok') ? q.get('ok') === '1' : undefined, limit: Number(q.get('limit') ?? 100) }) };
  };
  const lines = (c: BIConfig, q: URLSearchParams) => { const s = (k: string) => q.get(k) || undefined; return lineage(c, { table: s('table'), column: s('column'), dataset: s('dataset') }); };
  /** 公司其他系统用服务令牌调的接口：拿到的是全部空间的，不代表任何人 */
  async function serve(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams, name: string) {
    const push = PUSH.exec(path);
    if (push) return send(res, 200, await o.repo.pushTables({ id: `service:${name}`, name: '数据平台' }, decodeURIComponent(push[1]), await readJson(req, limit)));
    if (path === '/access-log') return send(res, 200, await list(q));
    // 同一张表几个空间都在用时合在一起，数据集上写明是哪个空间的
    const tables = new Map<string, object[]>();
    for (const [space] of o.repo.spaces()) for (const t of (lines((await o.repo.in(space).load()).config, q) as Lineage).tables) tables.set(t.table, [...(tables.get(t.table) ?? []), ...t.datasets.map(d => ({ space, ...d }))]);
    send(res, 200, { version: 1, tables: [...tables].sort(([x], [y]) => (x < y ? -1 : 1)).map(([table, datasets]) => ({ table, datasets })) });
  }

  /** 打开分享链接：只用来定位，能不能看按打开的人现在的权限 */
  async function openLink(s: Share & { space: string }, user: User) {
    const space = o.repo.in(s.space), w = await rights(user, s.space).who(), snap = await space.load(), seen = viewOf(snap, w).config;
    if (s.board && w.boards && !w.boards.has(s.board)) throw new HttpError(404, NO_BOARD);
    if (s.widgets && w.boards) {
      const can = openFields(snap.config, w.boards), sets = snap.config.datasets, use = { dataset: s.dataset!, widgets: s.widgets };
      if (usedSets(use).some(id => !can.has(id)) || s.widgets.some(x => { const id = x.dataset ?? s.dataset!; return widgetFields(x, sets[id]).some(k => (sets[id].dims[k] || sets[id].measures[k]) && !can.get(id)!.has(k)); })) throw new HttpError(403, '这个结果页用到的数据，不在你能打开的看板里');
    }
    const opened = resolveShare(s, { ...seen, published: snap.config.published });
    track(user, s.space, { type: 'open', board: s.board ?? SHARE_PREFIX + s.id, widget: s.widget });
    return { ...opened, space: s.space };
  }

  async function route(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams, user: User) {
    const m = req.method ?? 'GET', body = () => readJson(req, limit), asked = q.get('space') || undefined;
    // 这几个接口和在哪个空间没有关系
    if (m === 'GET' && path === '/me') {
      // assistant 不为空表示服务端配置了模型转发，页面据此启用模型助手（不需要重新打包前端）
      return send(res, 200, { user, admin: isAdmin(o, user), logout: o.login ? '/auth/logout' : null, assistant: o.llm ? { protocol: o.llm.protocol, path: '/llm', model: o.llm.model ?? null, fallbacks: o.llm.protocol === 'anthropic' && o.llm.fallbacks !== false } : null });
    }
    if (m === 'GET' && path === '/access-log') { if (!isAdmin(o, user)) throw new HttpError(403, '平台管理员才能看全部访问记录'); return send(res, 200, await list(q)); }
    if (m === 'GET' && path.startsWith('/shares/')) {
      const s = await o.repo.getShare(decodeURIComponent(path.slice(8)));
      if (!s) throw new HttpError(404, '分享链接不存在');
      return send(res, 200, await openLink(s, user));
    }
    if (m === 'POST' && path === '/llm/v1/messages') return llm(req, res, user, q, 'anthropic');
    if (m === 'POST' && path === '/llm/chat/completions') return llm(req, res, user, q, 'openai');
    if (path === '/mcp') switch (m) {
      case 'POST': return mcp(req, res, user, await body(), asked);
      case 'GET':
        if (req.headers.origin && !trusted(req)) throw new HttpError(403, `不允许来自 ${req.headers.origin} 的请求`);
        if (!String(req.headers.accept ?? '').includes('text/event-stream')) return send(res, 405, { message: '请求用 POST；GET 只用来打开事件流（Accept: text/event-stream）' }, { allow: 'POST, GET, DELETE' });
        return hold(req, res, await streams.open(res, user));
      case 'DELETE': { const sid = req.headers['mcp-session-id']; if (typeof sid === 'string') await sessions.end(sid, user); return send(res, 200, { ok: true }); }
    }
    if (m === 'POST' && path.startsWith('/tools/')) {
      const name = decodeURIComponent(path.slice(7)), sid = String(req.headers['x-anbi-session'] ?? `api:${user.id}`);
      if (!Object.hasOwn(titles, name)) throw new HttpError(404, `没有命令 ${name}`);
      if (name === 'ask' && asker) return send(res, 200, { result: await asker.ask(user, await body(), { req, page: pageOf(req, path), signal: goneOf(res) }) });
      const result = await sessions.call(sid, user, name, await body(), String(req.headers['x-anbi-actor'] ?? 'ai'), { page: pageOf(req, path), space: asked });
      return send(res, 200, { result }, { 'x-anbi-session': sid });
    }

    const space = asked ?? (await spaces.enter(user)), at = o.repo.in(space), mine = rights(user, space);
    const store = userStore({ repo: o.repo, spaces, user, rights: () => mine, share: () => ({ page: pageOf(req, path) }), track: e => track(user, space, e) }), svc = store.spaces;
    switch (`${m} ${path}`) {
      case 'GET /config': {
        const got = await store.load();
        // 记住他进了哪个空间，下次从这里开始
        if (asked && !o.repo.status().down) await o.repo.setLastSpace(user, asked).catch(e => o.onError?.(e, req));
        return send(res, 200, got);
      }
      case 'POST /config/commit': { const b = await body(); return send(res, 200, await store.commit(b.changes, b.meta ?? {})); }
      case 'GET /config/history': return send(res, 200, { items: await store.history(q.get('key') ?? '', Number(q.get('limit') ?? 50)) });
      case 'GET /config/version': return send(res, 200, { body: await store.version(q.get('key') ?? '', Number(q.get('v'))) });
      case 'GET /config/deleted': {
        const kind = (q.get('kind') ?? 'dashboard') as DocKind;
        if (!DOC_KINDS.includes(kind)) throw new HttpError(400, 'kind 应为 dashboard 或 dataset');
        return send(res, 200, { items: await store.deleted(kind) });
      }
      case 'GET /config/releases': return send(res, 200, { items: await store.releases() });
      case 'POST /config/releases': { const b = await body(); return send(res, 200, await store.createRelease(b.name, b.note ?? '')); }
      case 'GET /config/audit': mine.member(); return send(res, 200, { items: await at.audit(Number(q.get('limit') ?? 50), q.get('before') ? Number(q.get('before')) : undefined) });
      case 'GET /config/events': {
        await mine.who();
        res.writeHead(200, { ...SAFE, 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write(`retry: 5000\ndata: ${JSON.stringify({ revision: await at.revision(), keys: [], by: '', actor: 'system', text: 'hello' })}\n\n`);
        // 每次推送都按当时的权限过滤，权限变了不用重新连接
        const off = userStore({ repo: o.repo, spaces, user, rights: () => rights(user, space) }).subscribe(ev => { res.write(`data: ${JSON.stringify(ev)}\n\n`); });
        return hold(req, res, off);
      }
      // 库表字段 → 数据集 → 看板 → 图。看报表的人只看得到能打开的
      case 'GET /lineage': { const c = (await store.load()).config; return send(res, 200, lines(mine.role() === 'viewer' ? { ...c, published: c.dashboards } : c, q)); }
      case 'GET /prefs': return send(res, 200, { prefs: await store.loadPrefs() });
      case 'PUT /prefs': await store.savePrefs(await body()); return send(res, 200, { ok: true });
      case 'POST /track': {
        const b = await body();
        if (!b || (b.type !== 'open' && b.type !== 'export') || typeof b.board !== 'string') throw new HttpError(400, '记录格式不正确：需要 { type: open | export, board }');
        const s = (x: unknown) => (typeof x === 'string' ? x.slice(0, 64) : undefined), { boards } = await mine.who();
        if (boards && !boards.has(b.board) && !b.board.startsWith(SHARE_PREFIX)) throw new HttpError(404, NO_BOARD);
        store.track({ type: b.type, board: s(b.board)!, ...(s(b.widget) && { widget: s(b.widget) }), ...(s(b.format) && { format: s(b.format) }), ...(Number.isInteger(b.rows) && b.rows >= 0 && { rows: b.rows }) } as TrackEvent);
        return send(res, 200, { ok: true });
      }
      case 'POST /shares': { const b = await body(); return send(res, 200, await store.createShare(b.body, b.expiresDays ?? null)); }
      // guide 是给 AI 的规则说明（和 MCP 的 instructions 同一份），放进自己 Agent 的系统提示词
      case 'GET /tools': return send(res, 200, { tools: toolFormat(toolsFor(user), q.get('format')), guide: guideOf(o.repo.settings(), at.doc()) });
      case 'GET /openapi.json': return send(res, 200, openapi(toolsFor(user), titles, o.publicUrl ?? publicBase(req, path), version, guideOf(o.repo.settings(), at.doc())));

      case 'GET /spaces': return send(res, 200, { spaces: await svc.list(), ...(mine.admin() && { accounts: await svc.accounts() }) });
      case 'POST /spaces': { const b = await body(); return send(res, 200, await svc.save(b.id, b.patch ?? {}, true)); }
      case 'GET /space/tables': return send(res, 200, await svc.tables(q.get('user') || undefined));
      case 'GET /space/roles': return send(res, 200, { roles: await svc.roles() });
      case 'GET /space/people': return send(res, 200, { people: await svc.people(q.get('q') ?? '') });
      case 'GET /space/view-impact': return send(res, 200, await svc.viewImpact(q.get('dataset') ?? ''));
      case 'GET /space/log': return send(res, 200, await svc.log({ user: q.get('user') ?? undefined, board: q.get('board') ?? undefined, action: q.get('action') ?? undefined, before: q.get('before') ?? undefined, limit: Number(q.get('limit') ?? 50), all: q.get('all') === 'true' }));
      case 'POST /space/publish-check': { const b = await body(); return send(res, 200, await svc.publishCheck(String(b.board), names(b.roles))); }
      case 'POST /space/access-check': { const b = await body(); return send(res, 200, await svc.accessCheck(String(b.user), String(b.board), b.dataset)); }
    }
    if (m === 'PUT' && path.startsWith('/spaces/')) { const b = await body(); return send(res, 200, await svc.save(decodeURIComponent(path.slice(8)), b.patch ?? {})); }
    if (m === 'POST' && path.startsWith('/data/')) {
      // 浏览器断开（页面关了、条件变了）就停掉还在跑的查询
      const b = await body(), src = o.data.forUser(user, { space, signal: goneOf(res) }), via = { board: b.board, mine: b.mine };
      switch (path) {
        case '/data/date-range': return send(res, 200, await src.dateRange(b.dataset, via));
        case '/data/values': return send(res, 200, { values: await src.values(b.dataset, b.field, b.within, via) });
        case '/data/tree': return send(res, 200, { nodes: await src.tree(b.dataset, b.levels, via) });
        case '/data/query': return send(res, 200, await src.query(b));
        case '/data/detail': return send(res, 200, await src.detail(b));
        case '/data/scope': return send(res, 200, await src.scope(b.dataset, via));
        case '/data/access': return send(res, 200, await src.requestAccess(b));
        case '/data/tables': return send(res, 200, { tables: await src.tables(b.q) });
        case '/data/table': return send(res, 200, await src.table(b.name));
        case '/data/preview': return send(res, 200, await src.preview({ table: b.table, sql: b.sql, dataset: b.dataset }, b.limit));
      }
    }
    throw new HttpError(404, `没有接口 ${m} ${path}`);
  }

  /** 模型转发：请求体原样转给上游，流式结果原样写回。浏览器的假 Key 不转发，真 Key 只在服务端 */
  async function llm(req: IncomingMessage, res: ServerResponse, user: User, q: URLSearchParams, protocol: LlmProxy['protocol']) {
    const x = o.llm;
    if (!x) throw new HttpError(404, '服务端没有配置模型（llm）');
    if (x.protocol !== protocol) throw new HttpError(404, `服务端配置的模型接口是 ${x.protocol} 格式`);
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
    res.writeHead(up.status, { ...SAFE, 'content-type': up.headers.get('content-type') ?? 'application/json', 'x-accel-buffering': 'no', ...Object.fromEntries(['request-id', 'x-request-id'].flatMap(h => up.headers.get(h) ? [[h, up.headers.get(h)!]] : [])) });
    try { if (up.body) for await (const c of up.body) res.write(c); } catch (e) { if (!ctrl.signal.aborted) o.onError?.(e, req); }
    res.end();
  }

  /** 他进的空间，按他能看到的给。停用了、问不到管理控制台时没有，不拦初始化 */
  async function seenSpace(user: User, asked?: string) {
    const id = asked ?? (await spaces.enter(user)), w = await rights(user, id).who().catch(() => undefined);
    return w && viewOf(await o.repo.in(id).load(), w).config.space;
  }
  async function mcp(req: IncomingMessage, res: ServerResponse, user: User, msg: any, space?: string) {
    const given = req.headers['mcp-session-id'], init = !Array.isArray(msg) && msg?.method === 'initialize';
    const sid = init ? randomUUID() : typeof given === 'string' && given ? given : `mcp:${user.id}`;
    const asked = req.headers['mcp-protocol-version'];
    if (!init && typeof asked === 'string' && !MCP_VERSIONS.includes(asked)) throw new HttpError(400, `不支持 MCP 协议版本 ${asked}，支持：${MCP_VERSIONS.join('、')}`);
    const page = pageOf(req, '/mcp'), ctx = { user, settings: o.repo.settings(), ...(init && { space: await seenSpace(user, space) }), session: sid, sessions, titles, version, page, signal: goneOf(res), ...(asker && { ask: { tool: ASK_TOOL, run: (args: Record<string, unknown>, signal: AbortSignal) => asker.ask(user, args, { req, page, signal }) } }) };
    const out = Array.isArray(msg) ? (await Promise.all(msg.map(x => handleMcp(x, ctx)))).filter(Boolean) : await handleMcp(msg, ctx);
    const headers = init ? { 'mcp-session-id': sid } : ({} as Record<string, string>);
    if (out == null || (Array.isArray(out) && !out.length)) { res.writeHead(202, headers); res.end(); return; }
    send(res, 200, out, headers);
  }

  /** 不用登录的接口。返回 true 表示已经回复 */
  async function open(req: IncomingMessage, res: ServerResponse, p: string, m: string): Promise<boolean> {
    if (m === 'GET' && p === '/health') { const s = o.repo.status(); send(res, 200, { ok: true, revision: s.revision, sessions: sessions.size() }); return true; }
    // 探针和采集直接连到副本上；从外面经过代理来的不给细节
    const inside = !req.headers['x-forwarded-for'];
    if (m === 'GET' && p === '/ready') {
      const r = await health.ready();
      send(res, r.status === 'ok' || r.status === 'degraded' ? 200 : 503, inside ? r : { status: r.status });
      return true;
    }
    if (m === 'GET' && p === '/metrics' && o.metrics && (inside || serviceOf(req, o.services ?? [])?.paths.includes(p))) {
      res.writeHead(200, { ...SAFE, 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(o.metrics.text());
      return true;
    }
    return false;
  }
  const wait = (res: ServerResponse, key: string) => {
    const s = limiter.take(key);
    if (!s) return;
    o.metrics?.limited();
    res.setHeader('retry-after', String(s));
    throw new HttpError(429, `请求太频繁，请 ${s} 秒后再试`);
  };
  const channelOf = (p: string): Channel => (p === '/mcp' ? 'mcp' : p.startsWith('/tools') || p === '/openapi.json' ? 'api' : 'web');

  /** Node 请求处理函数。path 是去掉挂载前缀后的路径（如 /config）。返回 Promise，出错已处理 */
  async function handle(req: IncomingMessage, res: ServerResponse, path = req.url ?? '/') {
    const u = new URL(path, 'http://x'), p = u.pathname.replace(/\/+$/, '') || '/', m = req.method ?? 'GET', at = Date.now(), route0 = routeOf(p);
    // 变更推送一直连着，不算耗时
    if (o.metrics && p !== '/config/events') res.on('close', () => o.metrics!.request(KNOWN.test(route0) ? route0 : 'other', m, res.statusCode, Date.now() - at));
    return withCall({ channel: channelOf(p) }, async () => {
      try {
        if (await open(req, res, p, m)) return;
        // 防跨站请求：会改东西的请求，浏览器带的来源必须是本站或允许的站点
        if (m !== 'GET' && m !== 'HEAD' && !trusted(req)) throw new HttpError(403, req.headers.origin ? `不允许来自 ${req.headers.origin} 的请求` : '请求缺少来源信息，请从系统页面里操作，或改用令牌');
        const ip = `ip:${clientIp(req, o.trustProxy)}`, service = serviceOf(req, o.services ?? []);
        if (service) {
          wait(res, `service:${service.name}`);
          if (!serviceCan(service, m, p)) throw new HttpError(403, `这个服务令牌只能用于 ${service.paths.join('、')}`);
          return await serve(req, res, p, u.searchParams, service.name);
        }
        if (o.login && p.startsWith('/auth/')) { wait(res, ip); if (await o.login.handle(req, res, p, u.searchParams)) return; }
        const user = await o.auth(req);
        if (!user) {
          wait(res, ip);
          if (p === '/mcp') res.setHeader('www-authenticate', 'Bearer');
          // 页面据此跳到登录；地址相对接口地址
          return send(res, 401, { message: '请先登录', ...(o.login && { login: '/auth/login' }) });
        }
        wait(res, `user:${user.id}`);
        await route(req, res, p, u.searchParams, user);
      } catch (e) {
        const known = e instanceof BIError, status = known ? e.status : 500;
        // 不是给用户看的错误（数据库报错、代码问题）只给编号，原文进日志
        const id = status >= 500 && !(e instanceof HttpError) ? oops(e, req) : '';
        if (status === 401 && p === '/mcp' && !res.headersSent) res.setHeader('www-authenticate', 'Bearer error="invalid_token"');
        send(res, status, { message: known ? e.message : `服务出错了，请稍后重试（编号 ${id}）`, ...(e instanceof ConflictError && { docs: e.docs }) });
      }
    });
  }
  /** 断开推送连接，页面会自动连到别的副本上 */
  const disconnect = () => { for (const c of clients.keys()) c.end(); };
  return Object.assign(handle, { sessions, health, disconnect, async close() { clearInterval(beat); streams.close(); disconnect(); await sessions.close(); } });
}
export type Api = ReturnType<typeof createApi>;
