// 表格的公共部分：交叉表和明细表都用它画。
// 行高固定、只画看得见的行，几千行也不卡；表头、合计行、左边几列固定；键盘用方向键在格子间移动。
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { widest } from './base';
import { useSize } from './bits';

export interface TCol {
  key: string;
  label: string;
  /** 数值列：右对齐，等宽数字 */
  num?: boolean;
  /** 两行表头时，上面一行的名称；相邻且相同的合并 */
  group?: string;
  /** 估算列宽用的文字 */
  sample: string[];
  min?: number;
  /** 当前按这一列排序的方向 */
  sorted?: 'asc' | 'desc';
  title?: string;
  onSort?(): void;
}
export interface TCell {
  node: ReactNode;
  cls?: string;
  title?: string;
  style?: CSSProperties;
  /** 点击或回车：联动、看明细 */
  act?(el: HTMLElement): void;
}
interface Props {
  label: string;
  cols: TCol[];
  /** 行数和第 i 行第 j 列的内容。top 为 true 表示这是滚动后看得见的第一行，要补上被合并的上级名称 */
  count: number;
  cell(i: number, j: number, top: boolean): TCell;
  rowCls?(i: number): string | undefined;
  foot?(j: number): TCell;
  /** 固定左边几列 */
  freeze: number;
  /** 改变后回到第一行，如翻页 */
  reset?: unknown;
}

const PAD = 24, SPARE = 6;
export function Table({ label, cols, count, cell, rowCls, foot, freeze, reset }: Props) {
  const [ref, { width, height }] = useSize<HTMLDivElement>(), [top, setTop] = useState(0), [cur, setCur] = useState<[number, number] | null>(null), row = width > 0 && width < 520 ? 30 : 34, raf = useRef(0), id = useId();
  // 列宽：按表头和内容里最宽的估算，容器有富余时按比例放大
  const need = useMemo(() => cols.map(c => Math.max(c.min ?? 56, Math.min(c.num ? 220 : 260, Math.max(widest(c.sample, 13), widest([c.label], 13) + (c.onSort ? 14 : 0)) + PAD))), [cols]);
  const sum = need.reduce((a, b) => a + b, 0), ws = width > sum ? need.map(x => Math.floor((x * width) / sum)) : need, left = ws.map((_, i) => ws.slice(0, i).reduce((a, b) => a + b, 0));
  // 窄屏上固定的列不能把数字挤没：最多占一半宽度，至少留第一列
  let fix = Math.min(freeze, cols.length - 1);
  while (fix > 1 && width && left[fix] > width * 0.5) fix--;
  if (fix === 1 && width && ws[0] > width * 0.6) fix = 0;
  const two = cols.some(c => c.group), groups = two ? cols.reduce<{ name?: string; from: number; n: number }[]>((a, c, i) => { const last = a.at(-1); if (last && last.name === c.group && c.group) last.n++; else a.push({ name: c.group, from: i, n: 1 }); return a; }, []) : [];
  const first = count > 60 ? Math.min(count - 1, Math.floor(top / row)) : 0, from = Math.max(0, first - SPARE), to = count > 60 ? Math.min(count, first + Math.ceil((height || 520) / row) + SPARE) : count;
  useEffect(() => { ref.current?.scrollTo({ top: 0 }); setTop(0); setCur(null); }, [reset]); // eslint-disable-line react-hooks/exhaustive-deps

  const head = (two ? 2 : 1) * row, act = (i: number, j: number) => (i < 0 ? undefined : i < count ? cell(i, j, false).act : foot?.(j).act);
  /** 移动到某一格，并滚到看得见的位置 */
  const go = (i: number, j: number) => {
    const el = ref.current!, a = Math.max(-1, Math.min(count - (foot ? 0 : 1), i)), b = Math.max(0, Math.min(cols.length - 1, j)), y = a * row, room = el.clientHeight - head - (foot ? row : 0);
    setCur([a, b]);
    if (a >= 0 && a < count) el.scrollTop = y < el.scrollTop ? y : y + row > el.scrollTop + room ? y + row - room : el.scrollTop;
    if (b >= fix) { const x = left[b], lead = fix ? left[fix] : 0; el.scrollLeft = x - lead < el.scrollLeft ? x - lead : x + ws[b] > el.scrollLeft + el.clientWidth ? x + ws[b] - el.clientWidth : el.scrollLeft; }
  };
  const onKey = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.target !== ref.current) return;
    const [i, j] = cur ?? [-1, 0], page = Math.max(1, Math.floor((height - head) / row) - 1);
    const to = ({ ArrowDown: [i + 1, j], ArrowUp: [i - 1, j], ArrowRight: [i, j + 1], ArrowLeft: [i, j - 1], PageDown: [i + page, j], PageUp: [Math.max(0, i - page), j], Home: ev.ctrlKey ? [0, 0] : [i, 0], End: ev.ctrlKey ? [count - 1, cols.length - 1] : [i, cols.length - 1] } as Record<string, [number, number]>)[ev.key];
    if (to) go(cur ? to[0] : 0, cur ? to[1] : 0);
    else if ((ev.key === 'Enter' || ev.key === ' ') && cur) { if (i < 0) cols[j].onSort?.(); else act(i, j)?.(ref.current!.querySelector<HTMLElement>('.at') ?? ref.current!); }
    else return;
    ev.preventDefault();
  };
  // 整张表只挂一个点击处理：点在格子里的按钮上时由按钮自己处理
  const onClick = (ev: MouseEvent<HTMLElement>) => {
    const td = (ev.target as HTMLElement).closest('td'), at = td?.dataset.at?.split(',').map(Number);
    if (at && !(ev.target as HTMLElement).closest('button')) act(at[0], at[1])?.(td!);
  };
  const isAt = (i: number, j: number) => cur?.[0] === i && cur[1] === j;
  const place = (j: number, extra?: CSSProperties): CSSProperties | undefined => (j < fix ? { ...extra, left: left[j] } : extra), pin = (j: number) => (j < fix ? ` pin${j === fix - 1 ? ' edge' : ''}` : '');
  const td = (c: TCell, i: number, j: number) => (
    <td key={cols[j].key} role="gridcell" id={isAt(i, j) ? `${id}-at` : undefined} data-at={c.act ? `${i},${j}` : undefined} title={c.title} style={place(j, c.style)} className={`${cols[j].num ? 'n' : ''}${pin(j)}${c.act ? ' go' : ''}${isAt(i, j) ? ' at' : ''}${c.cls ? ` ${c.cls}` : ''}`.trim() || undefined}>{c.node}</td>
  );
  const th = (c: TCol, j: number, span?: number) => (
    <th key={c.key} rowSpan={span} role="columnheader" aria-sort={c.sorted ? (c.sorted === 'desc' ? 'descending' : 'ascending') : undefined} style={place(j)} title={c.title ?? c.label} className={`${c.num ? 'n' : ''}${pin(j)}${isAt(-1, j) ? ' at' : ''}`.trim() || undefined}>
      {c.onSort ? <button tabIndex={-1} onClick={c.onSort}>{c.label}{c.sorted && <i aria-hidden="true">{c.sorted === 'desc' ? '↓' : '↑'}</i>}</button> : c.label}
    </th>
  );
  const rows: ReactNode[] = [];
  for (let i = from; i < to; i++) rows.push(<tr key={i} role="row" aria-rowindex={i + 1} className={rowCls?.(i)}>{cols.map((_, j) => td(cell(i, j, i === first && first > 0), i, j))}</tr>);
  return (
    <div
      className="tv" ref={ref} role="grid" aria-label={`${label}，按方向键移动，回车查看`} aria-rowcount={count} aria-colcount={cols.length} aria-activedescendant={cur ? `${id}-at` : undefined} tabIndex={0} style={{ '--row': `${row}px` } as CSSProperties}
      onKeyDown={onKey} onClick={onClick} onBlur={ev => { if (!ev.currentTarget.contains(ev.relatedTarget)) setCur(null); }}
      onScroll={ev => { const y = ev.currentTarget.scrollTop; cancelAnimationFrame(raf.current); raf.current = requestAnimationFrame(() => setTop(y)); }}
    >
      <table role="presentation" style={{ width: Math.max(ws.reduce((a, b) => a + b, 0), 0) }}>
        <colgroup>{ws.map((x, i) => <col key={i} style={{ width: x }} />)}</colgroup>
        <thead className={two ? 'two' : undefined}>
          {two ? (
            <>
              <tr role="row">{groups.map(g => (g.name ? <th key={g.from} role="columnheader" className="c" colSpan={g.n} title={g.name}><span>{g.name}</span></th> : th(cols[g.from], g.from, 2)))}</tr>
              <tr role="row">{cols.map((c, j) => c.group && th(c, j))}</tr>
            </>
          ) : <tr role="row">{cols.map((c, j) => th(c, j))}</tr>}
        </thead>
        <tbody>
          {from > 0 && <tr aria-hidden="true"><td colSpan={cols.length} className="gap" style={{ height: from * row }} /></tr>}
          {rows}
          {to < count && <tr aria-hidden="true"><td colSpan={cols.length} className="gap" style={{ height: (count - to) * row }} /></tr>}
        </tbody>
        {foot && <tfoot><tr role="row">{cols.map((_, j) => td(foot(j), count, j))}</tr></tfoot>}
      </table>
    </div>
  );
}
