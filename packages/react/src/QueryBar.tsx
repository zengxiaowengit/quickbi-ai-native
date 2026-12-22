// 查询控件：先改草稿，点“查询”才生效（与 Quick BI 的查询控件一致）；“重置”恢复默认。
import { useEffect, useState, type MouseEvent } from 'react';
import { PRESETS, type PresetKey, type Range } from '@anbi/core';
import { useEngine, useUI } from './context';
import { Popover } from './Popover';

type Draft = { range: Range; f: Record<string, string[]> };
const rangeText = (r: Range) => (r.preset ? PRESETS[r.preset] : `${r.from} 至 ${r.to}`);
const valText = (v: string[]) => (!v.length ? '全部' : v.length === 1 ? v[0] : `${v[0]} 等 ${v.length} 项`);

/** at：tab 只显示当前页签自己的条件（画布把它放在页签下面），其他只显示看板的 */
export function QueryBar({ at = 'all' }: { at?: 'all' | 'board' | 'tab' }) {
  const e = useEngine(), ui = useUI(), s = e.state, controls = e.controls(at === 'tab' ? e.tab() : null).filter(c => c.kind === 'date' || c.kind === 'select').map(c => (c.kind === 'date' ? 'date' : c.field!)), fields = controls.filter(c => c !== 'date');
  const fromState = (): Draft => ({ range: { ...s.range }, f: Object.fromEntries(fields.map(k => [k, [...(s.filters.find(x => x.field === k)?.values ?? [])]])) });
  const applied = JSON.stringify([s.dash, s.range, s.filters, controls]);
  const [draft, setDraft] = useState<Draft>(fromState);
  const [pop, setPop] = useState<{ field: string; el: HTMLElement } | null>(null);
  // 窄屏（手机）时只露出第一个条件，其余收进“筛选”，展开后再改；宽屏时这个按钮不显示，所有条件平铺
  const [more, setMore] = useState(false), rest = controls.slice(1), active = rest.filter(c => c !== 'date' && draft.f[c]?.length).length;
  useEffect(() => { setDraft(fromState()); setPop(null); }, [applied]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = (d: Draft) => JSON.stringify([d.range.preset ?? [d.range.from, d.range.to], fields.map(k => [...(d.f[k] ?? [])].sort())]);
  const dirty = key(draft) !== key(fromState());
  const open = (field: string) => (ev: MouseEvent<HTMLElement>) => { const el = ev.currentTarget; setPop(p => (p?.el === el ? null : { field, el })); };
  const close = (refocus?: boolean) => { if (refocus) pop?.el.focus(); setPop(null); };
  const submit = () => ui.act('set_query', {
    range: draft.range.preset ? { preset: draft.range.preset } : { from: draft.range.from, to: draft.range.to },
    filters: [...fields.map(k => ({ field: k, values: draft.f[k] })), ...s.filters.filter(f => !controls.includes(f.field))],
    mode: 'replace'
  });
  return (
    <section className={`query${more ? ' open' : ''}`} aria-label="查询控件">
      {controls.map((c, i) => c === 'date' ? (
        <div className={`ctl${i ? ' x' : ''}`} key="date">
          <span id="anbi-q-date">日期</span>
          <button className="sel" aria-labelledby="anbi-q-date anbi-q-date-v" id="anbi-q-date-v" aria-haspopup="true" aria-expanded={pop?.field === 'date'} title={`${draft.range.from} 至 ${draft.range.to}`} onClick={open('date')}>{rangeText(draft.range)}</button>
        </div>
      ) : (
        <div className={`ctl${i ? ' x' : ''}`} key={c}>
          <span id={`anbi-q-${c}`}>{e.label(c)}</span>
          <button className="sel" id={`anbi-q-${c}-v`} aria-labelledby={`anbi-q-${c} anbi-q-${c}-v`} aria-haspopup="true" aria-expanded={pop?.field === c} onClick={open(c)}>{valText(draft.f[c] ?? [])}</button>
        </div>
      ))}
      <div className="ctl qacts">
        {rest.length > 0 && <button className="btn qmore" aria-expanded={more} onClick={() => setMore(m => !m)}>筛选{active > 0 && <i>{active}</i>}</button>}
        <button className={`btn pri${dirty ? ' dirty' : ''}`} onClick={submit}>查询</button>
        <button className="btn rst" onClick={() => ui.act('reset_query')}>重置</button>
      </div>
      {pop?.field === 'date' && <DatePop anchor={pop.el} value={draft.range} onClose={close} onPick={range => { setDraft(d => ({ ...d, range })); close(true); }} />}
      {pop && pop.field !== 'date' && <MultiPop key={pop.field} anchor={pop.el} field={pop.field} value={draft.f[pop.field] ?? []} onClose={close} onChange={v => setDraft(d => ({ ...d, f: { ...d.f, [pop.field]: v } }))} />}
    </section>
  );
}

function DatePop({ anchor, value, onPick, onClose }: { anchor: HTMLElement; value: Range; onPick(r: Range): void; onClose(r?: boolean): void }) {
  const e = useEngine(), ui = useUI(), { from: lo, to: hi } = e.dataRange(), [from, setFrom] = useState(value.from), [to, setTo] = useState(value.to);
  return (
    <Popover anchor={anchor} onClose={onClose} label="选择日期区间">
      {(Object.keys(PRESETS) as PresetKey[]).map(k => (
        <button key={k} className="mi" role="menuitemradio" aria-checked={value.preset === k} onClick={() => onPick(e.presetRange(k))}>{PRESETS[k]}</button>
      ))}
      <hr />
      <div className="cap">自定义区间</div>
      <div className="range">
        <input type="date" value={from} min={lo} max={hi} aria-label="开始日期" onChange={ev => setFrom(ev.target.value)} />
        <span>至</span>
        <input type="date" value={to} min={lo} max={hi} aria-label="结束日期" onChange={ev => setTo(ev.target.value)} />
      </div>
      <div className="row"><span /><button onClick={() => (!from || !to || from > to ? ui.toast('请选择正确的开始和结束日期') : onPick({ from, to }))}>确定</button></div>
    </Popover>
  );
}

function MultiPop({ anchor, field, value, onChange, onClose }: { anchor: HTMLElement; field: string; value: string[]; onChange(v: string[]): void; onClose(r?: boolean): void }) {
  const e = useEngine(), [all, setAll] = useState<string[] | null>(null), [err, setErr] = useState(''), [q, setQ] = useState('');
  useEffect(() => { e.values(field).then(setAll, x => setErr(x.message)); }, [e, field]);
  const cur = new Set(value), shown = (all ?? []).filter(v => v.includes(q.trim()));
  const set = (next: Set<string>) => onChange((all ?? []).filter(v => next.has(v)));
  return (
    <Popover anchor={anchor} onClose={onClose} label={`选择${e.label(field)}`}>
      <input type="search" placeholder={`搜索${e.label(field)}`} aria-label={`搜索${e.label(field)}`} value={q} onChange={ev => setQ(ev.target.value)} />
      <div className="row">
        <button onClick={() => set(new Set([...cur, ...shown]))}>全选</button>
        <button onClick={() => set(new Set())}>清空</button>
      </div>
      <div className="opts">
        {err ? <div className="cap">{err}</div> : !all ? <div className="cap">加载中…</div> : !shown.length ? <div className="cap">没有匹配的取值</div> : shown.map(v => (
          <label key={v} className="opt">
            <input type="checkbox" checked={cur.has(v)} onChange={ev => { const n = new Set(cur); ev.target.checked ? n.add(v) : n.delete(v); set(n); }} />{v}
          </label>
        ))}
      </div>
    </Popover>
  );
}
