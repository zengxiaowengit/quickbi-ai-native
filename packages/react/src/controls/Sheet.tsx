// 窄屏上从底部弹出的面板。点遮罩、按 Esc 或“关闭”收起；键盘焦点留在面板里。
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useUI } from '../context';
import { Icon } from '../icons';

export function Sheet({ title, onClose, onBack, children, foot }: { title: string; onClose(): void; onBack?(): void; children: ReactNode; foot?: ReactNode }) {
  const { root } = useUI(), ref = useRef<HTMLDivElement>(null), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null, el = ref.current;
    el?.focus({ preventScroll: true });
    const key = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') { ev.stopPropagation(); close.current(); }
      if (ev.key !== 'Tab' || !el) return;
      const all = [...el.querySelectorAll<HTMLElement>('button,input,[tabindex="0"]')].filter(x => x.offsetParent && x.tabIndex >= 0 && !(x as HTMLButtonElement).disabled), a = all[0], b = all.at(-1);
      if (!el.contains(document.activeElement)) { ev.preventDefault(); a?.focus(); }
      else if (ev.shiftKey && (document.activeElement === a || document.activeElement === el)) { ev.preventDefault(); b?.focus(); }
      else if (!ev.shiftKey && document.activeElement === b) { ev.preventDefault(); a?.focus(); }
    };
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('keydown', key, true); was?.focus?.({ preventScroll: true }); };
  }, []);
  if (!root) return null;
  return createPortal(
    <div className="qsheet" onPointerDown={ev => { if (ev.target === ev.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <header>{onBack && <button className="qback" onClick={onBack} aria-label="返回全部条件">‹</button>}<h2>{title}</h2><button className="icon" aria-label="关闭" onClick={onClose}><Icon.close /></button></header>
        <div className="qsb">{children}</div>
        {foot && <footer>{foot}</footer>}
      </div>
    </div>, root);
}
