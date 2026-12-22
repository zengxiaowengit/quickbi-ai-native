// 画布上的指针和键盘操作：移动、拉大小、框选、从组件库拖入、方向键、复制粘贴。
// 拖动过程只改 DOM 的 transform，不经过 React，也不重画图表；松手才发一条命令。预览和命令用同一套 moveRects，松手后不会跳。
import { createContext, useContext } from 'react';
import { areaWidgets, defaultHeight, fitGap, layoutHeight, layoutRects, moveRects, type Engine, type Rect, type Rects, type WidgetDef } from '@anbi/core';
import { copyText } from '../clipboard';
import type { UI } from '../context';
import { chartInstances } from '../widgets/instances';
import { autoScroll, boxOf, colWidth, grow, guides, inBox, keyCommand, nudge, resizeRect, shiftRects, slide, type Arrow, type Box, type Dir } from './geometry';

interface Area { el: HTMLElement; /** 占位框、对齐线、框选框画在这一层 */ over: HTMLElement }
interface Session { move(x: number, y: number): void; end(ok: boolean): void; paint(): void; still?: boolean }
interface Pend { tab: string; ids: string[]; next: Rects }

const NEW = '\u0000new', MARK = 'anbi/widgets';
/** 内部剪贴板；系统剪贴板读不到时用它 */
let clip = '';

const div = (cls: string, text = '') => { const d = document.createElement('div'); d.className = cls; d.textContent = text; return d; };
const sizeText = (r: Rect) => `宽 ${r.w}/12 · 高 ${r.h}`;
const css = (el: HTMLElement, b: Box) => { el.style.transform = `translate(${b.left}px,${b.top}px)`; el.style.width = `${b.width}px`; el.style.height = `${b.height}px`; };
/** 正在输入文字或弹窗打开时，快捷键留给它们；在目录、助手、查询条件里时只认撤销重做 */
const typing = (t: Element | null) => !!t?.closest('input,textarea,select,[contenteditable="true"],dialog,.pop') || !!document.querySelector('.anbi dialog[open]');

export class Stage {
  ui: UI | null = null;
  readonly items = new Map<string, HTMLElement>();
  /** 正在执行自己发出的摆放命令：界面不用再闪一下、弹提示 */
  mute = false;
  private areas = new Map<string, Area>();
  private at = new WeakMap<HTMLElement, string>();
  private session: Session | null = null;
  private pend: Pend | null = null;
  private pickedAt = 0;
  private eat = false;
  private pasting: ReturnType<typeof setTimeout> | undefined;
  constructor(readonly e: Engine) {}

  /** 正在拖动或按着方向键：自动刷新要等一等 */
  get busy() { return !!this.session || !!this.pend; }
  /** 区域挂到页面上：公共区的 tab 是空字符串 */
  area(tab: string, a: Area | null) { if (a) this.areas.set(tab, a); else this.areas.delete(tab); }

  // ———————————————————— 位置 ————————————————————

  private place(el: HTMLElement, b: Box) {
    const k = `${b.left},${b.top},${b.width},${b.height}`, old = this.at.get(el);
    if (old === k) return;
    this.at.set(el, k);
    // 刚放上来的组件直接出现在位置上，不从左上角飞过来
    if (old == null) { el.style.transition = 'none'; requestAnimationFrame(() => { el.style.transition = ''; }); }
    css(el, b);
  }
  private cw(tab: string) { return colWidth(this.areas.get(tab)?.el.clientWidth ?? 0); }
  private rects(tab: string): Rects { return this.e.rects(tab || null); }
  private draw(tab: string, rs: Rects, skip?: ReadonlySet<string>) {
    const a = this.areas.get(tab);
    if (!a) return;
    const cw = this.cw(tab);
    for (const [id, r] of rs) { const el = skip?.has(id) ? null : this.items.get(id); if (el) this.place(el, boxOf(r, cw)); }
    const h = `${layoutHeight(rs)}px`;
    if (a.el.style.height !== h) a.el.style.height = h;
  }
  /** 区域重新渲染以后摆好每个组件；正在拖动时按拖动中的样子摆 */
  settle(tab: string) { if (this.session) this.session.paint(); else this.draw(tab, this.pend?.tab === tab ? this.pend.next : this.rects(tab)); }
  private reset() { for (const t of this.areas.keys()) { this.clear(t); this.draw(t, this.rects(t)); } }
  private clear(tab: string) { this.areas.get(tab)?.over.replaceChildren(); }
  private canvas() { return this.e.board().canvas; }
  private tabOf(id: string) { const d = this.e.board(); return (d.tabs?.length && d.widgets.find(w => w.id === id)?.tab) || ''; }
  /** 执行摆放命令；失败时回到原样 */
  private async commit(name: string, args: Record<string, unknown>, select?: (r: any) => string[]) {
    this.mute = true;
    try {
      const r = await this.ui!.act(name, args), ids = r && select?.(r);
      if (ids && ids.join() !== this.e.state.selected.join()) await this.ui!.act('select_widgets', { widgets: ids });
    } finally { this.mute = false; if (!this.session) this.reset(); }
  }

  // ———————————————————— 指针 ————————————————————

  /** 画布上按下：拉边、拖组件、框选。按钮、输入框、滚动条、缩略轴照常工作 */
  down(ev: PointerEvent) {
    this.eat = false;
    if (ev.button || this.session || !this.areas.size) return;
    const t = ev.target as HTMLElement, sel = this.e.state.selected, id = t.closest<HTMLElement>('.ci')?.dataset.id, more = ev.shiftKey || ev.metaKey || ev.ctrlKey, dir = t.dataset.dir as Dir | undefined;
    if (id && dir) { ev.preventDefault(); return this.track(ev, () => this.sizing(ev, id, dir), () => this.pick([id])); }
    if (t.closest('input,select,textarea,.tools,.ch button,[data-nodrag],[contenteditable="true"]') || (t.clientWidth && (ev.offsetX > t.clientWidth || ev.offsetY > t.clientHeight) && getComputedStyle(t).overflow !== 'visible')) return;
    if (!id) {
      if (!t.closest('.cv-board') || t.closest('button,a,.tb,.query')) return;
      return this.track(ev, () => this.marquee(ev, more ? sel : []), () => { if (sel.length && !more) void this.pick([]); });
    }
    const was = sel.includes(id), alone = was && sel.length === 1 && !more;
    // 选中以后再点才传给图表；双击的第二下不算
    if (alone && performance.now() - this.pickedAt > 400) { if (this.grabbable(id, ev)) return; } else this.eat = true;
    this.items.get(id)?.focus({ preventScroll: true });
    // 触屏上从标题栏拖，图表区域留给滚动
    const drag = ev.pointerType !== 'touch' || t.closest('.ch');
    this.track(ev, () => (drag ? this.moving(ev, was ? sel : [id], id) : null), () => { if (!alone) void this.pick(more ? (was ? sel.filter(x => x !== id) : [...sel, id]) : [id]); });
  }
  /** 画布上的点击：刚选中的这一下、拖完松手的这一下，不当成点了图表 */
  click(ev: MouseEvent) { if (this.eat) { this.eat = false; ev.stopPropagation(); ev.preventDefault(); } }
  private async pick(ids: string[]) { this.pickedAt = performance.now(); await this.ui!.act('select_widgets', { widgets: ids }); }
  /** 图表里本来就能拖的东西：缩略轴、视觉映射的手柄 */
  private grabbable(id: string, ev: PointerEvent) {
    const c = chartInstances.get(id), box = c?.getDom().getBoundingClientRect();
    if (!c || !box) return false;
    const hit = (c.getZr() as unknown as { handler: { findHover(x: number, y: number): { target?: { draggable?: unknown; cursor?: string } } } }).handler.findHover(ev.clientX - box.left, ev.clientY - box.top).target;
    return !!hit && (!!hit.draggable || /resize|grab|move/.test(hit.cursor ?? ''));
  }

  /** 按下以后移动超过 4 像素才算拖动；没移动就是点击。贴近上下边缘时自动滚动，Esc 取消 */
  private track(ev: PointerEvent, begin: () => Session | null, click?: () => void) {
    const x0 = ev.clientX, y0 = ev.clientY, pid = ev.pointerId, scroller = (ev.target as Element).closest('.anbi')?.querySelector<HTMLElement>('main[data-scroll]') ?? null;
    let s: Session | null = null, x = x0, y = y0, raf = 0;
    const plan = () => { raf ||= requestAnimationFrame(tick); };
    const tick = () => {
      raf = 0;
      if (!s) return;
      const b = scroller?.getBoundingClientRect(), v = !s.still && b && x > b.left && x < b.right ? autoScroll(y, b.top, b.bottom) : 0;
      if (v && scroller) { const was = scroller.scrollTop; scroller.scrollTop += v; if (scroller.scrollTop !== was) plan(); }
      s.move(x, y);
    };
    const move = (m: PointerEvent) => {
      if (m.pointerId !== pid) return;
      x = m.clientX; y = m.clientY;
      if (!s) {
        if (Math.hypot(x - x0, y - y0) < 4) return;
        s = begin();
        if (!s) return stop();
        this.session = s;
        this.ui?.root?.setAttribute('data-dragging', '');
      }
      m.preventDefault();
      plan();
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', cancel); removeEventListener('keydown', key, true); removeEventListener('scroll', plan, true);
    };
    const finish = (ok: boolean) => { const done = s!; stop(); if (ok) done.move(x, y); this.session = null; this.ui?.root?.removeAttribute('data-dragging'); done.end(ok); };
    const up = (m: PointerEvent) => { if (m.pointerId !== pid) return; if (!s) { stop(); click?.(); return; } this.eat = true; setTimeout(() => { this.eat = false; }); finish(true); };
    const cancel = (m: PointerEvent) => { if (m.pointerId === pid) { if (s) finish(false); else stop(); } };
    const key = (k: KeyboardEvent) => { if (k.key === 'Escape' && s) { k.stopPropagation(); k.preventDefault(); finish(false); } };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', cancel); addEventListener('keydown', key, true); addEventListener('scroll', plan, true);
  }

  /** 指针落在哪：页签按钮，或某个区域 */
  private under(x: number, y: number): { button?: string; tab?: string } {
    const b = document.elementFromPoint(x, y)?.closest<HTMLElement>('.tb [data-tab]')?.dataset.tab;
    if (b) return { button: b };
    const cur = this.e.tab(), pub = this.areas.get('');
    if (cur == null || !pub) return { tab: cur ?? '' };
    return { tab: y < pub.el.getBoundingClientRect().bottom + 24 ? '' : cur };
  }
  /** 停在别的页签上半秒就切过去 */
  private hover = { id: '', t: undefined as ReturnType<typeof setTimeout> | undefined };
  private overTab(id: string) {
    if (this.hover.id === id) return;
    clearTimeout(this.hover.t);
    for (const b of document.querySelectorAll<HTMLElement>('.tb [data-tab]')) b.toggleAttribute('data-over', b.dataset.tab === id);
    this.hover.id = id;
    if (id && id !== this.e.tab()) this.hover.t = setTimeout(() => { if (this.session) void this.ui!.act('set_tab', { tab: id }); }, 500);
  }
  /** 占位框（带尺寸）和对齐线 */
  private mark(tab: string, holds: Rect[], ids: string[], rs: Rects, lines: boolean) {
    const a = this.areas.get(tab), cw = this.cw(tab);
    if (!a) return;
    const out = holds.map((r, i) => { const d = div('cv-hold', i ? '' : sizeText(r)); css(d, boxOf(r, cw)); return d; });
    if (lines) {
      const g = guides(rs, ids, cw);
      for (const x of g.x) { const d = div('cv-line x'); d.style.left = `${x}px`; out.push(d); }
      for (const y of g.y) { const d = div('cv-line y'); d.style.top = `${y}px`; out.push(d); }
    }
    a.over.replaceChildren(...out);
  }

  /** 把一组组件放到指针所在的地方。from 是原来的位置（换算到同一个坐标系），grab 是指针抓住的那一点；fresh 是从组件库来的新组件：放进空位时大小跟着空位，拖出画布就是不加 */
  private carry(from: Map<string, Rect>, lead: string, grab: { x: number; y: number }, ghost: HTMLElement, fresh: boolean, done: (at: { button?: string; tab?: string; to?: Map<string, Rect> }) => void): Session {
    const ids = [...from.keys()], skip = new Set(ids), base = from.get(lead)!, root = this.ui!.root!;
    let key = '', at: { button?: string; tab?: string; to?: Map<string, Rect> } = {}, last = [0, 0];
    root.append(ghost);
    const rest = (tab: string) => { const d = this.e.board(); return layoutRects(areaWidgets(d, tab || null).filter(w => !skip.has(w.id)), this.e.types, d.canvas); };
    const paint = () => {
      for (const id of ids) this.items.get(id)?.toggleAttribute('data-away', true);
      for (const t of this.areas.keys()) {
        if (t !== at.tab || !at.to) { this.clear(t); this.draw(t, at.button || at.tab != null ? rest(t) : this.rects(t), at.button || at.tab != null ? skip : undefined); continue; }
        const next = moveRects(this.rects(t), at.to, this.canvas());
        this.draw(t, next, skip);
        this.mark(t, ids.map(id => next.get(id)!), ids, next, this.canvas() === 'free');
      }
    };
    return {
      paint,
      move: (x, y) => {
        last = [x, y];
        const o = root.getBoundingClientRect();
        ghost.style.transform = `translate(${x - o.left - grab.x}px,${y - o.top - grab.y}px)`;
        const u = this.under(x, y), m = root.querySelector('main')!.getBoundingClientRect();
        this.overTab(u.button ?? '');
        if (fresh && (x < m.left || x > m.right || y < m.top || y > m.bottom)) at = {};
        else if (u.button) at = u;
        else {
          const a = this.areas.get(u.tab!)?.el.getBoundingClientRect();
          if (!a) return;
          const gap = fresh && this.canvas() !== 'free' ? fitGap(this.rects(u.tab!), { x: (x - a.left) / this.cw(u.tab!), y: y - a.top }, base) : null;
          at = { tab: u.tab, to: gap ? new Map([[lead, gap]]) : slide(this.rects(u.tab!), shiftRects(from, (x - grab.x - a.left) / this.cw(u.tab!) - base.x, y - grab.y - a.top - base.y), this.canvas()) };
        }
        const k = `${at.button}|${at.tab}|${at.to && [...at.to.values()].map(r => `${r.x},${r.y},${r.w}`).join()}`;
        if (k !== key) { key = k; paint(); }
      },
      end: ok => {
        this.overTab('');
        ghost.remove();
        for (const t of this.areas.keys()) this.clear(t);
        for (const id of ids) {
          const el = this.items.get(id);
          if (!el) continue;
          el.removeAttribute('data-away');
          // 从松手的地方滑到占位的地方，而不是从原来的位置飞过来
          const area = ok && at.to && this.areas.get(this.tabOf(id))?.el.getBoundingClientRect(), r = from.get(id)!;
          if (area) { const cw = this.cw(this.tabOf(id)), b = boxOf(r, cw); el.style.transition = 'none'; this.at.delete(el); css(el, { ...b, left: last[0] - grab.x - area.left + (r.x - base.x) * cw, top: last[1] - grab.y - area.top + r.y - base.y }); void el.offsetWidth; el.style.transition = ''; this.at.set(el, ''); }
        }
        if (!ok || (!at.to && !at.button)) return this.reset();
        if (at.to && at.tab != null) this.draw(at.tab, moveRects(this.rects(at.tab), at.to, this.canvas()));
        done(at);
      }
    };
  }

  private moving(ev: PointerEvent, ids: string[], lead: string): Session {
    const home = this.tabOf(lead), top = this.areas.get(home)!.el.getBoundingClientRect().top, from = new Map<string, Rect>();
    for (const [t, a] of this.areas) { const dy = Math.round(a.el.getBoundingClientRect().top - top); for (const [id, r] of this.rects(t)) if (ids.includes(id)) from.set(id, { ...r, y: r.y + dy }); }
    const g = this.items.get(lead)!.getBoundingClientRect(), ghost = this.ghost([...from.keys()], g);
    const same = (to: Map<string, Rect>, tab: string) => { const a = this.rects(tab), b = moveRects(a, to, this.canvas()); return b.size === a.size && [...b].every(([id, r]) => { const o = a.get(id); return !!o && o.x === r.x && o.y === r.y; }); };
    return this.carry(from, lead, { x: ev.clientX - g.left, y: ev.clientY - g.top }, ghost, false, at => {
      const all = [...from.keys()];
      if (at.button) { if (all.every(id => this.tabOf(id) === at.button)) return this.reset(); return void this.commit('move_widget', { widgets: all, tab: at.button }, () => all); }
      if (same(at.to!, at.tab!)) return this.reset();
      void this.commit('arrange_widgets', { items: [...at.to!].map(([widget, r]) => ({ widget, ...r, ...(this.tabOf(widget) !== at.tab && { tab: at.tab }) })) }, () => all);
    });
  }
  /** 跟着指针走的影子：复制卡片的样子（画布图表要把像素也复制过来） */
  private ghost(ids: string[], lead: DOMRect): HTMLElement {
    const g = div('cv-ghost');
    for (const id of ids.slice(0, 12)) {
      const el = this.items.get(id), b = el?.getBoundingClientRect();
      if (!el || !b) continue;
      const c = el.cloneNode(true) as HTMLElement, src = el.querySelectorAll('canvas');
      c.querySelectorAll('canvas').forEach((x, i) => { try { x.getContext('2d')?.drawImage(src[i], 0, 0); } catch { /* 画布还没有尺寸 */ } });
      c.querySelectorAll('iframe').forEach(x => x.remove());
      c.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
      css(c, { left: b.left - lead.left, top: b.top - lead.top, width: b.width, height: b.height });
      g.append(c);
    }
    if (ids.length > 1) g.append(div('cv-count', `${ids.length} 个组件`));
    return g;
  }

  /** 从组件库拖一个新组件进来；没拖动就是点击，加在最后 */
  create(ev: PointerEvent, def: Omit<WidgetDef, 'id'>, label: string, add: () => void) {
    if (ev.button || this.session) return;
    this.track(ev, () => {
      if (!this.areas.size) return null;
      const h = def.h ?? defaultHeight({ ...def, id: NEW }, this.e.types), ghost = div('cv-ghost');
      ghost.append(div('cv-chip', label));
      // 指针对着新组件上边靠左的地方
      const grab = { x: Math.min(120, (def.w * this.cw(this.e.tab() ?? '')) / 3), y: 20 }, o = this.ui!.root!.getBoundingClientRect();
      const s = this.carry(new Map([[NEW, { x: 0, y: 0, w: def.w, h }]]), NEW, grab, ghost, true, at => {
        const to = at.to?.get(NEW);
        void this.commit('add_widget', { widget: { ...def, w: undefined, ...to, tab: at.button ?? at.tab ?? '' } }, r => [r.widget]);
      });
      return { ...s, move: (x, y) => { s.move(x, y); ghost.style.transform = `translate(${x - o.left + 10}px,${y - o.top + 10}px)`; } };
    }, add);
  }

  private sizing(ev: PointerEvent, id: string, dir: Dir): Session {
    const tab = this.tabOf(id), a = this.areas.get(tab)!, rs = this.rects(tab), r = rs.get(id)!, cw = this.cw(tab), free = this.canvas() === 'free', y0 = ev.clientY - a.el.getBoundingClientRect().top, el = this.items.get(id)!;
    let to = r;
    el.toggleAttribute('data-sizing', true);
    if (!this.e.state.selected.includes(id)) void this.pick([id]);
    const paint = () => { const next = moveRects(rs, new Map([[id, to]]), this.canvas()); this.draw(tab, next); this.mark(tab, [next.get(id)!], [id], next, true); };
    return {
      paint,
      move: (x, y) => {
        const n = resizeRect(r, dir, (x - ev.clientX) / cw, y - a.el.getBoundingClientRect().top - y0);
        // 自动对齐的画布里组件总是往上靠：拉上边只改高度，不挪到别的组件上面
        if (!free) n.y = r.y;
        if (n.x !== to.x || n.y !== to.y || n.w !== to.w || n.h !== to.h) { to = n; paint(); }
      },
      end: ok => {
        el.removeAttribute('data-sizing');
        this.clear(tab);
        if (!ok || (to.x === r.x && to.y === r.y && to.w === r.w && to.h === r.h)) return this.reset();
        void this.commit('arrange_widgets', { items: [{ widget: id, ...to }] });
      }
    };
  }

  private marquee(ev: PointerEvent, keep: string[]): Session {
    const tabs = [...this.areas], home = tabs.find(([t]) => t === (this.e.tab() ?? '')) ?? tabs[0], el = home[1].el, o = el.getBoundingClientRect(), x0 = ev.clientX - o.left, y0 = ev.clientY - o.top, frame = div('cv-box');
    let hit: string[] = [];
    home[1].over.append(frame);
    return {
      paint: () => { for (const t of this.areas.keys()) this.draw(t, this.rects(t)); },
      move: (x, y) => {
        const b = el.getBoundingClientRect(), box: Box = { left: Math.min(x0, x - b.left), top: Math.min(y0, y - b.top), width: Math.abs(x - b.left - x0), height: Math.abs(y - b.top - y0) };
        css(frame, box);
        hit = [...new Set([...keep, ...[...this.areas].flatMap(([t, a]) => inBox(this.rects(t), { ...box, top: box.top + b.top - a.el.getBoundingClientRect().top }, this.cw(t)))])];
        for (const [id, i] of this.items) i.toggleAttribute('data-hit', hit.includes(id));
      },
      end: ok => {
        frame.remove();
        for (const i of this.items.values()) i.removeAttribute('data-hit');
        if (ok) void this.pick(hit);
      }
    };
  }

  // ———————————————————— 键盘和剪贴板 ————————————————————

  /** 编辑时监听整个页面的快捷键，返回取消函数 */
  listen(): () => void {
    const down = (ev: KeyboardEvent) => {
      const t = document.activeElement;
      if (typing(t) || this.session || ev.defaultPrevented) return;
      const c = keyCommand(ev, this.e.state.selected.length), away = !!t?.closest('.side,.aside,.query');
      if (!c || (away && c.do !== 'undo' && c.do !== 'redo')) return;
      // 粘贴不能拦默认动作：浏览器要靠它发出 paste 事件，才能读到系统剪贴板。没有事件时用内部剪贴板
      if (c.do === 'paste') { clearTimeout(this.pasting); this.pasting = setTimeout(() => void this.paste(clip), 80); return; }
      ev.preventDefault();
      if (c.do !== 'move' && c.do !== 'size') this.flush();
      void this.shortcut(c.do, 'dir' in c ? c.dir : undefined);
    };
    const up = (ev: KeyboardEvent) => { if (ev.key.startsWith('Arrow')) this.flush(); };
    const blur = () => this.flush();
    const paste = (ev: ClipboardEvent) => { if (typing(document.activeElement)) return; const text = ev.clipboardData?.getData('text/plain') ?? ''; clearTimeout(this.pasting); if (text.includes(MARK) || !text) { ev.preventDefault(); void this.paste(text || clip); } };
    addEventListener('keydown', down); addEventListener('keyup', up); addEventListener('blur', blur); document.addEventListener('paste', paste);
    return () => { this.flush(); removeEventListener('keydown', down); removeEventListener('keyup', up); removeEventListener('blur', blur); document.removeEventListener('paste', paste); };
  }
  private async shortcut(cmd: string, dir?: Arrow) {
    const ui = this.ui!, sel = this.e.state.selected;
    if (cmd === 'move' || cmd === 'size') return this.step(cmd, dir!);
    if (cmd === 'undo' || cmd === 'redo') return void ((cmd === 'undo' ? this.e.undoStack : this.e.redoStack).length ? await ui.act(cmd) : ui.toast(cmd === 'undo' ? '没有可以撤销的修改' : '没有可以重做的修改'));
    if (cmd === 'all') return this.pick(this.e.visible().map(w => w.id));
    if (cmd === 'escape') return this.pick([]);
    if (cmd === 'delete') return void (await ui.act('remove_widget', { widgets: sel }));
    if (cmd === 'duplicate') return this.commit('copy_widget', { widgets: sel }, r => r.added);
    if (cmd === 'copy') return this.copy(sel);
  }
  /** 方向键：按住时先在画布上挪，松开才发一条命令 */
  private step(kind: 'move' | 'size', dir: Arrow) {
    const sel = this.e.state.selected, tab = this.pend?.tab ?? this.tabOf(sel[0]), ids = sel.filter(id => this.tabOf(id) === tab), rs = this.pend?.next ?? this.rects(tab);
    if (!this.areas.has(tab)) return;
    const to = kind === 'move' ? nudge(rs, ids, dir, this.canvas()) : grow(rs, ids, dir);
    if (!to) return;
    const next = moveRects(rs, to, this.canvas());
    this.pend = { tab, ids, next };
    this.draw(tab, next);
    this.mark(tab, ids.map(id => next.get(id)!), ids, next, this.canvas() === 'free');
    this.items.get(ids[0])?.scrollIntoView({ block: 'nearest' });
  }
  private flush() {
    const p = this.pend;
    if (!p) return;
    this.pend = null;
    this.clear(p.tab);
    const base = this.rects(p.tab), diff = (a: Rects, b: Rects) => [...a].filter(([id, r]) => { const o = b.get(id); return !o || o.x !== r.x || o.y !== r.y || o.w !== r.w || o.h !== r.h; }).map(([id]) => id);
    if (!diff(p.next, base).length) return;
    // 只写自己动过的就能得到同样的结果时，不带上被挤开的组件
    const mine = new Map(p.ids.map(id => [id, p.next.get(id)!])), ids = diff(p.next, moveRects(base, mine, this.canvas())).length ? diff(p.next, base) : p.ids;
    void this.commit('arrange_widgets', { items: ids.map(id => ({ widget: id, ...p.next.get(id)! })) });
  }
  async copy(ids: string[]) {
    const d = this.e.board(), ws = ids.flatMap(id => d.widgets.filter(w => w.id === id)).map(w => ({ ...w, ...this.rects(this.tabOf(w.id)).get(w.id)!, dataset: w.dataset ?? d.dataset }));
    clip = JSON.stringify({ [MARK]: 1, widgets: ws });
    void copyText(clip);
    this.items.get(ids[0])?.focus({ preventScroll: true });
    this.ui!.toast(`已复制 ${ws.length} 个组件，可以粘贴到这个看板或别的看板`);
  }
  /** 粘贴：保持原来的相对位置，放在当前页签的最下面 */
  private async paste(text: string) {
    let ws: WidgetDef[] = [];
    try { const o = JSON.parse(text); if (o[MARK] && Array.isArray(o.widgets)) ws = o.widgets; } catch { /* 剪贴板里是别的内容 */ }
    if (!ws.length) return;
    const d = this.e.board(), tab = this.e.tab() ?? '', down = layoutHeight(this.rects(tab)), top = Math.min(...ws.map(w => w.y ?? 0));
    await this.commit('add_widgets', { tab, widgets: ws.map(({ tab: _t, dataset, ...w }) => ({ ...w, y: down + (w.y ?? 0) - top, ...(dataset && dataset !== d.dataset && { dataset }) })) }, r => r.added);
    const id = this.e.state.selected[0];
    if (id) requestAnimationFrame(() => this.items.get(id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }
}

export const StageContext = createContext<Stage | null>(null);
export const useStage = () => useContext(StageContext);
