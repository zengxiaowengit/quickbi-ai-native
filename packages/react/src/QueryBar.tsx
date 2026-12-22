// 查询条件：先改草稿，点“查询”才生效；“重置”恢复看板的默认条件。看板的条件在前，当前页签自己的在后。
// 一行放不下时收进“更多条件”；窄屏只露第一个，其余在底部面板里。编辑模式下直接在这里添加、拖动、设置。
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { MAX_CONTROLS, type Filter, type PlacedControl } from '@anbi/core';
import { useEngine, useUI } from './context';
import { startDrag } from './edit/drag';
import { childrenOf, detail, fromState, isEmpty, reach, summary, toFilter, valueKey, type Value } from './controls/model';
import { DatePanel } from './controls/DatePanel';
import { ListPanel } from './controls/ListPanel';
import { Sheet } from './controls/Sheet';
import { TreePanel } from './controls/TreePanel';
import { Icon } from './icons';
import { AddControl, ControlSettings } from './load';
import { Popover } from './Popover';

/** 草稿：base 是改的时候这个条件原来的样子。原来的样子变了（AI 改了、换了看板），这条草稿就作废 */
type Draft = Record<string, { base: string; v: Value }>;
const NARROW = 520;

/** at：all 看板和当前页签的条件放在一起；board、tab 只显示其中一种，画布把页签条件单独放在页签下面时用 */
export function QueryBar({ at = 'all' }: { at?: 'all' | 'board' | 'tab' }) {
  const e = useEngine(), ui = useUI(), s = e.state, edit = s.layout.edit && !s.layout.preview, tab = e.tab(), tabs = e.board().tabs;
  const own = at === 'tab' ? [] : e.controls(null), inTab = at === 'board' || !tab ? [] : e.controls(tab), controls = [...own, ...inTab];
  const [draft, setDraft] = useState<Draft>({}), [pop, setPop] = useState<{ id: string; el: HTMLElement; miss?: boolean } | null>(null), [sheet, setSheet] = useState<string | null>(null), [setting, setSetting] = useState<string | null>(null), [adding, setAdding] = useState<{ el: HTMLElement; tab: string } | null>(null);
  const [more, setMore] = useState(false), [narrow, setNarrow] = useState(false), bar = useRef<HTMLElement>(null), fit = useFit(bar, controls.map(c => c.id).join(), more || edit, setNarrow);
  const live = useRef(draft); live.current = draft;

  const now = (c: PlacedControl, d = draft): Value => { const cur = fromState(e, c), x = d[c.id]; return x && x.base === valueKey(c, cur) ? x.v : cur; };
  const changed = (c: PlacedControl, d = draft) => valueKey(c, now(c, d)) !== valueKey(c, fromState(e, c));
  const dirty = controls.filter(c => changed(c));
  // 换看板、换页签时，没提交的改动不带过去
  useEffect(() => { setDraft({}); setPop(null); setSheet(null); setSetting(null); setAdding(null); }, [s.dash]);
  useEffect(() => { if (setting && !controls.some(c => c.id === setting)) setSetting(null); });

  /** 按草稿算的全部条件，查下级可选值时用 */
  const drafted = (d: Draft): Filter[] => { const all = e.allControls().filter(c => c.kind !== 'date'), ids = new Set(all.map(c => c.id)); return [...s.filters.filter(f => !f.control || !ids.has(f.control)), ...all.map(c => toFilter(c, now(c, d)))]; };
  const put = (c: PlacedControl, v: Value, d = live.current): Draft => (live.current = { ...d, [c.id]: { base: valueKey(c, fromState(e, c)), v } });
  const change = async (c: PlacedControl, v: Value) => {
    setDraft(put(c, v));
    // 级联：上级改了，下级里选不到的去掉，并说一声
    for (const k of childrenOf(c.id, e.allControls())) {
      const cur = now(k, live.current);
      if (k.kind !== 'select' || !cur.values?.length || cur.not) continue;
      const ok = await e.controlValues(k, drafted(live.current)).catch(() => null), left = ok ? cur.values.filter(x => ok.includes(x)) : cur.values, gone = cur.values.length - left.length;
      if (!gone || now(k, live.current).values !== cur.values) continue;
      setDraft(put(k, { values: left }));
      ui.toast(`已从「${e.controlLabel(k)}」里去掉 ${gone} 项：不在选中的${e.controlLabel(c)}里`);
    }
  };
  const submit = async () => {
    setPop(null); setSheet(null);
    const list = controls.filter(c => changed(c, live.current));
    if (!list.length) { await ui.act('refresh'); return; }
    const main = e.mainDate(), arg = (c: PlacedControl) => { const r = now(c, live.current).range!; return r.preset ? { preset: r.preset } : { from: r.from, to: r.to }; };
    const m = list.find(c => c.id === main?.id), dates = list.filter(c => c.kind === 'date' && c !== m), rest = list.filter(c => c.kind !== 'date');
    const ok = await ui.act('set_query', { ...(m && { range: arg(m) }), ...(dates.length && { ranges: Object.fromEntries(dates.map(c => [c.id, arg(c)])) }), ...(rest.length && { filters: rest.map(c => toFilter(c, now(c, live.current))) }) });
    if (ok !== null) setDraft({});
  };
  const reset = () => { setDraft({}); setPop(null); setSheet(null); void ui.act('reset_query'); };
  const enter = (ev: KeyboardEvent) => { if (ev.key === 'Enter') { ev.preventDefault(); void submit(); } };

  const panel = (c: PlacedControl, done: () => void): ReactNode => {
    const v = now(c), label = e.controlLabel(c);
    if (c.kind === 'date') return <DatePanel key={c.id} value={v.range!} info={e.dataRange()} grain={c.grain} narrow={narrow} realtime={e.dataset().realtime} preset={k => e.presetRange(k)} onChange={range => void change(c, { range })} onDone={done} />;
    if (c.kind === 'select') return <>
      {v.not && <p className="qnote">现在是“不包含”这些取值。重新勾选后变成“只看”。</p>}
      <ListPanel key={c.id} label={label} value={v.not ? [] : v.values ?? []} single={c.single} version={JSON.stringify(c.parent ? drafted(draft).filter(f => f.control && f.control !== c.id) : 0)} load={q => e.controlValues(c, drafted(live.current), q)} onChange={(values, all) => void change(c, { values, ...(all && { all }) })} onDone={done} />
    </>;
    if (c.kind === 'tree') return <TreePanel key={c.id} label={label} value={v.paths ?? []} load={() => e.tree(c.levels!)} onChange={(paths, all) => void change(c, { paths, ...(all && { all }) })} />;
    return <div className="qpanel qinline">{typed(c, true)}</div>;
  };
  /** 数值范围、文字包含：直接在条上输入 */
  const typed = (c: PlacedControl, wide = false) => {
    const v = now(c), label = e.controlLabel(c), unit = e.dataset().measures[c.field!]?.unit;
    if (c.kind === 'text') return <input className={`qin${wide ? ' wide' : ''}`} type="search" placeholder="包含的文字" aria-label={`${label}包含`} value={v.values?.[0] ?? ''} onChange={ev => void change(c, { values: ev.target.value ? [ev.target.value] : [] })} onKeyDown={enter} />;
    const box = (k: 'min' | 'max', t: string) => <NumberBox label={`${label}${t}`} placeholder={t} value={v[k]} onChange={n => void change(c, { min: v.min, max: v.max, [k]: n })} onEnter={enter} />;
    return <>{box('min', '最小')}<i>–</i>{box('max', '最大')}{unit && <small>{unit}</small>}</>;
  };
  const typing = (c: PlacedControl) => c.kind === 'number' || c.kind === 'text';

  const item = (c: PlacedControl, i: number, group: string) => {
    const v = now(c), label = e.controlLabel(c), id = `anbi-q-${c.id.replace(/\W/g, '-')}`, r = reach(e, c), date = c.kind === 'date' ? v.range : undefined, isDirty = changed(c), title = `${label}：${detail(e, c, v)}${isDirty ? '（还没查询）' : ''}`;
    const toggle = (el: HTMLElement) => { setSetting(null); setPop(p => (p?.id === c.id && !p.miss ? null : { id: c.id, el })); };
    return (
      <div key={c.id} data-item className={`qc${isDirty ? ' dirty' : ''}${isEmpty(c, v) ? '' : ' set'}${setting === c.id ? ' cur' : ''}${!edit && i >= fit ? ' hid' : ''}`}>
        {edit && <button className="qgrip" aria-label={`拖动「${label}」调整顺序，回车打开设置`} title="拖动调整顺序" onPointerDown={ev => startDrag(ev, { label, kind: 'control', click: () => setSetting(c.id), drop: (zone, to) => drop(c, group, i, zone, to) })} onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setSetting(c.id); } if (ev.key === 'ArrowLeft' && i) void ui.act('update_control', { control: c.id, index: i - 1 }); if (ev.key === 'ArrowRight') void ui.act('update_control', { control: c.id, index: i + 1 }); }} />}
        {typing(c) ? <div className="qb qi" title={title}><span id={id}>{label}</span>{typed(c)}</div> : (
          <button className="qb" title={title} aria-haspopup="dialog" aria-expanded={pop?.id === c.id && !pop.miss} aria-labelledby={`${id} ${id}-v`} onClick={ev => toggle(ev.currentTarget)}>
            <span id={id}>{label}</span><b id={`${id}-v`}>{summary(e, c, v)}{date?.preset && <small>{date.from}{date.to !== date.from && ` 至 ${date.to.slice(0, 4) === date.from.slice(0, 4) ? date.to.slice(5) : date.to}`}</small>}</b>
          </button>
        )}
        {c.kind !== 'date' && !typing(c) && !isEmpty(c, v) && <button className="qx" aria-label={`清空${label}`} title="清空" onClick={() => void change(c, {})}><Icon.close /></button>}
        {r.miss.length > 0 && <button className="qmiss" aria-label={`${label}有 ${r.miss.length} 个图不受影响，点开看是哪些`} title={`有 ${r.miss.length} 个图不受它影响`} onClick={ev => { const el = ev.currentTarget; setPop(p => (p?.id === c.id && p.miss ? null : { id: c.id, el, miss: true })); }}><i /></button>}
        {edit && <button className="qset" aria-label={`设置「${label}」`} title="设置" aria-pressed={setting === c.id} onClick={() => { setPop(null); setSetting(x => (x === c.id ? null : c.id)); }}><Gear /></button>}
      </div>
    );
  };
  const drop = (c: PlacedControl, group: string, from: number, zone: string, to: number) => {
    const index = zone === group && to > from ? to - 1 : to;
    if (zone === group && index === from) return;
    void ui.act('update_control', { control: c.id, index, ...(zone !== group && { tab: zone.slice(2) }) });
  };
  const add = (t: string, text: string) => <button className="qadd" disabled={(t ? e.controls(t) : e.controls(null)).length >= MAX_CONTROLS} onClick={ev => { const el = ev.currentTarget; setAdding(a => (a?.el === el ? null : { el, tab: t })); }}>{text}</button>;

  const popped = pop && controls.find(c => c.id === pop.id), sheetOf = sheet && sheet !== '*' ? controls.find(c => c.id === sheet) : null, hidden = edit ? 0 : Math.max(0, controls.length - fit), closed = useCallback((back?: boolean) => { setPop(p => { if (back) p?.el.focus(); return null; }); }, []);
  if (!controls.length && !edit) return null;
  const tabName = tabs?.find(t => t.id === tab)?.title, extra = controls.slice(1).filter(c => !isEmpty(c, now(c))).length;

  if (narrow && !edit) return (
    <section ref={bar} className="query slim" aria-label="查询条件">
      <button className="qb" onClick={() => setSheet(controls[0].id)}><span>{e.controlLabel(controls[0])}</span><b>{summary(e, controls[0], now(controls[0]))}</b></button>
      {controls.length > 1 && <button className="btn qall" onClick={() => setSheet('*')}>筛选{extra > 0 && <i aria-label={`${extra} 个有条件`}>{extra}</i>}</button>}
      {sheet === '*' && (
        <Sheet title="查询条件" onClose={() => setSheet(null)} foot={<><button className="btn" onClick={reset}>重置</button><button className={`btn pri${dirty.length ? ' dirty' : ''}`} onClick={() => void submit()}>查询</button></>}>
          <div className="qrows">{controls.map(c => { const r = reach(e, c); return typing(c) ? <div key={c.id} className="qrow"><span>{e.controlLabel(c)}</span><div className="qi">{typed(c)}</div></div>
            : <button key={c.id} className="qrow" onClick={() => setSheet(c.id)}><span>{e.controlLabel(c)}{r.miss.length > 0 && <small>{r.miss.length} 个图不受影响</small>}</span><b>{summary(e, c, now(c))}</b></button>; })}</div>
        </Sheet>
      )}
      {sheetOf && <Sheet title={e.controlLabel(sheetOf)} onClose={() => setSheet(null)} onBack={controls.length > 1 ? () => setSheet('*') : undefined} foot={<button className={`btn pri${dirty.length ? ' dirty' : ''}`} onClick={() => void submit()}>查询</button>}>{panel(sheetOf, () => void submit())}</Sheet>}
    </section>
  );

  return (
    <section ref={bar} className={`query${edit ? ' ed' : ''}`} aria-label="查询条件">
      <div className="qitems" {...(edit && at !== 'tab' && { 'data-drop': 't:', 'data-accept': 'control' })}>
        {own.map((c, i) => item(c, i, 't:'))}
        {edit && at !== 'tab' && add('', '+ 添加条件')}
        {!edit && !!inTab.length && at === 'all' && inTab.map((c, i) => item(c, own.length + i, `t:${tab}`))}
      </div>
      {hidden > 0 && <button className="btn qmore" aria-expanded={false} onClick={() => setMore(true)}>更多条件（{hidden}）</button>}
      {more && !edit && <button className="btn qmore on" aria-expanded onClick={() => setMore(false)}>收起</button>}
      {edit && tab && at !== 'board' && <div className="qitems qtab" data-drop={`t:${tab}`} data-accept="control"><span className="qg" title="只管这个页签里的图">仅「{tabName}」</span>{inTab.map((c, i) => item(c, i, `t:${tab}`))}{add(tab, '+ 添加')}</div>}
      {controls.length > 0 && <div className="qacts">
        {dirty.length > 0 && <span className="qhint" role="status">改了 {dirty.length} 个条件，还没查询</span>}
        <button className={`btn pri${dirty.length ? ' dirty' : ''}`} onClick={() => void submit()}>查询</button>
        <button className="btn" onClick={reset}>重置</button>
      </div>}
      {popped && pop && (pop.miss ? <Popover anchor={pop.el} onClose={closed} label="不受影响的图"><MissList r={reach(e, popped)} /></Popover>
        : <Popover anchor={pop.el} onClose={closed} label={`选择${e.controlLabel(popped)}`}><div className="qpop">{panel(popped, () => closed(true))}</div></Popover>)}
      {adding && <Suspense><AddControl anchor={adding.el} tab={adding.tab} onClose={() => setAdding(null)} onAdded={id => { setAdding(null); setSetting(id); }} /></Suspense>}
      {setting && <Suspense><ControlSettings key={setting} id={setting} onClose={() => setSetting(null)} /></Suspense>}
    </section>
  );
}

const Gear = () => <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.5h6M12 4.5h2M2 11.5h2M8 11.5h6" /><circle cx="10" cy="4.5" r="1.8" /><circle cx="6" cy="11.5" r="1.8" /></svg>;

/** 哪些图不受这个条件影响，为什么 */
function MissList({ r }: { r: ReturnType<typeof reach> }) {
  return (
    <div className="qmisses">
      <p>管 {r.hit.length} 个图，这 {r.miss.length} 个不受影响：</p>
      <ul>{r.miss.map(({ w, why }) => <li key={w.id}><b>{w.title || '（没有标题）'}</b><small>{why}</small></li>)}</ul>
    </div>
  );
}

/** 数值输入：允许打到一半（如“-”“1.”），能读成数字时才生效 */
function NumberBox({ value, label, placeholder, onChange, onEnter }: { value?: number; label: string; placeholder: string; onChange(n: number | undefined): void; onEnter(ev: KeyboardEvent): void }) {
  const [t, setT] = useState(value == null ? '' : String(value));
  useEffect(() => { setT(x => (x.trim() === '' ? value == null : Number(x) === value) ? x : value == null ? '' : String(value)); }, [value]);
  return <input className="qin num" inputMode="decimal" placeholder={placeholder} aria-label={label} aria-invalid={t.trim() !== '' && !isFinite(Number(t))} value={t} onChange={ev => { const x = ev.target.value, n = Number(x); setT(x); if (x.trim() === '') onChange(undefined); else if (isFinite(n)) onChange(n); }} onKeyDown={onEnter} />;
}

/** 一行能放下几个条件。先都摆出来量宽度，放不下的藏起来（仍占位量得到，但看不见、点不到） */
function useFit(bar: React.RefObject<HTMLElement | null>, key: string, all: boolean, onNarrow: (n: boolean) => void): number {
  const [n, setN] = useState(99), measure = useMemo(() => () => {
    const el = bar.current;
    if (!el) return;
    onNarrow(el.clientWidth <= NARROW);
    const box = el.querySelector<HTMLElement>('.qitems'), items = [...(box?.querySelectorAll<HTMLElement>(':scope > .qc') ?? [])], acts = el.querySelector<HTMLElement>('.qacts')?.offsetWidth ?? 0, cs = getComputedStyle(el);
    const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - acts - 16, gap = 8;
    let used = 0, fit = 0;
    const widths = items.map(i => i.offsetWidth);
    const total = widths.reduce((a, w) => a + w + gap, -gap);
    if (total <= room) { setN(99); return; }
    for (const w of widths) { used += w + gap; if (used > room - 116) break; fit++; }
    setN(Math.max(1, fit));
  }, [bar, onNarrow]);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.querySelectorAll('.qc').forEach(x => ro.observe(x));
    measure();
    return () => ro.disconnect();
  }, [key, all, measure, bar]);
  return all ? 99 : n;
}
