// 一段对话：存在面板外面，按助手存。换空间时面板跟着引擎重新建，对话和正在进行的回答都留着。
import type { Engine, Patch } from '@anbi/core';
import type { Agent, AgentStep } from './agent';
import { followUps } from './panel';

export type Part = { t: 'text'; text: string } | { t: 'steps'; steps: AgentStep[] };
export interface ChatTurn {
  id: number; ask: string; parts: Part[];
  /** 正在执行的一步 */
  doing?: string;
  error?: string; stopped?: boolean; done: boolean;
  /** 这一轮改过的看板，和它所在的空间 */
  board?: string; space?: string;
  next?: string[];
}
export interface ChatState { turns: ChatTurn[]; busy: boolean; /** 能撤销的是哪一轮、撤到哪里、几处修改 */ undoable: { id: number; from: Patch | undefined; n: number } | null }
export const EMPTY: ChatState = { turns: [], busy: false, undoable: null };
/** 最多留这么多轮，再早的不显示 */
const MAX_TURNS = 50;

export class Chat {
  state = EMPTY;
  private subs = new Set<() => void>(); private ctl?: AbortController; private engine?: Engine; private off?: () => void;
  constructor(private agent: Agent) {}
  on = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  get = () => this.state;
  set(x: Partial<ChatState>) { this.state = { ...this.state, ...x }; this.subs.forEach(f => f()); }

  /** 面板建好时调用。换了空间就换成新空间的引擎，助手跟着用新空间的说明和看板 */
  use(e: Engine) {
    if (e === this.engine) return;
    this.off?.(); this.engine = e;
    // 用户在 AI 之后又手动改过看板，就不再提供“撤销这一轮”，免得把用户的修改一起撤掉
    this.off = e.on(type => { if (type === 'edited' && !this.state.busy) this.set({ undoable: null }); });
    // 撤销记录在原来的空间里，这里撤不了
    if (this.state.undoable) this.set({ undoable: null });
    this.agent.use?.(e);
  }
  stop() { this.ctl?.abort(); }
  reset() { this.stop(); this.agent.reset(); this.set({ turns: [], undoable: null }); }

  async send(ask: string) {
    const start = this.engine;
    if (!start || this.state.busy) return;
    const id = Date.now(), ctl = (this.ctl = new AbortController()), steps: AgentStep[] = [], top = start.undoStack.at(-1);
    let since = '';
    const patch = (f: (t: ChatTurn) => Partial<ChatTurn>) => this.set({ turns: this.state.turns.map(t => (t.id === id ? { ...t, ...f(t) } : t)) });
    const addText = (d: string) => patch(t => { const last = t.parts.at(-1); return { parts: last?.t === 'text' ? [...t.parts.slice(0, -1), { t: 'text', text: last.text + d }] : [...t.parts, { t: 'text', text: d }] }; });
    const addStep = (s: AgentStep) => patch(t => { const last = t.parts.at(-1); return { doing: undefined, parts: last?.t === 'steps' ? [...t.parts.slice(0, -1), { t: 'steps', steps: [...last.steps, s] }] : [...t.parts, { t: 'steps', steps: [s] }] }; });
    this.set({ busy: true, turns: [...this.state.turns.map(t => (t.next ? { ...t, next: undefined } : t)), { id, ask, parts: [], done: false }].slice(-MAX_TURNS) });
    try {
      const answer = await this.agent.send(ask, {
        signal: ctl.signal,
        onText: d => { since += d; addText(d); },
        onStart: s => patch(() => ({ doing: s.text })),
        onStep: s => { since = ''; steps.push(s); addStep(s); }
      });
      // 没有流式输出过的结论补在最后；停止另外显示
      if (answer && !ctl.signal.aborted && answer.trim() !== since.trim()) addText((since ? '\n\n' : '') + answer);
    } catch (err) {
      patch(() => ({ error: (err as Error).message }));
    } finally {
      // 这一轮里换过空间的，只看新空间里的修改
      const e = this.engine!, from = e === start ? top : undefined, made = e.undoStack.length - (from ? e.undoStack.lastIndexOf(from) + 1 : 0), edited = steps.some(s => s.ok && s.kind === 'edit' && s.name !== 'undo' && s.name !== 'redo') && made > 0;
      patch(() => ({ done: true, doing: undefined, stopped: ctl.signal.aborted, ...(edited && e.hasBoard() && { board: e.state.dash, space: e.space }), ...(!ctl.signal.aborted && { next: followUps(e, steps) }) }));
      // 这一轮只是问数，上一轮的修改仍然可以撤销；动过看板（包括 AI 自己撤销）就换成这一轮的
      this.set({ busy: false, ...(e.undoStack.at(-1) !== from && { undoable: edited ? { id, from, n: made } : null }) });
    }
  }
}

const chats = new WeakMap<Agent, Chat>();
export const chatOf = (a: Agent): Chat => { let c = chats.get(a); if (!c) chats.set(a, (c = new Chat(a))); return c; };
