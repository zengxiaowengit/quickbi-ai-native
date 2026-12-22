// 左边的字段列表和中间放字段的位置。点一下字段就放进合适的位置，也可以拖过去；位置里的字段可以拖动排序，点开单独设置。
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { derived, seriesDims, TIME_AGG_NAME, TIME_DIMS, timeAggOf, type Dataset, type Grain, type NumFormat, type TimeAgg, type WidgetDef, type WidgetType } from '@anbi/core';
import { useEngine, useUI } from '../../context';
import { Popover } from '../../Popover';
import { moveTo, startDrag } from '../drag';
import { fieldName, howMeasure } from '../fields';
import { Combo, Line, OptList, Seg, Select, Switch, TextBox, type Opt } from '../kit';
import { fieldKind, measureOk, setSlot, slots, slotValue, TIME_AGG_DESC, withStyle, type SlotDef, type SlotKey } from './model';

const KIND_MARK = { dim: '文', time: '时', measure: '数' } as const;

export function FieldList({ w, ds, t, onPick, onDrop, onDataset, onEdit }: { w: WidgetDef; ds: Dataset; t: WidgetType; onPick(k: string): void; onDrop(k: string, zone: string, index: number): void; onDataset(id: string): void; onEdit(): void }) {
  const e = useEngine(), [q, setQ] = useState(''), k = q.trim().toLowerCase(), on = new Set(slots(w.type, t).flatMap(s => slotValue(w, s.key)));
  const hit = (key: string, label: string, desc?: string) => !k || `${key} ${label} ${desc ?? ''}`.toLowerCase().includes(k);
  const groups: [string, { key: string; label: string; desc?: string; tail?: string }[]][] = [
    ['时间', e.grains(ds).map(g => ({ key: g, label: TIME_DIMS[g].label }))],
    ['维度', Object.entries(ds.dims).map(([key, d]) => ({ key, label: d.label, desc: d.desc }))],
    ['指标', Object.entries(ds.measures).filter(([m]) => measureOk(w.type, ds, m)).map(([key, m]) => ({ key, label: m.label, desc: `${howMeasure(ds, m)}${m.desc ? `。${m.desc}` : ''}`, tail: m.format === 'percent' ? '%' : m.unit }))]
  ];
  return (
    <div className="we-fields">
      <Combo label="数据集" value={ds.id} options={Object.values(e.conf.datasets).map(d => ({ value: d.id, label: d.title, hint: d.desc, tag: d.id === e.board().dataset ? '看板默认' : undefined }))} onChange={onDataset} />
      <input type="search" className="inp" placeholder="搜索字段" aria-label="搜索字段" value={q} onChange={ev => setQ(ev.target.value)} />
      <div className="we-fl">
        {groups.map(([g, fs]) => { const shown = fs.filter(f => hit(f.key, f.label, f.desc)); return shown.length > 0 && (
          <div key={g} role="group" aria-label={g}><h4>{g}</h4>{shown.map(f => {
            const kind = fieldKind(ds, f.key);
            return <button key={f.key} type="button" className={`we-f ${kind}`} aria-pressed={on.has(f.key) || (kind === 'time' && w.grain === f.key)} title={[f.label, f.key !== f.label && f.key, f.desc].filter(Boolean).join('\n')} onPointerDown={ev => startDrag(ev, { label: f.label, kind, drop: (zone, i) => onDrop(f.key, zone, i) })} onClick={() => onPick(f.key)}><i aria-hidden="true">{KIND_MARK[kind]}</i><span>{f.label}</span>{f.tail && <small>{f.tail}</small>}</button>;
          })}</div>
        ); })}
      </div>
      <button type="button" className="link" onClick={onEdit}>没有想要的字段？改数据集</button>
    </div>
  );
}

type Set = (w: WidgetDef) => void;
export function SlotBox({ s, w, ds, set }: { s: SlotDef; w: WidgetDef; ds: Dataset; set: Set }) {
  const ui = useUI(), v = slotValue(w, s.key), [add, setAdd] = useState<HTMLElement | null>(null), [open, setOpen] = useState<{ k: string; el: HTMLElement } | null>(null), series = useMemo(() => seriesDims(ds), [ds]);
  const locked = s.key === 'series' && (w.measures?.length ?? 0) > 1, n = s.min === s.max ? `${s.max} 个` : s.min ? `${s.min}–${s.max} 个` : `最多 ${s.max} 个`;
  const fits = (k: string) => (s.key !== 'series' && s.key !== 'cols') || series.includes(k) || (s.key === 'cols' && fieldKind(ds, k) === 'time');
  const opts: Opt[] = [
    ...(s.accept.includes('time') ? Object.keys(TIME_DIMS).filter(g => ds.timeField || !['hour', 'minute'].includes(g)).filter(g => ds.timeGrain !== 'month' || !['day', 'week'].includes(g)).map(g => ({ value: g, label: TIME_DIMS[g as Grain].label, group: '时间' })) : []),
    ...(s.accept.includes('dim') ? Object.entries(ds.dims).map(([k, d]) => ({ value: k, label: d.label, hint: d.desc, group: '维度', ...(!fits(k) && { off: '取值没有登记，或超过 8 个，不能拆' }) })) : []),
    ...(s.accept.includes('measure') ? Object.entries(ds.measures).filter(([k]) => measureOk(w.type, ds, k) && !(s.key === 'tips' && w.measures?.includes(k))).map(([k, m]) => ({ value: k, label: m.label, hint: howMeasure(ds, m), group: '指标', tag: m.format === 'percent' ? '%' : m.unit })) : [])
  ];
  const put = (next: string[]) => set(setSlot(w, s.key, next));
  const toggle = (k: string) => { if (v.includes(k)) put(v.filter(x => x !== k)); else if (s.max === 1) { put([k]); setAdd(null); } else if (v.length >= s.max) ui.toast(`「${s.label}」最多放 ${s.max} 个`); else put([...v, k]); };
  const reorder = (i: number, to: number) => { const next = moveTo(v, i, to); if (next.join() !== v.join()) put(next); };
  /** 从这个位置拖到另一个位置 */
  const shift = (k: string, to: SlotKey, at: number) => { const cur = slotValue(w, to).filter(x => x !== k), one = to === 'series' || to === 'cols'; set(setSlot(setSlot(w, s.key, v.filter(x => x !== k)), to, one ? [k] : [...cur.slice(0, at), k, ...cur.slice(at)])); };
  const keys = (i: number, k: string) => (ev: KeyboardEvent<HTMLElement>) => {
    const to = ev.key === 'ArrowLeft' ? i - 1 : ev.key === 'ArrowRight' ? i + 1 : -1;
    if (to >= 0 && to < v.length) { ev.preventDefault(); const next = [...v]; next.splice(i, 1); next.splice(to, 0, k); put(next); }
    if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); put(v.filter(x => x !== k)); }
  };
  return (
    <div className={`we-slot${v.length < s.min ? ' need' : ''}`}>
      <div className="we-sl"><b>{s.label}</b><small>{n}</small></div>
      <div className="we-drop" data-drop={s.key} data-accept={locked ? 'none' : s.accept.join(' ')}>
        {v.map((k, i) => {
          const kind = fieldKind(ds, k), line = w.type === 'combo' && s.key === 'measures' ? (isLine(w, ds, k) ? '线' : '柱') + (isRight(w, ds, k) ? ' · 右轴' : '') : w.time?.[k] ? `取${TIME_AGG_NAME[w.time[k]]}` : '';
          return (
            <span key={k} data-item className={`we-chip ${kind}`}>
              <button type="button" className="we-cn" aria-haspopup="dialog" aria-expanded={open?.k === k} title={`${fieldName(ds, k)}：点开设置，拖动排序`} onKeyDown={keys(i, k)} onPointerDown={ev => startDrag(ev, { label: w.style?.names?.[k] ?? fieldName(ds, k), kind, drop: (zone, to) => (zone === s.key ? reorder(i, to) : shift(k, zone as SlotKey, to)) })}
                onClick={ev => { const el = ev.currentTarget; setAdd(null); setOpen(o => (o?.k === k ? null : { k, el })); }}>{w.style?.names?.[k] ?? (kind === 'time' ? TIME_DIMS[k as Grain].label : fieldName(ds, k))}{line && <small>{line}</small>}</button>
              <button type="button" className="we-cx" aria-label={`去掉${fieldName(ds, k)}`} title="去掉" onClick={() => put(v.filter(x => x !== k))}>×</button>
            </span>
          );
        })}
        {!locked && (v.length < s.max || s.max === 1) && <button type="button" className="we-add" aria-haspopup="listbox" aria-expanded={!!add} onClick={ev => { const el = ev.currentTarget; setOpen(null); setAdd(a => (a ? null : el)); }}>{v.length ? (s.max === 1 ? '换一个' : '+') : '+ 选择，或把字段拖到这里'}</button>}
        {locked && <span className="we-n">放了多个指标，不能再拆组</span>}
      </div>
      {s.hint && <small className="we-hint">{s.hint}</small>}
      {add && <Popover anchor={add} onClose={() => setAdd(null)} label={`选择${s.label}`}><OptList multi={s.max > 1} options={opts} value={v} placeholder="搜索字段" onPick={toggle} /></Popover>}
      {open && v.includes(open.k) && <Popover anchor={open.el} onClose={() => setOpen(null)} label="字段设置"><FieldSettings k={open.k} w={w} ds={ds} set={set} /></Popover>}
    </div>
  );
}

const unitOf = (ds: Dataset, k: string) => (ds.measures[k]?.format === 'percent' ? '%' : ds.measures[k]?.unit ?? '');
/** 组合图没有指定时：单位和第一个指标不同的画成线、放右轴；单位都相同时除第一个外都画成线（和 widgets 里 combo 的画法一致） */
const isLine = (w: WidgetDef, ds: Dataset, k: string) => { const ms = w.measures!, other = ms.filter(m => unitOf(ds, m) !== unitOf(ds, ms[0])); return (w.lines ?? (other.length ? other : ms.slice(1))).includes(k); };
const isRight = (w: WidgetDef, ds: Dataset, k: string) => (w.right ? w.right.includes(k) : unitOf(ds, k) !== unitOf(ds, w.measures![0]));

/** 一个字段在这个组件里的设置：显示名、小数和单位、多天怎么合并、画成柱还是线、排序 */
function FieldSettings({ k, w, ds, set }: { k: string; w: WidgetDef; ds: Dataset; set: Set }) {
  const m = ds.measures[k], isM = !!m && !Object.hasOwn(ds.dims, k), st = w.style ?? {}, fmt = st.formats?.[k], main = (w.measures ?? []).includes(k), sorted = w.sort?.key === k;
  const setFmt = (p: Partial<NumFormat>) => { const next: Record<string, unknown> = { ...fmt, ...p }; for (const x of Object.keys(next)) if (next[x] == null) delete next[x]; const { [k]: _k, ...rest } = st.formats ?? {}; set(withStyle(w, { formats: Object.keys(next).length ? { ...rest, [k]: next } : rest })); };
  const flip = (key: 'lines' | 'right', on: boolean) => { const cur = (w.measures ?? []).filter(x => (key === 'lines' ? isLine : isRight)(w, ds, x)); set({ ...w, [key]: (w.measures ?? []).filter(x => (x === k ? on : cur.includes(x))) }); };
  const name = fieldName(ds, k) === k && !m && !ds.dims[k] ? TIME_DIMS[k as Grain]?.label ?? k : fieldName(ds, k), agg = m && timeAggOf(m), cur = w.time?.[k] ?? agg;
  return (
    <div className="we-fs">
      <p className="we-fh"><b>{name}</b>{isM && <small>{howMeasure(ds, m)}{m.desc && `。${m.desc}`}</small>}{!isM && ds.dims[k]?.desc && <small>{ds.dims[k].desc}</small>}</p>
      <Line label="显示名"><TextBox lazy label="显示名" value={st.names?.[k] ?? ''} placeholder={name} max={30} onChange={v => { const { [k]: _k, ...rest } = st.names ?? {}; set(withStyle(w, { names: v.trim() ? { ...rest, [k]: v.trim() } : rest })); }} /></Line>
      {isM && !derived(m) && w.type !== 'detail' && <Line label="多天合并" hint="选了一段时间时，这几天的数怎么变成一个数。发生额一般加起来，权益、保证金这类时点值一般看期末或日均。">
        <Select label="多天合并" value={w.time?.[k] ?? ''} empty={`默认（${TIME_AGG_NAME[agg!]}）`} options={(Object.keys(TIME_AGG_NAME) as TimeAgg[]).filter(a => a !== agg).map(a => [a, TIME_AGG_NAME[a]] as const)} onChange={v => { const { [k]: _k, ...rest } = w.time ?? {}; set({ ...w, time: v ? { ...rest, [k]: v as TimeAgg } : Object.keys(rest).length ? rest : undefined }); }} /></Line>}
      {isM && !derived(m) && w.type !== 'detail' && <p className="we-n">{TIME_AGG_NAME[cur!]}：{TIME_AGG_DESC[cur!]}</p>}
      {isM && <Line label="小数位"><Select label="小数位" value={fmt?.decimals != null ? String(fmt.decimals) : ''} empty="自动" options={['0', '1', '2', '3', '4'].map(x => [x, `${x} 位`] as const)} onChange={v => setFmt({ decimals: v === '' ? undefined : +v })} /></Line>}
      {isM && m.format !== 'percent' && <Line label="数量单位"><Select label="数量单位" value={fmt?.scale ?? ''} empty="自动换算万 / 亿" options={[['none', '不换算'], ['万', '万'], ['亿', '亿']] as const} onChange={v => setFmt({ scale: (v || undefined) as NumFormat['scale'] })} /></Line>}
      {isM && main && w.type === 'combo' && <>
        <Line label="画成"><Seg label="画成" items={[['bar', '柱'], ['line', '线']] as const} cur={isLine(w, ds, k) ? 'line' : 'bar'} onPick={v => flip('lines', v === 'line')} /></Line>
        <Line label="用哪边的轴"><Seg label="用哪边的轴" items={[['l', '左轴'], ['r', '右轴']] as const} cur={isRight(w, ds, k) ? 'r' : 'l'} onPick={v => flip('right', v === 'r')} /></Line>
      </>}
      {isM && main && w.type === 'cross' && <Switch label="在格子里画数据条" checked={w.bar === k} onChange={v => set({ ...w, bar: v ? k : undefined })} />}
      {(main || w.dims?.includes(k)) && !['kpi', 'gauge', 'trend', 'area', 'sankey', 'scatter', 'heat', 'funnel', 'waterfall'].includes(w.type) && <Line label="按它排序"><Seg label="按它排序" items={[['', '不排'], ['desc', '从大到小'], ['asc', '从小到大']] as const} cur={sorted ? (w.sort!.desc ? 'desc' : 'asc') : ''} onPick={v => set({ ...w, sort: v ? { key: k, desc: v === 'desc' } : undefined })} /></Line>}
    </div>
  );
}

/** 维度的取值，给颜色、条件用 */
export function useValues(ds: Dataset, field?: string, max = 40): string[] {
  const e = useEngine(), [v, setV] = useState<string[]>([]);
  useEffect(() => { let live = true; setV([]); if (field && ds.dims[field]) e.values(field, ds.id).then(x => { if (live) setV(x.slice(0, max)); }, () => {}); return () => { live = false; }; }, [e, ds.id, field]); // eslint-disable-line react-hooks/exhaustive-deps
  return v;
}
