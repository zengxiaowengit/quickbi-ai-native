// 指标卡：名称、数值、和哪段时间比、迷你走势。格子数按宽度排匀，卡片变矮时依次收起走势、缩小数字、排得更密。
import { useLayoutEffect, useState, type CSSProperties } from 'react';
import { spanDays, type Range } from '@anbi/core';
import { Diff, Glyph, toneOf, useSize } from './bits';
import { dash, extent, finite, textWidth, whyNot } from './base';
import { popText, rangeText } from './dates';
import type { RenderProps } from './types';

const GAP = 32;
/** 每行放几个：放得下的前提下各行数量尽量一样（5 个放不下一行时排成 3 + 2，不排成 4 + 1） */
export const kpiCols = (n: number, width: number, tile: number, gap = GAP) => { const most = Math.max(1, Math.min(n, Math.floor((width + gap) / (tile + gap)))); return Math.ceil(n / Math.ceil(n / most)); };

/** 迷你走势。没过完的最后一段画虚线 */
function Spark({ vals, partial, title }: { vals: (number | null)[]; partial: boolean; title: string }) {
  const n = vals.length;
  if (vals.filter(finite).length < 2) return null;
  const [lo, hi] = extent(vals), y = (v: number) => 28 - (hi > lo ? (v - lo) / (hi - lo) : 0.5) * 25, x = (i: number) => (i / (n - 1)) * 100;
  // 没有数据的点断开
  const path = (from: number, to: number) => { let d = '', on = false; for (let i = from; i <= to; i++) { const v = vals[i]; if (!finite(v)) { on = false; continue; } d += `${on ? 'L' : 'M'}${x(i).toFixed(2)},${y(v).toFixed(2)}`; on = true; } return d; };
  const cut = partial && n > 2 ? n - 2 : n - 1, whole = vals.every(finite), last = vals[n - 1];
  return (
    <span className="spark" title={title}>
      <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
        {whole && <path className="under" d={`${path(0, n - 1)}L100,30L0,30Z`} />}
        <path d={path(0, cut)} />{cut < n - 1 && <path d={path(cut, n - 1)} strokeDasharray="3 3" />}
      </svg>
      {finite(last) && <i style={{ top: `${(y(last) / 30) * 100}%` }} />}
    </span>
  );
}

export function Kpi({ e, w, d, f, detail }: RenderProps) {
  const [ref, { width, height }] = useSize<HTMLDivElement>(), ds = e.dsOf(w), tone = toneOf(e, w, f), now = e.conditions(w).range, { pop, yoy } = d.compare ?? {};
  // 一天之内按小时看：午休、夜里没有数据，迷你走势直接连过去
  const hourly = spanDays(now) === 1 && !d.recent;
  const time = e.dataRange(ds.id).time, until = !!ds.realtime && now.from === now.to && time?.slice(0, 10) === now.to;
  // 环比和同比是同一段时间（如看“本年”时）只显示一个
  const same = pop && yoy && pop.from === yoy.from && pop.to === yoy.to;
  // 高度不够时逐级收紧：先不画走势，再缩小数字和行距，再把格子排密、少占一行；还放不下就滚动。高度跟着内容走的卡片（手机上）不会超出，一直是完整的
  const [level, setLevel] = useState(0), spark = level === 0, tight = level >= 2, dense = level >= 3;
  const cmp = ([['pop', same ? undefined : pop, pop && (dense ? '环比' : popText(now, pop, until))], ['yoy', yoy, dense ? '同比' : '比去年同期']] as [string, Range | undefined, string][]).filter(x => x[1] && d.rows.some(r => r[x[0]] != null));
  // 年累计、月累计和当前区间一样时不重复显示
  const runs = ([['ytd', '年累计', `${now.to.slice(0, 4)}-01-01`], ['mtd', '月累计', `${now.to.slice(0, 7)}-01`]] as const).filter(x => x[2] !== now.from);
  const rows = d.rows.map(r => { const t = dash(f(r.value, r.m)), u = t.match(/(万亿|[万亿%])$/)?.[0] ?? ''; return { r, num: t.slice(0, t.length - u.length), u }; });
  // 每格的最小宽度：放得下最长的数值和对比文字
  const small = width > 0 && width < 520, gap = small ? 24 : dense ? 20 : GAP, big = (small ? 20 : 26) - (tight ? (small ? 4 : 6) : 0), tile = Math.max(small ? 92 : dense ? 100 : 128, ...rows.map(x => textWidth(x.num, big) + textWidth(x.u, 14) + (e.rule(w, x.r.m, x.r.value) ? 18 : 0)), ...cmp.map(x => textWidth(x[2], 12) + 58));
  const cols = width ? kpiCols(rows.length, width, small ? Math.min(tile, (width - gap) / 2) : tile, gap) : Math.min(rows.length, 4);
  useLayoutEffect(() => setLevel(0), [width, height, d]);
  useLayoutEffect(() => { const el = ref.current; if (el && level < 3 && el.scrollHeight > el.clientHeight + 1) setLevel(level + 1); });
  return (
    <div ref={ref} className={`kpis${tight ? ' tight' : ''}${small ? ' small' : ''}`} style={{ '--cols': cols, '--big': `${big}px`, '--gap': `${gap}px` } as CSSProperties}>
      {rows.map(({ r, num, u }, i) => {
        const t = tone(r.m, r.value), why = r.value == null ? whyNot(d, ds, r.m) : undefined, value = <><Glyph t={t} />{num}{u && <small>{u}</small>}</>;
        return (
          <div key={r.key} className={i % cols ? undefined : 'first'}>
            <p title={r.label}>{r.label}</p>
            <b className={t?.cls} title={t?.title ?? why}>{detail && r.value != null ? <button title="看明细" onClick={ev => detail([], r.m, ev.currentTarget)}>{value}</button> : value}</b>
            {why ? <span className="why" title={why}>{why}</span> : (
              <dl>
                {cmp.map(([k, was, name]) => <div key={k} title={`${name}（${rangeText(was!)}）`}><dt>{name}</dt><dd><Diff e={e} ds={ds} v={r[k]} m={r.m} /></dd></div>)}
                {runs.map(([k, name]) => k in r && <div key={k}><dt>{name}</dt><dd>{dash(f(r[k], r.m))}</dd></div>)}
              </dl>
            )}
            {spark && !why && <Spark vals={hourly ? r.spark.filter(finite) : r.spark} partial={!!d.partial} title={`${r.label}走势，共 ${r.spark.length} 个点${hourly ? '（按小时）' : d.recent ? `（${rangeText(d.recent)}）` : ''}`} />}
          </div>
        );
      })}
    </div>
  );
}
