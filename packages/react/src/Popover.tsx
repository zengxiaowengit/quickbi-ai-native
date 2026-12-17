import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useUI, type Anchor, type MenuEntry } from './context';

/** 浮层：贴着锚点显示，超出视口时翻转；点外面、按 Esc、窗口变化时关闭 */
export function Popover({ anchor, onClose, children, label }: { anchor: Anchor; onClose(refocus?: boolean): void; children: ReactNode; label?: string }) {
  const ref = useRef<HTMLDivElement>(null), { root } = useUI(), close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const el = ref.current!, r = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
    const pw = el.offsetWidth, ph = el.offsetHeight;
    let x = r.left, y = r.bottom + 4;
    if (x + pw > innerWidth - 8) x = Math.max(8, r.right - pw);
    if (y + ph > innerHeight - 8) y = Math.max(8, r.top - ph - 4);
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.querySelector<HTMLElement>('input,button')?.focus({ preventScroll: true });
  }, [anchor]);
  useEffect(() => {
    const down = (e: PointerEvent) => { const t = e.target as Node; if (!ref.current?.contains(t) && !(anchor instanceof HTMLElement && anchor.contains(t))) close.current(); };
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current(true); } };
    const resize = () => close.current();
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    addEventListener('resize', resize);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true); removeEventListener('resize', resize); };
  }, [anchor]);
  if (!root) return null;
  return createPortal(<div className="pop" ref={ref} role="dialog" aria-label={label}>{children}</div>, root);
}

/** 菜单：上下键移动，回车执行 */
export function Menu({ anchor, items, onClose }: { anchor: Anchor; items: MenuEntry[]; onClose(refocus?: boolean): void }) {
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const bs = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')], i = bs.indexOf(document.activeElement as HTMLButtonElement);
    bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus();
  };
  return (
    <Popover anchor={anchor} onClose={onClose}>
      <div role="menu" onKeyDown={key} style={{ display: 'contents' }}>
        {items.map((it, i) => it === '-' ? <hr key={i} /> : 'caption' in it ? <div key={i} className="cap">{it.caption}</div>
          : <button key={i} role={it.checked == null ? 'menuitem' : 'menuitemradio'} aria-checked={it.checked} className={it.checked ? 'on' : undefined} onClick={() => { onClose(true); it.run(); }}>{it.label}</button>)}
      </div>
    </Popover>
  );
}
