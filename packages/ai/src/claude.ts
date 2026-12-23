// Claude 适配器：Messages API + 手写工具循环（流式）。
// 为什么不用 SDK 的 tool runner：工具要在用户浏览器里按顺序执行、每一步都要记日志并能撤销，需要完全掌控循环。
// 部署：浏览器不保存 API Key。baseURL 指向公司的模型网关，由网关校验登录态并注入 Key。
import Anthropic from '@anthropic-ai/sdk';
import type { Engine } from '@anbi/core';
import { brainOf, engineToolset, MAX_HISTORY, recap, tooLong, turnContext, type Agent, type Memory, type SendOptions, type Turn } from './agent';

type Message = Anthropic.Beta.BetaMessageParam;
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ClaudeAgentOptions {
  /** 模型网关地址，如 /api/llm；直连 Anthropic 时不填 */
  baseURL?: string;
  /** 网关用的登录令牌（以 Authorization: Bearer 发送） */
  authToken?: string;
  /** 直连时的 API Key。不要在生产前端里放真实 Key */
  apiKey?: string;
  defaultHeaders?: Record<string, string>;
  /** 自行构造的客户端，传了就忽略上面的连接参数 */
  client?: Anthropic;
  /** 默认的模型。系统设置里填了的优先 */
  model?: string;
  /** 默认 medium：多步工具调用够用，延迟和费用适中 */
  effort?: Effort;
  maxTokens?: number;
  /** 一轮最多调用模型的次数 */
  maxSteps?: number;
  /** 模型拒答时由服务端自动换模型继续（server-side fallbacks）。网关不支持 beta 参数时设为 false */
  fallbacks?: boolean;
  /** 替换默认的系统提示词（页面助手用的 SYSTEM_PROMPT），如服务端问数用 ASK_PROMPT */
  system?: string;
  /** 服务端用：去掉只在界面上有意义的命令 */
  headless?: boolean;
  /** 接着之前的对话 */
  memory?: Memory;
  /** 对话超过这么多字符时换新的一段，只带文字摘要 */
  maxHistory?: number;
}

export function createClaudeAgent(engine: Engine, o: ClaudeAgentOptions = {}): Agent {
  const client = o.client ?? new Anthropic({
    baseURL: o.baseURL,
    authToken: o.authToken ?? null,
    // 走网关时不需要真实 Key，由网关替换
    apiKey: o.apiKey ?? (o.authToken ? null : 'via-gateway'),
    defaultHeaders: o.defaultHeaders,
    dangerouslyAllowBrowser: true
  });
  const toolset = engineToolset(engine, { headless: o.headless }), maxSteps = o.maxSteps ?? 16;
  const brain = () => { const b = brainOf(toolset.engine, 'anthropic', o); return { ...b, model: b.model ?? 'claude-opus-5-5' }; };
  let history = (o.memory?.messages ?? []) as Message[], turns: Turn[] = [...(o.memory?.turns ?? [])], by = o.memory?.by;

  return {
    get label() { return brain().model; },
    reset() { history = []; turns = []; },
    use: e => toolset.use(e),
    memory: () => ({ messages: history, turns: turns.slice(-20), by }),
    async send(text: string, ev: SendOptions = {}) {
      const { by: now } = brain();
      if ((by && by !== now) || JSON.stringify(history).length > (o.maxHistory ?? MAX_HISTORY)) history = [];
      by = now;
      const before = history, start = history.length, ask = (): Anthropic.Beta.BetaContentBlockParam[] => [{ type: 'text', text: `${history.length ? '' : recap(turns)}${turnContext(toolset.engine)}` }, { type: 'text', text }];
      history = [...history];
      // 上一轮在工具执行后被停止时，历史以 tool_result 结尾：新问题并进同一条用户消息
      const last = history.at(-1), turn = ask();
      // 本轮出错或中止时退回到本轮开始前，保证历史只追加、始终合法
      const rollback = () => { history = before; };
      if (last?.role === 'user' && Array.isArray(last.content)) history[start - 1] = { role: 'user', content: [...last.content, ...turn] };
      else history.push({ role: 'user', content: turn });
      let retries = 0, shrunk = false;
      try {
        for (let step = 0; step < maxSteps; step++) {
          // 每一步重新取：中间换了空间，说明、工具都跟着换，对话接着走
          const { model, system, by: at } = brain(), tools: Anthropic.Beta.BetaTool[] = toolset.tools().map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema, eager_input_streaming: true }));
          by = at;
          const stream = client.beta.messages.stream({
            model, max_tokens: o.maxTokens ?? 64000,
            system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
            tools, messages: history,
            thinking: { type: 'adaptive' },
            output_config: { effort: o.effort ?? 'medium' },
            ...(o.fallbacks !== false && { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const })
          }, { signal: ev.signal });
          stream.on('text', d => ev.onText?.(d));
          let msg: Anthropic.Beta.BetaMessage;
          try {
            msg = await stream.finalMessage();
            retries = 0;
          } catch (err) {
            // 之前的对话太长放不下：只带文字摘要，从头开始这一轮
            if (err instanceof Anthropic.APIError && tooLong(err.message) && before.length && step === 0 && !shrunk) { shrunk = true; history = []; history = [{ role: 'user', content: ask() }]; step--; continue; }
            // 工具参数没能解析、或连接中断：重发这一步；API 错误和用户中止直接抛出
            if (err instanceof Anthropic.APIError || ev.signal?.aborted || retries++ >= 2) throw err;
            continue;
          }
          if (msg.stop_reason === 'refusal') { rollback(); return '这个请求模型无法处理，请换一种说法。'; }
          if (msg.stop_reason === 'pause_turn') { history.push({ role: 'assistant', content: msg.content }); continue; }
          const uses = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
          const answer = msg.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map(b => b.text).join('');
          if (!uses.length) { history.push({ role: 'assistant', content: msg.content }); turns.push({ q: text, a: answer }); return answer; }
          // 参数在 max_tokens 或上下文上限处被截断时不能执行
          if (msg.stop_reason !== 'tool_use') { rollback(); throw new Error('回答过长被截断，请把任务拆小一些'); }
          history.push({ role: 'assistant', content: msg.content });
          // 按顺序执行（看板状态有先后依赖），结果放在同一条消息里返回
          const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
          for (const u of uses) {
            // 每个 tool_use 都要有对应的 tool_result；用户中途停止时其余的标记为未执行
            if (ev.signal?.aborted) { results.push({ type: 'tool_result', tool_use_id: u.id, content: '用户已停止，未执行', is_error: true }); continue; }
            const r = await toolset.run(u.name, u.input, ev.onStart);
            ev.onStep?.(r.step);
            results.push({ type: 'tool_result', tool_use_id: u.id, content: r.content, ...(r.isError && { is_error: true }) });
          }
          history.push({ role: 'user', content: results });
          if (ev.signal?.aborted) return '已停止。';
        }
        return `已执行 ${maxSteps} 步仍未完成，先停在这里。可以告诉我接下来做什么。`;
      } catch (err) {
        rollback();
        if (ev.signal?.aborted) return '已停止。';
        if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) throw new Error('模型服务认证失败，请检查网关配置或重新登录');
        if (err instanceof Anthropic.RateLimitError) throw new Error('模型服务繁忙，请稍后再试');
        if (err instanceof Anthropic.APIConnectionError || (err instanceof Anthropic.APIError && [502, 503, 504].includes(err.status ?? 0))) throw new Error('连不上模型服务，请检查网络或网关地址');
        if (err instanceof Anthropic.APIError && tooLong(err.message)) throw new Error('内容太多，模型放不下。请把问题问得具体一些，或新开一个对话');
        if (err instanceof Anthropic.APIError) throw new Error(`模型服务出错（${err.status ?? '未知'}）：${err.message}`);
        throw err;
      }
    }
  };
}
