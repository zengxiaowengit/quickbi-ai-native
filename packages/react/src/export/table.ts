// 表格的样子：哪几列、表头分几层、哪些单元格合并、哪些是小计。Excel、打印、图片用同一份，不会各画各的。
import { isTime, type Col, type Engine, type Row, type WidgetData, type WidgetDef } from '@anbi/core';
import { stateOf } from './content';

export interface Table {
  /** 前面几列是行头（维度），相同的相邻行合并 */
  dims: number;
  cols: Col[];
  /** 交叉表透视时表头的上一层 */
  groups: { label: string; from: number; n: number }[] | null;
  rows: Row[];
  foot: Row | null;
}

/** 折叠的节点默认是不是展开：collapse 是默认显示到第几层 */
function isOpen(w: WidgetDef, open: Record<string, boolean> | undefined, path: string, level: number) {
  return open?.[path] ?? open?.['*'] ?? !(w.collapse && level >= w.collapse);
}
/** 交叉表里现在看得到的行：上级收起时，下面的都不显示 */
export function openRows(w: WidgetDef, rows: Row[], open?: Record<string, boolean>): Row[] {
  if (!rows.some(r => r._sub)) return rows;
  const shut: string[] = [];
  return rows.filter(r => {
    const path = String(r._path ?? '');
    while (shut.length && !path.startsWith(shut.at(-1)!)) shut.pop();
    if (shut.length) return false;
    if (r._sub && !isOpen(w, open, path, r._sub)) shut.push(path + '\u0001');
    return true;
  });
}

/** all：要全部行，不管折叠（Excel 里可以自己收起）；默认只要现在看得到的 */
export function tableOf(e: Engine, w: WidgetDef, d: WidgetData, o: { all?: boolean } = {}): Table {
  const st = stateOf(e, w), hidden = new Set(st.hidden), cross = w.type === 'cross', dims = cross ? w.dims ?? [] : [];
  const cols = d.cols.filter(c => dims.includes(c.key) || !(c.m || c.ref) || !hidden.has(c.ref?.split(':')[0] ?? c.m!));
  let groups: Table['groups'] = null;
  if (cross && d.heads?.length) {
    groups = [];
    cols.forEach((c, i) => { if (!c.head) return; const g = groups!.at(-1); g && g.label === c.head ? g.n++ : groups!.push({ label: c.head, from: i, n: 1 }); });
  }
  return { dims: dims.length, cols, groups, rows: cross && !o.all ? openRows(w, d.rows, st.open) : d.rows, foot: d.foot ?? null };
}
export const colLabel = (t: Table, c: Col) => (t.groups && c.head ? c.name ?? c.label : c.label);
export const isNum = (c: Col) => !!(c.m || c.diff || c.pct || c.self || c.rank);

/**
 * 行头单元格：n 是向下合并几行（0 表示被上面的合并掉了），text 是文字，sub 表示“小计”两个字。
 * 小计行排在这一组最前面，所以上级名称从小计行开始往下合并。
 */
export interface DimCell { n: number; text: string; sub?: boolean }
export function dimCells(t: Table, from = 0, to = t.rows.length): DimCell[][] {
  const rows = t.rows.slice(from, to), keys = t.cols.slice(0, t.dims).map(c => c.key);
  const out: DimCell[][] = rows.map(r => keys.map((k, j) => (r._sub && j >= r._sub ? { n: 1, text: j === r._sub ? '小计' : '', sub: true } : { n: 1, text: r[k] == null ? '' : String(r[k]) })));
  keys.forEach((_, j) => {
    const same = (a: Row, b: Row) => !(b._sub && j >= b._sub) && keys.slice(0, j + 1).every(k => a[k] === b[k]);
    for (let i = 0; i < rows.length;) {
      if (out[i][j].sub) { i++; continue; }
      let n = 1;
      while (i + n < rows.length && same(rows[i], rows[i + n])) out[i + n++][j].n = 0;
      out[i][j].n = n;
      i += n;
    }
  });
  return out;
}

/** 这一列是不是时间，是的话是哪种粒度 */
export const timeKind = (e: Engine, w: WidgetDef, c: Col): string | null => (isNum(c) ? null : isTime(c.key) ? c.key : e.dsOf(w).dims[c.key]?.type === 'date' ? 'day' : null);
