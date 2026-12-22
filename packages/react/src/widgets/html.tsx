// 用 HTML 画的组件：指标卡、排行、目标完成率、交叉表、明细表
import { useState, type CSSProperties, type ReactNode } from 'react';
import { CALC_NAME, pct, type CalcFn, type Col, type Engine, type Fmt, type Row as DataRow, type Rule, type WidgetDef } from '@anbi/core';
import { useUI } from '../context';
import { calcCols, clip, diffText, textWidth } from './charts';
import { measureVar } from './palette';
import type { RenderProps } from './types';

const op = (sel: string | null, v: unknown) => (sel && v !== sel ? 0.3 : 1);
const SHORT: Record<CalcFn, string> = { share: '占比', cum: '累计', rank: '排名', yoy: '同比', pop: '环比', ytd: '年累计', mtd: '月累计', roll: '近几期' };

// 条件格式：颜色之外再加图标和文字说明，不只靠颜色区分
const GLYPH = { good: '✓', warn: '!', bad: '✕' } as const;
const TONE = { good: '达标', warn: '注意', bad: '异常' } as const;
function ruleText(e: Engine, f: Fmt, r: Rule) {
  const [m, fn] = r.m.split(':') as [string, CalcFn | undefined], name = fn ? CALC_NAME[fn](e.label(m)) : e.label(m);
  const v = !fn || fn === 'cum' ? f(r.value, m) : fn === 'rank' ? String(r.value) : fn === 'share' ? pct(r.value) : e.dataset().measures[m]?.format === 'percent' ? `${+(r.value * 100).toFixed(2)}pp` : pct(r.value);
  return `${TONE[r.tone]}：${name} ${r.op} ${v}`;
}
/** 单元格的条件格式：返回 class、title 和图标 */
function useTone(e: Engine, w: WidgetDef, f: Fmt) {
  return (ref: string | undefined, v: unknown) => {
    const r = e.rule(w, ref, v);
    return r ? { cls: ` t-${r.tone}`, title: ruleText(e, f, r), icon: <i className="tone" aria-hidden="true">{GLYPH[r.tone]}</i> } : { cls: '', title: undefined, icon: null };
  };
}
/** 快速计算值的文字（同比 / 环比带涨跌色） */
function CalcVal({ e, c, r, f }: { e: Engine; c: Col; r: DataRow; f: Fmt }) {
  return c.diff ? <Diff e={e} v={r[c.key]} m={c.m!} /> : <>{e.cell(c, r[c.key], r, f)}</>;
}

function Diff({ e, v, m }: { e: RenderProps['e']; v: number | null; m: string }) {
  const cn = e.settings.trendColor !== 'intl', cls = !v ? undefined : (v > 0) === cn ? 'up' : 'down';
  return <span className={cls}>{diffText(e, v, m)}</span>;
}

function Spark({ vals }: { vals?: (number | null)[] }) {
  const v = (vals ?? []).filter((x): x is number => x != null && isFinite(x));
  if (v.length < 2) return null;
  const lo = Math.min(...v), hi = Math.max(...v);
  const pts = v.map((x, i) => `${((i / (v.length - 1)) * 100).toFixed(2)},${(27 - (hi > lo ? (x - lo) / (hi - lo) : 0.5) * 24).toFixed(2)}`).join(' ');
  return <svg className="spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><polyline points={pts} fill="none" stroke="var(--s1)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /></svg>;
}

export function Kpi({ e, w, d, f }: RenderProps) {
  const tone = useTone(e, w, f);
  return (
    <div className="kpis">
      {d.rows.map(r => { const t = tone(r.m, r.value); return (
        <div key={r.key}>
          <p>{r.label}</p>
          <b className={t.cls.trim() || undefined} title={t.title}>{t.icon}{f(r.value, r.m)}</b>
          <div className="cmp"><span>环比 <Diff e={e} v={r.pop} m={r.m} /></span><span>同比 <Diff e={e} v={r.yoy} m={r.m} /></span></div>
          <Spark vals={r.spark} />
        </div>
      ); })}
    </div>
  );
}

function Row({ clickable, onPick, children, off, title }: { clickable: boolean; onPick(el: HTMLElement): void; children: ReactNode; off: boolean; title?: string }) {
  return <li className={off ? 'off' : undefined} title={title}>{clickable ? <button onClick={ev => onPick(ev.currentTarget)}>{children}</button> : <div className="ri">{children}</div>}</li>;
}

/** 名称列的宽度：按最长的名称，限制在 [min, 120] px；更长的从中间省略 */
/** 一列文字需要的宽度（所有行取最宽的），名称最多 120px */
const colWidth = (xs: unknown[], min: number, size = 14, cap = 120) => Math.round(Math.min(cap, Math.max(min, ...xs.map(n => textWidth(n, size) * 1.06 + 2))));
const nameCol = (names: unknown[], min: number) => colWidth(names, min);

export function Rank({ e, w, d, sel, clickable, pick, f }: RenderProps) {
  const k = d.level!, m = w.measures![0], max = Math.max(0, ...d.rows.map(r => r[m] ?? 0)), extra = calcCols(d), nw = nameCol(d.rows.map(r => r[k]), 48);
  // 数值列和同比 / 占比等列按所有行里最宽的定宽，每行的条从同一个位置开始、到同一个位置结束
  const vw = colWidth(d.rows.map(r => f(r[m], m)), 40, 14, 160);
  const xw = extra.map(c => colWidth(d.rows.map(r => `${SHORT[c.ref!.split(':')[1] as CalcFn]} ${c.diff ? diffText(e, r[c.key], c.m!) : e.cell(c, r[c.key], r, f)}`), 0, 12, 200));
  const vars = { '--nw': `${nw}px`, '--vw': `${vw}px`, ...(xw.length && { '--xw': `${xw.reduce((a, b) => a + b, 0) + (xw.length - 1) * 10}px` }), '--c': measureVar(e, w, m) };
  return (
    <ol className={`rank${extra.length ? ' cx' : ''}${w.style?.spread ? ' spread' : ''}`} style={vars as CSSProperties}>
      {d.rows.map((r, i) => (
        <Row key={r._other ? '\u0000other' : r[k]} clickable={clickable && !r._other} off={op(sel, r[k]) < 1} onPick={el => pick(k, r[k], el)}>
          <i className={r._other ? 'blank' : undefined}>{r._other ? '' : i + 1}</i><span className="nm" title={r[k]}>{clip(r[k], nw, 14)}</span>
          <span className="track"><u className={r._other ? 'mute' : undefined} style={{ width: `${max > 0 ? (Math.max(0, r[m]) / max) * 100 : 0}%` }} /></span>
          <em className={r[m] < 0 ? 'neg' : undefined}>{f(r[m], m)}</em>
          {extra.length > 0 && <span className="cxv">{extra.map((c, j) => <small key={c.key} title={c.label} style={{ width: xw[j] }}>{SHORT[c.ref!.split(':')[1] as CalcFn]} <CalcVal e={e} c={c} r={r} f={f} /></small>)}</span>}
        </Row>
      ))}
    </ol>
  );
}

export function Goal({ e, w, d, sel, clickable, pick, f }: RenderProps) {
  // 整体完成率只算有目标的项：没有目标的项不进分子也不进分母
  const k = w.dims![0], m = w.measures![0], set = d.rows.filter(r => r.goal > 0), nw = nameCol(d.rows.map(r => r[k]), 44);
  const cur = set.reduce((s, r) => s + (r.cur ?? 0), 0), goal = set.length ? set.reduce((s, r) => s + r.goal, 0) : null;
  return (
    <>
      <div className="gsum"><b>{pct(goal ? cur / goal : null)}</b><span>{goal ? `整体完成率 · 实际 ${f(cur, m)} / 目标 ${f(goal, m)}${set.length < d.rows.length ? `（${d.rows.length - set.length} 项没有目标）` : ''}` : '没有可用的目标'}</span></div>
      <ol className={`rank goal${w.style?.spread ? ' spread' : ''}`} style={{ '--nw': `${nw}px`, '--c': measureVar(e, w, m) } as CSSProperties}>
        {d.rows.map(r => (
          <Row key={r[k]} clickable={clickable} off={op(sel, r[k]) < 1} onPick={el => pick(k, r[k], el)} title={`实际 ${f(r.cur, m)} / 目标 ${f(r.goal, m)}`}>
            <span className="nm">{clip(r[k], nw, 14)}</span>
            <span className={r.goal > 0 ? 'track' : 'track nogoal'}><u style={{ width: `${Math.min(1, Math.max(0, r.done || 0)) * 100}%` }} /></span>
            <em>{pct(r.done)}{r.done >= 1 && <small>达成</small>}</em>
          </Row>
        ))}
      </ol>
      <p className="sub">目标 = 去年同期 × {w.growth || 1.1}{goal ? '' : '（没有去年同期数据）'}</p>
    </>
  );
}

export function Pager({ total, page, size, onPage, onSize }: { total: number; page: number; size: number; onPage(n: number): void; onSize(n: number): void }) {
  const ui = useUI(), pages = Math.max(1, Math.ceil(total / size)), [jump, setJump] = useState('');
  const count = <span>共 {total.toLocaleString('zh-CN')} 条</span>;
  if (pages === 1) return <div className="pager">{count}</div>;
  const nums = [...new Set([1, page - 2, page - 1, page, page + 1, page + 2, pages])].filter(n => n >= 1 && n <= pages).sort((a, b) => a - b);
  const go = () => { const n = Math.round(+jump); if (n >= 1 && n <= pages) { onPage(n); setJump(''); } else ui.toast(`请输入 1–${pages} 之间的页码`); };
  return (
    <div className="pager">
      {count}
      <button disabled={page <= 1} aria-label="上一页" onClick={() => onPage(page - 1)}>‹</button>
      {nums.map((n, i) => <span key={n} style={{ display: 'contents' }}>{i > 0 && n - nums[i - 1] > 1 && <span>…</span>}<button aria-current={n === page ? 'page' : undefined} onClick={() => onPage(n)}>{n}</button></span>)}
      <button disabled={page >= pages} aria-label="下一页" onClick={() => onPage(page + 1)}>›</button>
      <select aria-label="每页条数" value={size} onChange={ev => onSize(+ev.target.value)}>{[10, 20, 50, 100].map(n => <option key={n} value={n}>{n} 条/页</option>)}</select>
      <label className="jump">跳至<input type="number" min={1} max={pages} inputMode="numeric" aria-label="跳转到第几页" value={jump} onChange={ev => setJump(ev.target.value)} onKeyDown={ev => ev.key === 'Enter' && go()} onBlur={() => jump && go()} />页</label>
    </div>
  );
}

const sortMark = (s: { key: string; desc: boolean } | undefined, k: string) => (s?.key === k ? (s.desc ? ' ↓' : ' ↑') : '');

export function Cross({ e, w, d, clickable, pick, f }: RenderProps) {
  const ui = useUI(), st = e.vs(w.id), hid = new Set(st.hidden ?? []), dims = w.dims!, tone = useTone(e, w, f);
  const size = st.pageSize || 20, pages = Math.max(1, Math.ceil(d.rows.length / size)), page = Math.min(st.page || 1, pages), rows = d.rows.slice((page - 1) * size, page * size);
  // 值列：指标列和快速计算列；隐藏某个指标时，它的快速计算列一起隐藏
  const vcols = d.cols.filter(c => !dims.includes(c.key) && (c.m || c.ref) && !hid.has(c.ref?.split(':')[0] ?? c.m!)), isBase = (c: Col) => !!c.m && c.ref === c.m;
  const bmax: Record<string, number> = {}, barColor = w.bar ? ({ '--c': measureVar(e, w, w.bar) } as CSSProperties) : undefined;
  for (const c of vcols) if (isBase(c) && c.m === w.bar) bmax[c.key] = Math.max(0, ...d.rows.map(r => Math.abs(r[c.key] || 0)));
  // 维度列相同的相邻行合并单元格
  const span = rows.map(() => dims.map(() => 0));
  dims.forEach((_, j) => { for (let i = 0; i < rows.length;) { let n = 1; while (i + n < rows.length && dims.slice(0, j + 1).every(x => rows[i + n][x] === rows[i][x])) n++; span[i][j] = n; i += n; } });
  const sort = (m: string) => ui.act('set_widget_view', { widget: w.id, sort: { key: m, desc: st.sort?.key === m ? !st.sort.desc : true } });
  const th = (c: Col, short: boolean) => (
    <th key={c.key} className="n">
      {isBase(c) ? <button onClick={() => sort(c.m!)} aria-label={`按${e.label(c.m!)}排序`}>{e.label(c.m!)}{sortMark(st.sort, c.m!)}</button> : short ? c.name ?? c.label : c.label}
    </th>
  );
  const cell = (c: Col, r: DataRow, bar: boolean) => {
    const v = r[c.key], t = tone(c.ref, v);
    return (
      <td key={c.key} className={`n${!c.diff && v < 0 ? ' neg' : ''}${t.cls}`} title={t.title}>
        {bar && bmax[c.key] ? <span className="db" style={barColor}><u className={v < 0 ? 'neg' : undefined} style={{ width: `${(Math.abs(v || 0) / bmax[c.key]) * 100}%` }} /></span> : null}
        {t.icon}<CalcVal e={e} c={c} r={r} f={f} />
      </td>
    );
  };
  const groups = d.heads?.map(h => [h, vcols.filter(c => c.head === h)] as const).filter(([, cs]) => cs.length);
  return (
    <>
      <div className="scroll">
        <table>
          {groups ? (
            <thead className="two">
              <tr>{dims.map(k => <th key={k} rowSpan={2}>{e.label(k)}</th>)}{groups.map(([h, cs]) => <th key={h} className="c" colSpan={cs.length}>{h}</th>)}</tr>
              <tr>{groups.flatMap(([, cs]) => cs.map(c => th(c, true)))}</tr>
            </thead>
          ) : (
            <thead><tr>{dims.map(k => <th key={k}>{e.label(k)}</th>)}{vcols.map(c => th(c, false))}</tr></thead>
          )}
          <tbody>
            {rows.map((r, i) => (
              <tr key={dims.map(k => r[k]).join('|')}>
                {dims.map((k, j) => span[i][j] ? <td key={k} rowSpan={span[i][j] > 1 ? span[i][j] : undefined}>{clickable ? <button onClick={ev => pick(k, r[k], ev.currentTarget)}>{r[k]}</button> : r[k]}</td> : null)}
                {vcols.map(c => cell(c, r, true))}
              </tr>
            ))}
          </tbody>
          {d.foot && <tfoot><tr><td colSpan={dims.length}>总计</td>{vcols.map(c => cell(c, d.foot!, false))}</tr></tfoot>}
        </table>
      </div>
      <Pager total={d.rows.length} page={page} size={size} onPage={n => ui.act('set_widget_view', { widget: w.id, page: n })} onSize={n => ui.act('set_widget_view', { widget: w.id, pageSize: n })} />
    </>
  );
}

export function Detail({ e, w, d, f }: RenderProps) {
  const ui = useUI(), tone = useTone(e, w, f), st = e.vs(w.id), hid = new Set(st.hidden ?? []), s = st.sort ?? (w.dims!.includes('day') ? { key: 'day', desc: true } : undefined);
  const ms = new Set(w.measures!.filter(m => !hid.has(m))), cols = d.cols.filter(c => !c.m || ms.has(c.m));
  const sortable = (k: string) => w.dims!.includes(k) || ms.has(k);
  const sort = (k: string) => ui.act('set_widget_view', { widget: w.id, sort: { key: k, desc: s?.key === k ? !s.desc : k === 'day' || ms.has(k) } });
  return (
    <>
      <div className="scroll">
        <table>
          <thead><tr>{cols.map(c => <th key={c.key} className={c.m ? 'n' : undefined}>{sortable(c.key) ? <button onClick={() => sort(c.key)}>{c.label}{sortMark(s, c.key)}</button> : c.label}</th>)}</tr></thead>
          <tbody>{d.rows.map((r, i) => <tr key={i}>{cols.map(c => { if (!c.m) return <td key={c.key}>{r[c.key]}</td>; const t = tone(c.ref, r[c.key]); return <td key={c.key} className={`n${r[c.key] < 0 ? ' neg' : ''}${t.cls}`} title={t.title}>{t.icon}{f(r[c.key], c.m, 'exact')}</td>; })}</tr>)}</tbody>
        </table>
      </div>
      <Pager total={d.total ?? 0} page={st.page || 1} size={st.pageSize || 20} onPage={n => ui.act('set_widget_view', { widget: w.id, page: n })} onSize={n => ui.act('set_widget_view', { widget: w.id, pageSize: n })} />
    </>
  );
}
