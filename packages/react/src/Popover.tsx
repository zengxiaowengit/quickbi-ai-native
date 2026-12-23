import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useUI, type Anchor, type MenuEntry } from './context';

/** 浮层：贴着锚点显示，超出视口时翻转，页面滚动时跟着走；点外面、按 Esc 关闭。手机上从底部弹出（见 pop.css） */
export function Popover({ anchor, onClose, children, label }: { anchor: Anchor; onClose(refocus?: boolean): void; children: ReactNode; label?: string }) {
  const ref = useRef<HTMLDivElement>(null), { root } = useUI(), close = useRef(onClose);
  close.current = onClose;
  // 从弹窗里打开的要挂在弹窗里，否则会被弹窗盖住
  const host = (anchor instanceof HTMLElement && anchor.closest('dialog')) || root;
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current;
      if (!el) return;
      const r = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 1 };
      // 锚点被移除或滚出去了
      if (anchor instanceof HTMLElement && !anchor.isConnected) return close.current();
      const pw = el.offsetWidth, ph = el.offsetHeight;
      let x = r.left, y = r.bottom + 4;
      if (x + pw > innerWidth - 8) x = Math.max(8, r.right - pw);
      if (y + ph > innerHeight - 8) y = Math.max(8, r.top - ph - 4);
      el.style.left = x + 'px';
      el.style.top = y + 'px';
    };
    place();
    ref.current?.querySelector<HTMLElement>('input,button:not(:disabled)')?.focus({ preventScroll: true });
    // 内容变多变少（搜索、加载完）、窗口变化、页面滚动时重新定位
    const ro = new ResizeObserver(place), scroll = (ev: Event) => { if (!ref.current?.contains(ev.target as Node)) place(); };
    if (ref.current) ro.observe(ref.current);
    addEventListener('resize', place);
    if (anchor instanceof HTMLElement) addEventListener('scroll', scroll, true);
    return () => { ro.disconnect(); removeEventListener('resize', place); removeEventListener('scroll', scroll, true); };
  }, [anchor, host]);
  useEffect(() => {
    const down = (e: PointerEvent) => { const t = e.target as Node; if (!ref.current?.contains(t) && !(anchor instanceof HTMLElement && anchor.contains(t))) close.current(); };
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close.current(true); } };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true); };
  }, [anchor]);
  if (!host) return null;
  return createPortal(<div className="pop" ref={ref} role="dialog" aria-label={label}>{children}</div>, host);
}

/** 菜单：上下键移动，回车执行 */
export function Menu({ anchor, items, onClose }: { anchor: Anchor; items: MenuEntry[]; onClose(refocus?: boolean): void }) {
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], edge = { Home: 0, End: -1 }[e.key];
    if (step == null && edge == null) return;
    e.preventDefault();
    const bs = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')], i = bs.indexOf(document.activeElement as HTMLButtonElement);
    (step ? bs[(i + step + bs.length) % bs.length] : bs.at(edge!))?.focus();
  };
  return (
    <Popover anchor={anchor} onClose={onClose}>
      <div role="menu" onKeyDown={key} style={{ display: 'contents' }}>
        {items.map((it, i) => it === '-' ? <hr key={i} /> : 'caption' in it ? <div key={i} className="cap">{it.caption}</div>
          : <button key={i} role={it.checked == null ? 'menuitem' : 'menuitemradio'} aria-checked={it.checked} disabled={it.disabled || !!it.why} title={it.why || undefined} className={`${it.checked ? 'on' : ''}${it.danger ? ' danger' : ''}`.trim() || undefined} onClick={() => { onClose(true); it.run(); }}>{it.label}{it.hint && <small>{it.hint}</small>}</button>)}
      </div>
    </Popover>
  );
}
