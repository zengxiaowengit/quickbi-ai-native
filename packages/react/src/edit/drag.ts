// 拖拽：用指针事件自己做，鼠标、触屏都能用，弹窗里也能用（原生拖放在触屏上不起作用）。
// 放置区写 data-drop="区名"，里面的每一项写 data-item；只收某些种类的写 data-accept="dim measure"。
// 拖拽只是快捷方式：每个能拖的地方都另有点选或“前移 / 后移”按钮，键盘也能完成。
import type { PointerEvent } from 'react';

export interface DragOptions {
  /** 拖着走的文字 */
  label: string;
  /** 种类，和放置区的 data-accept 对 */
  kind: string;
  /** 放下时调用：放到哪个区、插在第几个前面 */
  drop(zone: string, index: number): void;
  /** 只是点了一下（没有拖动） */
  click?(): void;
}

/** 指针位置对应插在第几个前面。项目可能换行排列，先看行、再看左右；只有一列时看上下 */
export function insertAt(rects: { left: number; right: number; top: number; bottom: number }[], x: number, y: number): number {
  const column = rects.length > 1 && rects.every((r, i) => !i || r.top >= rects[i - 1].bottom - 1);
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (column ? y < (r.top + r.bottom) / 2 : y < r.top || (y <= r.bottom && x < (r.left + r.right) / 2)) return i;
  }
  return rects.length;
}

/** 在 onPointerDown 里调用 */
export function startDrag(ev: PointerEvent<HTMLElement>, o: DragOptions) {
  if (ev.button !== 0) return;
  const src = ev.currentTarget, root = src.closest<HTMLElement>('dialog, .anbi') ?? document.body, x0 = ev.clientX, y0 = ev.clientY, id = ev.pointerId;
  let ghost: HTMLElement | null = null, mark: HTMLElement | null = null, zone: HTMLElement | null = null, at = 0;
  const leave = () => { zone?.removeAttribute('data-over'); mark?.remove(); mark = null; zone = null; };
  const place = (x: number, y: number) => {
    const z = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop]') ?? null, ok = z && (!z.dataset.accept || z.dataset.accept.split(' ').includes(o.kind));
    if (!ok) return leave();
    if (zone !== z) { leave(); zone = z; z.setAttribute('data-over', ''); }
    const items = [...z.querySelectorAll<HTMLElement>('[data-item]')].filter(i => i.closest('[data-drop]') === z), rects = items.map(i => i.getBoundingClientRect());
    at = insertAt(rects, x, y);
    // 插入位置画一条线。弹窗有自己的定位，按弹窗左上角换算
    const r = rects[Math.min(at, rects.length - 1)];
    if (!r) { mark?.remove(); mark = null; return; }
    if (!mark) { mark = document.createElement('div'); mark.className = 'dragmark'; root.append(mark); }
    const column = rects.length > 1 ? rects[1].top >= rects[0].bottom - 1 : z.dataset.dir === 'y', end = at >= rects.length;
    Object.assign(mark.style, column ? { left: `${r.left}px`, top: `${(end ? r.bottom : r.top) - 2}px`, width: `${r.right - r.left}px`, height: '2px' } : { left: `${(end ? r.right : r.left) - 2}px`, top: `${r.top}px`, width: '2px', height: `${r.bottom - r.top}px` });
  };
  const move = (e: globalThis.PointerEvent) => {
    if (e.pointerId !== id) return;
    if (!ghost) {
      if (Math.hypot(e.clientX - x0, e.clientY - y0) < 5) return;
      ghost = document.createElement('div'); ghost.className = 'dragghost'; ghost.textContent = o.label;
      root.append(ghost);
      src.setAttribute('data-dragging', '');
    }
    e.preventDefault();
    Object.assign(ghost.style, { left: `${e.clientX + 10}px`, top: `${e.clientY + 8}px` });
    place(e.clientX, e.clientY);
  };
  const finish = (dropped: boolean) => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', cancel); removeEventListener('keydown', key, true);
    const z = zone, was = !!ghost;
    ghost?.remove(); leave(); src.removeAttribute('data-dragging');
    if (dropped && was && z) o.drop(z.dataset.drop!, at);
    // 拖完松手时浏览器还会补一次点击，不能当成点选
    if (was) { const stop = (e: MouseEvent) => { e.stopPropagation(); e.preventDefault(); }; addEventListener('click', stop, { capture: true, once: true }); setTimeout(() => removeEventListener('click', stop, true)); }
    else if (dropped) o.click?.();
  };
  const up = (e: globalThis.PointerEvent) => { if (e.pointerId === id) finish(true); };
  const cancel = () => finish(false);
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } };
  addEventListener('pointermove', move, { passive: false }); addEventListener('pointerup', up); addEventListener('pointercancel', cancel); addEventListener('keydown', key, true);
}
/** 把一项移到新位置：index 是移动前算的插入点 */
export function moveTo<T>(xs: T[], from: number, index: number): T[] {
  const out = [...xs], [x] = out.splice(from, 1);
  out.splice(index > from ? index - 1 : index, 0, x);
  return out;
}
