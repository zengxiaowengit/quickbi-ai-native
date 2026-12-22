// 画布的计算：像素和栅格换算、拉大小、框选、键盘移动、对齐、自动滚动。都是纯函数，界面只负责把结果画出来。
// 横向单位是栅格（0–12，0.5 的倍数），纵向是像素（8 的倍数），见 core/layout.ts。
import { COLS, GAP, MAX_H, MIN_H, MIN_W, moveRects, overlaps, ROW, snapX, snapY, type Dashboard, type Rect, type Rects } from '@anbi/core';

export interface Box { left: number; top: number; width: number; height: number }
export type Dir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export type Canvas = Dashboard['canvas'];
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** 画布按宽度分三种摆法：phone 单列；narrow 两列；wide 按 12 栅格的位置。编辑时要看到真实位置，只有手机宽度才用单列 */
export type Mode = 'phone' | 'narrow' | 'wide';
export const modeOf = (width: number, editing: boolean): Mode => (width < 560 ? 'phone' : width < 760 && !editing ? 'narrow' : 'wide');

/** 两列摆放时每个组件占几列：宽的占两列，窄的占一列；落单的窄组件也占满，不留空洞 */
export function narrowSpans(ws: { id: string; w: number }[]): Map<string, 1 | 2> {
  const out = new Map<string, 1 | 2>();
  for (let i = 0; i < ws.length; i++) {
    const pair = ws[i].w < 7 && ws[i + 1] && ws[i + 1].w < 7;
    out.set(ws[i].id, pair ? 1 : 2);
    if (pair) out.set(ws[++i].id, 1);
  }
  return out;
}
/** 单列、两列时的高度：图表不要太高也不要太扁，表格在框里滚动；指标卡、文字、手机上的排行按内容（null） */
export function flowHeight(kind: string | undefined, type: string, h: number, mode: 'phone' | 'narrow'): number | null {
  if (type === 'text' || kind === 'tiles' || !kind || (kind === 'list' && mode === 'phone')) return null;
  return kind === 'table' || kind === 'list' ? Math.min(h, 460) : clamp(h, 240, mode === 'phone' ? 340 : 420);
}

/** 一栅格的宽度。组件右边的空隙算在格子里，最右边一列的空隙伸到画布外面 */
export const colWidth = (width: number) => (width + GAP) / COLS;
export const boxOf = (r: Rect, cw: number): Box => ({ left: r.x * cw, top: r.y, width: Math.max(0, r.w * cw - GAP), height: Math.max(0, r.h - GAP) });

/** 拉大小：拖哪条边，对面的边不动。dx 是栅格，dy 是像素 */
export function resizeRect(r: Rect, dir: Dir, dx: number, dy: number): Rect {
  const n = { ...r }, right = r.x + r.w, bottom = r.y + r.h;
  if (dir.includes('e')) n.w = snapX(clamp(r.w + dx, MIN_W, COLS - r.x));
  if (dir.includes('w')) { n.x = snapX(clamp(r.x + dx, 0, right - MIN_W)); n.w = right - n.x; }
  if (dir.includes('s')) n.h = snapY(clamp(r.h + dy, MIN_H, MAX_H));
  if (dir.includes('n')) { n.y = snapY(clamp(r.y + dy, Math.max(0, bottom - MAX_H), bottom - MIN_H)); n.h = bottom - n.y; }
  return n;
}

/** 几个组件一起平移：整体不出左右边界和上边界，相对位置不变 */
export function shiftRects(rs: ReadonlyMap<string, Rect>, dx: number, dy: number): Map<string, Rect> {
  const all = [...rs.values()], left = Math.min(...all.map(r => r.x)), right = Math.max(...all.map(r => r.x + r.w)), top = Math.min(...all.map(r => r.y));
  const x = snapX(clamp(dx, -left, Math.max(-left, COLS - right))), y = snapY(Math.max(dy, -top));
  return new Map([...rs].map(([id, r]) => [id, { ...r, x: r.x + x, y: r.y + y }]));
}

/** 框选：和框有重叠的组件 */
export const inBox = (rs: Rects, b: Box, cw: number): string[] =>
  [...rs].filter(([, r]) => { const x = boxOf(r, cw); return x.left < b.left + b.width && b.left < x.left + x.width && x.top < b.top + b.height && b.top < x.top + x.height; }).map(([id]) => id);

/** 拖到视口边缘时每一帧滚多少像素：离边越近越快 */
export function autoScroll(y: number, top: number, bottom: number, edge = 64, max = 20): number {
  if (y < top + edge) return -Math.ceil(max * Math.min(1, (top + edge - y) / edge));
  if (y > bottom - edge) return Math.ceil(max * Math.min(1, (y - bottom + edge) / edge));
  return 0;
}

export type Arrow = 'left' | 'right' | 'up' | 'down';
const pick = (rs: Rects, ids: string[]) => new Map(ids.flatMap(id => { const r = rs.get(id); return r ? [[id, r] as const] : []; }));
const same = (a: ReadonlyMap<string, Rect>, b: Rects) => [...a].every(([id, r]) => { const o = b.get(id)!; return o.x === r.x && o.y === r.y && o.w === r.w && o.h === r.h; });

/**
 * 自动对齐的画布里在同一行左右挪：越过谁的中线，谁就补到空出来的地方；没越过时贴着它停下，不把它挤到下一行。
 * 往上下拖过半个身位就不算同一行，照常由 moveRects 让开。返回要一起摆放的组件（自己和换了位的）
 */
export function slide(rs: Rects, to: Map<string, Rect>, canvas: Canvas): Map<string, Rect> {
  const [id, n] = [...to][0], o = rs.get(id);
  if (canvas === 'free' || to.size > 1 || !o || n.x === o.x || Math.abs(n.y - o.y) >= o.h / 2) return to;
  const right = n.x > o.x, side = [...rs].filter(([k, r]) => k !== id && r.y < o.y + o.h && o.y < r.y + r.h && (right ? r.x >= o.x + o.w : r.x + r.w <= o.x)), pass = (r: Rect) => (right ? r.x + r.w / 2 < n.x + n.w : r.x + r.w / 2 > n.x);
  const past = side.filter(([, r]) => pass(r)).map(([k, r]) => [k, { ...r, x: r.x + (right ? -o.w : o.w) }] as const), rest = side.filter(([, r]) => !pass(r)).map(([, r]) => r), moved = new Set([id, ...past.map(([k]) => k)]);
  if (past.some(([, p]) => [...rs].some(([k, r]) => !moved.has(k) && overlaps(p, r)))) return to;
  const edge = right ? Math.max(o.x, ...past.map(([, r]) => r.x + r.w)) : Math.min(o.x, ...past.map(([, r]) => r.x - n.w)), wall = right ? Math.min(COLS, ...rest.map(r => r.x)) - n.w : Math.max(0, ...rest.map(r => r.x + r.w));
  return new Map([[id, { ...n, y: o.y, x: right ? Math.max(edge, Math.min(n.x, wall)) : Math.min(edge, Math.max(n.x, wall)) }], ...past]);
}

/** 方向键移动。自由摆放：半格或 8 像素；自动对齐：跳到下一个能放的位置（挨着别的组件就和它换位）。没有可以去的地方返回 null */
export function nudge(rs: Rects, ids: string[], dir: Arrow, canvas: Canvas): Map<string, Rect> | null {
  const mine = pick(rs, ids), s = dir === 'right' || dir === 'down' ? 1 : -1, flat = dir === 'left' || dir === 'right';
  if (!mine.size) return null;
  for (let i = 1; i <= (canvas === 'free' ? 1 : flat ? COLS * 2 : MAX_H / ROW); i++) {
    const to = slide(rs, shiftRects(mine, flat ? s * i * 0.5 : 0, flat ? 0 : s * i * ROW), canvas);
    if (!same(pick(moveRects(rs, to, canvas), ids), rs)) return to;
  }
  return null;
}
/** Shift + 方向键改大小：宽半格、高 8 像素 */
export function grow(rs: Rects, ids: string[], dir: Arrow): Map<string, Rect> | null {
  const to = new Map([...pick(rs, ids)].map(([id, r]) => [id, dir === 'left' || dir === 'right' ? resizeRect(r, 'e', dir === 'right' ? 0.5 : -0.5, 0) : resizeRect(r, 's', 0, dir === 'down' ? ROW : -ROW)]));
  return !to.size || same(to, rs) ? null : to;
}

export type Align = 'left' | 'center' | 'right' | 'top' | 'bottom' | 'width' | 'height' | 'row';
/** 对齐一组组件。等宽、等高以第一个选中的为准；row 排成一行，平分宽度 */
export function align(rs: Rects, ids: string[], how: Align): Map<string, Rect> {
  const mine = pick(rs, ids), all = [...mine.values()], first = all[0], left = Math.min(...all.map(r => r.x)), right = Math.max(...all.map(r => r.x + r.w)), top = Math.min(...all.map(r => r.y)), bottom = Math.max(...all.map(r => r.y + r.h));
  if (how === 'row') {
    const w = Math.max(MIN_W, Math.floor((COLS / mine.size) * 2) / 2), h = Math.max(...all.map(r => r.h)), seq = [...mine].sort((a, b) => a[1].x - b[1].x || a[1].y - b[1].y);
    return new Map(seq.map(([id], i) => [id, { x: Math.min(COLS - w, i * w), y: top + Math.floor((i * w) / COLS) * h, w, h }]));
  }
  return new Map([...mine].map(([id, r]) => [id, {
    ...r,
    ...(how === 'left' && { x: left }), ...(how === 'right' && { x: right - r.w }), ...(how === 'center' && { x: snapX((left + right - r.w) / 2) }),
    ...(how === 'top' && { y: top }), ...(how === 'bottom' && { y: bottom - r.h }),
    ...(how === 'width' && { w: first.w, x: Math.min(r.x, COLS - first.w) }), ...(how === 'height' && { h: first.h })
  }]));
}

/** 自由摆放时的对齐线：和别的组件的边或中线对上时画出来，返回画布里的像素位置 */
export function guides(rs: Rects, ids: string[], cw: number): { x: number[]; y: number[] } {
  const mine = pick(rs, ids), others = [...rs].filter(([id]) => !mine.has(id)).map(([, r]) => r), x = new Set<number>(), y = new Set<number>();
  const xs = (r: Rect) => [r.x * cw, (r.x + r.w) * cw - GAP], ys = (r: Rect) => [r.y, r.y + r.h - GAP];
  for (const m of mine.values()) for (const o of others) {
    for (const v of xs(m)) if (xs(o).some(k => Math.abs(k - v) < 0.5)) x.add(Math.round(v));
    for (const v of ys(m)) if (ys(o).some(k => Math.abs(k - v) < 0.5)) y.add(Math.round(v));
  }
  return { x: [...x], y: [...y] };
}

/** 拖动排序：按每一项的中点决定插在第几个前面 */
export const dropIndex = (mids: number[], at: number) => mids.filter(m => m < at).length;
/** 从列表里拿走第 from 个、放到落点 slot（按拿走之前的下标数）之后，它是第几个 */
export const movedIndex = (from: number, slot: number) => (slot > from ? slot - 1 : slot);

type KeyCmd = { do: 'move' | 'size'; dir: Arrow } | { do: 'delete' | 'copy' | 'paste' | 'duplicate' | 'undo' | 'redo' | 'all' | 'escape' };
/** 快捷键 → 操作。选中组件以后才有意义的键，没选中时不拦，页面照常滚动 */
export function keyCommand(k: { key: string; shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }, selected: number): KeyCmd | null {
  const mod = k.metaKey || k.ctrlKey, key = k.key.length === 1 ? k.key.toLowerCase() : k.key;
  if (k.altKey) return null;
  if (mod) {
    if (key === 'z') return { do: k.shiftKey ? 'redo' : 'undo' };
    if (k.shiftKey) return null;
    if (key === 'y') return { do: 'redo' };
    if (key === 'a') return { do: 'all' };
    if (key === 'v') return { do: 'paste' };
    return selected && (key === 'c' || key === 'd') ? { do: key === 'c' ? 'copy' : 'duplicate' } : null;
  }
  if (!selected) return null;
  if (key === 'Escape') return { do: 'escape' };
  if (key === 'Delete' || key === 'Backspace') return { do: 'delete' };
  const dir = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as Record<string, Arrow>)[key];
  return dir ? { do: k.shiftKey ? 'size' : 'move', dir } : null;
}
