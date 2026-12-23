// 画布：公共区在上、页签在下。宽屏按 12 栅格绝对定位（位置由 stage 直接写到 DOM），窄屏两列、手机单列。
import { Component, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { areaWidgets, mobileOrder, starter, type WidgetDef } from '@anbi/core';
import { WidgetCard } from '../Card';
import { useArranging, useEngine, useSide, useUI } from '../context';
import { explain } from '../data';
import { Icon } from '../icons';
import { QueryBar } from '../QueryBar';
import { renderers } from '../widgets/registry';
import { flowHeight, modeOf, narrowSpans, type Dir, type Mode } from './geometry';
import { PhoneOrder } from './Phone';
import { useStage } from './stage';
import { TabBar } from './Tabs';

const DIRS: Dir[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

function useWidth(ref: RefObject<HTMLElement | null>) {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!, read = () => { if (el.clientWidth) setW(el.clientWidth); }, ro = new ResizeObserver(read);
    read();
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/** 条件栏吸在顶上时，页签栏吸在它下面，不叠在一起 */
function useStick(board: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = board.current!, q = el.parentElement!.querySelector<HTMLElement>(':scope>.query'), read = () => el.style.setProperty('--stick', `${q && getComputedStyle(q).position === 'sticky' ? q.offsetHeight : 0}px`), ro = new ResizeObserver(read);
    read();
    if (q) ro.observe(q);
    return () => ro.disconnect();
  });
}

/** 每个页签各自记住滚动到哪；没看过的页签从页签栏开始看 */
const seen = new Map<string, number>();
function useTabScroll(board: RefObject<HTMLElement | null>, dash: string, tab: string | null) {
  const cur = useRef('');
  useLayoutEffect(() => {
    const box = board.current?.closest<HTMLElement>('[data-scroll]'), key = `${dash}/${tab ?? ''}`, was = cur.current;
    if (!box || was === key) return;
    cur.current = key;
    if (!was) return;
    if (was.split('/')[0] !== dash) { box.scrollTop = seen.get(key) ?? 0; return; }
    // 吸顶的元素量不出原来的位置，用它后面那块的顶边倒推
    const bar = board.current!.querySelector<HTMLElement>('.tb'), next = bar?.nextElementSibling;
    const top = bar && next ? box.scrollTop + next.getBoundingClientRect().top - box.getBoundingClientRect().top - bar.offsetHeight - 12 - parseFloat(getComputedStyle(bar).top) : 0;
    box.scrollTop = seen.get(key) ?? Math.min(box.scrollTop, top);
  });
  useEffect(() => {
    const box = board.current?.closest<HTMLElement>('[data-scroll]');
    if (!box) return;
    const on = () => { seen.set(cur.current, box.scrollTop); };
    box.addEventListener('scroll', on, { passive: true });
    return () => box.removeEventListener('scroll', on);
  }, [board]);
}

export function Board() {
  const e = useEngine(), ui = useUI(), { setSide } = useSide(), stage = useStage()!, edit = useArranging(), d = e.board(), tab = e.tab(), ref = useRef<HTMLDivElement>(null), width = useWidth(ref), mode = modeOf(width, edit);
  useStick(ref);
  useTabScroll(ref, e.state.dash, tab);
  useEffect(() => (edit ? stage.listen() : undefined), [edit, stage]);
  const pub = areaWidgets(d, null), mine = tab == null ? pub : areaWidgets(d, tab), arrange = edit && mode === 'wide', only = e.controls(tab).length > 0 && tab != null;
  const area = (id: string, ws: WidgetDef[]) => <Area key={`${e.state.dash}/${id}/${mode}`} tab={id} ws={ws} mode={mode} width={width} edit={edit} />;
  return (
    <div ref={ref} className={`cv-board ${mode}${arrange ? ' arrange' : ''}`}
      onPointerDown={arrange ? ev => stage.down(ev.nativeEvent) : undefined} onClickCapture={arrange ? ev => stage.click(ev.nativeEvent) : undefined}
      onDoubleClick={arrange ? ev => { const t = ev.target as HTMLElement, id = t.closest<HTMLElement>('.ci')?.dataset.id; if (id && !t.closest('button,.tools,[data-dir]')) ui.panel({ kind: 'widget', id }); } : undefined}>
      {width > 0 && <>
        {edit && mode === 'phone' && <PhoneOrder inline />}
        {tab != null && <>
          {(pub.length > 0 || arrange) && area('', pub)}
          <TabBar />
          {only && <QueryBar at="tab" />}
        </>}
        {area(tab ?? '', mine)}
        {!mine.length && <Blank key={`${e.state.dash}/${tab}`} tab={tab != null} open={arrange} />}
        {arrange && mine.length > 0 && <button className="cv-add" onClick={() => setSide('library')}><Icon.plus />加组件</button>}
      </>}
    </div>
  );
}

function Area({ tab, ws, mode, width, edit }: { tab: string; ws: WidgetDef[]; mode: Mode; width: number; edit: boolean }) {
  const e = useEngine(), stage = useStage()!, el = useRef<HTMLDivElement>(null), over = useRef<HTMLDivElement>(null), wide = mode === 'wide', last = useRef(width), d = e.board();
  useLayoutEffect(() => {
    if (!wide) return;
    stage.area(tab, { el: el.current!, over: over.current! });
    return () => stage.area(tab, null);
  }, [stage, tab, wide]);
  // 每次渲染后都摆一遍：只有位置变了的才会写 DOM
  useLayoutEffect(() => {
    if (!wide) return;
    // 窗口变宽变窄、展开目录时直接到位，不做位移动画
    if (last.current !== width) { last.current = width; const x = el.current!; x.setAttribute('data-still', ''); requestAnimationFrame(() => x.removeAttribute('data-still')); }
    stage.settle(tab);
  });
  const sel = new Set(e.state.selected);
  if (wide) return (
    <div ref={el} className={`cv${!ws.length && edit ? ' none-yet' : ''}`} data-area={tab}>
      {ws.map(w => <Item key={w.id} w={w} on={edit && sel.has(w.id)} arrange={edit} />)}
      {!ws.length && edit && !tab && !!d.tabs?.length && <p className="cv-pub">拖到这里的组件，切换页签时一直显示</p>}
      <div ref={over} className="cv-over" aria-hidden="true" />
    </div>
  );
  const rs = e.rects(tab || null), list = mobileOrder(mode === 'phone' ? d : { ...d, mobile: undefined }, ws, rs), spans = narrowSpans(list.map(w => ({ id: w.id, w: rs.get(w.id)!.w })));
  return (
    <div className="cv flow">
      {list.map(w => { const h = flowHeight(renderers[w.type]?.kind, w.type, rs.get(w.id)!.h, mode); return <Item key={w.id} w={w} on={false} style={{ ...(mode === 'narrow' && { gridColumn: `span ${spans.get(w.id)}` }), ...(h && { height: h }) }} />; })}
    </div>
  );
}

function Item({ w, on, arrange, style }: { w: WidgetDef; on: boolean; arrange?: boolean; style?: CSSProperties }) {
  const ui = useUI(), e = useEngine(), stage = useStage()!;
  return (
    <div className={`ci${on ? ' on' : ''}`} data-id={w.id} style={style} ref={el => { if (el) stage.items.set(w.id, el); return () => { if (stage.items.get(w.id) === el) stage.items.delete(w.id); }; }}
      {...(arrange && {
        tabIndex: 0, role: 'group', 'aria-label': `${w.title}${on ? '（已选中）' : ''}。回车打开设置，空格选中，选中后用方向键移动、Shift 加方向键改大小`,
        onKeyDown: ev => {
          if (ev.target !== ev.currentTarget) return;
          if (ev.key === 'Enter') { ev.preventDefault(); ui.panel({ kind: 'widget', id: w.id }); }
          if (ev.key === ' ') { ev.preventDefault(); const s = e.state.selected; void ui.act('select_widgets', { widgets: s.includes(w.id) ? s.filter(x => x !== w.id) : [...s, w.id] }); }
        }
      })}>
      <Guard key={JSON.stringify([w.type, w.dataset, w.dims, w.measures])} title={w.title}><WidgetCard w={w} /></Guard>
      {arrange && DIRS.map(x => <i key={x} className={`cv-rz ${x}`} data-dir={x} />)}
    </div>
  );
}

/** 一个组件画崩了不能拖垮整个看板 */
class Guard extends Component<{ title: string; children: ReactNode }, { err: unknown }> {
  override state = { err: null as unknown };
  static getDerivedStateFromError(err: unknown) { return { err: err ?? new Error('未知错误') }; }
  override render() {
    if (!this.state.err) return this.props.children;
    const x = explain(this.state.err);
    return <section className="card" aria-label={this.props.title}><div className="ch"><h3>{this.props.title}</h3></div><div className="body"><div className="cd-state" role="alert"><Icon.warn /><b>这个组件画不出来</b><p>{x.hint}</p><button className="btn" onClick={() => this.setState({ err: null })}>重试</button></div></div></section>;
  }
}

function Blank({ tab, open }: { tab: boolean; open: boolean }) {
  const e = useEngine(), ui = useUI(), { setSide } = useSide(), edit = useArranging(), what = tab ? '这个页签' : '这个看板', eg = starter('bar', e.dataset());
  // 空着的时候下一步就是加组件，直接把组件库打开
  useEffect(() => { if (open) setSide('library'); }, [open, setSide]);
  if (e.notEditable() || e.state.layout.preview) return <div className="blank"><p>{what}还没有内容。</p><p className="sub">请联系看板负责人添加。</p></div>;
  return (
    <div className="blank cv-blank">
      <Icon.tidy />
      <p>{what}还没有组件</p>
      <p className="sub">{edit ? '从左边的组件库拖过来，或者点一下直接添加。' : '进入编辑，从组件库里挑图表放进来。'}</p>
      <p className="row"><button className="btn pri" onClick={() => { if (!edit) void ui.act('set_layout', { edit: true }); setSide('library'); }}>+ 加组件</button></p>
      {ui.ask && 'def' in eg && <p className="sub">也可以告诉 AI 助手：“加一个{eg.def.title}的柱图”。</p>}
    </div>
  );
}
