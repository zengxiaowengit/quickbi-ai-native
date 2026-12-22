// 用 HTML 画的组件（指标卡、排行、目标完成率、表格）共用的小部件
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { CALC_NAME, pct, type CalcFn, type Col, type Dataset, type Engine, type Fmt, type Row, type Rule, type WidgetData, type WidgetDef } from '@anbi/core';
import { dash, diffText, isPct, trendCls } from './base';

/** 元素的实际宽高，变化时更新；还没量到时为 0 */
export function useSize<T extends HTMLElement>(): [RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T>(null), [size, set] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => set(p => (p.width === el.clientWidth && p.height === el.clientHeight ? p : { width: el.clientWidth, height: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

/** 列表里快速计算列的短名称 */
export const SHORT: Record<CalcFn, string> = { share: '占比', cum: '累计', rank: '排名', yoy: '同比', pop: '环比', ytd: '年累计', mtd: '月累计', roll: '近几期' };

// 条件格式：颜色之外再加图标和文字说明，不只靠颜色区分
const GLYPH = { good: '✓', warn: '!', bad: '✕' } as const;
const TONE = { good: '达标', warn: '注意', bad: '异常' } as const;
function ruleText(e: Engine, ds: Dataset, f: Fmt, r: Rule) {
  const [m, fn] = r.m.split(':') as [string, CalcFn | undefined], name = fn ? CALC_NAME[fn](e.label(m, ds)) : e.label(m, ds);
  const v = !fn || ['cum', 'ytd', 'mtd', 'roll'].includes(fn) ? f(r.value, m) : fn === 'rank' ? String(r.value) : fn === 'share' ? pct(r.value) : isPct(ds, m) ? `${+(r.value * 100).toFixed(2)}pp` : pct(r.value);
  return `${TONE[r.tone]}：${name} ${r.op} ${v}`;
}
interface Tone { cls: string; title?: string; glyph?: string }
/** 单元格的条件格式：返回 class、说明和图标 */
export const toneOf = (e: Engine, w: WidgetDef, f: Fmt) => {
  const ds = e.dsOf(w);
  return (ref: string | undefined, v: unknown): Tone | null => { const r = e.rule(w, ref, v); return r && { cls: `t-${r.tone}`, title: ruleText(e, ds, f, r), glyph: GLYPH[r.tone] }; };
};
export const Glyph = ({ t }: { t: Tone | null }) => (t ? <i className="tone" aria-hidden="true">{t.glyph}</i> : null);

/** 同比、环比：箭头加颜色 */
export const Diff = ({ e, ds, v, m }: { e: Engine; ds: Dataset; v: number | null | undefined; m: string }) => <span className={trendCls(e, v) || undefined}>{diffText(ds, v, m)}</span>;
/** 单元格的文字，没有数值时是“—” */
export const cellText = (e: Engine, ds: Dataset, f: Fmt, c: Col, r: Row) => (c.diff ? diffText(ds, r[c.key], c.m!) : dash(e.cell(c, r[c.key], r, f, ds)));

/** 明细表的单元格：数值写完整，不换算成万、亿 */
export const exactText = (f: Fmt, c: Col, r: Row) => (c.m ? dash(f(r[c.key], c.m, 'exact')) : r[c.key] == null || r[c.key] === '' ? '—' : String(r[c.key]));

/** 不能出数的原因等说明，放在组件最下面一行，放不下时悬停看全文 */
export const Notes = ({ d }: { d: WidgetData }) => (d.notes?.length ? <p className="why" title={d.notes.join('\n')}>{d.notes.join('；')}</p> : null);
