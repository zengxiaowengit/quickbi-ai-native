// OpenAI 兼容适配器：Chat Completions 接口 + 手写工具循环（流式）。
// 通义千问、DeepSeek、智谱 GLM、Kimi、豆包、vLLM、Ollama 以及大多数公司模型网关都提供这个格式，接哪家只换地址和模型名。
// 不依赖任何 SDK，只用 fetch。部署同 Claude 适配器：浏览器不保存 Key，baseURL 指向本服务的 /llm 转发或公司网关。
import type { Engine } from '@anbi/core';
import { brainOf, engineToolset, MAX_HISTORY, recap, tooLong, turnContext, type Agent, type Memory, type SendOptions, type Turn } from './agent';

export interface OpenAIAgentOptions {
  /** 接口地址，请求发到 <baseURL>/chat/completions。如 ./api/llm、https://dashscope.aliyuncs.com/compatible-mode/v1 */
  baseURL: string;
  /** 默认的模型名，如 qwen-plus、deepseek-chat、glm-4.6。系统设置里填了的优先 */
  model?: string;
  /** 以 Authorization: Bearer 发送。走本服务转发或网关时不填，不要在生产前端里放真实 Key */
  apiKey?: string;
  headers?: Record<string, string>;
  /** 一轮最多调用模型的次数 */
  maxSteps?: number;
  /** 原样并进请求体的参数，放各家特有的开关，如 { enable_thinking: false }、{ max_tokens: 8000 } */
  extraBody?: Record<string, unknown>;
  /** 替换默认的系统提示词（页面助手用的 SYSTEM_PROMPT），如服务端问数用 ASK_PROMPT */
  system?: string;
  /** 服务端用：去掉只在界面上有意义的命令 */
  headless?: boolean;
  /** 接着之前的对话 */
  memory?: Memory;
  /** 对话超过这么多字符时换新的一段，只带文字摘要。模型上下文小的调低 */
  maxHistory?: number;
  /** 测试或自定义网络层时替换 */
  fetch?: typeof fetch;
}

type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type Message =
  | { role: 'system' | 'user'; content: string }
  // reasoning_content：模型返回了就原样带回（DeepSeek 思考模式配合工具调用时要求带回，其他家忽略）
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[]; reasoning_content?: string }
  | { role: 'tool'; tool_call_id: string; content: string };

/** 模型服务返回的错误（HTTP 状态码不是 2xx，或流里给了 error） */
class LlmError extends Error { constructor(readonly status: number, message: string) { super(message); } }

export function createOpenAIAgent(engine: Engine, o: OpenAIAgentOptions): Agent {
  const url = `${o.baseURL.replace(/\/+$/, '')}/chat/completions`, doFetch = o.fetch ?? globalThis.fetch.bind(globalThis);
  const toolset = engineToolset(engine, { headless: o.headless }), maxSteps = o.maxSteps ?? 16;
  const brain = () => brainOf(toolset.engine, 'openai', o);
  let history = (o.memory?.messages ?? []) as Message[], turns: Turn[] = [...(o.memory?.turns ?? [])], by = o.memory?.by;

  /** 调一次模型：流式读回文字和工具调用 */
  async function complete(model: string, messages: Message[], ev: SendOptions) {
    const tools = toolset.tools().map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
    const r = await doFetch(url, {
      method: 'POST', signal: ev.signal,
      headers: { 'content-type': 'application/json', ...(o.apiKey && { authorization: `Bearer ${o.apiKey}` }), ...o.headers },
      body: JSON.stringify({ model, messages, tools, stream: true, ...o.extraBody })
    });
    if (!r.ok || !r.body) throw new LlmError(r.status, errorText(await r.text().catch(() => '')) || r.statusText);
    let text = '', reasoning = '', finish = '';
    const calls: ToolCall[] = [];
    for await (const data of sseData(r.body)) {
      if (data === '[DONE]') break;
      let chunk: any;
      try { chunk = JSON.parse(data); } catch { continue; }
      if (chunk.error) throw new LlmError(200, errorText(chunk));
      const c = chunk.choices?.[0];
      if (!c) continue;
      const d = c.delta ?? {};
      if (typeof d.content === 'string' && d.content) { text += d.content; ev.onText?.(d.content); }
      if (typeof d.reasoning_content === 'string') reasoning += d.reasoning_content;
      for (const t of d.tool_calls ?? []) {
        // 按 index 拼接参数片段；个别服务不给 index 时按 id 找，找不到就是新的调用
        const i = typeof t.index === 'number' ? t.index : t.id ? calls.findIndex(x => x.id === t.id) : calls.length - 1;
        const x = (calls[i < 0 ? calls.length : i] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (t.id) x.id = t.id;
        if (t.function?.name) x.function.name += t.function.name;
        if (t.function?.arguments) x.function.arguments += t.function.arguments;
      }
      if (c.finish_reason) finish = c.finish_reason;
    }
    const tool_calls = calls.filter(Boolean).map((x, i) => ({ ...x, id: x.id || `call_${i}` }));
    return { text, reasoning, finish, tool_calls };
  }

  return {
    get label() { return brain().model ?? '还没有选模型'; },
    reset() { history = []; turns = []; },
    use: e => toolset.use(e),
    memory: () => ({ messages: history, turns: turns.slice(-20), by }),
    async send(text: string, ev: SendOptions = {}) {
      const { model: has, by: now } = brain();
      if (!has) throw new Error('还没有选模型，请管理员在系统设置里填写模型名');
      if ((by && by !== now) || JSON.stringify(history).length > (o.maxHistory ?? MAX_HISTORY)) history = [];
      by = now;
      const before = history, ask = () => ({ role: 'user' as const, content: `${history.length ? '' : recap(turns)}${turnContext(toolset.engine)}\n\n${text}` });
      // 本轮出错或中止时退回到本轮开始前，保证历史只追加、始终合法
      const rollback = () => { history = before; };
      history = [...history, ask()];
      let retries = 0, shrunk = false;
      try {
        for (let step = 0; step < maxSteps; step++) {
          // 每一步重新取：中间换了空间，说明跟着换，对话接着走
          const { model, system, by: at } = brain();
          by = at;
          let m: Awaited<ReturnType<typeof complete>>;
          try {
            m = await complete(model!, [{ role: 'system', content: system }, ...history], ev);
            retries = 0;
          } catch (err) {
            // 之前的对话太长放不下：只带文字摘要，从头开始这一轮
            if (err instanceof LlmError && tooLong(err.message) && before.length && step === 0 && !shrunk) { shrunk = true; history = []; history = [ask()]; step--; continue; }
            // 流读到一半断了：重发这一步；服务返回的错误和用户中止直接抛出
            if (err instanceof LlmError || ev.signal?.aborted || retries++ >= 2) throw err;
            continue;
          }
          const msg: Message = { role: 'assistant', content: m.text || null, ...(m.tool_calls.length && { tool_calls: m.tool_calls }), ...(m.reasoning && { reasoning_content: m.reasoning }) };
          if (m.finish === 'content_filter') { rollback(); return '这个请求模型无法处理，请换一种说法。'; }
          if (!m.tool_calls.length) { history.push(msg); turns.push({ q: text, a: m.text }); return m.text; }
          // 参数在长度上限处被截断时不能执行
          if (m.finish === 'length') { rollback(); throw new Error('回答过长被截断，请把任务拆小一些'); }
          history.push(msg);
          // 按顺序执行（看板状态有先后依赖）；每个调用都要有对应的结果，用户中途停止时其余的标记为未执行
          for (const c of m.tool_calls) {
            if (ev.signal?.aborted) { history.push({ role: 'tool', tool_call_id: c.id, content: '用户已停止，未执行' }); continue; }
            let input: unknown;
            try { input = JSON.parse(c.function.arguments || '{}'); } catch { input = undefined; }
            const r = await toolset.run(c.function.name, input, ev.onStart);
            ev.onStep?.(r.step);
            history.push({ role: 'tool', tool_call_id: c.id, content: r.isError ? `出错：${r.content}` : r.content });
          }
          if (ev.signal?.aborted) return '已停止。';
        }
        return `已执行 ${maxSteps} 步仍未完成，先停在这里。可以告诉我接下来做什么。`;
      } catch (err) {
        rollback();
        if (ev.signal?.aborted) return '已停止。';
        if (err instanceof LlmError) {
          if (err.status === 401 || err.status === 403) throw new Error('模型服务认证失败，请检查网关配置或重新登录');
          if (err.status === 429) throw new Error('模型服务繁忙，请稍后再试');
          if ([502, 503, 504].includes(err.status)) throw new Error('连不上模型服务，请检查网络或网关地址');
          if (tooLong(err.message)) throw new Error('内容太多，模型放不下。请把问题问得具体一些，或新开一个对话');
          throw new Error(`模型服务出错（${err.status}）：${err.message}`);
        }
        if (err instanceof TypeError) throw new Error('连不上模型服务，请检查网络或网关地址');
        throw err;
      }
    }
  };
}

/** 从错误响应里取出说明：{ error: { message } }、{ error: "..." }、{ message } 或原文 */
function errorText(body: string | Record<string, any>): string {
  let j: any = body;
  if (typeof body === 'string') { try { j = JSON.parse(body); } catch { return body.slice(0, 300); } }
  const e = j?.error ?? j;
  return String((typeof e === 'string' ? e : e?.message ?? j?.message) ?? '').slice(0, 300);
}

/** 逐条读出 SSE 的 data 内容（多行 data 按规范用换行拼接） */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader(), dec = new TextDecoder();
  let buf = '', data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buf += done ? dec.decode() : dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (!line) { if (data.length) yield data.join('\n'); data = []; }
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (done) break;
    }
    if (buf.startsWith('data:')) data.push(buf.slice(5).replace(/^ /, ''));
    if (data.length) yield data.join('\n');
  } finally { reader.releaseLock(); }
}
