// 服务端问数：手机 App、其他系统把问题交给我们（MCP 的 ask 工具，或 POST /tools/ask），
// 由服务端用配置的模型、和页面助手同一套命令回答，并把回答用到的图生成分享链接（结果页）。对方用链接或 iframe 显示。
// 只读：问数会话不给修改类命令。数据按提问人的身份查（StarRocks 权限照常生效）。
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { ASK_PROMPT, type Agent, type AgentStep, type Turn } from '@anbi/ai';
import { BIError, embedCode, fail, filterText, type Engine, type Filter, type Range, type Tool, type User } from '@anbi/core';
import type { LlmProxy } from './api';
import type { Repo } from './repo';
import type { Sessions } from './sessions';

const str = (description: string) => ({ type: 'string', description }), strs = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
export const ASK_TOOL: Tool & { outputSchema: object } = {
  name: 'ask', title: '问数', level: 'read',
  description: '用自然语言问数据问题，由 ANBI 系统自己的 AI 查数并回答。返回结论 text、依据 basis（数据集、时间范围、条件、指标）和结果页 shares（每项有 url 和 iframe 嵌入代码 embed；手机、电脑都能打开，打开时按打开人的权限实时查数）。追问时把上次返回的 conversation 传回来。',
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'string', description: '问题，如“今年华东各省销售额怎么样”' },
      conversation: { type: 'string', description: '接着上次的对话追问时，传上次返回的 conversation' },
      expires_days: { type: 'integer', minimum: 1, maximum: 3650, description: '结果页链接的有效天数，不传为永久有效' },
      timeout_seconds: { type: 'integer', minimum: 10, maximum: 600, description: '最多等多久，默认 180 秒' }
    },
    required: ['question']
  },
  // 给程序对接用：字段只会增加，不会改名或去掉
  outputSchema: {
    type: 'object',
    properties: {
      text: str('结论，纯文字'), conversation: str('追问时传回来'), turn: { type: 'integer', description: '这个对话的第几轮，从 1 开始' },
      basis: {
        type: 'array', description: '回答依据，每查一次数一项；没有查数时为空数组',
        items: {
          type: 'object',
          properties: {
            dataset: str('数据集 id'), title: str('数据集名称'), board: str('来自看板上的组件时：看板 / 组件'), from: str('开始日期'), to: str('结束日期'),
            filters: strs('条件，如“区域=华东”'), dims: strs('按什么分组'), measures: strs('指标'), rows: { type: 'integer', description: '查到几行' }, notes: strs('需要注意的，如某个指标没有出数的原因')
          },
          required: ['dataset', 'title', 'from', 'to', 'filters', 'dims', 'measures', 'rows', 'notes']
        }
      },
      shares: { type: 'array', description: '结果页', items: { type: 'object', properties: { title: str('标题'), url: str('打开的链接'), embed: str('iframe 嵌入代码'), expires_at: { type: ['string', 'null'], description: '到期时间，null 为永久有效' } }, required: ['title', 'url', 'embed', 'expires_at'] } }
    },
    required: ['text', 'conversation', 'turn', 'basis', 'shares']
  }
};

/** 回答用到的一次查询 */
export interface AskBasis { dataset: string; title: string; board?: string; from: string; to: string; filters: string[]; dims: string[]; measures: string[]; rows: number; notes: string[] }
export interface AskResult {
  text: string;
  /** 追问时传回来 */
  conversation: string;
  turn: number;
  basis: AskBasis[];
  shares: { title: string; url: string; embed: string; expires_at: string | null }[];
}

/** 从执行过的步骤里取依据：查了哪个数据集、什么时间、什么条件。同样的查询只算一次 */
function basisOf(e: Engine, steps: AgentStep[]): AskBasis[] {
  const out = new Map<string, AskBasis>();
  for (const { name, ok, args: a = {}, result } of steps) {
    if (!ok || !['query_data', 'query_detail', 'get_widget_data'].includes(name)) continue;
    const r = result as { range?: Range; rows?: unknown[]; total?: number; notes?: string[] }, w = typeof a.widget === 'string' ? e.board().widgets.find(x => x.id === a.widget) : undefined;
    const ds = w ? e.dsOf(w) : e.dataset((a.dataset as string | undefined) ?? (e.hasBoard() ? e.board().dataset : undefined)), here = !a.dataset || (e.hasBoard() && a.dataset === e.board().dataset);
    const fs = w ? [...e.conditions(w).filters, ...((a.filters as Filter[] | undefined) ?? [])] : (a.filters as Filter[] | undefined) ?? (here ? e.state.filters : []), range = r.range ?? (w ? e.conditions(w).range : e.state.range), label = (k: string) => e.label(k, ds);
    const b: AskBasis = {
      dataset: ds.id, title: ds.title, ...(w && { board: `${e.board().title} / ${w.title}` }), from: range.from, to: range.to, filters: fs.map(f => filterText(e, [f], ds)),
      dims: ((w?.dims ?? a.dims ?? []) as string[]).map(label), measures: ((w?.measures ?? a.measures ?? []) as string[]).map(label), rows: r.total ?? r.rows?.length ?? 0, notes: r.notes ?? []
    };
    out.set(JSON.stringify({ ...b, rows: 0 }), b);
  }
  return [...out.values()];
}

/** 对话。空闲一阵后助手和引擎会回收，只留文字，再追问时接着文字往下聊 */
interface Conversation { user: string; turn: number; turns: Turn[]; engine?: Engine; agent?: Agent; last: number; queue: Promise<unknown> }
/** 文字留多久、最多留多少个对话 */
const KEEP = 86_400_000, MAX_CONVS = 2000;

export function createAsk(o: { llm: LlmProxy; sessions: Sessions; repo: Repo; ttl?: number; timeout?: number }) {
  const convs = new Map<string, Conversation>(), ttl = o.ttl ?? 1_800_000;
  const timer = setInterval(() => {
    const t = Date.now();
    for (const [id, c] of convs) if (t - c.last > KEEP) convs.delete(id); else if (t - c.last > ttl) { delete c.agent; delete c.engine; }
  }, 60_000);
  timer.unref?.();

  async function makeAgent(engine: Engine, user: User, req: IncomingMessage, history: Turn[]): Promise<Agent> {
    const x = o.llm, headers = x.headers?.(user, req), common = { system: ASK_PROMPT, headless: true, instructions: x.instructions, history };
    if (x.protocol === 'openai') {
      const { createOpenAIAgent } = await import('@anbi/ai/openai');
      return createOpenAIAgent(engine, { ...common, baseURL: x.upstream, model: x.model ?? fail('服务端没有配置模型名（llm.model）'), apiKey: x.apiKey, headers });
    }
    const { createClaudeAgent } = await import('@anbi/ai/claude');
    return createClaudeAgent(engine, { ...common, baseURL: x.upstream, apiKey: x.apiKey, model: x.model, fallbacks: x.fallbacks, defaultHeaders: headers });
  }

  async function ask(user: User, a: { question?: unknown; conversation?: unknown; expires_days?: unknown; timeout_seconds?: unknown }, ctx: { req: IncomingMessage; page?: string; signal?: AbortSignal }): Promise<AskResult> {
    const q = typeof a.question === 'string' ? a.question.trim() : '';
    if (!q || q.length > 2000) fail('question 需要 1–2000 字');
    const int = (k: 'expires_days' | 'timeout_seconds', min: number, max: number) => { const v = a[k]; return v == null ? undefined : Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : fail(`${k} 应为 ${min}–${max} 的整数`); };
    const days = int('expires_days', 1, 3650), wait = int('timeout_seconds', 10, 600);
    let id = typeof a.conversation === 'string' && a.conversation ? a.conversation : '', c = id ? convs.get(id) : undefined;
    if (c && c.user !== user.id) throw new BIError('这个对话属于其他用户', 403);
    if (!c) {
      id = randomUUID();
      if (convs.size >= MAX_CONVS) convs.delete([...convs].sort((x, y) => x[1].last - y[1].last)[0][0]);
      convs.set(id, c = { user: user.id, turn: 0, turns: [], last: 0, queue: Promise.resolve() });
    }
    c.last = Date.now();
    const conv = c, limit = AbortSignal.timeout(wait ? wait * 1000 : o.timeout ?? 180_000), signal = AbortSignal.any([limit, ...(ctx.signal ? [ctx.signal] : [])]);
    // 超时和取消要分开说：超时是问题太大，取消是对方自己停的
    const stopped = () => { if (limit.aborted) throw new BIError('回答超时，请把问题问得具体一些再试', 504); if (signal.aborted) throw new BIError('已取消', 499); };
    const job = conv.queue.then(async () => {
      stopped();
      const s = await o.sessions.open(`ask:${id}`, user, { readonly: true, page: ctx.page, shareDays: days });
      // 会话空闲太久被回收过，引擎换了：重新建一个助手，接着之前的文字
      if (!conv.agent || conv.engine !== s.engine) { conv.agent = await makeAgent(s.engine, user, ctx.req, conv.turns); conv.engine = s.engine; }
      const from = s.shared.length, steps: AgentStep[] = [];
      if ((await o.repo.revision()) > s.engine.revision) await s.engine.sync();
      const text = await conv.agent.send(q, { signal, onStep: x => steps.push(x) });
      stopped();
      conv.turns = [...conv.turns, { q, a: text }].slice(-20);
      conv.last = Date.now();
      return {
        text, conversation: id, turn: ++conv.turn, basis: basisOf(s.engine, steps),
        shares: s.shared.slice(from).map(l => ({ title: l.title, url: l.url, embed: embedCode(l.url, l.title), expires_at: l.expiresAt }))
      };
    });
    conv.queue = job.catch(() => {});
    return job;
  }

  return { ask, close() { clearInterval(timer); convs.clear(); } };
}
export type Asker = ReturnType<typeof createAsk>;
