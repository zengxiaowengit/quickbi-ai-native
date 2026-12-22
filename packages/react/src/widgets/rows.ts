// 表格的规则：看得见哪些列和行、行头怎么合并、数据条多长、文字怎么写。屏幕上的表格、打印、图片、Excel 用同一份。
import { isTime, type Col, type Grain, type Row, type WidgetData, type WidgetDef } from '@anbi/core';
import { periodText } from './dates';

const SEP = '\u0001';
/** 维度取值的文字：时间写成中文 */
export const dimText = (k: string, v: unknown) => (v == null || v === '' ? '—' : isTime(k) ? periodText(v, k as Grain) : String(v));

/** 数值列，靠右对齐 */
export const isNum = (c: Col) => !!(c.m || c.diff || c.pct || c.self || c.rank);

/** 现在显示哪些列。隐藏某个指标时，它的快速计算列一起隐藏 */
export const shownCols = (d: WidgetData, hidden: string[] = []): Col[] => d.cols.filter(c => !(c.m || c.ref) || !hidden.includes(c.ref?.split(':')[0] ?? c.m!));

type Open = Record<string, boolean> | undefined;
/** 小计行是不是展开的。collapse 是默认显示到第几层 */
export const isOpen = (r: Row, w: Pick<WidgetDef, 'collapse'>, open: Open): boolean => open?.[r._path] ?? open?.['*'] ?? (!w.collapse || r._sub < w.collapse);
/** 展开、收起之后看得见的行。小计行收起时，它下面的行都不显示 */
export function openRows(rows: Row[], w: Pick<WidgetDef, 'collapse'>, open: Open): Row[] {
  const out: Row[] = [];
  let shut = '';
  for (const r of rows) {
    if (shut && String(r._path ?? '').startsWith(shut)) continue;
    shut = '';
    out.push(r);
    if (r._sub && !isOpen(r, w, open)) shut = r._path + SEP;
  }
  return out;
}

/** 行头第 j 级是不是和上一行同一组：同一组只写一次。小计行自己那一级往后不算 */
export const sameHead = (dims: string[], prev: Row, r: Row, j: number) => !(r._sub && j >= r._sub) && dims.slice(0, j + 1).every(k => prev[k] === r[k]);

/**
 * 交叉表的数据条：画在 bar 指定的指标上，没指定时画在第一个指标上；小计、总计行不画。
 * 透视出来的各列共用一个刻度，才能横着比；合计列自己一个，不然其他列都会很短。返回条的长度（0–1），不画时为 0
 */
export function barsOf(w: WidgetDef, d: WidgetData): (c: Col, r: Row) => number {
  if (w.type !== 'cross') return () => 0;
  const m = barMeasure(w), max = { one: 0, all: 0 }, side = (c: Col) => (c.head === '合计' ? 'all' : 'one'), has = (c: Col) => c.m === m && c.ref === m;
  for (const c of d.cols) if (has(c)) for (const r of d.rows) if (!r._sub) max[side(c)] = Math.max(max[side(c)], Math.abs(r[c.key] || 0));
  return (c, r) => (has(c) && !r._sub && r !== d.foot && max[side(c)] ? Math.abs(r[c.key] || 0) / max[side(c)] : 0);
}
export const barMeasure = (w: WidgetDef) => w.bar ?? w.measures![0];
