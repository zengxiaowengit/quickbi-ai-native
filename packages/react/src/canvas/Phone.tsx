// 预览：电脑、手机两种，看到的和看的人一样。预览手机时右侧可以调整手机上的顺序、隐藏不需要的组件。
import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { areaWidgets, mobileOrder, type WidgetDef } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { Icon } from '../icons';
import { dropIndex, movedIndex } from './geometry';
import { TypeIcon } from './TypeIcon';

export function PreviewBar() {
  const e = useEngine(), ui = useUI(), p = e.state.layout.preview, set = (preview: 'desktop' | 'phone' | 'off') => () => void ui.act('set_layout', { preview });
  return (
    <div className="pv-bar" role="toolbar" aria-label="预览">
      <span className="pv-t"><b>预览</b><span className="sub">看的人看到的就是这样{e.publishState() === 'published' ? '' : '（发布以后）'}</span></span>
      <div className="seg"><button aria-pressed={p === 'desktop'} onClick={set('desktop')}><Icon.screen />电脑</button><button aria-pressed={p === 'phone'} onClick={set('phone')}><Icon.phone />手机</button></div>
      <span className="pv-r"><button className="btn" onClick={set('off')}>退出预览</button></span>
    </div>
  );
}

/** 390 宽的手机框。里面用容器宽度决定样式，和真手机一致 */
export function PhoneFrame({ children }: { children: ReactNode }) {
  return <div className="ph"><div className="ph-box"><div className="ph-scroll" data-scroll="">{children}</div></div><PhoneOrder /></div>;
}

/** 手机显示：顺序和隐藏。inline：真的在手机上编辑时，放在看板上面，默认收起 */
export function PhoneOrder({ inline }: { inline?: boolean }) {
  const e = useEngine(), ui = useUI(), d = e.board(), [open, setOpen] = useState(!inline), hide = new Set(d.mobile?.hidden), box = useRef<HTMLDivElement>(null), [slot, setSlot] = useState<{ tab: string; from: number; to: number } | null>(null);
  const areas: [string, string, WidgetDef[]][] = [['', d.tabs?.length ? '页签上方' : '', areaWidgets(d, null)], ...(d.tabs ?? []).map(t => [t.id, t.title, areaWidgets(d, t.id)] as [string, string, WidgetDef[]])];
  // 隐藏的也列出来，留在原来的位置上，方便再打开
  const lists = areas.filter(a => a[2].length).map(([id, title, ws]) => ({ id, title, ws: mobileOrder({ ...d, mobile: { order: d.mobile?.order } }, ws, e.rects(id || null)) }));
  const save = (mobile: { order?: string[]; hidden?: string[] }) => ui.act('update_dashboard', { mobile });
  const move = (tab: string, from: number, to: number) => {
    const order = lists.flatMap(l => { const ids = l.ws.map(w => w.id); if (l.id === tab) ids.splice(to, 0, ...ids.splice(from, 1)); return ids; });
    void save({ ...d.mobile, order });
  };
  const toggle = (id: string) => void save({ ...d.mobile, hidden: hide.has(id) ? [...hide].filter(x => x !== id) : [...hide, id] });
  const drag = (ev: PointerEvent<HTMLElement>, tab: string, from: number) => {
    if (ev.button) return;
    ev.preventDefault();
    const rows = [...box.current!.querySelectorAll<HTMLElement>(`[data-list="${CSS.escape(tab)}"] li`)], mids = rows.map(r => { const b = r.getBoundingClientRect(); return b.top + b.height / 2; });
    let to = from;
    setSlot({ tab, from, to });
    const mv = (m: globalThis.PointerEvent) => { to = dropIndex(mids, m.clientY); setSlot({ tab, from, to }); };
    const end = (ok: boolean) => { setSlot(null); removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', no); if (ok && movedIndex(from, to) !== from) move(tab, from, movedIndex(from, to)); };
    const up = () => end(true), no = () => end(false);
    addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', no);
  };
  const some = !!(d.mobile?.order?.length || d.mobile?.hidden?.length);
  return (
    <aside className={`ph-set${inline ? ' inline' : ''}`} aria-label="手机显示">
      <h2><button className="ph-h" aria-expanded={open} disabled={!inline} onClick={() => setOpen(o => !o)}>手机显示{inline && (open ? <Icon.up /> : <Icon.down />)}</button>{open && some && <button className="link" onClick={() => void save({})}>恢复默认</button>}</h2>
      {inline && <p className="sub">手机上可以改显示顺序、隐藏组件；调整位置和大小请用电脑。</p>}
      {open && <div ref={box}>
        {!inline && <p className="sub">拖动调整顺序。不需要在手机上看的，点眼睛隐藏。</p>}
        {lists.map(l => (
          <section key={l.id}>
            {l.title && <h3>{l.title}</h3>}
            <ul data-list={l.id}>
              {l.ws.map((w, i) => (
                <li key={w.id} className={`${hide.has(w.id) ? 'off' : ''}${slot?.tab === l.id && slot.from === i ? ' moving' : ''}${slot?.tab === l.id && slot.to === i ? ' before' : ''}${slot?.tab === l.id && slot.to === l.ws.length && i === l.ws.length - 1 ? ' after' : ''}`}>
                  <span className="ph-grip" title="拖动排序" onPointerDown={ev => drag(ev, l.id, i)}><Icon.grip /></span>
                  <TypeIcon type={w.type} /><span className="ph-n">{w.title}{hide.has(w.id) && <i>（手机上不显示）</i>}</span>
                  <button className="icon mini" aria-label={`${w.title} 上移`} disabled={!i} onClick={() => move(l.id, i, i - 1)}><Icon.up /></button>
                  <button className="icon mini" aria-label={`${w.title} 下移`} disabled={i === l.ws.length - 1} onClick={() => move(l.id, i, i + 1)}><Icon.down /></button>
                  <button className="icon mini" aria-pressed={hide.has(w.id)} aria-label={`手机上隐藏 ${w.title}`} title={hide.has(w.id) ? '在手机上显示' : '在手机上隐藏'} onClick={() => toggle(w.id)}>{hide.has(w.id) ? <Icon.hide /> : <Icon.eye />}</button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {!lists.length && <p className="sub">看板还没有组件。</p>}
      </div>}
    </aside>
  );
}
