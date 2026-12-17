// 助手面板：放进 <LiteBI assistant={...}>。模型通过 Agent 接口接入，面板本身不关心是哪家模型。
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon, useEngine, useUI } from '@litebi/react';
import type { Engine } from '@litebi/core';
import type { Agent, AgentStep } from './agent';

export interface AssistantProps {
  /** 没有配置模型时传 null，面板显示 unavailable 里的说明 */
  agent: Agent | null;
  /** 空对话时的示例问题；传函数时按当前看板生成 */
  suggestions?: string[] | ((e: Engine) => string[]);
  /** 没有模型时的说明 */
  unavailable?: ReactNode;
  title?: ReactNode;
}

type Part = { t: 'text'; text: string } | { t: 'step'; step: AgentStep };
interface Turn { id: number; ask: string; parts: Part[]; error?: string; done: boolean }

const DEFAULT_SUGGESTIONS = ['这个看板的主要结论是什么？', '新建一个看板'];

export function Assistant({ agent, suggestions = DEFAULT_SUGGESTIONS, unavailable, title = 'AI 助手' }: AssistantProps) {
  const e = useEngine(), ui = useUI();
  const [turns, setTurns] = useState<Turn[]>([]), [text, setText] = useState(''), [busy, setBusy] = useState(false);
  const [undoable, setUndoable] = useState<{ id: number; n: number } | null>(null);
  const abort = useRef<AbortController | null>(null), busyRef = useRef(false), list = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);

  // 用户在 AI 之后又手动改过看板，就不再提供“撤销这一轮”，免得把用户的修改一起撤掉
  useEffect(() => e.on(type => { if (type === 'edited' && !busyRef.current) setUndoable(null); }), [e]);
  useEffect(() => { const el = list.current; if (el) el.scrollTop = el.scrollHeight; }, [turns]);
  useEffect(() => () => abort.current?.abort(), []);

  const patch = (id: number, f: (t: Turn) => Turn) => setTurns(ts => ts.map(t => (t.id === id ? f(t) : t)));
  const addText = (id: number, d: string) => patch(id, t => {
    const last = t.parts.at(-1);
    return { ...t, parts: last?.t === 'text' ? [...t.parts.slice(0, -1), { t: 'text', text: last.text + d }] : [...t.parts, { t: 'text', text: d }] };
  });

  // 界面发来的问题（组件菜单“AI 解读”、联动标签旁的“让 AI 分析”）：空闲就直接发，正在回答就先放进输入框
  const sendRef = useRef<(q: string) => void>(() => {});
  useEffect(() => ui.onAsk?.(q => sendRef.current(q)), [ui]);

  async function send(ask: string) {
    ask = ask.trim();
    if (!ask || !agent || busyRef.current) return;
    const id = Date.now(), ctl = new AbortController(), steps: AgentStep[] = [];
    let since = '';
    abort.current = ctl; busyRef.current = true;
    setBusy(true); setText(''); setUndoable(null);
    setTurns(ts => [...ts, { id, ask, parts: [], done: false }]);
    try {
      const answer = await agent.send(ask, {
        signal: ctl.signal,
        onText: d => { since += d; addText(id, d); },
        onStep: s => { since = ''; steps.push(s); patch(id, t => ({ ...t, parts: [...t.parts, { t: 'step', step: s }] })); }
      });
      // 没有流式输出过的结论（如“已停止”）补在最后
      if (answer && answer.trim() !== since.trim()) addText(id, (since ? '\n' : '') + answer);
      const edits = steps.filter(s => s.ok && s.kind === 'edit');
      if (edits.length && !edits.some(s => s.name === 'undo' || s.name === 'redo')) setUndoable({ id, n: edits.length });
    } catch (err) {
      patch(id, t => ({ ...t, error: (err as Error).message }));
    } finally {
      patch(id, t => ({ ...t, done: true }));
      busyRef.current = false; abort.current = null;
      setBusy(false);
      input.current?.focus();
    }
  }

  sendRef.current = q => { if (busyRef.current) { setText(q); input.current?.focus(); } else void send(q); };

  async function undoTurn(n: number) {
    setUndoable(null);
    for (let i = 0; i < n; i++) if (!e.undoStack.length || (await ui.act('undo')) === null) break;
  }

  function reset() {
    abort.current?.abort();
    agent?.reset();
    setTurns([]); setUndoable(null);
  }

  const onKey = (ev: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法组字时的回车不发送
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.nativeEvent.isComposing) { ev.preventDefault(); send(text); }
  };

  return (
    <div className="as">
      <div className="as-head">
        <strong>{title}</strong>
        {agent && <span className="as-model" title="当前模型">{agent.label}</span>}
        <span className="gap" />
        <button className="as-link" onClick={reset} disabled={!turns.length && !busy}>新对话</button>
        <button className="icon" aria-label="关闭助手" onClick={() => ui.act('set_layout', { assistant: false })}><Icon.close /></button>
      </div>
      <div className="as-list" ref={list} role="log" aria-live="polite" aria-busy={busy}>
        {!turns.length && (
          <div className="as-empty">
            <p>可以直接问数据，也可以让我改看板。每一步操作都会列在这里，看板的修改都能撤销。</p>
            {agent
              ? <div className="as-sugs">{(typeof suggestions === 'function' ? suggestions(e) : suggestions).map(s => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
              : <div className="as-off">{unavailable ?? '还没有配置模型服务。'}</div>}
          </div>
        )}
        {turns.map(t => (
          <div key={t.id} className="as-turn">
            <div className="as-ask">{t.ask}</div>
            <div className="as-ans">
              {t.parts.map((p, i) => p.t === 'text'
                ? <p key={i} className="as-text">{p.text}</p>
                : <div key={i} className={`as-step${p.step.ok ? '' : ' bad'}`} title={p.step.error}>
                    <i aria-hidden="true">{p.step.ok ? '✓' : '✕'}</i>
                    <span>{p.step.text}{!p.step.ok && <em>失败：{p.step.error}</em>}</span>
                  </div>)}
              {!t.done && <div className="as-wait" aria-label="思考中"><b /><b /><b /></div>}
              {t.error && <p className="as-err" role="alert">{t.error}</p>}
              {undoable?.id === t.id && <button className="as-link" onClick={() => undoTurn(undoable.n)}><Icon.undo />撤销这一轮的 {undoable.n} 处修改</button>}
            </div>
          </div>
        ))}
      </div>
      <form className="as-input" onSubmit={ev => { ev.preventDefault(); send(text); }}>
        <textarea ref={input} rows={2} value={text} placeholder={agent ? '问数据，或描述要做的看板…' : '未配置模型'} disabled={!agent}
          onChange={ev => setText(ev.target.value)} onKeyDown={onKey} aria-label="给 AI 助手的消息" />
        {busy
          ? <button type="button" className="btn" onClick={() => abort.current?.abort()}>停止</button>
          : <button type="submit" className="btn pri" disabled={!agent || !text.trim()}>发送</button>}
      </form>
    </div>
  );
}
