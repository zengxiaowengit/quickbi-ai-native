import { useEffect, useRef } from 'react';
import type { DialogMode, WidgetDef } from '@anbi/core';
import { WidgetBody, useWidgetData } from './Card';
import { copyText } from './clipboard';
import { useEngine, useUI } from './context';
import { Icon } from './icons';

const NAMES: Record<DialogMode, string> = { data: '数据', sql: 'SQL', enlarge: '', rows: '明细' };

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
      {g && w && <DialogBody key={`${g.widget}/${g.mode}`} w={w} mode={g.mode} onClose={close} />}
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
      <div className="db-body">
        {mode === 'enlarge' ? <WidgetBody w={w} inDialog /> : <DataView w={w} mode={mode === 'sql' ? 'sql' : 'data'} copy={copy} />}
      </div>
    </>
  );
}

function DataView({ w, mode, copy }: { w: WidgetDef; mode: 'data' | 'sql'; copy(t: string, ok: string): void }) {
  const e = useEngine(), ui = useUI(), { d, loaded } = useWidgetData(e, w);
  if (!loaded) return <div className="none">加载中…</div>;
  if (d.error) return <div className="none">{d.error}</div>;
  if (mode === 'sql') return (
    <>
      <div className="dtools" style={{ marginBottom: 10 }}><button className="btn" onClick={() => copy(d.sql, '已复制 SQL')}>复制</button></div>
      <pre><code>{d.sql}</code></pre>
    </>
  );
  const cols = d.cols, f = e.formatter(e.eff(w)), num = (c: (typeof cols)[number]) => !!(c.m || c.diff || c.pct || c.self || c.rank);
  const tsv = () => [cols.map(c => c.label), ...d.rows.map(r => cols.map(c => e.cell(c, r[c.key], r, f)))].map(l => l.join('\t')).join('\n');
  return (
    <>
      <div className="dtools" style={{ marginBottom: 10 }}>
        <button className="btn" onClick={() => copy(tsv(), '已复制，可直接粘贴到 Excel')}>复制表格</button>
        <button className="btn" onClick={() => ui.act('export_widget', { widget: w.id, format: 'csv' })}>导出 CSV</button>
      </div>
      {d.paged && <p className="note">当前第 {e.vs(w.id).page || 1} 页，{d.rows.length} 条；共 {(d.total ?? 0).toLocaleString('zh-CN')} 条，导出 CSV 可拿到全部。</p>}
      <div className="scroll">
        <table>
          <thead><tr>{cols.map(c => <th key={c.key} className={num(c) ? 'n' : undefined}>{c.label}</th>)}</tr></thead>
          <tbody>{d.rows.map((r, i) => <tr key={i}>{cols.map(c => <td key={c.key} className={num(c) ? 'n' : undefined}>{e.cell(c, r[c.key], r, f)}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </>
  );
}
