// 只画看得见的行，上万项也不卡。键盘：上下、翻页、首尾移动，回车或空格选择；搜索框里也能按上下键。
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/** 当前高亮的一行和按键处理。keys 挂在搜索框和列表共同的外层上 */
export function useActive(n: number, o: { pick(i: number): void; left?(i: number): number | void; right?(i: number): number | void }) {
  const [active, setActive] = useState(-1), at = Math.min(active, n - 1);
  const keys = (ev: KeyboardEvent<HTMLElement>) => {
    const typing = (ev.target as HTMLElement).tagName === 'INPUT', button = (ev.target as HTMLElement).tagName === 'BUTTON', k = ev.key;
    if (!n || button || ev.nativeEvent.isComposing) return;
    const to = k === 'ArrowDown' ? Math.min(at + 1, n - 1) : k === 'ArrowUp' ? Math.max(at - 1, 0) : k === 'PageDown' ? Math.min(at + 8, n - 1) : k === 'PageUp' ? Math.max(at - 8, 0)
      : typing ? null : k === 'Home' ? 0 : k === 'End' ? n - 1 : k === 'ArrowLeft' ? o.left?.(Math.max(at, 0)) : k === 'ArrowRight' ? o.right?.(Math.max(at, 0)) : null;
    if (typeof to === 'number') { ev.preventDefault(); setActive(to); return; }
    if ((k === 'Enter' || (k === ' ' && !typing)) && at >= 0) { ev.preventDefault(); o.pick(at); }
  };
  return { active: at, setActive, keys };
}

export function VirtualList({ n, active, row, id, label, multi, tree, height = 264 }: { n: number; active: number; row(i: number): ReactNode; id: string; label: string; multi?: boolean; tree?: boolean; height?: number }) {
  const ref = useRef<HTMLDivElement>(null), [top, setTop] = useState(0), [h, setH] = useState(32), [box, setBox] = useState(height);
  // 触屏上每行高一些，好点
  useEffect(() => { const mq = matchMedia('(pointer:coarse)'), on = () => setH(mq.matches ? 42 : 32); on(); mq.addEventListener('change', on); return () => mq.removeEventListener('change', on); }, []);
  useLayoutEffect(() => { const el = ref.current!, ro = new ResizeObserver(() => setBox(el.clientHeight)); ro.observe(el); return () => ro.disconnect(); }, []);
  useLayoutEffect(() => {
    const el = ref.current!, y = active * h;
    if (active >= 0 && y < el.scrollTop) el.scrollTop = y;
    else if (active >= 0 && y + h > el.scrollTop + el.clientHeight) el.scrollTop = y + h - el.clientHeight;
  }, [active, h]);
  const from = Math.max(0, Math.floor(top / h) - 4), to = Math.min(n, Math.ceil((top + box) / h) + 4);
  return (
    <div ref={ref} className="qlist" style={{ height: Math.min(n * h, height) }} tabIndex={0} id={id} role={tree ? 'tree' : 'listbox'} aria-label={label} aria-multiselectable={multi} aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined} onScroll={ev => setTop(ev.currentTarget.scrollTop)}>
      <div style={{ height: n * h, position: 'relative' }}>
        {Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k).map(i => <div key={i} style={{ position: 'absolute', left: 0, right: 0, top: i * h, height: h }}>{row(i)}</div>)}
      </div>
    </div>
  );
}
