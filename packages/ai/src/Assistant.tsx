// 助手面板：放进 <Anbi assistant={...}>。模型通过 Agent 接口接入，面板本身不关心是哪家模型。
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon, Markdown, useEngine, useUI } from '@anbi/react';
import type { Engine, Patch } from '@anbi/core';
import type { Agent, AgentStep } from './agent';
import { followUps, insertMention, mentionAt, mentions, starters, stepDetail, type Mention } from './panel';

export interface AssistantProps {
  /** 没有配置模型时传 null，面板显示 unavailable 里的说明 */
  agent: Agent | null;
  /** 空对话时的示例问题，默认按当前看板生成 */
  suggestions?: string[] | ((e: Engine) => string[]);
  /** 没有模型时的说明 */
  unavailable?: ReactNode;
  title?: ReactNode;
}

type Part = { t: 'text'; text: string } | { t: 'steps'; steps: AgentStep[] };
interface Turn {
  id: number; ask: string; parts: Part[];
  /** 正在执行的一步 */
  doing?: string;
  error?: string; stopped?: boolean; done: boolean;
  /** 这一轮改过的看板 */
  board?: string;
  next?: string[];
}
/** 面板里最多留这么多轮，再早的不显示 */
const MAX_TURNS = 50;

export function Assistant({ agent, suggestions = starters, unavailable, title = 'AI 助手' }: AssistantProps) {
  const e = useEngine(), ui = useUI();
  const [turns, setTurns] = useState<Turn[]>([]), [text, setText] = useState(''), [busy, setBusy] = useState(false);
  const [undoable, setUndoable] = useState<{ id: number; from: Patch | undefined; n: number } | null>(null);
  const abort = useRef<AbortController | null>(null), busyRef = useRef(false), list = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), stick = useRef(true);

  // 用户在 AI 之后又手动改过看板，就不再提供“撤销这一轮”，免得把用户的修改一起撤掉
  useEffect(() => e.on(type => { if (type === 'edited' && !busyRef.current) setUndoable(null); }), [e]);
  // 正在往上翻看时不抢着滚到底
  useEffect(() => { const el = list.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [turns]);
  useEffect(() => () => abort.current?.abort(), []);

  const patch = (id: number, f: (t: Turn) => Partial<Turn>) => setTurns(ts => ts.map(t => (t.id === id ? { ...t, ...f(t) } : t)));
  const addText = (id: number, d: string) => patch(id, t => {
    const last = t.parts.at(-1);
    return { parts: last?.t === 'text' ? [...t.parts.slice(0, -1), { t: 'text', text: last.text + d }] : [...t.parts, { t: 'text', text: d }] };
  });
  const addStep = (id: number, s: AgentStep) => patch(id, t => {
    const last = t.parts.at(-1);
    return { doing: undefined, parts: last?.t === 'steps' ? [...t.parts.slice(0, -1), { t: 'steps', steps: [...last.steps, s] }] : [...t.parts, { t: 'steps', steps: [s] }] };
  });

  // 界面发来的问题（组件菜单“AI 解读”、联动标签旁的“让 AI 分析”）：空闲就直接发，正在回答就先放进输入框
  const sendRef = useRef<(q: string) => void>(() => {});
  useEffect(() => ui.onAsk?.(q => sendRef.current(q)), [ui]);

  async function send(ask: string) {
    ask = ask.trim();
    if (!ask || !agent || busyRef.current) return;
    const id = Date.now(), ctl = new AbortController(), steps: AgentStep[] = [], from = e.undoStack.at(-1);
    let since = '';
    abort.current = ctl; busyRef.current = true; stick.current = true;
    setBusy(true); setText('');
    setTurns(ts => [...ts.map(t => (t.next ? { ...t, next: undefined } : t)), { id, ask, parts: [], done: false }].slice(-MAX_TURNS));
    try {
      const answer = await agent.send(ask, {
        signal: ctl.signal,
        onText: d => { since += d; addText(id, d); },
        onStart: s => patch(id, () => ({ doing: s.text })),
        onStep: s => { since = ''; steps.push(s); addStep(id, s); }
      });
      // 没有流式输出过的结论补在最后；停止另外显示
      if (answer && !ctl.signal.aborted && answer.trim() !== since.trim()) addText(id, (since ? '\n\n' : '') + answer);
    } catch (err) {
      patch(id, () => ({ error: (err as Error).message }));
    } finally {
      const made = e.undoStack.length - (from ? e.undoStack.lastIndexOf(from) + 1 : 0), edited = steps.some(s => s.ok && s.kind === 'edit' && s.name !== 'undo' && s.name !== 'redo') && made > 0;
      // 这一轮只是问数，上一轮的修改仍然可以撤销；动过看板（包括 AI 自己撤销）就换成这一轮的
      if (e.undoStack.at(-1) !== from) setUndoable(edited ? { id, from, n: made } : null);
      patch(id, () => ({ done: true, doing: undefined, stopped: ctl.signal.aborted, ...(edited && e.hasBoard() && { board: e.state.dash }), ...(!ctl.signal.aborted && { next: followUps(e, steps) }) }));
      busyRef.current = false; abort.current = null;
      setBusy(false);
      // 触屏上不要自动弹出键盘挡住回答
      if (matchMedia('(pointer:fine)').matches) input.current?.focus();
    }
  }

  sendRef.current = q => { if (busyRef.current) { setText(q); input.current?.focus(); } else void send(q); };

  async function undoTurn(from: Patch | undefined) {
    setUndoable(null);
    while (e.undoStack.length && e.undoStack.at(-1) !== from) if ((await ui.act('undo')) === null) break;
  }
  async function preview(board: string) {
    if (e.state.dash !== board) await ui.act('open_dashboard', { dashboard: board });
    await ui.act('set_layout', { preview: 'desktop', ...(innerWidth <= 1180 && { assistant: false }) });
  }
  async function publish(board: string) {
    const name = e.conf.dashboards[board].title;
    if (await ui.confirm({ title: `发布“${name}”？`, text: '发布后，能打开这张看板的人马上看到最新的内容。', ok: '发布' })) await ui.act('publish_dashboard', { dashboard: board });
  }
  function reset() {
    abort.current?.abort();
    agent?.reset();
    setTurns([]); setUndoable(null);
  }

  // —— 输入 @ 选看板或组件 ——
  const [at, setAt] = useState<{ from: number; q: string } | null>(null), [cur, setCur] = useState(0), boxId = useId(), found = at ? mentions(e, at.q) : [];
  const look = () => { const el = input.current; setAt(el ? mentionAt(el.value, el.selectionStart) : null); setCur(0); };
  function choose(m: Mention) {
    const el = input.current!, r = insertMention(el.value, el.selectionStart, at!.from, m.title);
    setText(r.text); setAt(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(r.caret, r.caret); });
  }
  const onKey = (ev: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法组字时的按键不处理
    if (ev.nativeEvent.isComposing) return;
    if (found.length) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); setCur((cur + (ev.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length); return; }
      if (ev.key === 'Enter' || ev.key === 'Tab') { ev.preventDefault(); choose(found[cur]); return; }
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); setAt(null); return; }
    }
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); void send(text); }
  };

  // 选中的组件自动带上：每轮发给模型的界面状态里有它，这里只是告诉用户
  const picked = e.hasBoard() ? e.board().widgets.filter(w => e.state.selected.includes(w.id)) : [];

  return (
    <div className="as">
      <div className="as-head">
        <strong>{title}</strong>
        {agent && <span className="as-model" title="当前模型">{agent.label}</span>}
        <span className="gap" />
        <button className="as-link" onClick={reset} disabled={!turns.length && !busy}>新对话</button>
        <button className="icon" aria-label="关闭助手" onClick={() => ui.act('set_layout', { assistant: false })}><Icon.close /></button>
      </div>
      <div className="as-list" ref={list} role="log" aria-live="polite" aria-busy={busy} onScroll={ev => { const el = ev.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {!turns.length && (
          <div className="as-empty">
            <p>{e.canEdit ? '可以直接问数据，也可以让我做看板、改看板。做的每一步都会列出来，改动都能撤销，发布前别人看不到。' : '可以直接问数据，也可以让我筛选、解读看板上的图。做的每一步都会列出来。'}</p>
            {agent
              ? <div className="as-sugs">{(typeof suggestions === 'function' ? suggestions(e) : suggestions).map(s => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
              : <div className="as-off">{unavailable ?? '还没有配置模型服务。'}</div>}
          </div>
        )}
        {turns.map((t, i) => (
          <div key={t.id} className="as-turn">
            <div className="as-ask">{t.ask}</div>
            <div className="as-ans">
              {t.parts.map((p, j) => p.t === 'text'
                ? <div key={j} className="as-text"><Markdown text={p.text} hosts={e.settings.embedHosts} /></div>
                : <Steps key={j} steps={p.steps} open={!t.done && j === t.parts.length - 1} />)}
              {!t.done && <div className="as-wait"><i aria-hidden="true"><b /><b /><b /></i><span>{t.doing ?? '正在想…'}</span></div>}
              {t.stopped && <p className="as-note">已停止。{undoable?.id === t.id && '前面做的修改还在，可以撤销。'}</p>}
              {t.error && <p className="as-err" role="alert">{t.error}</p>}
              {t.done && t.board && Object.hasOwn(e.conf.dashboards, t.board) && (i === turns.length - 1 || undoable?.id === t.id) && (
                <div className="as-acts" role="group" aria-label={`对“${e.conf.dashboards[t.board].title}”的操作`}>
                  {e.publishState(t.board) !== 'published' && !(e.state.dash === t.board && e.drafting) && <button className="btn" onClick={() => preview(t.board!)}>看草稿</button>}
                  {undoable?.id === t.id && <button className="btn" onClick={() => undoTurn(undoable.from)}><Icon.undo />撤销这一轮{undoable.n > 1 ? `的 ${undoable.n} 处修改` : ''}</button>}
                  {e.canPublish && e.publishState(t.board) !== 'published' && <button className="btn" onClick={() => publish(t.board!)}>发布</button>}
                </div>
              )}
              {(t.error || t.stopped) && i === turns.length - 1 && !busy && <button className="as-link" onClick={() => send(t.ask)}>重试</button>}
              {!!t.next?.length && !busy && <div className="as-sugs row" aria-label="接着问">{t.next.map(s => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>}
            </div>
          </div>
        ))}
      </div>
      <form className="as-input" onSubmit={ev => { ev.preventDefault(); void send(text); }}>
        {!!picked.length && (
          <div className="as-ctx"><span>关于：{picked.map(w => w.title).join('、')}</span><button type="button" className="icon" aria-label="不针对选中的组件" onClick={() => ui.act('select_widgets', { widgets: [] })}><Icon.close /></button></div>
        )}
        {!!found.length && (
          <ul className="as-at" id={boxId} role="listbox" aria-label="选择组件或看板">
            {found.map((m, i) => <li key={m.kind + m.id} id={`${boxId}-${i}`} role="option" aria-selected={i === cur} onPointerDown={ev => { ev.preventDefault(); choose(m); }}><span>{m.title}</span><small>{m.kind}</small></li>)}
          </ul>
        )}
        <textarea ref={input} rows={2} value={text} placeholder={!agent ? '未配置模型' : e.canEdit ? '问数据，或描述要做的看板。输入 @ 选组件' : '问数据，或让我筛选、解读。输入 @ 选组件'} disabled={!agent}
          onChange={ev => { setText(ev.target.value); look(); }} onSelect={look} onBlur={() => setAt(null)} onKeyDown={onKey} aria-label="给 AI 助手的消息"
          aria-controls={found.length ? boxId : undefined} aria-activedescendant={found.length ? `${boxId}-${cur}` : undefined} />
        {busy
          ? <button type="button" className="btn" onClick={() => abort.current?.abort()}>停止</button>
          : <button type="submit" className="btn pri" disabled={!agent || !text.trim()}>发送</button>}
      </form>
    </div>
  );
}

/** 一串连着的步骤。执行时展开，做完收成一行，点开看每一步的参数、结果和 SQL */
function Steps({ steps, open }: { steps: AgentStep[]; open: boolean }) {
  const bad = steps.filter(s => !s.ok).length;
  if (steps.length < 3) return <>{steps.map((s, i) => <Step key={i} s={s} />)}</>;
  return (
    <details className="as-steps" open={open}>
      <summary>做了 {steps.length} 步{!!bad && <em>，{bad} 步没成功</em>}</summary>
      {steps.map((s, i) => <Step key={i} s={s} />)}
    </details>
  );
}
function Step({ s }: { s: AgentStep }) {
  const e = useEngine(), [open, setOpen] = useState(false), d = open ? stepDetail(e, s) : null;
  return (
    <details className={`as-step${s.ok ? '' : ' bad'}`} onToggle={ev => setOpen(ev.currentTarget.open)}>
      <summary><i aria-hidden="true">{s.ok ? '✓' : '✕'}</i><span>{s.text}{!s.ok && <em>没成功：{s.error}</em>}</span></summary>
      {d && <div className="as-more">
        {d.args.map(([k, v]) => <p key={k}><b>{k}</b>{v}</p>)}
        {d.table && <><table><thead><tr>{d.table.cols.map((c, i) => <th key={i}>{c}</th>)}</tr></thead><tbody>{d.table.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody></table>{!!d.table.more && <p>还有 {d.table.more} 行</p>}</>}
        {d.sql && <details><summary>SQL</summary><pre>{d.sql}</pre></details>}
        {d.result && <details><summary>返回内容</summary><pre>{d.result}</pre></details>}
        {!d.args.length && !d.table && !d.sql && !d.result && <p>没有参数和返回内容</p>}
      </div>}
    </details>
  );
}
