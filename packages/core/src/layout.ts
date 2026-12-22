// 画布排版：12 栅格，横向按栅格、纵向按像素（8 的倍数）。界面拖动、AI 摆放、自动排版用同一套算法，结果一致。
//   grid 画布：不重叠，上面有空就往上靠；拖动时其他组件让开
//   free 画布：按给定位置，可以叠放，后面的组件在上层
import type { Dashboard, WidgetDef } from './types';
import type { WidgetType } from './widgets';

export interface Rect { x: number; y: number; w: number; h: number }
export type Rects = Map<string, Rect>;

export const COLS = 12;
/** 纵向最小单位（像素） */
export const ROW = 8;
/** 卡片之间的空隙（像素），画在格子里面：组件占 [y, y+h)，卡片高 h - GAP */
export const GAP = 12;
export const MIN_W = 1;
export const MIN_H = 48;
export const MAX_H = 4000;

export const snapX = (v: number) => Math.round(v * 2) / 2;
export const snapY = (v: number) => Math.round(v / ROW) * ROW;
const overlapX = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w;
export const overlaps = (a: Rect, b: Rect) => overlapX(a, b) && a.y < b.y + b.h && b.y < a.y + a.h;

/** 组件没写 h 时的高度 */
export function defaultHeight(w: WidgetDef, types: Record<string, WidgetType>): number {
  return snapY(types[w.type]?.size?.(w) ?? 336);
}
/** 某个区域里的组件：tab 为 null 是页签上方的公共区；看板没有页签时所有组件都在公共区 */
export const areaWidgets = (d: Pick<Dashboard, 'tabs' | 'widgets'>, tab: string | null) =>
  d.widgets.filter(w => (d.tabs?.length ? w.tab ?? null : null) === tab);

/** 往上靠：按顺序逐个放到不和前面的重叠的最高处 */
function compact(items: [string, Rect][]): Rects {
  const out: Rects = new Map();
  for (const [id, r] of items) {
    let y = 0;
    for (const p of out.values()) if (overlapX(p, r)) y = Math.max(y, p.y + p.h);
    out.set(id, { ...r, y });
  }
  return out;
}
const byPos = (a: [string, Rect], b: [string, Rect]) => a[1].y - b[1].y || a[1].x - b[1].x;

/** 算出一个区域里每个组件的位置。没写 x、y 的按顺序排在有位置的组件下面 */
export function layoutRects(widgets: WidgetDef[], types: Record<string, WidgetType>, canvas: Dashboard['canvas'] = 'grid'): Rects {
  const placed: [string, Rect][] = [], rest: WidgetDef[] = [];
  for (const w of widgets) {
    if (w.x == null || w.y == null) { rest.push(w); continue; }
    const cw = Math.min(COLS, Math.max(MIN_W, w.w));
    placed.push([w.id, { x: Math.max(0, Math.min(COLS - cw, w.x)), y: Math.max(0, w.y), w: cw, h: w.h ?? defaultHeight(w, types) }]);
  }
  const base = canvas === 'free' ? new Map(placed) : compact(placed.sort(byPos));
  let y = Math.max(0, ...[...base.values()].map(r => r.y + r.h));
  for (let i = 0; i < rest.length;) {
    // 一行：从左到右放，宽度合计不超过 12；没写高度的和这一行最高的对齐
    const row: WidgetDef[] = [];
    for (let sum = 0; i < rest.length && (!row.length || sum + rest[i].w <= COLS); i++) { row.push(rest[i]); sum += rest[i].w; }
    const h = Math.max(...row.map(w => w.h ?? defaultHeight(w, types)));
    let x = 0;
    for (const w of row) { const cw = Math.min(COLS, w.w); base.set(w.id, { x, y, w: cw, h: w.h ?? h }); x += cw; }
    y += h;
  }
  return base;
}
export const layoutHeight = (rs: Rects) => Math.max(0, ...[...rs.values()].map(r => r.y + r.h));

/** 移动或缩放一个组件之后的整体位置。grid：越过别的组件一半就换位，其余让开再往上靠；free：只动它自己 */
export function moveRect(rs: Rects, id: string, to: Partial<Rect>, canvas: Dashboard['canvas'] = 'grid'): Rects {
  const old = rs.get(id);
  if (!old) return rs;
  const w = Math.max(MIN_W, Math.min(COLS, snapX(to.w ?? old.w))), n: Rect = { w, x: Math.max(0, Math.min(COLS - w, snapX(to.x ?? old.x))), y: Math.max(0, snapY(to.y ?? old.y)), h: Math.max(MIN_H, Math.min(MAX_H, snapY(to.h ?? old.h))) };
  if (canvas === 'free') return new Map([...rs].map(([k, r]) => [k, k === id ? n : r]));
  const key = ([k, r]: [string, Rect]) => (k === id ? n.y : r.y + r.h / 2);
  const items = [...rs].map(([k, r]) => [k, k === id ? n : r] as [string, Rect]);
  return compact(items.sort((a, b) => key(a) - key(b) || a[1].x - b[1].x));
}

/** 手机上的顺序：按 mobile.order，其余按电脑上从上到下、从左到右；去掉隐藏的 */
export function mobileOrder(d: Dashboard, widgets: WidgetDef[], rs: Rects): WidgetDef[] {
  const order = d.mobile?.order ?? [], hide = new Set(d.mobile?.hidden), at = (w: WidgetDef) => { const i = order.indexOf(w.id); return i < 0 ? 1e6 : i; };
  return widgets.filter(w => !hide.has(w.id)).sort((a, b) => at(a) - at(b) || byPos([a.id, rs.get(a.id)!], [b.id, rs.get(b.id)!]));
}

/**
 * 自动排版：重新决定宽度和顺序，去掉手工位置。
 * 标题和文字在最上，指标卡单独占一行，走势配占比或排行（8 + 4），同类小图两三个一行，表格放最下面占满一行。
 */
export function autoLayout(widgets: WidgetDef[], types: Record<string, WidgetType>): WidgetDef[] {
  const kind = (w: WidgetDef) => types[w.type]?.place ?? 'half';
  const strip = ({ x: _x, y: _y, h: _h, ...w }: WidgetDef, width: number): WidgetDef => ({ ...w, w: width });
  const pick = (k: string) => widgets.filter(w => kind(w) === k);
  const out: WidgetDef[] = [...pick('text').map(w => strip(w, 12)), ...pick('top').map(w => strip(w, 12))];
  const wide = pick('wide'), side = pick('side'), half = pick('half');
  while (wide.length && side.length) out.push(strip(wide.shift()!, 8), strip(side.shift()!, 4));
  const mid = [...wide, ...half, ...(side.length === 1 ? side.splice(0) : [])];
  for (; mid.length >= 2;) out.push(strip(mid.shift()!, 6), strip(mid.shift()!, 6));
  // 落单的：并进小图那一行，或者自己占满
  const small = [...side];
  if (mid.length) { if (small.length === 1) out.push(strip(mid.shift()!, 8), strip(small.shift()!, 4)); else out.push(strip(mid.shift()!, 12)); }
  while (small.length) { const n = small.length === 4 || small.length === 2 ? 2 : Math.min(3, small.length); small.splice(0, n).forEach(w => out.push(strip(w, 12 / n))); }
  return [...out, ...pick('table').map(w => strip(w, 12))];
}
