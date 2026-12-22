// 交叉表和明细表
import { useMemo, useState, type CSSProperties } from 'react';
import { isTime, type Col, type Grain, type Row, type WidgetDef } from '@anbi/core';
import { useUI } from '../context';
import { cellText, Glyph, Notes, toneOf } from './bits';
import { dash, trendCls, whyNot } from './base';
import { periodText } from './dates';
import { measureVar } from './palette';
import { Table, type TCell, type TCol } from './table';
import type { Cell, RenderProps } from './types';

const SEP = '\u0001';
/** 维度取值的文字：时间写成中文 */
const dimText = (k: string, v: unknown) => (v == null || v === '' ? '—' : isTime(k) ? periodText(v, k as Grain) : String(v));
/** 最多看这么多行来估算列宽 */
const SAMPLE = 300;

/** 展开、收起之后看得见的行。小计行收起时，它下面的行都不显示 */
export function openRows(rows: Row[], w: Pick<WidgetDef, 'collapse'>, open: Record<string, boolean> | undefined): Row[] {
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
export const isOpen = (r: Row, w: Pick<WidgetDef, 'collapse'>, open: Record<string, boolean> | undefined): boolean => open?.[r._path] ?? open?.['*'] ?? (!w.collapse || r._sub < w.collapse);

export function Cross({ e, w, d, sel, clickable, pick, detail, f }: RenderProps) {
  const ui = useUI(), ds = e.dsOf(w), st = e.vs(w.id), dims = w.dims!, tone = toneOf(e, w, f), tree = d.rows.some(r => r._sub), hidden = (st.hidden ?? []).join();
  const rows = useMemo(() => openRows(d.rows, w, st.open), [d, w.collapse, st.open]); // eslint-disable-line react-hooks/exhaustive-deps
  // 值列：指标列和快速计算列；隐藏某个指标时，它的快速计算列一起隐藏
  const vcols = useMemo(() => { const hid = new Set(hidden.split(',')); return d.cols.filter(c => !dims.includes(c.key) && (c.m || c.ref) && !hid.has(c.ref?.split(':')[0] ?? c.m!)); }, [d, hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  const isBase = (c: Col) => !!c.m && c.ref === c.m, barM = w.bar ?? w.measures![0], bar = (c: Col) => isBase(c) && c.m === barM;
  // 数据条的刻度：透视出来的各列共用一个，才能横着比；合计列自己一个，不然其他列都会很短。小计、总计行不画
  const max = useMemo(() => { const o = { one: 0, all: 0 }; for (const c of vcols) if (bar(c)) for (const r of d.rows) if (!r._sub) { const k = c.head === '合计' ? 'all' : 'one'; o[k] = Math.max(o[k], Math.abs(r[c.key] || 0)); } return o; }, [vcols, d]); // eslint-disable-line react-hooks/exhaustive-deps
  const color = measureVar(e, w, barM), act = (x: object) => ui.act('set_widget_view', { widget: w.id, ...x }), sort = st.sort ?? w.sort, by = (k: string, first: boolean) => () => act({ sort: { key: k, desc: sort?.key === k ? !sort.desc : first } });
  const cols = useMemo<TCol[]>(() => [
    ...dims.map((k, j) => ({ key: k, label: d.cols.find(c => c.key === k)?.label ?? k, sample: rows.slice(0, SAMPLE).filter(r => !r._sub || r._sub > j).map(r => dimText(k, r[k]) + (tree && j < dims.length - 1 ? '　　' : '')), sorted: sort?.key === k ? (sort.desc ? 'desc' as const : 'asc' as const) : undefined, onSort: by(k, false) })),
    ...vcols.map(c => ({
      key: c.key, label: c.head ? c.name ?? c.label : c.label, num: true, group: c.head && w.cols ? dimText(c.head === '合计' ? '' : w.cols, c.head) : undefined, sample: [...rows.slice(0, SAMPLE), ...(d.foot ? [d.foot] : [])].map(r => cellText(e, ds, f, c, r) + (w.style?.rules ? '  ' : '')), title: isBase(c) ? (c.head ? `${c.head} ${c.name}，点击按合计排序` : undefined) : undefined,
      // 透视时按合计排序，箭头只标在合计那一列
      ...(isBase(c) && { onSort: by(c.m!, true), sorted: sort?.key === c.m && (!c.head || c.head === '合计') ? (sort?.desc ? 'desc' as const : 'asc' as const) : undefined })
    }))
  ], [d, rows, vcols, sort, w]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 一行的维度取值，小计行只到它那一层；col 是点中的列 */
  const where = (r: Row | null, c?: Col): Cell[] => [...(r ? dims.slice(0, r._sub ?? dims.length).map(k => ({ field: k, value: String(r[k] ?? '') })) : []), ...(c?.head && c.head !== '合计' ? [{ field: w.cols!, value: c.head }] : [])];
  const value = (r: Row, c: Col, total: boolean): TCell => {
    const v = r[c.key], t = tone(c.ref, v), m = c.ref?.split(':')[0] ?? c.m, top = !total && !r._sub && bar(c) ? max[c.head === '合计' ? 'all' : 'one'] : 0;
    return {
      node: <><Glyph t={t} />{cellText(e, ds, f, c, r)}</>, title: t?.title ?? (v == null ? whyNot(d, ds, m) : undefined), cls: [t?.cls, c.diff && trendCls(e, v), top && v && `db${v < 0 ? ' minus' : ''}`].filter(Boolean).join(' '),
      ...(top && v && { style: { '--p': `${(Math.abs(v) / top) * 100}%`, '--c': color } as CSSProperties }), ...(detail && v != null && { act: (el: HTMLElement) => detail(where(total ? null : r, c), m, el) })
    };
  };
  const cell = (i: number, j: number, top: boolean): TCell => {
    const r = rows[i];
    if (j >= dims.length) return value(r, vcols[j - dims.length], false);
    // 和上一行相同的上级名称不重复写；小计行只写到自己那一层
    const k = dims[j], own = r._sub ? r._sub - 1 : dims.length - 1, prev = rows[i - 1], same = !top && prev && j < own && dims.slice(0, j + 1).every(x => prev[x] === r[x]);
    if (j > own || same) return { node: '' };
    const text = dimText(k, r[k]), hit = clickable ? (el: HTMLElement) => pick(k, String(r[k]), el, { field: k, value: String(r[k]), where: where(r).slice(0, j + 1) }) : undefined, toggle = !!r._sub && j === own, on = toggle && isOpen(r, w, st.open);
    return { node: toggle ? <><button className="tw" tabIndex={-1} aria-expanded={on} aria-label={`${on ? '收起' : '展开'}${text}`} onClick={() => act({ open: { [r._path]: !on } })}>{on ? '▾' : '▸'}</button>{text}</> : text, title: text, cls: top && j < own ? 'dim' : undefined, act: hit ?? (toggle ? () => act({ open: { [r._path]: !on } }) : undefined) };
  };
  const foot = d.foot ? (j: number): TCell => (j >= dims.length ? value(d.foot!, vcols[j - dims.length], true) : { node: j ? '' : '总计' }) : undefined;
  return (
    <div className="tbl">
      <Table label={w.title} cols={cols} count={rows.length} cell={cell} foot={foot} freeze={w.freeze ?? dims.length} rowCls={i => { const r = rows[i]; return `${r._sub ? `sub${r._sub}` : ''}${sel && dims.some(k => String(r[k]) === sel) ? ' on' : ''}`.trim() || undefined; }} />
      <div className="tfoot">
        <Notes d={d} />
        {tree && <><button className="link" onClick={() => act({ open: { '*': true } })}>全部展开</button><button className="link" onClick={() => act({ open: { '*': false } })}>全部收起</button></>}
        <span>共 {(d.total ?? d.rows.length).toLocaleString('zh-CN')} 行</span>
      </div>
    </div>
  );
}

export function Pager({ total, page, size, onPage, onSize }: { total: number; page: number; size: number; onPage(n: number): void; onSize(n: number): void }) {
  const ui = useUI(), pages = Math.max(1, Math.ceil(total / size)), [jump, setJump] = useState('');
  const count = <span>共 {total.toLocaleString('zh-CN')} 条</span>;
  if (pages === 1 && size <= 20) return <div className="pager">{count}</div>;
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

/** 明细表：一行一条记录，数值写完整、不换算万和亿；服务端分页 */
export function Detail({ e, w, d, clickable, pick, f }: RenderProps) {
  const ui = useUI(), tone = toneOf(e, w, f), st = e.vs(w.id), dims = w.dims ?? [], hidden = (st.hidden ?? []).join(), s = st.sort ?? w.sort ?? (dims.includes('day') ? { key: 'day', desc: true } : undefined), page = st.page || 1, size = st.pageSize || 20;
  const act = (x: object) => ui.act('set_widget_view', { widget: w.id, ...x });
  const shown = useMemo(() => { const hid = new Set(hidden.split(',')); return d.cols.filter(c => !c.m || !hid.has(c.m)); }, [d, hidden]);
  const text = (c: Col, r: Row) => (c.m ? dash(f(r[c.key], c.m, 'exact')) : r[c.key] == null || r[c.key] === '' ? '—' : String(r[c.key]));
  const cols = useMemo<TCol[]>(() => shown.map(c => ({
    key: c.key, label: c.label, num: !!c.m, sample: d.rows.map(r => text(c, r)), sorted: s?.key === c.key ? (s.desc ? 'desc' as const : 'asc' as const) : undefined,
    ...((dims.includes(c.key) || c.m) && { onSort: () => act({ sort: { key: c.key, desc: s?.key === c.key ? !s.desc : c.key === 'day' || !!c.m } }) })
  })), [shown, s?.key, s?.desc]); // eslint-disable-line react-hooks/exhaustive-deps
  const cell = (i: number, j: number): TCell => {
    const c = shown[j], r = d.rows[i], v = r[c.key], t = c.m ? tone(c.ref, v) : null, x = text(c, r);
    return { node: t ? <><Glyph t={t} />{x}</> : x, title: t?.title ?? (c.m ? undefined : x), cls: t?.cls, ...(clickable && dims.includes(c.key) && !isTime(c.key) && v != null && { act: (el: HTMLElement) => pick(c.key, String(v), el, { field: c.key, value: String(v), where: [{ field: c.key, value: String(v) }] }) }) };
  };
  return (
    <div className="tbl">
      <Table label={w.title} cols={cols} count={d.rows.length} cell={cell} freeze={w.freeze ?? 1} reset={`${page}/${size}`} />
      <div className="tfoot"><Notes d={d} /><Pager total={d.total ?? d.rows.length} page={page} size={size} onPage={n => act({ page: n })} onSize={n => act({ pageSize: n })} /></div>
    </div>
  );
}
