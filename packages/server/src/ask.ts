// 服务端问数：手机 App、其他系统把问题交给我们（MCP 的 ask 工具，或 POST /tools/ask），
// 由服务端用配置的模型、和页面助手同一套命令回答，并把回答用到的图生成分享链接（结果页）。对方用链接或 iframe 显示。
// 只读：问数会话不给修改类命令。数据按提问人的身份查（StarRocks 权限照常生效）。
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { ASK_PROMPT, type Agent } from '@dc-bi/ai';
import { BIError, embedCode, fail, type Engine, type Tool, type User } from '@dc-bi/core';
import type { LlmProxy } from './api';
import type { Repo } from './repo';
import type { Sessions } from './sessions';

export const ASK_TOOL: Tool & { title: string } = {
  name: 'ask', title: '问数',
  description: '用自然语言问数据问题，由数据可视化系统自己的 AI 查数并回答。返回结论 text，以及结果页 shares（每项有 url 和 iframe 嵌入代码 embed；手机、电脑都能打开，打开时按打开人的权限实时查数）。追问时把上次返回的 conversation 传回来。',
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

interface Conversation { user: string; engine: Engine; agent: Agent; last: number; queue: Promise<unknown> }

export function createAsk(o: { llm: LlmProxy; sessions: Sessions; repo: Repo; ttl?: number; timeout?: number }) {
  const convs = new Map<string, Conversation>(), ttl = o.ttl ?? 1_800_000;
  const timer = setInterval(() => { const t = Date.now(); for (const [id, c] of convs) if (t - c.last > ttl) convs.delete(id); }, 60_000);
  timer.unref?.();

  async function makeAgent(engine: Engine, user: User, req: IncomingMessage): Promise<Agent> {
    const x = o.llm, headers = x.headers?.(user, req), common = { system: ASK_PROMPT, headless: true, instructions: x.instructions };
    if (x.protocol === 'openai') {
      const { createOpenAIAgent } = await import('@dc-bi/ai/openai');
      return createOpenAIAgent(engine, { ...common, baseURL: x.upstream, model: x.model ?? fail('服务端没有配置模型名（llm.model）'), apiKey: x.apiKey, headers });
    }
    const { createClaudeAgent } = await import('@dc-bi/ai/claude');
    return createClaudeAgent(engine, { ...common, baseURL: x.upstream, apiKey: x.apiKey, model: x.model, fallbacks: x.fallbacks, defaultHeaders: headers });
  }

  async function ask(user: User, a: { question?: unknown; conversation?: unknown; expires_days?: unknown }, ctx: { req: IncomingMessage; page?: string }): Promise<AskResult> {
    const q = typeof a.question === 'string' ? a.question.trim() : '';
    if (!q || q.length > 2000) fail('question 需要 1–2000 字');
    const days = a.expires_days == null ? undefined : Number.isInteger(a.expires_days) && (a.expires_days as number) >= 1 && (a.expires_days as number) <= 3650 ? (a.expires_days as number) : fail('expires_days 应为 1–3650 的整数');
    let id = typeof a.conversation === 'string' && a.conversation ? a.conversation : '', c = id ? convs.get(id) : undefined;
    if (c && c.user !== user.id) throw new BIError('这个对话属于其他用户', 403);
    if (!c) id = randomUUID();
    const s = await o.sessions.open(`ask:${id}`, user, { readonly: true, page: ctx.page, shareDays: days });
    // 会话空闲太久被回收过，引擎换了：重新建一个助手（之前的对话不再保留）
    if (!c || c.engine !== s.engine) convs.set(id, c = { user: user.id, engine: s.engine, agent: await makeAgent(s.engine, user, ctx.req), last: 0, queue: Promise.resolve() });
    c.last = Date.now();
    const conv = c, job = conv.queue.then(async () => {
      const from = s.shared.length, signal = AbortSignal.timeout(o.timeout ?? 180_000);
      if ((await o.repo.revision()) > s.engine.revision) await s.engine.sync();
      const text = await conv.agent.send(q, { signal });
      if (signal.aborted) throw new BIError('回答超时，请把问题问得具体一些再试', 504);
      return { text, conversation: id, shares: s.shared.slice(from).map(l => ({ title: l.title, url: l.url, embed: embedCode(l.url, l.title), expires_at: l.expiresAt })) };
    });
    conv.queue = job.catch(() => {});
    return job;
  }

  return { ask, close() { clearInterval(timer); convs.clear(); } };
}
export type Asker = ReturnType<typeof createAsk>;
