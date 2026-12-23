// 页签栏：点击切换；编辑时可以加、双击改名、拖动排序、删除。组件拖到页签上停一下会切过去。
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { areaWidgets, MAX_TABS, type BoardTab } from '@anbi/core';
import { keyHint, useArranging, useEngine, useUI, type MenuEntry } from '../context';
import { Icon } from '../icons';
import { dropIndex, movedIndex } from './geometry';

export function TabBar() {
  const e = useEngine(), ui = useUI(), edit = useArranging(), d = e.board(), tabs = d.tabs ?? [], cur = e.tab(), bar = useRef<HTMLDivElement>(null), [name, setName] = useState<string | null>(null), [slot, setSlot] = useState<{ from: number; to: number } | null>(null), dragged = useRef(false);
  useEffect(() => { bar.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [cur]);
  const go = (id: string) => { if (id !== cur) void ui.act('set_tab', { tab: id }); };
  const keys = (ev: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[ev.key];
    if (ev.key === 'F2' && edit) { ev.preventDefault(); return setName(tabs[i].id); }
    if (to == null || !tabs[to]) return;
    ev.preventDefault(); ev.stopPropagation();
    go(tabs[to].id);
    bar.current?.querySelectorAll<HTMLElement>('[role=tab]')[to]?.focus();
  };
  const remove = (t: BoardTab, at: HTMLElement) => {
    const n = areaWidgets(d, t.id).length, rest = tabs.filter(x => x.id !== t.id), run = (moveTo?: string) => () => void ui.act('remove_tab', { tab: t.id, ...(moveTo != null && { moveTo }) });
    if (!n || !rest.length) return run(n ? '' : undefined)();
    ui.menu(at, [{ caption: `「${t.title}」里的 ${n} 个组件` }, ...rest.map(x => ({ label: `移到「${x.title}」`, run: run(x.id) })), { label: '移到页签上方', run: run('') }, '-', { label: '一起删除', danger: true, run: run() }]);
  };
  const menu = (t: BoardTab, i: number, at: HTMLElement) => ui.menu(at, [
    { label: '改名', hint: keyHint('双击'), run: () => setName(t.id) },
    { label: '左移', disabled: !i, run: () => void ui.act('update_tab', { tab: t.id, index: i - 1 }) },
    { label: '右移', disabled: i === tabs.length - 1, run: () => void ui.act('update_tab', { tab: t.id, index: i + 1 }) },
    '-', { label: '删除页签', danger: true, run: () => remove(t, at) }
  ] satisfies MenuEntry[]);
  const drag = (ev: PointerEvent, from: number) => {
    dragged.current = false;
    if (!edit || ev.button || ev.pointerType === 'touch') return;
    const x0 = ev.clientX, els = [...bar.current!.querySelectorAll<HTMLElement>('.tb-i')], mids = els.map(x => { const r = x.getBoundingClientRect(); return r.left + r.width / 2; });
    let to = -1;
    const move = (m: globalThis.PointerEvent) => { if (!dragged.current && Math.abs(m.clientX - x0) < 5) return; dragged.current = true; to = dropIndex(mids, m.clientX); setSlot({ from, to }); };
    const up = () => { stop(); if (dragged.current && to >= 0 && movedIndex(from, to) !== from) void ui.act('update_tab', { tab: tabs[from].id, index: movedIndex(from, to) }); };
    const key = (k: globalThis.KeyboardEvent) => { if (k.key === 'Escape') { k.stopPropagation(); stop(); } };
    const stop = () => { setSlot(null); removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', stop); removeEventListener('keydown', key, true); };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', stop); addEventListener('keydown', key, true);
  };
  return (
    <div className={`tb${edit ? ' edit' : ''}`} ref={bar}>
      <div className="tb-list" role="tablist" aria-label="页签">
        {tabs.map((t, i) => (
          <div key={t.id} className={`tb-i${t.id === cur ? ' on' : ''}${slot?.from === i ? ' moving' : ''}${slot && slot.to === i ? ' before' : ''}${slot && slot.to === tabs.length && i === tabs.length - 1 ? ' after' : ''}`} data-tab={t.id} role="presentation">
            {name === t.id ? <Rename value={t.title} done={v => { setName(null); if (v && v !== t.title) void ui.act('update_tab', { tab: t.id, title: v }); }} />
              : <button role="tab" aria-selected={t.id === cur} tabIndex={t.id === cur ? 0 : -1} onKeyDown={ev => keys(ev, i)} onPointerDown={ev => drag(ev, i)} onClick={() => { if (!dragged.current) go(t.id); }} onDoubleClick={edit ? () => setName(t.id) : undefined}>{t.title}</button>}
            {edit && t.id === cur && name !== t.id && <button className="icon mini" aria-label={`页签「${t.title}」：更多操作`} onClick={ev => menu(t, i, ev.currentTarget)}><Icon.more /></button>}
          </div>
        ))}
      </div>
      {edit && tabs.length < MAX_TABS && <button className="icon mini tb-new" aria-label="加页签" title="加页签" onClick={() => void addTab(ui, tabs).then(id => { if (id) setName(id); })}><Icon.plus /></button>}
    </div>
  );
}

/** 新页签先起个不重名的名字，加好后直接进入改名 */
export async function addTab(ui: ReturnType<typeof useUI>, tabs: BoardTab[]): Promise<string | undefined> {
  let n = tabs.length + 1;
  while (tabs.some(t => t.title === `页签 ${n}`)) n++;
  return (await ui.act('add_tab', { title: `页签 ${n}` }))?.tab;
}

function Rename({ value, done }: { value: string; done(v: string | null): void }) {
  const ref = useRef<HTMLInputElement>(null), end = useRef(false), [v, setV] = useState(value), finish = (x: string | null) => { if (!end.current) { end.current = true; done(x); } };
  useEffect(() => { ref.current!.focus(); ref.current!.select(); }, []);
  return <input ref={ref} className="tb-name" aria-label="页签名称" maxLength={20} value={v} style={{ width: `${Math.max(4, [...v].reduce((n, c) => n + (c > '\xff' ? 1 : 0.6), 0) + 2)}em` }} onChange={ev => setV(ev.target.value)} onBlur={() => finish(v.trim())} onKeyDown={ev => { ev.stopPropagation(); if (ev.key === 'Enter' && !ev.nativeEvent.isComposing) finish(v.trim()); if (ev.key === 'Escape') finish(null); }} />;
}
