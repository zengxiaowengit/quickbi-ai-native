// MCP（Model Context Protocol）服务端，Streamable HTTP 传输、JSON 响应模式。
// Claude Code 等客户端连上 /api/mcp 后，就能用和界面同一批命令查数、建看板、改配置、查历史、回滚。
// 只实现工具相关的方法：initialize、tools/list、tools/call、ping。
import { AI_GUIDE, type Tool, type User } from '@dc-bi/core';
import type { AskResult } from './ask';
import type { Sessions } from './sessions';

export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MAX_TEXT = 60_000;

interface RpcReq { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: any }
type RpcRes = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

const DESTRUCTIVE = /^(delete_|remove_|restore_release)/;
/** 给工具加上提示：只读、会删除东西、可重复执行 */
export function mcpTool(t: Tool, kind: string | undefined, title: string | undefined) {
  return {
    name: t.name, title, description: t.description, inputSchema: t.inputSchema,
    annotations: { title, readOnlyHint: kind === 'read', destructiveHint: kind === 'edit' && DESTRUCTIVE.test(t.name), idempotentHint: kind === 'read' || kind === 'view', openWorldHint: false }
  };
}

/** 处理一条 JSON-RPC 消息。返回 null 表示通知（不需要响应） */
export async function handleMcp(msg: RpcReq, ctx: {
  user: User; session: string; sessions: Sessions; titles: Record<string, { kind: string; title: string }>; version: string; page?: string;
  /** 服务端问数（配置了模型时才有） */
  ask?: { tool: Tool & { title: string }; run(args: Record<string, unknown>): Promise<AskResult> };
}): Promise<RpcRes | null> {
  const id = msg?.id ?? null, ok = (result: unknown): RpcRes => ({ jsonrpc: '2.0', id, result }), err = (code: number, message: string): RpcRes => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(-32600, '不是合法的 JSON-RPC 2.0 请求');
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case 'initialize': {
      const want = msg.params?.protocolVersion;
      return ok({
        protocolVersion: MCP_VERSIONS.includes(want) ? want : MCP_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'dc-bi', title: '数据可视化', version: ctx.version },
        instructions: AI_GUIDE
      });
    }
    case 'ping': return ok({});
    case 'tools/list': {
      const tools = await ctx.sessions.tools(ctx.user);
      return ok({ tools: [...(ctx.ask ? [mcpTool(ctx.ask.tool, 'read', ctx.ask.tool.title)] : []), ...tools.map(t => mcpTool(t, ctx.titles[t.name]?.kind, ctx.titles[t.name]?.title))] });
    }
    case 'tools/call': {
      const name = msg.params?.name, args = msg.params?.arguments ?? {};
      if (typeof name !== 'string') return err(-32602, '缺少工具名 name');
      if (!ctx.titles[name]) return err(-32602, `没有工具 ${name}`);
      if (!args || typeof args !== 'object' || Array.isArray(args)) return ok({ content: [{ type: 'text', text: '参数应为 JSON 对象' }], isError: true });
      // 问数：文字给模型和只能显示文字的客户端；structuredContent 给要自己取链接、嵌入结果页的程序
      if (name === 'ask' && ctx.ask) {
        try {
          const r = await ctx.ask.run(args);
          return ok({ content: [{ type: 'text', text: r.text }], structuredContent: r, isError: false });
        } catch (e) {
          return ok({ content: [{ type: 'text', text: (e as Error).message }], isError: true });
        }
      }
      try {
        const r = await ctx.sessions.call(ctx.session, ctx.user, name, args, 'ai', { page: ctx.page });
        let text = JSON.stringify(r ?? { ok: true });
        if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT) + '…（结果过长已截断，请缩小查询范围）';
        return ok({ content: [{ type: 'text', text }], isError: false });
      } catch (e) {
        return ok({ content: [{ type: 'text', text: (e as Error).message }], isError: true });
      }
    }
    default:
      return err(-32601, `不支持的方法 ${msg.method}`);
  }
}
