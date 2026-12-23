// 排行榜、目标完成率：一行一项的条形列表
import type { CSSProperties, ReactNode } from 'react';
import { additive, pct, type CalcFn } from '@anbi/core';
import { cellText, Diff, Notes, SHORT, useSize } from './bits';
import { calcCols, dash, op, textWidth, trendCls, whyNot } from './base';
import { rangeText } from './dates';
import { measureVar } from './palette';
import type { RenderProps } from './types';

function Item({ clickable, onPick, children, off, title }: { clickable: boolean; onPick(el: HTMLElement): void; children: ReactNode; off: boolean; title?: string }) {
  return <li className={off ? 'off' : undefined} title={title}>{clickable ? <button onClick={ev => onPick(ev.currentTarget)}>{children}</button> : <div className="ri">{children}</div>}</li>;
}
/** 一列文字需要的宽度：所有行取最宽的，限制在 [min, cap] */
const colWidth = (xs: unknown[], min: number, size = 14, cap = 120) => Math.round(Math.min(cap, xs.reduce<number>((a, n) => Math.max(a, textWidth(n, size) * 1.06 + 2), min)));
/** 名称列：最多占三分之一左右，更长的折成两行 */
const nameWidth = (names: unknown[], width: number, min: number) => colWidth(names, min, 13, Math.max(72, Math.min(168, (width || 360) * 0.34)));

/** 第一名用全色，其余 40% 透明度；没有坐标轴，数值直接写在右边。有负数时条从 0 往左画 */
export function Rank({ e, w, d, sel, clickable, pick, f }: RenderProps) {
  const [ref, { width }] = useSize<HTMLDivElement>(), ds = e.dsOf(w), k = d.level!, m = w.measures![0], vals = d.rows.map(r => (r[m] ?? 0) as number), lo = Math.min(0, ...vals), hi = Math.max(0, ...vals), size = hi - lo || 1, zero = (-lo / size) * 100, extra = calcCols(d);
  // 数值列和同比 / 占比等列按所有行里最宽的定宽，每行的条从同一个位置开始、到同一个位置结束
  const fnOf = (ref?: string) => SHORT[ref!.split(':')[1] as CalcFn], xw = extra.map(c => colWidth(d.rows.map(r => `${fnOf(c.ref)} ${cellText(e, ds, f, c, r)}`), 0, 12, 200)), roomy = !width || width - xw.reduce((a, b) => a + b + 10, 0) > 260;
  const vars = { '--nw': `${nameWidth(d.rows.map(r => r[k]), width, 40)}px`, '--vw': `${colWidth(d.rows.map(r => f(r[m], m)), 40, 14, 160)}px`, ...(extra.length && roomy && { '--xw': `${xw.reduce((a, b) => a + b, 0) + (xw.length - 1) * 10}px` }), '--c': measureVar(e, w, m) };
  return (
    <div className="ranks" ref={ref}>
      <ol className={`rank${extra.length ? (roomy ? ' cx' : ' cx under') : ''}${w.style?.spread ? ' spread' : ''}`} style={vars as CSSProperties}>
        {d.rows.map((r, i) => {
          const v = vals[i], len = (Math.abs(v) / size) * 100, why = r[m] == null ? whyNot(d, ds, m) : undefined;
          return (
            <Item key={r._other ? '\u0000other' : r[k]} clickable={clickable && !r._other} off={op(sel, r[k]) < 1} title={why} onPick={el => pick(k, r[k], el, { field: k, value: String(r[k]), where: [{ field: k, value: String(r[k]) }], measure: m })}>
              <i className={r._other ? 'blank' : undefined}>{r._other ? '' : i + 1}</i><span className="nm" title={r[k]}>{r[k]}</span>
              <span className="track"><u className={r._other ? 'mute' : i ? 'rest' : undefined} style={{ left: `${v < 0 ? zero - len : zero}%`, width: `${len}%` }} /></span>
              <em>{dash(f(r[m], m))}</em>
              {extra.length > 0 && <span className="cxv">{extra.map((c, j) => <small key={c.key} title={c.label} style={{ width: xw[j] }}>{fnOf(c.ref)} {c.diff ? <Diff e={e} ds={ds} v={r[c.key]} m={c.m!} /> : cellText(e, ds, f, c, r)}</small>)}</span>}
            </Item>
          );
        })}
      </ol>
      <Notes d={d} />
    </div>
  );
}

/** 条的长度是完成率（超过 100% 时画满，竖线是目标的位置）；目标怎么来的写在最下面 */
export function Goal({ e, w, d, sel, clickable, pick, f }: RenderProps) {
  const [ref, { width }] = useSize<HTMLDivElement>(), ds = e.dsOf(w), k = w.dims![0], m = w.measures![0], set = d.rows.filter(r => r.goal > 0 && r.cur != null), most = Math.max(1, ...set.map(r => r.done ?? 0)), scale = Math.min(most, 2), yoy = d.compare?.yoy;
  // 整体完成率只算有目标的项：没有目标的项不进分子也不进分母。不能相加的指标没有整体
  const sums = additive(ds.measures[m]) && (!w.target || additive(ds.measures[w.target])), cur = set.reduce((s, r) => s + r.cur, 0), goal = set.reduce((s, r) => s + r.goal, 0), none = d.rows.length - set.length;
  const from = w.target ? `目标：${e.label(w.target, ds)}` : `目标 = 去年同期${yoy ? `（${rangeText(yoy)}）` : ''} × ${w.growth || 1.1}`;
  return (
    <div className="ranks" ref={ref}>
      {sums && <div className="gsum">{set.length ? <><b>{pct(cur / goal)}</b><span>{w.top && d.rows.length >= w.top ? `前 ${w.top} 项合计` : '整体'}完成率，实际 {f(cur, m)} / 目标 {f(goal, m)}{none ? `（${none} 项没有目标）` : ''}</span></> : <span>{w.target ? '目标没有数值' : '没有去年同期数据，算不出目标'}</span>}</div>}
      <ol className={`rank goal${w.style?.spread ? ' spread' : ''}`} style={{ '--nw': `${nameWidth(d.rows.map(r => r[k]), width, 40)}px`, '--c': measureVar(e, w, m) } as CSSProperties}>
        {d.rows.map(r => (
          <Item key={r[k]} clickable={clickable} off={op(sel, r[k]) < 1} title={`${r[k]}：实际 ${dash(f(r.cur, m))} / 目标 ${dash(f(r.goal, m))}，${r.goal ? `${r.cur >= r.goal ? '超出' : '还差'} ${f(Math.abs(r.goal - r.cur), m)}` : '没有目标'}`} onPick={el => pick(k, r[k], el, { field: k, value: String(r[k]), where: [{ field: k, value: String(r[k]) }], measure: m })}>
            <span className="nm">{r[k]}</span>
            <span className={r.goal > 0 ? 'track' : 'track nogoal'}><u style={{ width: `${(Math.min(scale, Math.max(0, r.done || 0)) / scale) * 100}%` }} />{scale > 1 && r.goal > 0 && <s style={{ left: `${100 / scale}%` }} />}</span>
            <em>{r.done >= 1 && <small className={trendCls(e, 1)} aria-label="达成">✓</small>}{dash(pct(r.done))}</em>
          </Item>
        ))}
      </ol>
      <p className="sub" title={from}>{from}{scale > 1 ? '；竖线是 100%' : ''}</p>
      <Notes d={d} />
    </div>
  );
}
