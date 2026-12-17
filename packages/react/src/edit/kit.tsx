// 编辑界面的公共部件：弹窗、确认框、表单控件、执行命令。
// 所有保存动作都是 engine.run(命令)：和 AI 调用的是同一批命令、同一套校验，人改的和 AI 改的进同一份版本历史。
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useEngine, type ConfirmRequest } from '../context';
import { Icon } from '../icons';

/** 弹窗（原生 dialog，Esc 关闭）。size：sm 表单、md 列表、lg 编辑器 */
export function Modal({ title, onClose, children, foot, size = 'md', sub }: { title: ReactNode; onClose(): void; children: ReactNode; foot?: ReactNode; size?: 'sm' | 'md' | 'lg'; sub?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => { if (d.open) d.close(); };
  }, []);
  return (
    <dialog ref={ref} className={`modal ${size}`} aria-label={typeof title === 'string' ? title : undefined} onCancel={ev => { ev.preventDefault(); if (ev.target === ev.currentTarget) close.current(); }}>
      <div className="dh">
        <h2>{title}</h2>{sub}
        <button className="icon" aria-label="关闭" onClick={() => close.current()}><Icon.close /></button>
      </div>
      <div className="db-body">{children}</div>
      {foot && <div className="df">{foot}</div>}
    </dialog>
  );
}

export type ConfirmOptions = ConfirmRequest;
/** 确认框：返回 Promise<boolean> */
export function Confirm({ o, done }: { o: ConfirmOptions; done(ok: boolean): void }) {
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

/** 读取类命令：打开时执行一次，deps 变化时重新执行 */
export function useRead<T>(name: string, args: Record<string, unknown>, deps: unknown[]) {
  const e = useEngine(), [s, setS] = useState<{ data?: T; err?: string; loading: boolean }>({ loading: true }), [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setS(x => ({ ...x, loading: true }));
    e.run(name, args, 'user').then(d => { if (live) setS({ data: d as T, loading: false }); }, x => { if (live) setS({ err: (x as Error).message, loading: false }); });
    return () => { live = false; };
  }, [...deps, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...s, reload: () => setN(x => x + 1) };
}

export function Field({ label, hint, children, wide }: { label: string; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  return <label className={`fld${wide ? ' wide' : ''}`}><span className="fl">{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
export function Group({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <fieldset className="fld wide"><legend className="fl">{label}</legend>{children}{hint && <small>{hint}</small>}</fieldset>;
}
export function Check({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange(v: boolean): void; disabled?: boolean }) {
  return <label className="ck"><input type="checkbox" checked={checked} disabled={disabled} onChange={ev => onChange(ev.target.checked)} />{label}</label>;
}
export function Select<T extends string>({ value, options, onChange, label, empty, disabled }: { value: T | ''; options: readonly (readonly [T, string])[]; onChange(v: T | ''): void; label?: string; empty?: string; disabled?: boolean }) {
  return (
    <select className="inp" aria-label={label} value={value} disabled={disabled} onChange={ev => onChange(ev.target.value as T | '')}>
      {empty != null && <option value="">{empty}</option>}
      {options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </select>
  );
}
export function Seg<T extends string | number>({ items, cur, onPick, label }: { items: readonly (readonly [T, string])[]; cur: T | undefined; onPick(v: T): void; label?: string }) {
  return <div className="seg" role="group" aria-label={label}>{items.map(([v, t]) => <button type="button" key={String(v)} aria-pressed={v === cur} onClick={() => onPick(v)}>{t}</button>)}</div>;
}

/** 有序多选：已选项是标签（可前移、移除），下拉里加新的。顺序有意义（维度、指标、下钻层级） */
export function Picker({ value, options, onChange, max, label }: { value: string[]; options: readonly (readonly [string, string])[]; onChange(v: string[]): void; max?: number; label: string }) {
  const name = new Map(options), rest = options.filter(([k]) => !value.includes(k));
  const move = (i: number) => { const v = [...value]; [v[i - 1], v[i]] = [v[i], v[i - 1]]; onChange(v); };
  return (
    <div className="picker">
      {value.map((k, i) => (
        <span key={k} className="pk">
          {i > 0 && <button type="button" aria-label={`${name.get(k) ?? k} 前移`} title="前移" onClick={() => move(i)}>‹</button>}
          <span>{name.get(k) ?? k}</span>
          <button type="button" aria-label={`移除 ${name.get(k) ?? k}`} title="移除" onClick={() => onChange(value.filter(x => x !== k))}>×</button>
        </span>
      ))}
      {(max == null || value.length < max) && rest.length > 0 && (
        <select className="inp add" aria-label={`添加${label}`} value="" onChange={ev => { if (ev.target.value) onChange([...value, ev.target.value]); }}>
          <option value="">+ 添加{label}</option>
          {rest.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      )}
      {!value.length && !rest.length && <span className="sub">没有可选的{label}</span>}
    </div>
  );
}

/** 2025-06-01T08:30:00Z → 06-01 16:30（本地时间） */
export function when(at: string) {
  const d = new Date(at);
  if (isNaN(+d)) return at;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}-`}${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const Who = ({ by, actor }: { by: string; actor?: string }) => <span className="who">{by}{actor === 'ai' && <span className="badge" title="通过 AI 修改">AI</span>}</span>;
