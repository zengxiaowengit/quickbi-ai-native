// MCP（Model Context Protocol）服务端，Streamable HTTP 传输：请求用 JSON 响应，GET 打开的事件流只用来通知清单变了。
// 公司的 AI 工作台、Claude Code 等客户端连上 /api/mcp 后，用和界面同一批命令查数、建看板、检查、回滚。
//   tools      常用命令直接列出；用得少的通过 run_command 按名调用，工具清单短一半，按原名直接调用也行
//   prompts    现成的流程：做报表、检查、核对数字
//   resources  数据集说明、看板定义、组件写法，读了就能照着写
import { AI_GUIDE, AI_PROMPTS, BIError, errorForModel, fail, forModel, LEVEL_NAME, paramsText, type Engine, type Tool, type User } from '@anbi/core';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AskResult } from './ask';
import type { Repo } from './repo';
import type { Sessions } from './sessions';

/** 支持的协议版本，新的在前。客户端要的版本不认识时回最新的，由客户端决定接不接受 */
export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
/** 一页最多几项 */
const PAGE = 100;

interface RpcReq { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: any }
type RpcRes = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

const INSTRUCTIONS = `${AI_GUIDE}

通过连接器使用时
- 工具清单里没有的命令（复制、移动、页签改名、版本、回收站、删除等）用 run_command 按名调用。
- 会话记着当前看板和查询条件：先 open_dashboard 打开要看或要改的看板。
- 修改后的返回里有 board：url 是草稿链接，做完后给用户；status 说明有没有发布。
- 标了“危险”的操作会删除内容或影响看的人，用户明确要求时才做。`;

const DANGER = '危险操作：会删除内容或影响看的人，用户明确要求时才用。';
/** 工具定义。三种级别写进 annotations，支持的客户端会在执行前问人；危险的在说明里也写一句，不看 annotations 的客户端也知道 */
export const mcpTool = (t: Tool & { outputSchema?: object }) => ({
  name: t.name, title: t.title, description: t.level === 'danger' ? `${t.description}${DANGER}` : t.description, inputSchema: t.inputSchema, ...(t.outputSchema && { outputSchema: t.outputSchema }),
  annotations: { title: `${t.title}（${LEVEL_NAME[t.level]}）`, readOnlyHint: t.level === 'read', destructiveHint: t.level === 'danger', idempotentHint: t.level === 'read', openWorldHint: false }
});
/** 用得少的命令合成一个工具：说明里列出名称和级别，参数要用时再查 */
export const runCommandTool = (rare: Tool[]): Tool => ({
  name: 'run_command', title: '执行其他命令', level: 'danger',
  description: `执行用得少的命令。不清楚参数时先传 help: true，返回说明和参数，不执行。\n${rare.map(t => `${t.name} ${t.title}${t.level === 'read' ? '' : `（${LEVEL_NAME[t.level]}）`}`).join('；')}`,
  inputSchema: { type: 'object', properties: { command: { type: 'string', description: '命令名' }, args: { type: 'object', description: '命令参数' }, help: { type: 'boolean', description: '只看说明' } }, required: ['command'] }
});

/** 看板在页面上的地址。draft 表示打开草稿（要有编辑权限） */
export const boardUrl = (id: string, page: string | undefined, draft: boolean) => { const q = `${draft ? '?draft=1' : ''}#${id}`; return page ? new URL(q, page).href : q; };
/** 修改之后告诉 AI：改的是哪个看板、发布了没有、链接 */
function boardInfo(e: Engine, page?: string) {
  if (!e.hasBoard()) return undefined;
  const id = e.state.dash, s = e.publishState();
  return { id, title: e.board().title, status: { new: '草稿，还没发布，只有能编辑的人看得到', changed: '草稿有没发布的修改', published: '已发布，和草稿一致' }[s], url: boardUrl(id, page, s !== 'published') };
}

/** 游标分页：游标就是下一页从第几项开始 */
function page<T>(items: T[], key: string, cursor: unknown) {
  const at = cursor == null ? 0 : Number(cursor);
  if (!Number.isInteger(at) || at < 0 || at > items.length) throw Object.assign(new Error('cursor 不对，请用上一页返回的 nextCursor'), { rpc: -32602 });
  return { [key]: items.slice(at, at + PAGE), ...(at + PAGE < items.length && { nextCursor: String(at + PAGE) }) };
}

export interface McpContext {
  user: User; session: string; sessions: Sessions; titles: Record<string, { kind: string; title: string }>; version: string; page?: string;
  /** 请求断开时中止 */
  signal?: AbortSignal;
  /** 服务端问数（配置了模型时才有） */
  ask?: { tool: Tool & { outputSchema?: object }; run(args: Record<string, unknown>, signal: AbortSignal): Promise<AskResult> };
}
/** 正在执行的调用，客户端发 notifications/cancelled 时中止。键是会话加请求 id */
const running = new Map<string, AbortController>();

/** 这个用户能用的工具：常用的直接列，其余合成 run_command */
export async function mcpTools(ctx: Pick<McpContext, 'user' | 'sessions' | 'ask'>) {
  const all = await ctx.sessions.tools(ctx.user), rare = all.filter(t => t.rare);
  return [...(ctx.ask ? [ctx.ask.tool] : []), ...all.filter(t => !t.rare), ...(rare.length ? [runCommandTool(rare)] : [])].map(mcpTool);
}

async function resources(ctx: McpContext) {
  const run = (name: string) => ctx.sessions.call(ctx.session, ctx.user, name, {}, 'ai', { page: ctx.page }) as Promise<any>;
  const sets = await run('list_datasets') as { id: string; title: string; desc?: string }[], boards = (await run('list_dashboards')).folders as { title: string; dashboards: { id: string; title: string; desc?: string; publish: string }[] }[];
  return [
    { uri: 'anbi://widgets', name: '组件写法', description: '全部组件类型：要几个维度和指标、能用的属性、样式和例子', mimeType: 'application/json' },
    ...sets.map(d => ({ uri: `anbi://dataset/${d.id}`, name: d.title, title: `数据集：${d.title}`, description: d.desc ?? '维度、指标口径、单位、日期范围', mimeType: 'application/json' })),
    ...boards.flatMap(g => g.dashboards.map(d => ({ uri: `anbi://dashboard/${d.id}`, name: d.title, title: `看板：${g.title} / ${d.title}`, description: `${d.desc ? `${d.desc}。` : ''}${d.publish}`, mimeType: 'application/json' })))
  ];
}
async function readResource(uri: string, ctx: McpContext) {
  const run = (name: string, args = {}) => ctx.sessions.call(ctx.session, ctx.user, name, args, 'ai', { page: ctx.page }), [, kind, id] = /^anbi:\/\/(\w+)(?:\/(.+))?$/.exec(uri) ?? [];
  if (kind === 'widgets') return run('describe_widget');
  if (kind === 'dataset' && id) return run('describe_data', { dataset: decodeURIComponent(id) });
  if (kind === 'dashboard' && id) {
    // 先走一次命令，让会话同步到最新的配置
    await run('list_datasets');
    const e = (await ctx.sessions.open(ctx.session, ctx.user, { page: ctx.page })).engine, b = decodeURIComponent(id);
    return { id: b, ...e.board(b), publish: e.publishState(b), url: boardUrl(b, ctx.page, e.publishState(b) !== 'published') };
  }
  return fail(`没有资源 ${uri}。可用：anbi://widgets、anbi://dataset/<id>、anbi://dashboard/<id>`);
}

async function callTool(name: string, args: Record<string, unknown>, ctx: McpContext, signal: AbortSignal) {
  const say = (text: string, isError = false, more: object = {}) => ({ content: [{ type: 'text', text }], ...more, isError });
  // 问数：文字给模型和只能显示文字的客户端；structuredContent 给要自己取链接、嵌入结果页的程序
  if (name === 'ask' && ctx.ask) try { const r = await ctx.ask.run(args, signal); return say(r.text, false, { structuredContent: r }); } catch (e) { return say((e as Error).message, true); }
  const e = (await ctx.sessions.open(ctx.session, ctx.user, { page: ctx.page })).engine;
  if (name === 'run_command') {
    const c = typeof args.command === 'string' && Object.hasOwn(e.commands, args.command) ? e.commands[args.command] : null;
    if (!c) return say(`没有命令 ${String(args.command ?? '')}。命令名见 run_command 的说明`, true);
    if (args.help === true) return say(JSON.stringify({ command: args.command, title: c.title, desc: c.desc, args: paramsText(c.params) }));
    name = args.command as string;
    args = (args.args ?? {}) as Record<string, unknown>;
    if (!args || typeof args !== 'object' || Array.isArray(args)) return say('args 应为 JSON 对象', true);
  }
  try {
    const r = await ctx.sessions.call(ctx.session, ctx.user, name, args, 'ai', { page: ctx.page });
    // 改完带上看板链接和发布状态：AI 要把草稿链接交给用户
    const board = e.commands[name]?.kind === 'edit' || name === 'open_dashboard' ? boardInfo(e, ctx.page) : undefined;
    return say(forModel(name, board && r && typeof r === 'object' && !Array.isArray(r) ? { ...r, board } : r));
  } catch (err) { return say(errorForModel(e, name, args, err), true); }
}

/** 处理一条 JSON-RPC 消息。返回 null 表示通知（不需要响应） */
export async function handleMcp(msg: RpcReq, ctx: McpContext): Promise<RpcRes | null> {
  const id = msg?.id ?? null, ok = (result: unknown): RpcRes => ({ jsonrpc: '2.0', id, result }), err = (code: number, message: string): RpcRes => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(-32600, '不是合法的 JSON-RPC 2.0 请求');
  if (msg.id === undefined) {
    if (msg.method === 'notifications/cancelled') running.get(`${ctx.session}:${msg.params?.requestId}`)?.abort();
    return null;
  }
  const p = msg.params ?? {};
  try {
    switch (msg.method) {
      case 'initialize': return ok({
        protocolVersion: MCP_VERSIONS.includes(p.protocolVersion) ? p.protocolVersion : MCP_VERSIONS[0],
        capabilities: { tools: { listChanged: true }, prompts: { listChanged: false }, resources: { listChanged: true, subscribe: false } },
        serverInfo: { name: 'anbi', title: '星图', version: ctx.version, description: '公司的数据看板和报表（ANBI）：查数、做报表、检查和核对数字，人和 AI 用的是同一张看板' },
        instructions: INSTRUCTIONS
      });
      case 'ping': return ok({});
      case 'tools/list': return ok(page(await mcpTools(ctx), 'tools', p.cursor));
      case 'tools/call': {
        const args = p.arguments ?? {};
        if (typeof p.name !== 'string') return err(-32602, '缺少工具名 name');
        if (p.name !== 'run_command' && !ctx.titles[p.name]) return err(-32602, `没有工具 ${p.name}`);
        if (!args || typeof args !== 'object' || Array.isArray(args)) return ok({ content: [{ type: 'text', text: '参数应为 JSON 对象' }], isError: true });
        const key = `${ctx.session}:${msg.id}`, stop = new AbortController();
        running.set(key, stop);
        try { return ok(await callTool(p.name, args, ctx, AbortSignal.any([stop.signal, ...(ctx.signal ? [ctx.signal] : [])]))); } finally { running.delete(key); }
      }
      case 'prompts/list': return ok(page(AI_PROMPTS.map(({ text: _t, args, ...x }) => ({ ...x, arguments: args })), 'prompts', p.cursor));
      case 'prompts/get': {
        const x = AI_PROMPTS.find(x => x.name === p.name), a = (p.arguments ?? {}) as Record<string, string>;
        if (!x) return err(-32602, `没有 prompt ${p.name}。可用：${AI_PROMPTS.map(x => x.name).join('、')}`);
        const lost = x.args.filter(k => k.required && !a[k.name]?.trim());
        if (lost.length) return err(-32602, `缺少参数 ${lost.map(k => `${k.name}（${k.description}）`).join('、')}`);
        return ok({ description: x.description, messages: [{ role: 'user', content: { type: 'text', text: x.text(a) } }] });
      }
      case 'resources/list': return ok(page(await resources(ctx), 'resources', p.cursor));
      case 'resources/templates/list': return ok(page([
        { uriTemplate: 'anbi://dataset/{id}', name: '数据集说明', description: '维度、指标口径和单位、日期范围', mimeType: 'application/json' },
        { uriTemplate: 'anbi://dashboard/{id}', name: '看板定义', description: '看板的完整配置和发布状态', mimeType: 'application/json' }
      ], 'resourceTemplates', p.cursor));
      case 'resources/read': {
        try { return ok({ contents: [{ uri: p.uri, mimeType: 'application/json', text: JSON.stringify(await readResource(String(p.uri), ctx)) }] }); }
        catch (e) { return err(e instanceof BIError && e.status === 400 ? -32002 : -32603, (e as Error).message); }
      }
      default: return err(-32601, `不支持的方法 ${msg.method}`);
    }
  } catch (e) {
    return err((e as { rpc?: number }).rpc ?? -32603, (e as Error).message);
  }
}

/**
 * GET /mcp 打开的事件流：看板、数据集有增减改名时通知 resources 变了；这个用户能用的命令变了（如改了编辑权限）时通知 tools 变了。
 * 客户端不开这个流也能正常用，只是要自己重新读清单。
 */
export function createMcpStreams(o: { repo: Repo; sessions: Sessions; every?: number }) {
  const live = new Map<ServerResponse, { user: User; tools: string }>(), names = async (u: User) => (await o.sessions.tools(u)).map(t => t.name).join();
  const tell = (res: ServerResponse, what: 'tools' | 'resources') => res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: `notifications/${what}/list_changed` })}\n\n`);
  // 连着改几次只通知一次
  let soon: NodeJS.Timeout | null = null;
  const off = o.repo.subscribe(ev => {
    if (soon || !live.size || !ev.keys.some(k => /^(menu|dashboard|published|dataset)/.test(k))) return;
    soon = setTimeout(() => { soon = null; for (const res of live.keys()) tell(res, 'resources'); }, 500);
  });
  const beat = setInterval(() => void Promise.all([...live].map(async ([res, x]) => {
    res.write(': ping\n\n');
    const now = await names(x.user).catch(() => x.tools);
    if (now !== x.tools) { x.tools = now; tell(res, 'tools'); }
  })), o.every ?? 25_000);
  beat.unref?.();
  return {
    async open(req: IncomingMessage, res: ServerResponse, user: User) {
      const tools = await names(user);
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(': ok\n\n');
      live.set(res, { user, tools });
      req.on('close', () => live.delete(res));
    },
    close() { off(); clearInterval(beat); if (soon) clearTimeout(soon); for (const res of live.keys()) res.end(); live.clear(); }
  };
}
