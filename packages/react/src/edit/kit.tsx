// 编辑界面的公共部件：弹窗、侧边抽屉、确认框、表单控件、执行命令。
// 所有保存动作都是 engine.run(命令)：和 AI 调用的是同一批命令、同一套校验，人改的和 AI 改的进同一份版本历史。
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { UIContext, useEngine, useUI, type ConfirmRequest } from '../context';
import { Icon } from '../icons';
import { Popover } from '../Popover';
import { moveTo, startDrag } from './drag';

// ———————————————————— 容器 ————————————————————

/** 里面有打开的浮层时，Esc 先关浮层，不关弹窗 */
const popOpen = (el: Element | null) => !!el?.querySelector('.pop');

/**
 * 弹窗（原生 dialog，Esc 关闭）。size：sm 表单、md 列表、lg 编辑器。
 * 弹窗在浏览器的最上层，页面上的浮层和提示条会被它盖住，所以里面的浮层挂在弹窗自己身上，提示条也显示在弹窗里。
 */
export function Modal({ title, onClose, children, foot, size = 'md', sub }: { title: ReactNode; onClose(): void; children: ReactNode; foot?: ReactNode; size?: 'sm' | 'md' | 'lg'; sub?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), close = useRef(onClose), ui = useUI(), [root, setRoot] = useState<HTMLElement | null>(null), [msg, setMsg] = useState<{ t: string; n: number } | null>(null), skip = useRef(false);
  close.current = onClose;
  useEffect(() => {
    const d = ref.current!, key = (ev: globalThis.KeyboardEvent) => { if (ev.key === 'Escape') { skip.current = popOpen(d); if (skip.current) ev.preventDefault(); } };
    if (!d.open) d.showModal();
    setRoot(d);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); if (d.open) d.close(); };
  }, []);
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(null), 3500); return () => clearTimeout(t); }, [msg]);
  const inner = useMemo(() => ({ ...ui, root, toast: (t: string) => setMsg({ t, n: Date.now() }) }), [ui, root]);
  return (
    <dialog ref={ref} className={`modal ${size}`} aria-label={typeof title === 'string' ? title : undefined} onCancel={ev => { ev.preventDefault(); if (ev.target === ev.currentTarget && !skip.current) close.current(); skip.current = false; }}>
      <UIContext.Provider value={inner}>
        <div className="dh">
          <h2>{title}</h2>{sub}
          <button className="icon" aria-label="关闭" onClick={() => close.current()}><Icon.close /></button>
        </div>
        <div className="db-body">{children}</div>
        {foot && <div className="df">{foot}</div>}
        {msg && <div className="k-toast" role="status" key={msg.n}>{msg.t}</div>}
      </UIContext.Provider>
    </dialog>
  );
}

/** 右侧抽屉：不挡住看板，边改边看效果。窄屏时从底部升起 */
export function Drawer({ title, onClose, children, foot, sub }: { title: ReactNode; onClose(): void; children: ReactNode; foot?: ReactNode; sub?: ReactNode }) {
  const { root } = useUI(), ref = useRef<HTMLDivElement>(null), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    const key = (ev: globalThis.KeyboardEvent) => { if (ev.key === 'Escape' && !popOpen(root) && !document.querySelector('dialog[open]') && ref.current?.contains(document.activeElement)) { ev.stopPropagation(); close.current(); } };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); if (was?.isConnected) was.focus({ preventScroll: true }); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!root) return null;
  return createPortal(
    <section ref={ref} className="k-drawer" tabIndex={-1} aria-label={typeof title === 'string' ? title : undefined}>
      <div className="dh"><h2>{title}</h2>{sub}<button className="icon" aria-label="关闭" onClick={() => close.current()}><Icon.close /></button></div>
      <div className="db-body">{children}</div>
      {foot && <div className="df">{foot}</div>}
    </section>, root);
}

/** 确认框：返回 Promise<boolean> */
export function Confirm({ o, done }: { o: ConfirmRequest; done(ok: boolean): void }) {
  return (
    <Modal title={o.title} size="sm" onClose={() => done(false)} foot={<>
      <span className="gap" />
      <button className="btn" onClick={() => done(false)}>取消</button>
      <button className={`btn ${o.danger ? 'danger' : 'pri'}`} autoFocus onClick={() => done(true)}>{o.ok ?? '确定'}</button>
    </>}>
      <div className="note" style={{ margin: 0 }}>{o.text}</div>
    </Modal>
  );
}

/** 删除看板：确认后执行 delete_dashboard（进回收站，可撤销） */
export async function deleteBoard(ui: ReturnType<typeof useUI>, title: string, id: string) {
  if (await ui.confirm({ title: `删除看板「${title}」`, text: '删除后进回收站，可以撤销，也可以在“历史版本 → 回收站”里恢复。', ok: '删除', danger: true })) await ui.act('delete_dashboard', { dashboard: id });
}

// ———————————————————— 命令 ————————————————————

/** 以“用户”身份执行命令，错误显示在弹窗里（弹窗盖住了页面的提示条） */
export function useRun() {
  const e = useEngine(), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const run = useCallback(async <T = any>(name: string, args: Record<string, unknown> = {}): Promise<T | undefined> => {
    setBusy(true); setErr('');
    try { return await e.run(name, args, 'user'); }
    catch (x) { setErr((x as Error).message); return undefined; }
    finally { setBusy(false); }
  }, [e]);
  return { run, busy, err, setErr };
}

/** 读取类命令：打开时执行一次，deps 变化时重新执行。on 为假时不读 */
export function useRead<T>(name: string, args: Record<string, unknown>, deps: unknown[], on = true) {
  const e = useEngine(), [s, setS] = useState<{ data?: T; err?: string; loading: boolean }>({ loading: on }), [n, setN] = useState(0);
  useEffect(() => {
    if (!on) return;
    let live = true;
    setS(x => ({ ...x, loading: true }));
    e.run(name, args, 'user').then(d => { if (live) setS({ data: d as T, loading: false }); }, x => { if (live) setS({ err: (x as Error).message, loading: false }); });
    return () => { live = false; };
  }, [...deps, n, on]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...s, reload: () => setN(x => x + 1) };
}

// ———————————————————— 排版 ————————————————————

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="fld"><span className="fl">{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
/** 可以收起的一节。brief：收起时在标题右边说明现在的设置 */
export function Section({ title, brief, open: init = true, children }: { title: string; brief?: ReactNode; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(init), id = useId();
  return (
    <section className="k-sec">
      <button type="button" className="k-sech" aria-expanded={open} aria-controls={id} onClick={() => setOpen(o => !o)}><i aria-hidden="true" /><b>{title}</b>{!open && brief && <span>{brief}</span>}</button>
      {open && <div className="k-secb" id={id}>{children}</div>}
    </section>
  );
}
/** 一行一个设置：左边名称，右边控件 */
export function Line({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return <div className="k-line"><span className="k-lt">{label}{hint && <Tip>{hint}</Tip>}</span><div className="k-lc">{children}</div></div>;
}
/** 名词解释：点一下看说明，不占地方 */
function Tip({ children }: { children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  return <><button type="button" className="k-tip" aria-label="说明" aria-expanded={!!el} onClick={ev => { ev.preventDefault(); const t = ev.currentTarget; setEl(x => (x ? null : t)); }}>?</button>{el && <Popover anchor={el} onClose={() => setEl(null)} label="说明"><div className="k-tipb">{children}</div></Popover>}</>;
}
export function Notice({ tone = 'tip', children }: { tone?: 'tip' | 'warn' | 'bad' | 'good'; children: ReactNode }) {
  return <div className={`k-note ${tone}`} role={tone === 'bad' ? 'alert' : undefined}><i aria-hidden="true">{{ tip: 'i', warn: '!', bad: '×', good: '✓' }[tone]}</i><div>{children}</div></div>;
}
export function Tabs<T extends string>({ items, cur, onPick, label }: { items: readonly (readonly [T, ReactNode])[]; cur: NoInfer<T>; onPick(v: NoInfer<T>): void; label: string }) {
  const key = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
    ev.preventDefault();
    const i = (items.findIndex(([v]) => v === cur) + (ev.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
    onPick(items[i][0]);
    (ev.currentTarget.children[i] as HTMLElement).focus();
  };
  return <div className="k-tabs" role="tablist" aria-label={label} onKeyDown={key}>{items.map(([v, t]) => <button type="button" key={v} role="tab" aria-selected={v === cur} tabIndex={v === cur ? 0 : -1} onClick={() => onPick(v)}>{t}</button>)}</div>;
}

// ———————————————————— 表单控件 ————————————————————

export function Check({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange(v: boolean): void; disabled?: boolean }) {
  return <label className="ck"><input type="checkbox" checked={checked} disabled={disabled} onChange={ev => onChange(ev.target.checked)} />{label}</label>;
}
/** 开关：名称在左，开关在右 */
export function Switch({ label, checked, onChange, disabled, hint }: { label: string; checked: boolean; onChange(v: boolean): void; disabled?: boolean; hint?: ReactNode }) {
  return <div className="k-line"><span className="k-lt">{label}{hint && <Tip>{hint}</Tip>}</span><div className="k-lc"><input className="k-sw" type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={ev => onChange(ev.target.checked)} /></div></div>;
}
export function Select<T extends string>({ value, options, onChange, label, empty, disabled }: { value: T | ''; options: readonly (readonly [T, string])[]; onChange(v: T | ''): void; label?: string; empty?: string; disabled?: boolean }) {
  return (
    <select className="inp" aria-label={label} value={value} disabled={disabled} onChange={ev => onChange(ev.target.value as T | '')}>
      {empty != null && <option value="">{empty}</option>}
      {options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </select>
  );
}
export function Seg<T extends string | number>({ items, cur, onPick, label }: { items: readonly (readonly [T, string])[]; cur: NoInfer<T> | undefined; onPick(v: NoInfer<T>): void; label?: string }) {
  return <div className="seg" role="group" aria-label={label}>{items.map(([v, t]) => <button type="button" key={String(v)} aria-pressed={v === cur} onClick={() => onPick(v)}>{t}</button>)}</div>;
}
/** 几种做法里选一种，每种都写清楚后果 */
export function Choice<T extends string>({ items, cur, onPick, label }: { items: readonly { value: T; title: string; desc: string; icon?: ReactNode; /** 不能选时写原因 */ off?: string }[]; cur: NoInfer<T>; onPick(v: NoInfer<T>): void; label: string }) {
  return <div className="k-choice" role="radiogroup" aria-label={label}>{items.map(x => <label key={x.value}><input type="radio" name={label} checked={x.value === cur} disabled={!!x.off} onChange={() => onPick(x.value)} />{x.icon}<b>{x.title}</b><small>{x.desc}</small>{x.off && <em>{x.off}</em>}</label>)}</div>;
}
/** 文字输入。lazy：离开输入框或按回车才算改完，用在“改一下就执行一条命令”的地方 */
export function TextBox({ value, onChange, label, placeholder, max, lazy, area, mono, disabled }: { value: string; onChange(v: string): void; label: string; placeholder?: string; max?: number; lazy?: boolean; area?: number; mono?: boolean; disabled?: boolean }) {
  const [t, setT] = useState(value), done = () => { if (t !== value) onChange(t); };
  useEffect(() => setT(value), [value]);
  const p = { className: `inp${mono ? ' k-mono' : ''}`, 'aria-label': label, placeholder, maxLength: max, disabled, spellCheck: !mono && undefined, value: lazy ? t : value, onBlur: lazy ? done : undefined, onChange: (ev: { target: { value: string } }) => { setT(ev.target.value); if (!lazy) onChange(ev.target.value); } };
  return area ? <textarea rows={area} {...p} /> : <input {...p} onKeyDown={ev => { if (lazy && ev.key === 'Enter' && !ev.nativeEvent.isComposing) { ev.preventDefault(); done(); } }} />;
}
/** 数值输入，可以留空。离开输入框或按回车时生效，超出范围的按边界取 */
export function NumBox({ value, onChange, label, placeholder, min, max, int, suffix, disabled }: { value?: number; onChange(v: number | undefined): void; label: string; placeholder?: string; min?: number; max?: number; int?: boolean; suffix?: string; disabled?: boolean }) {
  const show = value == null ? '' : String(value), [t, setT] = useState(show);
  useEffect(() => setT(show), [show]);
  const done = () => {
    if (t.trim() === '') { if (value != null) onChange(undefined); return; }
    let n = Number(t);
    if (!isFinite(n)) { setT(show); return; }
    if (int) n = Math.round(n);
    n = Math.min(max ?? n, Math.max(min ?? n, n));
    setT(String(n));
    if (n !== value) onChange(n);
  };
  return <span className="k-num"><input className="inp" inputMode="decimal" aria-label={label} placeholder={placeholder} disabled={disabled} value={t} onChange={ev => setT(ev.target.value)} onBlur={done} onKeyDown={ev => { if (ev.key === 'Enter') { ev.preventDefault(); done(); } }} />{suffix && <i>{suffix}</i>}</span>;
}

/** 下拉里的一项。off：现在不能选的原因；tag：右侧的小字 */
export interface Opt { value: string; label: string; group?: string; tag?: string; hint?: string; off?: string }
/** 可以搜索的列表：分组、说明、不能选的原因。用在各种下拉里 */
export function OptList({ options, value, onPick, placeholder = '搜索', multi, foot, onSearch }: { options: Opt[]; value: string[]; onPick(v: string): void; placeholder?: string; multi?: boolean; foot?: ReactNode; /** 到服务端找：输入时告诉外面，options 就是找到的 */ onSearch?(q: string): void }) {
  const [q, setQ] = useState(''), [at, setAt] = useState(-1), k = q.trim().toLowerCase(), box = useRef<HTMLDivElement>(null), find = !!onSearch || options.length > 7;
  const shown = onSearch ? options : options.filter(o => !k || `${o.label} ${o.value} ${o.hint ?? ''}`.toLowerCase().includes(k));
  const key = (ev: KeyboardEvent) => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); setAt(i => Math.max(0, Math.min(shown.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))); }
    if (ev.key === 'Enter' && !ev.nativeEvent.isComposing && shown[at] && !shown[at].off) { ev.preventDefault(); onPick(shown[at].value); }
  };
  useEffect(() => { box.current?.querySelector('.act')?.scrollIntoView({ block: 'nearest' }); }, [at]);
  return (
    <div className="k-opts" onKeyDown={key}>
      {find && <input type="search" placeholder={placeholder} aria-label={placeholder} value={q} onChange={ev => { setQ(ev.target.value); setAt(ev.target.value ? 0 : -1); onSearch?.(ev.target.value); }} />}
      <div ref={box} className="k-optl" role="listbox" aria-multiselectable={multi} tabIndex={find ? -1 : 0}>
        {shown.map((o, i) => (
          <div key={o.value}>
            {o.group && o.group !== shown[i - 1]?.group && <div className="k-optg">{o.group}</div>}
            <div role="option" aria-selected={value.includes(o.value)} aria-disabled={!!o.off} className={`k-opt${i === at ? ' act' : ''}`} title={o.off ?? o.hint} onClick={() => { if (!o.off) onPick(o.value); }}>
              <span>{o.label}{(o.off ?? o.hint) && <small>{o.off ?? o.hint}</small>}</span>{o.tag && <em>{o.tag}</em>}{value.includes(o.value) && <i aria-hidden="true">✓</i>}
            </div>
          </div>
        ))}
        {!shown.length && !(onSearch && foot) && <p className="k-optn">没有匹配的内容</p>}
      </div>
      {foot}
    </div>
  );
}
/** 可以搜索的单选下拉：选项多、需要说明时用它代替原生下拉 */
export function Combo({ value, options, onChange, label, placeholder = '请选择', empty, disabled, bad, text, onSearch, foot }: { /** 到服务端找时，已选的不一定在 options 里，显示这个 */ text?: string; onSearch?(q: string): void; foot?: ReactNode; value?: string; options: Opt[]; onChange(v: string): void; label: string; placeholder?: string; /** 有它时第一项是“不选” */ empty?: string; disabled?: boolean; bad?: boolean }) {
  const [el, setEl] = useState<HTMLElement | null>(null), cur = options.find(o => o.value === value), close = useCallback((back?: boolean) => setEl(x => { if (back) x?.focus(); return null; }), []);
  return <>
    <button type="button" className={`inp k-combo${bad ? ' bad' : ''}`} aria-label={`${label}：${cur?.label ?? text ?? value ?? '未选'}`} aria-haspopup="listbox" aria-expanded={!!el} disabled={disabled} onClick={ev => { const t = ev.currentTarget; setEl(x => (x ? null : t)); }}><span className={cur || value ? undefined : 'k-ph'}>{cur?.label ?? text ?? (value || (empty ?? placeholder))}</span></button>
    {el && <Popover anchor={el} onClose={close} label={label}><OptList options={empty != null ? [{ value: '', label: empty }, ...options] : options} value={[value ?? '']} placeholder={`搜索${label}`} onSearch={onSearch} foot={foot} onPick={v => { onChange(v); close(true); }} /></Popover>}
  </>;
}

/** 有序多选：已选的是标签，可以拖动排序（或用箭头键移动）、移除，点“添加”从列表里选。顺序有意义（维度、指标、下钻层级） */
export function Picker({ value, options, onChange, max, label, locked }: { value: string[]; options: readonly (readonly [string, string])[] | Opt[]; onChange(v: string[]): void; max?: number; label: string; /** 前几项不能动 */ locked?: number }) {
  const opts = useMemo<Opt[]>(() => options.map(o => ('value' in o ? o : { value: o[0], label: o[1] })), [options]), name = (k: string) => opts.find(o => o.value === k)?.label ?? k, zone = useId(), n0 = locked ?? 0;
  const [el, setEl] = useState<HTMLElement | null>(null), close = useCallback((back?: boolean) => setEl(x => { if (back) x?.focus(); return null; }), []), full = max != null && value.length >= max;
  const move = (i: number, to: number) => { if (to >= n0 && to < value.length) { const v = [...value], [x] = v.splice(i, 1); v.splice(to, 0, x); onChange(v); } };
  return (
    <div className="picker" data-drop={zone} data-accept={zone}>
      {value.map((k, i) => (
        <span key={k} data-item className="pk">
          {i < n0 ? <span>{name(k)}</span> : <button type="button" className="pkn" title="拖动排序，也可以按左右键移动" aria-label={`${name(k)}，第 ${i + 1} 个，左右键移动`} onPointerDown={ev => startDrag(ev, { label: name(k), kind: zone, drop: (_z, to) => { const next = moveTo(value, i, Math.max(n0, to)); if (next.join() !== value.join()) onChange(next); } })}
            onKeyDown={ev => { if (ev.key === 'ArrowLeft') move(i, i - 1); if (ev.key === 'ArrowRight') move(i, i + 1); if (ev.key === 'Delete' || ev.key === 'Backspace') onChange(value.filter(x => x !== k)); }}>{name(k)}</button>}
          {i >= n0 && <button type="button" className="pkx" aria-label={`移除 ${name(k)}`} title="移除" onClick={() => onChange(value.filter(x => x !== k))}>×</button>}
        </span>
      ))}
      {!full && <button type="button" className="pka" aria-haspopup="listbox" aria-expanded={!!el} onClick={ev => { const t = ev.currentTarget; setEl(x => (x ? null : t)); }}>+ {label}</button>}
      {el && !full && <Popover anchor={el} onClose={close} label={`添加${label}`}><OptList multi options={opts} value={value} placeholder={`搜索${label}`} onPick={k => { onChange(value.includes(k) ? value.filter(x => x !== k) : [...value, k]); }} /></Popover>}
    </div>
  );
}

// ———————————————————— 小工具 ————————————————————

/** 2025-06-01T08:30:00Z → 06-01 16:30（本地时间） */
export function when(at: string) {
  const d = new Date(at);
  if (isNaN(+d)) return at;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}-`}${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const Who = ({ by, actor }: { by: string; actor?: string }) => <span className="who">{by}{actor === 'ai' && <span className="badge" title="通过 AI 修改">AI</span>}</span>;
