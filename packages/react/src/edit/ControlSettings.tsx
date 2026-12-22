// 查询条件的添加和设置。改一项执行一次 update_control，看板马上跟着变，也都能撤销；受影响的图在看板上描边。
import { useEffect, useState } from 'react';
import { MAX_CONTROLS, PRESETS, type Control, type PlacedControl, type PresetKey } from '@anbi/core';
import { useEngine, useUI, type Anchor } from '../context';
import { presetGroups, type PickGrain } from '../controls/calendar';
import { ListPanel } from '../controls/ListPanel';
import { childrenOf, fromState, isEmpty, reach, summary } from '../controls/model';
import { TreePanel } from '../controls/TreePanel';
import { Popover } from '../Popover';
import { dimOpts, fieldName, levelChains, numberOpts } from './fields';
import { Check, Combo, Drawer, Line, NumBox, OptList, Picker, Section, Seg, Select, Switch, TextBox, type Opt } from './kit';
import { matchField, HOW_NAME } from './match';

type Kind = Control['kind'];
const KIND_NAME: Record<Kind, string> = { select: '下拉', tree: '树形', date: '日期', number: '数值', text: '文字' };
const KIND_DESC: Record<Kind, string> = { select: '从列表里勾选取值', tree: '按上下级展开着选，选上级等于选下面全部', date: '选一段时间', number: '填最小值和最大值', text: '包含某几个字' };
const GRAINS = [['day', '任意日期'], ['week', '按周'], ['month', '按月'], ['quarter', '按季'], ['year', '按年']] as const;

/** 添加条件：先选方式，再点字段，点一下就加上 */
export function AddControl({ anchor, tab, onClose, onAdded }: { anchor: Anchor; tab: string; onClose(): void; onAdded(id: string): void }) {
  const e = useEngine(), ui = useUI(), ds = e.dataset(), all = e.allControls(), here = tab ? e.controls(tab) : e.controls(null), [kind, setKind] = useState<Kind>('select');
  const used = (f: string) => here.some(c => c.field === f && c.kind === kind), date = here.find(c => c.kind === 'date');
  const chains = levelChains(ds), opts: Opt[] = kind === 'date' ? GRAINS.map(([k, t]) => ({ value: k, label: t, hint: k === 'day' ? '也能切换成按周、月、季、年选' : undefined }))
    : kind === 'tree' ? chains.map(c => ({ value: c.join('/'), label: c.map(k => ds.dims[k].label).join(' / ') })) : (kind === 'number' ? numberOpts(ds) : dimOpts(ds)).map((o): Opt => (used(o.value) ? { ...o, off: '已经有这个条件了' } : o));
  const add = async (v: string) => {
    // 字段登记了上级、上级也在条件里：自动级联
    const up = kind === 'select' ? ds.dims[v]?.parent : undefined, parent = up && all.find(c => (c.tab == null || c.tab === tab) && (c.field === up || c.levels?.at(-1) === up) && (c.kind === 'select' || c.kind === 'tree'));
    const control: Partial<Control> = kind === 'date' ? { kind, ...(v !== 'day' && { grain: v as PickGrain }) } : kind === 'tree' ? { kind, levels: v.split('/') } : { kind, field: v, ...(parent && { parent: parent.id }) };
    const r = await ui.act('add_control', { control, ...(tab && { tab }) });
    if (r) onAdded(r.control);
  };
  return (
    <Popover anchor={anchor} onClose={onClose} label="添加查询条件">
      <div className="ce-add">
        <Seg<Kind> label="条件的方式" items={(['select', 'tree', 'date', 'number', 'text'] as const).map(k => [k, KIND_NAME[k]] as const)} cur={kind} onPick={setKind} />
        <p>{KIND_DESC[kind]}</p>
        {kind === 'date' && date && <p className="ce-warn">这里已经有「{e.controlLabel(date)}」了。再加一个时，要在设置里分别指定各管哪些图。</p>}
        {here.length >= MAX_CONTROLS ? <p className="ce-warn">最多 {MAX_CONTROLS} 个条件。</p> : kind === 'tree' && !chains.length ? <p className="ce-warn">数据集里还没有登记上下级的维度。先在数据集的字段里设置“上级”，如 省份 的上级是 区域。</p>
          : <OptList key={kind} options={opts} value={[]} placeholder="搜索字段" onPick={v => void add(v)} />}
      </div>
    </Popover>
  );
}

export function ControlSettings({ id, onClose }: { id: string; onClose(): void }) {
  const e = useEngine(), ui = useUI(), c = e.allControls().find(x => x.id === id), [pick, setPick] = useState<HTMLElement | null>(null);
  if (!c) return null;
  const d = e.board(), ds = e.dataset(), label = e.controlLabel(c), r = reach(e, c), tabs = d.tabs ?? [], own = (c.tab ? tabs.find(t => t.id === c.tab)?.title : null) ?? null;
  const set = (patch: Record<string, unknown>) => void ui.act('update_control', { control: id, patch }), def: NonNullable<Control['default']> = c.default ?? {}, setDef = (x: Control['default']) => set({ default: x && Object.values(x).some(v => v != null && !(Array.isArray(v) && !v.length)) ? JSON.parse(JSON.stringify(x)) : null });
  // 换方式：字段能沿用就沿用，和新方式没关系的设置去掉
  const kinds = (['select', 'tree', 'text', 'number'] as const), change = (kind: Kind) => {
    if (kind === c.kind) return;
    const f = c.field ?? c.levels?.at(-1) ?? Object.keys(ds.dims)[0], isDim = !!ds.dims[f], base: Record<string, unknown> = { kind, default: null, single: null, grain: null, levels: null, parent: null };
    if (kind === 'tree') { const ch = levelChains(ds).find(x => x.includes(f)) ?? levelChains(ds)[0]; if (!ch) { ui.toast('数据集里还没有登记上下级的维度，先在字段里设置“上级”'); return; } set({ ...base, levels: ch, field: null, map: null }); }
    else if (kind === 'number') set({ ...base, field: ds.dims[f]?.type === 'number' ? f : numberOpts(ds)[0].value, map: null });
    else set({ ...base, field: isDim ? f : Object.keys(ds.dims)[0], ...(isDim ? {} : { map: null }) });
  };
  const scope = e.board().widgets.filter(w => (c.tab == null || w.tab === c.tab) && !(e.types[w.type]?.still && w.type !== 'text')), only = c.only, down = childrenOf(id, e.allControls());
  const parents = e.allControls().filter(x => x.id !== id && (x.kind === 'select' || x.kind === 'tree') && (x.tab == null || x.tab === c.tab) && !down.some(k => k.id === x.id));
  const now = fromState(e, c), asDefault = () => setDef(c.kind === 'date' ? { preset: now.range?.preset } : c.kind === 'tree' ? { values: now.paths?.map(p => p.join('/')) } : c.kind === 'number' ? { min: now.min, max: now.max } : { values: now.values });
  const others = [...new Set(scope.map(w => w.dataset ?? d.dataset))].filter(x => x !== d.dataset && e.conf.datasets[x]);
  const defText = c.kind === 'date' ? '' : summary(e, c, c.kind === 'tree' ? { paths: def.values?.map(v => v.split('/')) } : c.kind === 'number' ? def : { values: def.values });

  return (
    <Drawer title={`查询条件：${label}`} onClose={onClose} foot={<>
      <button className="btn danger-text" onClick={async () => { if (await ui.act('remove_control', { control: id })) onClose(); }}>移除这个条件</button>
      <span className="gap" /><button className="btn" onClick={onClose}>完成</button>
    </>}>
      <Outline ids={r.hit.map(w => w.id)} />
      <div className="ce">
        <Section title="基本">
          <Line label="名称"><TextBox lazy label="名称" value={c.label ?? ''} placeholder={e.controlLabel({ ...c, label: undefined })} max={20} onChange={v => set({ label: v.trim() || null })} /></Line>
          {c.kind === 'date' ? <Line label="按什么选" hint="“任意日期”时，看的人也能在日历里切换成按周、月、季、年选。固定成按月，就只能选整月。"><Select label="按什么选" value={c.grain ?? 'day'} options={GRAINS} onChange={v => set({ grain: v === 'day' ? null : v })} /></Line> : <>
            <Line label="方式"><Seg<Kind> label="方式" items={kinds.map(k => [k, KIND_NAME[k]] as const)} cur={c.kind} onPick={change} /></Line>
            {c.kind === 'tree' ? <Line label="层级" hint="从上级到下级，最少两级"><Picker label="层级" value={c.levels ?? []} max={6} options={dimOpts(ds)} onChange={v => (v.length < 2 ? ui.toast('树形条件至少要两级') : set({ levels: v, default: null }))} /></Line>
              : <Line label="字段"><Combo label="字段" value={c.field} options={c.kind === 'number' ? numberOpts(ds) : dimOpts(ds)} onChange={v => set({ field: v, default: null, map: null, parent: null })} /></Line>}
          </>}
          {c.kind === 'select' && <Switch label="只能选一项" checked={!!c.single} onChange={v => set({ single: v || null, ...(v && (def.values?.length ?? 0) > 1 && { default: null }) })} />}
          {tabs.length > 0 && <Line label="放在哪里" hint="放在整个看板上，切换页签时一直有效；只放在一个页签里，就只管这个页签的图。"><Select label="放在哪里" value={c.tab ?? ''} empty="整个看板" options={tabs.map(t => [t.id, `只在「${t.title}」`] as const)} onChange={v => void ui.act('update_control', { control: id, tab: v })} /></Line>}
        </Section>

        <Section title="打开看板时的默认值">
          {c.kind === 'date' ? <Line label="默认看"><Select label="默认区间" value={def.preset ?? ''} empty={`跟随系统（${ds.realtime ? '今天' : PRESETS[e.settings.defaultRange]}）`} options={presetGroups((c.grain ?? 'day') as PickGrain).flatMap(g => g.keys).map(k => [k, PRESETS[k]] as const)} onChange={v => setDef(v ? { preset: v as PresetKey } : undefined)} /></Line>
            : c.kind === 'text' ? <Line label="默认包含"><TextBox lazy label="默认包含的文字" placeholder="不限" value={def.values?.[0] ?? ''} onChange={v => setDef({ values: v.trim() ? [v.trim()] : [] })} /></Line>
            : c.kind === 'number' ? <Line label="默认范围"><span className="ce-mm"><NumBox label="默认最小值" placeholder="最小" value={def.min} onChange={min => setDef({ ...def, min })} />–<NumBox label="默认最大值" placeholder="最大" value={def.max} onChange={max => setDef({ ...def, max })} /></span></Line>
            : <Line label="默认选中"><button type="button" className="inp k-combo" aria-haspopup="dialog" aria-expanded={!!pick} onClick={ev => { const t = ev.currentTarget; setPick(x => (x ? null : t)); }}><span>{defText}</span></button></Line>}
          {!(c.kind === 'date' && !now.range?.preset) && !isEmpty(c, now) && <button type="button" className="link" onClick={asDefault}>把现在选的（{summary(e, c, now)}）设为默认</button>}
          {pick && <Popover anchor={pick} onClose={() => setPick(null)} label="默认选中"><div className="qpop">{c.kind === 'tree'
            ? <TreePanel label={label} value={def.values?.map(v => v.split('/')) ?? []} load={() => e.tree(c.levels!)} onChange={(v, all) => setDef({ values: all ? [] : v.map(p => p.join('/')) })} />
            : <ListPanel label={label} single={c.single} value={def.values ?? []} version="0" load={q => e.controlValues(c, [], q)} onChange={(v, all) => setDef({ values: all ? [] : v })} onDone={() => setPick(null)} />}</div></Popover>}
        </Section>

        {c.kind === 'select' && parents.length > 0 && <Section title="级联" open={!!c.parent} brief="不级联">
          <Line label="受谁限制" hint={`选了上级，${label}里就只列它下面的；已经选中、不再属于上级的会自动去掉。`}><Select label="上级条件" value={c.parent ?? ''} empty="不限制" options={parents.map(p => [p.id, e.controlLabel(p)] as const)} onChange={v => set({ parent: v || null })} /></Line>
        </Section>}

        <Section title="管哪些图" brief={`管 ${r.hit.length} 个`}>
          <Seg label="管哪些图" items={[['all', own ? `「${own}」里的全部` : '全部'], ['some', '指定几个']] as const} cur={only ? 'some' : 'all'} onPick={v => set({ only: v === 'all' ? null : r.hit.length ? r.hit.map(w => w.id) : scope.map(w => w.id) })} />
          <p className="ce-n">看板上描边的 {r.hit.length} 个图受它影响{r.miss.length ? `，${r.miss.length} 个不受影响` : ''}。</p>
          <ul className="ce-ws">
            {scope.filter(w => only || r.miss.some(m => m.w.id === w.id)).map(w => {
              const why = r.miss.find(m => m.w.id === w.id)?.why, name = w.title || e.types[w.type]?.label;
              return <li key={w.id}>{only ? <Check label={name} checked={only.includes(w.id)} onChange={on => { const next = on ? [...only, w.id] : only.filter(x => x !== w.id); next.length ? set({ only: next }) : ui.toast('至少要管一个图；不需要时可以移除这个条件'); }} /> : <b>{name}</b>}{why && !(only && !only.includes(w.id)) && <small>{why}</small>}</li>;
            })}
          </ul>
        </Section>

        {others.length > 0 && <Section title="别的数据集对应哪个字段">
          <p className="ce-n">{c.kind === 'date' ? '日期条件按各数据集自己的日期列筛，不用对应。不想影响某个数据集时关掉它。' : `看板默认数据集「${ds.title}」用的是「${c.kind === 'tree' ? c.levels!.map(l => fieldName(ds, l)).join(' / ') : fieldName(ds, c.field!)}」。其他数据集里：`}</p>
          {others.map(o => <MapRow key={o} c={c} to={o} set={set} />)}
        </Section>}
      </div>
    </Drawer>
  );
}

/** 一个数据集的字段对应：同名的自动对上；对不上的标红，可以选一个，或者设成不影响 */
function MapRow({ c, to, set }: { c: PlacedControl; to: string; set(p: Record<string, unknown>): void }) {
  const e = useEngine(), ds = e.dataset(), o = e.conf.datasets[to], cur = c.map?.[to], off = cur === null, put = (v: string | null | undefined) => { const { [to]: _x, ...rest } = c.map ?? {}, map = v === undefined ? rest : { ...rest, [to]: v }; set({ map: Object.keys(map).length ? map : null }); };
  if (c.kind === 'date' || c.kind === 'tree') {
    const miss = c.kind === 'tree' ? c.levels!.filter(l => !o.dims[l]) : [];
    return <div className="ce-map"><b>{o.title}</b><Switch label={miss.length === c.levels?.length ? '没有对应的层级' : '受影响'} checked={!off && miss.length !== c.levels?.length} disabled={c.kind === 'tree' && miss.length === c.levels!.length} onChange={v => put(v ? undefined : null)} />{!off && miss.length > 0 && miss.length < c.levels!.length && <small className="ce-bad">没有「{miss.map(l => fieldName(ds, l)).join('、')}」，选到这一级时不影响它</small>}</div>;
  }
  const f = c.field!, m = matchField(ds, o, f), auto = m.how === 'same', state = off ? 'off' : cur || auto ? 'ok' : 'bad', pool = (c.kind === 'number' ? numberOpts(o) : dimOpts(o)).map(x => ({ ...x, value: x.value }));
  return (
    <div className={`ce-map ${state}`}>
      <b>{o.title}</b>
      <Combo label={`「${o.title}」对应的字段`} bad={state === 'bad'} value={off ? '__off' : cur ?? (auto ? f : '')} placeholder="对不上，请选一个" options={[{ value: '__off', label: '不影响这个数据集的图', group: '' }, ...pool]} onChange={v => put(v === '__off' ? null : v === f && auto ? undefined : v)} />
      {state === 'bad' && <small className="ce-bad">没有同名的字段，用这个数据集的图不受影响。{m.to && <button type="button" className="link" onClick={() => put(m.to)}>用「{fieldName(o, m.to)}」（{HOW_NAME[m.how]}）</button>}<button type="button" className="link" onClick={() => put(null)}>就是不影响</button></small>}
      {state === 'ok' && !cur && <small>同名，自动对应</small>}
    </div>
  );
}

/** 给看板上的图描边：不改组件，关掉设置就消失 */
function Outline({ ids }: { ids: string[] }) {
  const key = ids.join(), [css, setCss] = useState('');
  useEffect(() => setCss(ids.map(i => `#anbi-w-${CSS.escape(i)}`).join(',')), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return css ? <style>{`${css}{outline:2px solid var(--pri);outline-offset:-1px}`}</style> : null;
}
