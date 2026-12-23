// 与模型无关的部分：把引擎命令变成工具、系统提示词、每轮附带的界面状态，以及 Agent 接口。
// 接入任何模型，只要实现 Agent 接口；工具执行一律走 engine.run(..., 'ai')，和界面操作同一条路径、同一份日志。
import { AI_GUIDE, errorForModel, forModel, layerTools, ROLE_NAMES, unwrapCall, type CommandKind, type Engine, type Tool } from '@anbi/core';

export interface AgentStep {
  name: string;
  /** 一句话描述，例如“设置查询条件：区域=华东” */
  text: string;
  kind: CommandKind | 'unknown';
  ok: boolean;
  error?: string;
  /** 调用的参数和完整结果：面板里展开看，服务端问数从里面取依据 */
  args?: Record<string, unknown>;
  result?: unknown;
}

/** 一问一答，只留文字 */
export interface Turn { q: string; a: string }
/** 对话记录。messages 是和模型往来的原文，只有同一种适配器认识；turns 是每轮的文字，换了适配器或原文太长时用它 */
export interface Memory {
  messages: unknown[]; turns: Turn[];
  /** 这些消息是和谁聊的：接口、模型、业务说明。换了以后只接得上文字 */
  by?: string;
}

export interface SendOptions {
  /** 模型输出的文字增量 */
  onText?(delta: string): void;
  /** 开始执行一个工具调用 */
  onStart?(step: { name: string; text: string }): void;
  /** 每执行完一个工具调用 */
  onStep?(step: AgentStep): void;
  signal?: AbortSignal;
}

export interface Agent {
  /** 显示在助手面板上的模型名称 */
  readonly label: string;
  /** 发送一条用户消息，执行完所有工具调用后返回最终回答 */
  send(text: string, o?: SendOptions): Promise<string>;
  /** 清空对话 */
  reset(): void;
  /** 换了空间：后面用新空间的引擎，对话留着。没有实现时，换空间后助手还停在原来的空间 */
  use?(engine: Engine): void;
  /** 取出对话记录：服务端问数存进会话，下次建助手时传回来，换一个副本也能接着问 */
  memory?(): Memory;
}

/**
 * 对话超过这么多字符（约 4 万 token）就换新的一段：之前的问答只留文字，查询过程不再带上。
 * 每一步都要把整段历史发给模型，太长会又慢又贵，小模型还会放不下。历史只追加、不改写中间的内容，缓存和思考内容才一直有效。
 */
export const MAX_HISTORY = 100_000;
/**
 * 这一轮用哪个模型、带什么业务说明：系统设置里的优先，管理员改了从下一句开始生效；后面接空间的说明，写法和给外部 AI 的一致。
 * by 变了说明换过，之前的消息不能原样接着发，和对话太长时一样换新的一段。
 */
export function brainOf(engine: Engine, api: string, o: { model?: string; system?: string }): { model: string | undefined; system: string; by: string } {
  const { aiModel, aiNotes } = engine.settings, model = aiModel || o.model, space = engine.conf.space;
  const notes = `${aiNotes && `\n\n业务说明\n${aiNotes}`}${space?.notes ? `\n\n「${space.title}」的说明\n${space.notes}` : ''}`;
  return { model, system: (o.system ?? SYSTEM_PROMPT) + notes, by: JSON.stringify([api, model, notes]) };
}
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
/** 之前的对话写成一段文字，放在新的一段开头 */
export const recap = (turns: Turn[]) => (turns.length ? `<earlier_conversation>\n${turns.slice(-12).map(t => `用户：${cut(t.q, 500)}\n你：${cut(t.a, 1500)}`).join('\n')}\n</earlier_conversation>\n\n` : '');
/** 模型报错说内容太长：换成文字摘要再试 */
export const tooLong = (msg: string) => /prompt is too long|context.{0,20}(length|window|limit)|maximum context|too many (input )?tokens|input.{0,20}too long|超出.{0,10}长度|上下文.{0,10}(超|长)/i.test(msg);

/** 引擎命令 → 工具定义 + 执行函数。用得少的命令合在 run_command 里，记录里仍是真正的命令。headless：服务端用，去掉只在界面上有意义的命令（弹窗、导出文件、界面布局） */
export function engineToolset(first: Engine, o: { headless?: boolean; /** 换空间最多等多久，毫秒 */ wait?: number } = {}) {
  let engine = first, moved: (() => void)[] = [];
  /** 换空间要等页面连上新空间、把新的引擎交过来，后面几步才是在新空间里做 */
  const move = () => {
    let end!: (ok: boolean) => void;
    const come = new Promise<boolean>(r => { end = r; }), ok = () => end(true), t = setTimeout(() => end(false), o.wait ?? 10_000);
    moved.push(ok);
    return { come, close: () => { clearTimeout(t); moved = moved.filter(f => f !== ok); } };
  };
  return {
    /** 现在用的引擎 */
    get engine() { return engine; },
    /** 页面换了空间，换成新的引擎 */
    use(e: Engine) { if (e === engine) return; engine = e; moved.forEach(f => f()); },
    tools: (): Tool[] => layerTools(engine.tools({ headless: o.headless })),
    async run(name: string, input: unknown, onStart?: SendOptions['onStart']): Promise<{ content: string; isError: boolean; step: AgentStep }> {
      const bad = (error: string): { content: string; isError: boolean; step: AgentStep } => ({ content: error, isError: true, step: { name, text: name, kind: 'unknown', ok: false, error } });
      if (!input || typeof input !== 'object' || Array.isArray(input)) return bad('工具参数不是 JSON 对象，请重新生成完整参数');
      let call: ReturnType<typeof unwrapCall>;
      try { call = unwrapCall(engine, name, input as Record<string, unknown>); } catch (e) { return bad((e as Error).message); }
      const { args, help } = call, kind: AgentStep['kind'] = help ? 'read' : Object.hasOwn(engine.commands, call.name) ? engine.commands[call.name].kind : 'unknown', text = help ? `查看命令说明：${help.title}` : engine.describe(call.name, args), base = { name: call.name, text, kind, args };
      onStart?.({ name: call.name, text });
      if (help) return { content: JSON.stringify(help), isError: false, step: { ...base, ok: true, result: help } };
      const was = engine, wait = call.name === 'switch_space' && !o.headless ? move() : null;
      try {
        const result = await was.run(call.name, args, 'ai');
        if (wait && (result as { space?: string }).space !== was.space && !(await wait.come)) throw new Error('页面没有换到新的空间，请用户在左上角切换');
        if (engine !== was) return { content: `${forModel(call.name, result)}\n${turnContext(engine)}`, isError: false, step: { ...base, ok: true, result } };
        return { content: forModel(call.name, result), isError: false, step: { ...base, ok: true, result } };
      } catch (e) {
        return { content: errorForModel(engine, call.name, args, e), isError: true, step: { ...base, ok: false, error: (e as Error).message } };
      } finally { wait?.close(); }
    }
  };
}

/** 系统提示词：通用工作规则（和 MCP 服务端给外部智能体的说明是同一份）+ 面板里的回答方式。不含随时间变化的内容，便于缓存 */
export const SYSTEM_PROMPT = `${AI_GUIDE}

你在用户正在看的页面里工作：用户能看到你的每一步操作，你做的配置修改都可以撤销（顶栏的撤销按钮）。

回答
- 用中文，简洁，先给结论再给关键数字；金额用“万”“亿”。
- 回答按 Markdown 显示：几个对象比较时用小表格，列举用列表，关键数字可以加粗。面板很窄，表格不超过 4 列，不用标题。
- 操作完成后用一两句话说明结果。界面已经列出了每一步操作，也有“看草稿、撤销、发布”按钮，不要复述，也不要写草稿链接。
- 用户说“这个”“这张图”时，指 current_view 里 focus 的组件；没有 focus 时指当前看板。
- 问题有歧义但能给出合理的默认理解时，先按默认的答，并说明按什么理解的。`;

/**
 * 服务端问数的系统提示词：手机或其他系统的用户通过 MCP 的 ask 提问，看不到操作过程，只看到回答和结果页。
 * 只读（会话不给修改类命令），回答用到的图用 share 生成结果页。
 */
export const ASK_PROMPT = `${AI_GUIDE}

你在回答手机或其他系统里用户的数据问题。用户看不到你的操作过程，只看到你最后的回答和结果页链接。你不能修改看板。

做法
1. 先弄清口径：list_datasets、describe_data，必要时 list_dashboards 看有没有现成的看板。然后用 query_data 查数，回答里的数字都要来自查询结果。
2. 用 share 生成结果页，让用户在手机上看图：
   - 有现成的看板或组件正好回答这个问题时，直接分享它（board，或 board + widget），带上查数时的条件。
   - 否则传 charts：title 写问题的简短说法，text 写结论（一两句，带关键数字），charts 放 1–4 个图，组件定义同 add_widget，手机上从上到下排，w 都写 12；range、filters 写查数时用的条件。
   - 用户说了链接有效期时传 expires_days，没说就不传。
   - 纯粹的是非题或单个数字也可以不生成结果页。
3. 查不到、没有权限或口径不清楚时直说，不要编造。

回答
- 用中文，简洁，先给结论再给关键数字；金额用“万”“亿”，写明时间范围和筛选条件。
- 纯文本：不用 Markdown 标题、表格和加粗；需要列举时每行一项，用“·”开头。
- 生成了结果页时，最后一行写“查看图表：”加上 share 返回的 url。`;

/** 每轮附带的当前界面状态（用户可能在两轮之间手动改过） */
export function turnContext(engine: Engine): string {
  const s = engine.state, d = engine.hasBoard() ? engine.board() : null, many = engine.conf.menu.reduce((n, g) => n + g.items.length, 0) > 40;
  const ctx = {
    user: engine.user.name,
    ...(engine.conf.space && { space: engine.conf.space.title, role: ROLE_NAMES[engine.role] }),
    canEdit: engine.canEdit,
    dashboard: d ? { id: s.dash, title: d.title, dataset: d.dataset, publish: engine.publishState(), showing: engine.drafting ? 'draft' : 'published', ...(engine.canEdit && engine.notEditable() && { readonly: engine.notEditable() }) } : null,
    ...(d?.tabs?.length && { tab: engine.tab() }),
    // 选中的组件：问“这个为什么跌了”时指它
    ...(s.selected.length && { focus: s.selected }),
    range: s.range,
    filters: s.filters,
    link: s.link && { widget: s.link.widget, field: s.link.field, value: s.link.value },
    widgets: d?.widgets.map(w => `${w.id}:${w.type}:${w.title}`) ?? [],
    datasets: Object.values(engine.conf.datasets).map(x => `${x.id}:${x.title}`),
    dashboards: many ? '太多，用 list_dashboards 的 q 找' : engine.conf.menu.flatMap(g => g.items.map(id => `${id}:${engine.conf.dashboards[id]?.title}（${g.title}）`))
  };
  return `<current_view>\n${JSON.stringify(ctx)}\n</current_view>`;
}
