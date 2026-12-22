// 日期面板：左边快捷区间，右边日历。按日时点两下选一段；按周、月、季、年时点一格就是一整段，再点一格连成一段。
// 数据里没有的日期不能选。键盘：方向键移动，PageUp / PageDown 翻月，回车选中。
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { GRAIN_NAME, periodOf, periodRange, type DateInfo, type PresetKey, type Range } from '@anbi/core';
import { clampRange, firstMonth, GRAIN_TABS, monthGrid, moveFocus, parseTyped, periodName, pickRange, presetGroups, presetName, rangeDays, shiftMonth, WEEKDAYS, whole, yearGrid, years, type Cell, type PickGrain } from './calendar';

const MOVES: Record<string, Parameters<typeof moveFocus>[2]> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', PageUp: 'prev', PageDown: 'next', Home: 'home', End: 'end' };
/** 打开时按什么选：控件固定了就用固定的；没固定时，已经是整月、整季的区间接着按月、按季选 */
const guess = (v: Range, info: DateInfo): PickGrain => (v.preset || v.from === v.to ? 'day' : (['year', 'quarter', 'month'] as const).find(g => whole(v, g, info)) ?? 'day');

export function DatePanel({ value, info, grain, narrow, realtime, preset, onChange, onDone }: {
  value: Range; info: DateInfo; /** 固定按什么选；day 或不填时可以切换 */ grain?: PickGrain; narrow?: boolean; realtime?: boolean; preset(k: PresetKey): Range; onChange(r: Range): void; onDone(): void;
}) {
  const fixed = grain && grain !== 'day' ? grain : null, [g, setG] = useState<PickGrain>(() => fixed ?? guess(value, info));
  const [anchor, setAnchor] = useState<string | null>(null), [hover, setHover] = useState<string | null>(null), [focus, setFocus] = useState(() => periodOf(value.to > info.to ? info.to : value.to, fixed ?? guess(value, info)));
  const [ym, setYm] = useState(() => (guess(value, info) === 'day' && !fixed) || fixed === 'week' ? firstMonth(clampRange(value, info), !narrow) : `${value.to.slice(0, 4)}-12`), grid = useRef<HTMLDivElement>(null), keyed = useRef(true);
  const byMonth = g === 'day' || g === 'week', now = anchor && hover ? pickRange(anchor, hover, g, info) : value;
  // 弹出层打开时焦点落在日历上，方便直接用键盘；翻页后也跟过去
  useEffect(() => { if (keyed.current) { keyed.current = false; requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true })); } });
  const show = (key: string) => {
    const m = periodRange(key, g).from.slice(0, 7), last = narrow ? ym : shiftMonth(ym, 1), y = m.slice(0, 4);
    if (byMonth) { if (m < ym) setYm(m); else if (m > last) setYm(narrow ? m : shiftMonth(m, -1)); }
    else if (g !== 'year') { const end = ym.slice(0, 4), start = narrow ? end : String(+end - 1); if (y < start) setYm(`${narrow ? y : +y + 1}-12`); else if (y > end) setYm(`${y}-12`); }
  };
  const swap = (next: PickGrain) => { setG(next); setAnchor(null); setHover(null); setFocus(periodOf(value.to > info.to ? info.to : value.to, next)); setYm(next === 'day' || next === 'week' ? firstMonth(value, !narrow) : `${value.to.slice(0, 4)}-12`); };
  const pick = (c: Cell) => {
    if (c.off) return;
    const key = periodOf(c.from, g);
    setFocus(key); setHover(null);
    onChange(pickRange(anchor, key, g, info));
    if (anchor) { setAnchor(null); onDone(); } else setAnchor(key);
  };
  const keys = (ev: KeyboardEvent) => {
    const by = MOVES[ev.key];
    if (!by) return;
    ev.preventDefault();
    const n = moveFocus(focus, g, by, info);
    keyed.current = true;
    setFocus(n); if (anchor) setHover(n);
    show(n);
  };
  const cell = (c: Cell, key = periodOf(c.from, g)) => {
    const inside = !c.out && !c.off && c.from >= now.from && c.to <= (now.to < info.to ? now.to : c.to) && c.from <= now.to, a = inside && c.from <= now.from, b = inside && c.to >= now.to, last = !c.out && c.from <= info.to && c.to >= info.to;
    return (
      <button key={c.key} type="button" role="gridcell" tabIndex={!c.out && key === focus && (g !== 'week' || c.key === focus || c.label === '1') ? 0 : -1} aria-selected={inside} aria-disabled={c.off || c.out || undefined} aria-label={g === 'day' ? c.key : periodName(key, g)} title={c.off && !c.out ? '这段时间没有数据' : last ? '最近一个数据日' : undefined}
        className={`qd${c.out ? ' out' : ''}${c.off ? ' off' : ''}${inside ? ' in' : ''}${a ? ' a' : ''}${b ? ' b' : ''}${last ? ' last' : ''}`} onClick={() => !c.out && pick(c)} onPointerEnter={() => anchor && !c.off && !c.out && setHover(key)}>{c.label}</button>
    );
  };
  const nav = (n: number, label: string, off: boolean) => <button type="button" className={`qnav ${n < 0 ? 'l' : 'r'}`} aria-label={label} title={label} disabled={off} onClick={() => setYm(byMonth ? shiftMonth(ym, n) : `${+ym.slice(0, 4) + n}-12`)} />;
  const lo = info.from.slice(0, 7), hi = info.to.slice(0, 7), months = narrow ? [ym] : [ym, shiftMonth(ym, 1)], y = +ym.slice(0, 4), ys = narrow ? [y] : [y - 1, y];
  return (
    <div className={`qdate${narrow ? ' narrow' : ''}`}>
      <div className="qpre" role="radiogroup" aria-label="快捷区间">
        {presetGroups(fixed ?? 'day', realtime).map(x => <div key={x.title}><b>{x.title}</b>{x.keys.map(k => <button key={k} type="button" role="radio" aria-checked={value.preset === k} onClick={() => { onChange(preset(k)); onDone(); }}>{presetName(k, realtime)}</button>)}</div>)}
      </div>
      <div className="qcal">
        {!fixed && <div className="qgr" role="group" aria-label="按什么选">{GRAIN_TABS.map(([k, t]) => <button key={k} type="button" aria-pressed={k === g} onClick={() => swap(k)}>{t}</button>)}</div>}
        <div ref={grid} className="qgrids" onKeyDown={keys} onPointerLeave={() => setHover(null)}>
          {byMonth ? months.map((m, i) => (
            <div key={i} className="qmonth">
              <div className="qmh">{i === 0 && nav(-1, '上个月', m <= lo)}<span aria-live="polite">{m.slice(0, 4)}年{+m.slice(5)}月</span>{i === months.length - 1 && nav(1, '下个月', m >= hi)}</div>
              <div role="grid" aria-label={`${m.slice(0, 4)}年${+m.slice(5)}月`} aria-multiselectable="true">
                <div className="qw head" aria-hidden="true">{WEEKDAYS.map(d => <span key={d}>{d}</span>)}</div>
                {monthGrid(m, info).map((w, j) => <div key={j} className={`qw${g === 'week' ? ' whole' : ''}`} role="row">{w.map(c => cell(c))}</div>)}
              </div>
            </div>
          )) : g === 'year' ? <div className="qmonth"><div className="qmh"><span>选择年份</span></div><div role="grid" aria-label="选择年份" className="qy">{years(info).map(c => cell(c))}</div></div>
            : ys.map((yy, i) => (
              <div key={i} className="qmonth">
                <div className="qmh">{i === 0 && nav(-1, '上一年', String(yy) <= info.from.slice(0, 4))}<span aria-live="polite">{yy}年</span>{i === ys.length - 1 && nav(1, '下一年', String(yy) >= info.to.slice(0, 4))}</div>
                <div role="grid" aria-label={`${yy}年`} className={`qy${g === 'quarter' ? ' q' : ''}`}>{yearGrid(String(yy), g as 'month' | 'quarter', info).map(c => cell(c))}</div>
              </div>
            ))}
        </div>
        <div className="qfoot">
          <Typed value={now} info={info} onChange={r => { setAnchor(null); onChange(r); }} />
          <span className="sub">{anchor ? (g === 'day' ? '再点一天，选成一段' : `再点一格，连成几${{ week: '周', month: '个月', quarter: '个季度', year: '年' }[g]}`) : `共 ${rangeDays(now)}`}</span>
          <button type="button" className="btn pri" onClick={onDone}>确定</button>
        </div>
        <p className="qnote">有数据的日期：{info.from} 至 {info.to}{info.time ? `，最新 ${info.time.slice(11)}` : ''}{fixed ? `。这个条件按${GRAIN_NAME[fixed]}选` : ''}</p>
      </div>
    </div>
  );
}

/** 起止日期可以直接输入 */
function Typed({ value, info, onChange }: { value: Range; info: DateInfo; onChange(r: Range): void }) {
  const [t, setT] = useState<[string, string]>([value.from, value.to]), [bad, setBad] = useState('');
  useEffect(() => { setT([value.from, value.to]); setBad(''); }, [value.from, value.to]);
  const commit = () => {
    if (t[0] === value.from && t[1] === value.to) { setBad(''); return; }
    const a = parseTyped(t[0]), b = parseTyped(t[1]);
    if (!a || !b) { setBad('日期写成 2026-01-31 这样'); return; }
    if (a > b) { setBad('开始日期晚于结束日期'); return; }
    if (b < info.from || a > info.to) { setBad('这段时间没有数据'); return; }
    setBad(''); onChange(clampRange({ from: a, to: b }, info));
  };
  const input = (i: 0 | 1, label: string) => <input value={t[i]} aria-label={label} aria-invalid={!!bad} inputMode="numeric" onChange={ev => setT(i ? [t[0], ev.target.value] : [ev.target.value, t[1]])} onBlur={commit} onKeyDown={ev => { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } }} />;
  return <span className="qtyped">{input(0, '开始日期')}<i>至</i>{input(1, '结束日期')}{bad && <em role="alert">{bad}</em>}</span>;
}
