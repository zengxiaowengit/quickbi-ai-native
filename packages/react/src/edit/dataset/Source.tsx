// 数据从哪来：找一张现成的表，或写一条 SQL。选好后自动带出全部字段。
import { useEffect, useState } from 'react';
import { checkSql, type Dataset, type Preview, type TableInfo } from '@anbi/core';
import { Notice, Seg, useRun } from '../kit';

const RANK = { authoritative: 0, normal: 1, deprecated: 3 } as const, TABLE = /^[A-Za-z_]\w*\.[A-Za-z_]\w*$/;
/** 权威表在前，不建议用的在最后；同一类里能查的在前 */
export const sortTables = (ts: TableInfo[]) => [...ts].sort((a, b) => RANK[a.status ?? 'normal'] - RANK[b.status ?? 'normal'] || +(a.access === false) - +(b.access === false));

export function NewSource({ onDraft }: { onDraft(ds: Dataset, notes: string[]): void }) {
  const [kind, setKind] = useState<'table' | 'sql'>('table'), [sql, setSql] = useState(''), { run, busy, err } = useRun();
  const draft = async (o: { table: string } | { sql: string }) => { const r = await run<{ dataset: Dataset; notes?: string[] }>('draft_dataset', o); if (r) onDraft(r.dataset, r.notes ?? []); };
  return (
    <div className="ds-new">
      <Seg label="数据从哪来" items={[['table', '选一张表'], ['sql', '写 SQL']] as const} cur={kind} onPick={setKind} />
      {kind === 'table' ? <TableList busy={busy} onPick={table => void draft({ table })} /> : <>
        <SqlBox value={sql} onChange={setSql} />
        <div><button type="button" className="btn pri" disabled={busy || !!sqlErr(sql)} onClick={() => void draft({ sql })}>{busy ? '正在读取…' : '下一步：带出字段'}</button></div>
      </>}
      {err && <Notice tone="bad">{err}</Notice>}
    </div>
  );
}

function TableList({ onPick, busy }: { onPick(table: string): void; busy: boolean }) {
  const [q, setQ] = useState(''), [list, setList] = useState<TableInfo[] | null>(null), { run, err } = useRun(), k = q.trim(), direct = TABLE.test(k) && !list?.some(t => t.name === k);
  useEffect(() => { let live = true; const tm = setTimeout(() => { void run<{ tables: TableInfo[] }>('search_tables', { q: k }).then(r => { if (live && r) setList(sortTables(r.tables)); }); }, k ? 300 : 0); return () => { live = false; clearTimeout(tm); }; }, [k, run]);
  return <>
    <input type="search" className="inp" autoFocus placeholder="按业务名称找，如“营业部 日成交额”，也可以直接写 库名.表名" aria-label="找表" value={q} onChange={ev => setQ(ev.target.value)} />
    <div className="ds-tables" role="group" aria-label="找到的表">
      {direct && <button type="button" disabled={busy} onClick={() => onPick(k)}><b>直接用 <span className="k-mono">{k}</span></b><small>按表结构带出字段</small></button>}
      {list?.map(t => (
        <button key={t.name} type="button" disabled={busy} className={t.status} onClick={() => onPick(t.name)}>
          <b>{t.title ?? t.name}{t.status === 'authoritative' && <em className="ds-ok">权威表</em>}{t.status === 'deprecated' && <em className="ds-no">不建议用</em>}{t.access === false && <em className="ds-wn">没有权限</em>}</b>
          <small className="k-mono">{t.name}</small>{t.desc && <small>{t.desc}</small>}
        </button>
      ))}
      {list && !list.length && !direct && <p className="ds-none">没有找到“{k}”。换个说法，或者直接写 库名.表名。</p>}
      {err && !direct && <Notice>{err}</Notice>}
    </div>
  </>;
}

/** SQL 有没有问题；没有时为空 */
export const sqlErr = (sql: string) => { if (!sql.trim()) return '写一条 SELECT'; try { checkSql(sql); return ''; } catch (e) { return (e as Error).message; } };
export function SqlBox({ value, onChange }: { value: string; onChange(v: string): void }) {
  const err = sqlErr(value), info = err ? null : checkSql(value), { run, busy, err: failed } = useRun(), [p, setP] = useState<Preview | null>(null);
  return <>
    <textarea className="cfg ds-sql" spellCheck={false} aria-label="SQL" aria-invalid={!!value && !!err} placeholder={'SELECT t.stat_date, t.branch_name, SUM(t.amount) AS amount\nFROM ads.branch_day t\nGROUP BY t.stat_date, t.branch_name'} value={value} onChange={ev => { onChange(ev.target.value); setP(null); }}
      onKeyDown={ev => { if (ev.key === 'Tab' && !ev.shiftKey && value) { ev.preventDefault(); const el = ev.currentTarget, a = el.selectionStart; onChange(`${value.slice(0, a)}  ${value.slice(el.selectionEnd)}`); requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2)); } }} />
    {value && <Notice tone={err ? 'bad' : 'good'}>{err || `用到 ${info!.tables.join('、')}${info!.star ? '；用了 *，表加字段后结果会变，最好把字段写出来' : `，输出 ${info!.columns.length} 列`}`}</Notice>}
    <div><button type="button" className="btn" disabled={busy || !!err} onClick={async () => setP((await run<Preview>('preview_data', { sql: value, limit: 100 })) ?? null)}>{busy ? '正在查…' : '预览前 100 行'}</button></div>
    {failed && <Notice tone="bad">{failed}</Notice>}
    {p && <PreviewTable p={p} />}
  </>;
}

export function PreviewTable({ p, names = {} }: { p: Preview; /** 列名 → 名称 */ names?: Record<string, string> }) {
  const num = (c: string) => p.rows.some(r => typeof r[c] === 'number');
  return <>
    {p.warnings?.map(w => <Notice key={w} tone="warn">{w}</Notice>)}
    {p.rows.length ? <div className="ds-table ds-pv" tabIndex={0} role="region" aria-label="预览数据"><table className="k-table">
      <thead><tr>{p.columns.map(c => <th key={c.name} className={num(c.name) ? 'num' : undefined}>{names[c.name] ?? c.label ?? c.name}<small className="k-mono">{c.name} · {c.type.toLowerCase()}</small></th>)}</tr></thead>
      <tbody>{p.rows.map((r, i) => <tr key={i}>{p.columns.map(c => <td key={c.name} className={num(c.name) ? 'num' : undefined}>{r[c.name] == null ? '—' : typeof r[c.name] === 'number' ? (r[c.name] as number).toLocaleString('zh-CN', { maximumFractionDigits: 6 }) : String(r[c.name])}</td>)}</tr>)}</tbody>
    </table></div> : <Notice>没有数据。</Notice>}
    <details className="ds-dt"><summary>查询语句</summary><pre>{p.sql}</pre></details>
  </>;
}
