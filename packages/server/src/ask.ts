// 服务端问数：手机 App、其他系统把问题交给我们（MCP 的 ask 工具，或 POST /tools/ask），
// 由服务端用配置的模型、和页面助手同一套命令回答，并把回答用到的图生成分享链接（结果页）。对方用链接或 iframe 显示。
// 只读：问数会话不给修改类命令。数据按提问人的身份查（StarRocks 权限照常生效）。
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
// 只引对话循环：总入口还带着助手面板，会把 React 和图表库一起打进服务端
import { ASK_PROMPT, type Agent } from '@anbi/ai/agent';
import { BIError, embedCode, fail, type Engine, type Tool, type User } from '@anbi/core';
import type { LlmProxy } from './api';
import type { Sessions } from './sessions';
import { withCall } from './util';

export const ASK_TOOL: Tool & { title: string } = {
  name: 'ask', title: '问数',
  description: '用自然语言问数据问题，由 ANBI 系统自己的 AI 查数并回答。返回结论 text，以及结果页 shares（每项有 url 和 iframe 嵌入代码 embed；手机、电脑都能打开，打开时按打开人的权限实时查数）。追问时把上次返回的 conversation 传回来。',
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'string', description: '问题，如“今年华东各省销售额怎么样”' },
      conversation: { type: 'string', description: '接着上次的对话追问时，传上次返回的 conversation' },
      expires_days: { type: 'integer', minimum: 1, maximum: 3650, description: '结果页链接的有效天数，不传为永久有效' }
    },
    required: ['question']
  }
};

export interface AskResult {
  text: string;
  /** 追问时传回来 */
  conversation: string;
  shares: { title: string; url: string; embed: string; expires_at: string | null }[];
}

type Msg = { role: string; content: unknown };
/** 问数会话里存的东西：对话记录。换了模型接口格式后旧记录用不了，从头开始 */
interface Memory { protocol: LlmProxy['protocol']; history: Msg[] }
const MAX_HISTORY = 1_000_000;
/** 对话太长时从最早的一轮开始丢：只能从用户提问的地方断开，工具调用和结果要成对 */
function trim(h: Msg[]): Msg[] {
  const asks = h.flatMap((m, i) => (m.role === 'user' && (typeof m.content === 'string' || (Array.isArray(m.content) && !m.content.some((b: { type?: string }) => b.type === 'tool_result'))) ? [i] : []));
  let from = 0;
  while (from < h.length && JSON.stringify(h.slice(from)).length > MAX_HISTORY) from = asks.find(i => i > from) ?? h.length;
  return h.slice(from);
}

export function createAsk(o: { llm: LlmProxy; sessions: Sessions; timeout?: number }) {
  async function makeAgent(engine: Engine, user: User, req: IncomingMessage): Promise<Agent> {
    const x = o.llm, headers = x.headers?.(user, req), common = { system: ASK_PROMPT, headless: true, instructions: x.instructions };
    if (x.protocol === 'openai') {
      const { createOpenAIAgent } = await import('@anbi/ai/openai');
      return createOpenAIAgent(engine, { ...common, baseURL: x.upstream, model: x.model ?? fail('服务端没有配置模型名（llm.model）'), apiKey: x.apiKey, headers });
    }
    const { createClaudeAgent } = await import('@anbi/ai/claude');
    return createClaudeAgent(engine, { ...common, baseURL: x.upstream, apiKey: x.apiKey, model: x.model, fallbacks: x.fallbacks, defaultHeaders: headers });
  }

  async function ask(user: User, a: { question?: unknown; conversation?: unknown; expires_days?: unknown }, ctx: { req: IncomingMessage; page?: string }): Promise<AskResult> {
    const q = typeof a.question === 'string' ? a.question.trim() : '';
    if (!q || q.length > 2000) fail('question 需要 1–2000 字');
    const days = a.expires_days == null ? undefined : Number.isInteger(a.expires_days) && (a.expires_days as number) >= 1 && (a.expires_days as number) <= 3650 ? (a.expires_days as number) : fail('expires_days 应为 1–3650 的整数');
    // 对话编号由我们生成；传来的编号不认识（过期了）时用原编号从头开始
    const id = typeof a.conversation === 'string' && a.conversation ? (/^[\w-]{1,64}$/.test(a.conversation) ? a.conversation : fail('conversation 不正确，请原样传回上次返回的值')) : randomUUID();
    return withCall({ channel: 'ask' }, () => o.sessions.use(`ask:${id}`, user, { readonly: true, page: ctx.page, shareDays: days, taken: '这个对话属于其他用户' }, async s => {
      // 每次都新建助手：模型网关的请求头里可能带着这次请求的登录信息
      const agent = await makeAgent(s.engine, user, ctx.req), was = s.data as Memory | undefined, signal = AbortSignal.timeout(o.timeout ?? 180_000);
      if (was?.protocol === o.llm.protocol) agent.restore?.(was.history);
      const text = await agent.send(q, { signal }).catch((e: Error) => { throw e instanceof BIError ? e : new BIError(e.message, 502); });
      if (signal.aborted) throw new BIError('回答超时，请把问题问得具体一些再试', 504);
      s.data = { protocol: o.llm.protocol, history: trim((agent.history?.() ?? []) as Msg[]) } satisfies Memory;
      return { text, conversation: id, shares: s.shared.map(l => ({ title: l.title, url: l.url, embed: embedCode(l.url, l.title), expires_at: l.expiresAt })) };
    })).catch(e => { throw o.sessions.explain(e); });
  }

  return { ask };
}
export type Asker = ReturnType<typeof createAsk>;
