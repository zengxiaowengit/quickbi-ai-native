// 组件弹窗：放大、查看数据、SQL、看明细（某个数字背后的明细行）。
import { useEffect, useRef, useState } from 'react';
import { derived, filterText, type DialogMode, type SortSpec, type WidgetData, type WidgetDef } from '@anbi/core';
import { WidgetBody, useWidgetData } from './Card';
import { copyText } from './clipboard';
import { useEngine, useUI } from './context';
import { explain, type Fail } from './data';
import { Icon } from './icons';
import { Popover } from './Popover';

const NAMES: Record<DialogMode, string> = { data: '数据', sql: 'SQL', enlarge: '', rows: '明细' };
/** 弹窗里最多画多少行：再多就慢了，完整数据用导出 */
const SHOW = 500;

export function WidgetDialog() {
  const e = useEngine(), ui = useUI(), ref = useRef<HTMLDialogElement>(null), g = e.state.dialog;
  const w = g ? e.board().widgets.find(x => x.id === g.widget) : undefined;
  const close = () => { if (e.state.dialog) ui.act('show_widget', { mode: 'close' }); };
  useEffect(() => {
    const d = ref.current!;
    if (g && w && !d.open) d.showModal();
    if (!(g && w) && d.open) d.close();
    if (g && !w) close();
  });
  return (
    <dialog ref={ref} aria-label={w ? `${w.title} ${g ? NAMES[g.mode] : ''}` : undefined} onClose={close} onClick={ev => { if (ev.target === ref.current) close(); }}>
      {g && w && <DialogBody key={`${g.widget}/${g.mode}/${JSON.stringify([g.filters, g.range])}`} w={w} mode={g.mode} onClose={close} />}
    </dialog>
  );
}

function DialogBody({ w, mode, onClose }: { w: WidgetDef; mode: DialogMode; onClose(): void }) {
  const ui = useUI();
  const copy = async (text: string, ok: string) => ui.toast(await copyText(text) ? ok : '浏览器不允许复制，请手动选中后复制');
  return (
    <>
      <div className="dh">
        <h2>{w.title}{NAMES[mode] && ` · ${NAMES[mode]}`}</h2>
        <button className="icon" aria-label="关闭" onClick={onClose}><Icon.close /></button>
      </div>
      {mode === 'rows' ? <Rows w={w} copy={copy} /> : <div className="db-body">{mode === 'enlarge' ? <WidgetBody w={w} inDialog /> : <DataView w={w} mode={mode === 'sql' ? 'sql' : 'data'} copy={copy} />}</div>}
    </>
  );
}

type Copy = (t: string, ok: string) => void;
const isNum = (c: WidgetData['cols'][number]) => !!(c.m || c.diff || c.pct || c.self || c.rank);

function DataView({ w, mode, copy }: { w: WidgetDef; mode: 'data' | 'sql'; copy: Copy }) {
  const e = useEngine(), ui = useUI(), { d, def, loaded, err, retry } = useWidgetData(e, w), ds = e.dsOf(w);
  if (!loaded) return <div className="none">加载中…</div>;
  if (err) return <Problem x={err} retry={retry} />;
  if (mode === 'sql') return (
    <>
      <div className="dtools"><button className="btn" onClick={() => copy(d.sql, '已复制 SQL')}>复制</button></div>
      <pre><code>{d.sql}</code></pre>
    </>
  );
  const cols = d.cols, f = e.formatter(def), text = (c: (typeof cols)[number], r: WidgetData['rows'][number]) => e.cell(c, r[c.key], r, f, ds);
  const tsv = () => [cols.map(c => c.label), ...d.rows.map(r => cols.map(c => text(c, r)))].map(l => l.join('\t')).join('\n');
  return (
    <>
      <div className="dtools">
        <button className="btn" onClick={() => copy(tsv(), '已复制，可直接粘贴到 Excel')}>复制表格</button>
        {e.canExport && <button className="btn" onClick={() => ui.act('export_widget', { widget: w.id, format: 'xlsx' })}>导出 Excel</button>}
        {e.canExport && <button className="btn" onClick={() => ui.act('export_widget', { widget: w.id, format: 'csv' })}>导出 CSV</button>}
      </div>
      {d.paged ? <p className="note">当前第 {e.vs(w.id).page || 1} 页，{d.rows.length} 条；共 {(d.total ?? 0).toLocaleString('zh-CN')} 条{e.canExport && '，导出可以拿到全部'}。</p>
        : d.rows.length > SHOW && <p className="note">共 {d.rows.length.toLocaleString('zh-CN')} 行，这里显示前 {SHOW} 行{e.canExport && '，导出可以拿到全部'}。</p>}
      <div className="scroll">
        <table>
          <thead><tr>{cols.map(c => <th key={c.key} className={isNum(c) ? 'n' : undefined}>{c.label}</th>)}</tr></thead>
          <tbody>{d.rows.slice(0, SHOW).map((r, i) => <tr key={i}>{cols.map(c => <td key={c.key} className={isNum(c) ? 'n' : undefined}>{text(c, r)}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </>
  );
}

function Problem({ x, retry }: { x: Fail; retry(): void }) {
  return <div className="cd-state" role="alert"><Icon.warn /><b>{x.title}</b><p>{x.hint}</p>{x.retry && <button className="btn" onClick={retry}>重试</button>}</div>;
}

/** 看明细：条件是组件当前的条件加点中的那一格。服务端分页、排序；可以选字段、导出 */
function Rows({ w, copy }: { w: WidgetDef; copy: Copy }) {
  const e = useEngine(), ui = useUI(), g = e.state.dialog!, ds = e.dsOf(w), [fields, setFields] = useState<string[] | null>(null), [sort, setSort] = useState<SortSpec | null>(g.sort ?? null), [page, setPage] = useState(1), [size, setSize] = useState(20), [pick, setPick] = useState<HTMLElement | null>(null), [n, setN] = useState(0);
  const [s, setS] = useState<{ d: WidgetData | null; err: Fail | null; busy: boolean }>({ d: null, err: null, busy: true }), box = useRef<HTMLDivElement>(null), where = { filters: g.filters, range: g.range && { from: g.range.from, to: g.range.to } };
  useEffect(() => {
    let live = true;
    setS(x => ({ ...x, busy: true }));
    e.detailRows({ widget: w.id, ...where, ...(fields && { fields }), ...(sort && { sort }), offset: (page - 1) * size, limit: size })
      .then(d => { if (live) { setS({ d, err: null, busy: false }); box.current?.scrollTo({ top: 0 }); } }, x => { if (live) setS({ d: null, err: explain(x), busy: false }); });
    return () => { live = false; };
  }, [e, w.id, JSON.stringify(fields), sort, page, size, n]); // eslint-disable-line react-hooks/exhaustive-deps
  const { d, err, busy } = s, cols = d?.cols ?? [], shown = fields ?? cols.map(c => c.key).filter(k => k !== ds.rowKey?.field || ds.dims[k]), total = d?.total ?? 0, pages = Math.max(1, Math.ceil(total / size)), f = e.formatter({ id: '', type: 'detail', title: '', w: 12, dataset: ds.id });
  // 维度在前、指标在后；比率和公式是汇总之后才有的，明细里没有
  const all = [...Object.entries(e.dims(ds)).filter(([k]) => ds.dims[k] || ['day', ...(ds.timeField ? ['minute'] : [])].includes(k)).map(([k, x]) => [k, x.label] as const), ...Object.entries(ds.measures).filter(([, m]) => !derived(m)).map(([k, m]) => [k, m.label] as const)];
  const order = (k: string) => { if (k === ds.rowKey?.field && !shown.includes(k)) return; setPage(1); setSort(x => (x?.key !== k ? { key: k, desc: true } : x.desc ? { key: k, desc: false } : null)); };
  const save = (format: 'xlsx' | 'csv') => () => ui.act('export_widget', { widget: w.id, format, rows: { ...(where.filters && { filters: where.filters }), ...(where.range && { range: where.range }), ...(fields && { fields }), ...(sort && { sort }) } });
  const cond = [where.range && (where.range.from === where.range.to ? where.range.from : `${where.range.from} 至 ${where.range.to}`), where.filters && filterText(e, where.filters, ds)].filter(Boolean).join('，');
  return (
    <>
      <div className="dr-bar">
        <span className="dr-sum">{cond ? <b>{cond}</b> : '组件当前条件下的全部明细'}{d && <span className="sub">　共 {total.toLocaleString('zh-CN')} 条</span>}</span>
        <button className="btn" aria-haspopup="true" aria-expanded={!!pick} disabled={!d} onClick={ev => { const t = ev.currentTarget; setPick(x => (x ? null : t)); }}>选字段（{shown.length}）</button>
        <button className="btn" disabled={!d?.rows.length} onClick={() => copy([cols.map(c => c.label), ...d!.rows.map(r => cols.map(c => (c.m ? f(r[c.key], c.m, 'exact') : r[c.key] ?? '')))].map(l => l.join('\t')).join('\n'), '已复制这一页，可直接粘贴到 Excel')}>复制本页</button>
        {e.canExport && <><button className="btn" disabled={!total} onClick={save('xlsx')}>导出 Excel</button><button className="btn" disabled={!total} onClick={save('csv')}>导出 CSV</button></>}
      </div>
      <div className={`db-body dr-body${busy && d ? ' busy' : ''}`} ref={box} aria-busy={busy}>
        {err ? <Problem x={err} retry={() => setN(x => x + 1)} /> : !d ? <div className="none">加载中…</div> : !d.rows.length ? <div className="cd-state"><b>没有明细</b><p>这一格的条件下没有数据行，或者不在你的数据范围里。</p></div> : (
          <table>
            <thead><tr>{cols.map(c => { const on = sort?.key === c.key; return <th key={c.key} className={c.m ? 'n' : undefined} aria-sort={on ? (sort!.desc ? 'descending' : 'ascending') : undefined}><button onClick={() => order(c.key)} title="点击排序">{c.label}{c.m && ds.measures[c.m]?.unit ? `（${ds.measures[c.m].unit}）` : ''}<i aria-hidden="true">{on ? (sort!.desc ? '↓' : '↑') : ''}</i></button></th>; })}</tr></thead>
            <tbody>{d.rows.map((r, i) => <tr key={i}>{cols.map(c => <td key={c.key} className={c.m ? 'n' : undefined}>{c.m ? f(r[c.key], c.m, 'exact') : r[c.key] ?? '—'}</td>)}</tr>)}</tbody>
          </table>
        )}
      </div>
      {total > 0 && !err && (
        <div className="dr-foot">
          <span className="sub">第 {(page - 1) * size + 1}–{Math.min(total, page * size)} 条</span>
          <label>每页 <select value={size} onChange={ev => { setPage(1); setSize(+ev.target.value); }}>{[20, 50, 100].map(x => <option key={x}>{x}</option>)}</select> 条</label>
          <span className="gap" />
          <button className="btn" disabled={page <= 1} onClick={() => setPage(1)}>第一页</button>
          <button className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
          <span className="num">{page} / {pages.toLocaleString('zh-CN')}</span>
          <button className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</button>
        </div>
      )}
      {pick && <Popover anchor={pick} label="显示哪些字段" onClose={r => { if (r) pick.focus(); setPick(null); }}><Fields all={all} value={shown} onChange={v => { if (sort && !v.includes(sort.key)) setSort(null); setFields(v); }} onReset={() => { setSort(null); setFields(null); }} /></Popover>}
    </>
  );
}

function Fields({ all, value, onChange, onReset }: { all: (readonly [string, string])[]; value: string[]; onChange(v: string[]): void; onReset(): void }) {
  const [q, setQ] = useState(''), on = new Set(value), list = all.filter(([, l]) => l.includes(q.trim()));
  // 新勾的字段按数据集里的顺序插进去
  const toggle = (k: string) => { const next = new Set(on); next.has(k) ? next.delete(k) : next.add(k); if (next.size) onChange(all.map(([x]) => x).filter(x => next.has(x))); };
  return (
    <>
      <input type="search" placeholder="搜索字段" aria-label="搜索字段" value={q} onChange={ev => setQ(ev.target.value)} />
      <div className="row"><button onClick={() => onChange(all.map(([k]) => k))}>全选</button><button onClick={onReset}>恢复默认</button></div>
      <div className="opts">{list.map(([k, l]) => <label key={k} className="opt"><input type="checkbox" checked={on.has(k)} disabled={on.has(k) && on.size === 1} onChange={() => toggle(k)} />{l}</label>)}{!list.length && <div className="cap">没有这个字段</div>}</div>
    </>
  );
}
