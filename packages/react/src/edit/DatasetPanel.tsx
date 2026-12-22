// 数据集管理（语义层）：选 StarRocks 表 → 读字段 → 标出维度、指标、日期列 → 保存。
// 保存走 save_dataset：校验字段、检查所有在用的看板，和 AI 建数据集是同一条命令。
import { useMemo, useState } from 'react';
import { checkDataset, clone, type Column, type Dataset, type DimDef, type MeasureDef } from '@anbi/core';
import { useEngine } from '../context';
import { Field, Group, Modal, Select, useRun } from './kit';

type Role = '' | 'dim' | 'measure';
interface Row { col: string; type?: string; comment?: string; role: Role; key: string; label: string; agg?: MeasureDef['agg']; unit?: string; percent?: boolean; decimals?: number; keep: Partial<DimDef & MeasureDef> }
interface Ratio { key: string; label: string; a: string; b: string; percent: boolean; unit?: string; desc?: string }

const NUM = /int|decimal|double|float|numeric|real/i, DATE = /^date/i;
const guessKey = (c: string) => c.replace(/[^\w]/g, '_').replace(/^(\d)/, 'f$1');

function toRows(ds: Dataset): { rows: Row[]; ratios: Ratio[] } {
  const rows: Row[] = [], ratios: Ratio[] = [];
  for (const [k, d] of Object.entries(ds.dims)) { const { label, column, ...keep } = d; rows.push({ col: column ?? k, role: 'dim', key: k, label, keep }); }
  for (const [k, m] of Object.entries(ds.measures)) {
    if (m.ratio) { ratios.push({ key: k, label: m.label, a: m.ratio[0], b: m.ratio[1], percent: m.format === 'percent', unit: m.unit, desc: m.desc }); continue; }
    const { label, column, agg, unit, format, decimals, ...keep } = m;
    rows.push({ col: column ?? k, role: 'measure', key: k, label, agg, unit, percent: format === 'percent', decimals, keep });
  }
  return { rows, ratios };
}
function fromRows(base: Pick<Dataset, 'id' | 'title' | 'desc' | 'table' | 'dateField' | 'rowKey'>, rows: Row[], ratios: Ratio[]): Dataset {
  const dims: Record<string, DimDef> = {}, measures: Record<string, MeasureDef> = {};
  for (const r of rows) {
    const col = r.key !== r.col ? { column: r.col } : {};
    if (r.role === 'dim') dims[r.key] = { ...r.keep, label: r.label, ...col };
    if (r.role === 'measure') measures[r.key] = { ...r.keep, label: r.label, ...col, ...(r.agg && r.agg !== 'sum' && { agg: r.agg }), ...(r.unit && { unit: r.unit }), ...(r.percent && { format: 'percent' }), ...(r.decimals != null && { decimals: r.decimals }) };
  }
  for (const x of ratios) measures[x.key] = { label: x.label, ratio: [x.a, x.b], ...(x.percent && { format: 'percent' }), ...(x.unit && { unit: x.unit }), ...(x.desc && { desc: x.desc }) };
  // JSON 往返去掉值为 undefined 的属性（如没填的说明）
  return JSON.parse(JSON.stringify({ ...base, dims, measures }));
}

export function DatasetPanel({ id, onClose }: { id?: string; onClose(): void }) {
  const e = useEngine(), list = Object.values(e.conf.datasets), [cur, setCur] = useState<string | null>(id ?? list[0]?.id ?? null);
  const used = (dsId: string) => Object.values(e.conf.dashboards).filter(d => d.dataset === dsId).length;
  return (
    <Modal size="lg" title="数据集" onClose={onClose}>
      <div className="dsp">
        <nav className="dsl" aria-label="数据集列表">
          {list.map(d => <button key={d.id} aria-current={cur === d.id || undefined} onClick={() => setCur(d.id)}><b>{d.title}</b><small>{d.table} · {used(d.id)} 个看板在用</small></button>)}
          <button className="new" aria-current={cur === '' || undefined} onClick={() => setCur('')}>+ 新建数据集</button>
        </nav>
        {cur != null ? <DatasetForm key={cur || '_new'} id={cur || undefined} onSaved={x => setCur(x)} onDeleted={() => setCur(Object.keys(e.conf.datasets)[0] ?? '')} /> : <p className="note">还没有数据集。点“新建数据集”，选一张 StarRocks 表开始。</p>}
      </div>
    </Modal>
  );
}

function DatasetForm({ id, onSaved, onDeleted }: { id?: string; onSaved(id: string): void; onDeleted(): void }) {
  const e = useEngine(), orig = id ? e.conf.datasets[id] : undefined, { run, busy, err, setErr } = useRun();
  const init = useMemo(() => (orig ? toRows(orig) : { rows: [], ratios: [] }), [orig]);
  const [base, setBase] = useState({ id: orig?.id ?? '', title: orig?.title ?? '', desc: orig?.desc ?? '', table: orig?.table ?? '', dateField: orig?.dateField ?? '', rowKey: orig?.rowKey });
  const [rows, setRows] = useState<Row[]>(init.rows), [ratios, setRatios] = useState<Ratio[]>(init.ratios), [cols, setCols] = useState<Column[] | null>(null);
  const [tab, setTab] = useState<'fields' | 'json'>('fields'), [json, setJson] = useState('');
  const usedBy = id ? Object.values(e.conf.dashboards).filter(d => d.dataset === id).map(d => d.title) : [];

  const draft = () => fromRows({ ...base, desc: base.desc || undefined, rowKey: base.rowKey }, rows, ratios);
  const checked = useMemo(() => { try { return { ds: checkDataset(clone(draft())), err: '' }; } catch (x) { return { ds: null, err: (x as Error).message }; } }, [base, rows, ratios]); // eslint-disable-line react-hooks/exhaustive-deps

  async function readColumns() {
    const r = await run<{ columns: Column[] }>('describe_table', { table: base.table.trim() });
    if (!r) return;
    setCols(r.columns);
    const have = new Set(rows.map(x => x.col));
    const add: Row[] = r.columns.filter(c => !have.has(c.name) && c.name !== base.dateField && !DATE.test(c.type)).map(c => ({
      col: c.name, type: c.type, comment: c.comment, key: guessKey(c.name), label: (c.comment ?? c.name).replace(/[（(].*$/, '').slice(0, 20) || c.name,
      role: NUM.test(c.type) && !/(_id|_no|_code)$/i.test(c.name) ? 'measure' : /char|string|text|varchar/i.test(c.type) && !/(_id|_no)$/i.test(c.name) ? 'dim' : '', keep: {}
    }));
    setRows(x => [...x.map(y => ({ ...y, type: r.columns.find(c => c.name === y.col)?.type, comment: r.columns.find(c => c.name === y.col)?.comment })), ...add]);
    if (!base.dateField) { const d = r.columns.find(c => DATE.test(c.type)); if (d) setBase(b => ({ ...b, dateField: d.name })); }
    if (!base.title) setBase(b => ({ ...b, title: base.table.split('.').pop()!.slice(0, 30) }));
    if (!base.id && !orig) setBase(b => ({ ...b, id: guessKey(base.table.split('.').pop()!).slice(0, 32) }));
  }
  async function save() {
    let ds: Dataset;
    if (tab === 'json') { try { ds = JSON.parse(json); } catch (x) { return setErr('JSON 格式有误：' + (x as Error).message); } }
    else { if (!checked.ds) return setErr(checked.err); ds = checked.ds; }
    const r = await run<{ dataset: string }>('save_dataset', { dataset: ds });
    if (r) onSaved(r.dataset);
  }
  const upd = (i: number, p: Partial<Row>) => setRows(x => x.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const updR = (i: number, p: Partial<Ratio>) => setRatios(x => x.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const plain = rows.filter(r => r.role === 'measure');
  const dateCols = [...new Set([...(cols ?? []).filter(c => DATE.test(c.type)).map(c => c.name), ...(base.dateField ? [base.dateField] : [])])];

  return (
    <div className="dsf">
      <div className="dsh">
        <h3>{orig ? orig.title : '新建数据集'}</h3>
        <div className="seg" role="group" aria-label="编辑方式">
          <button aria-pressed={tab === 'fields'} onClick={() => setTab('fields')}>字段</button>
          <button aria-pressed={tab === 'json'} onClick={() => { setJson(JSON.stringify(checked.ds ?? draft(), null, 2)); setTab('json'); }}>JSON</button>
        </div>
      </div>
      {tab === 'fields' ? <div className="form">
        <div className="fgrid">
          <Field label="物理表" hint="库名.表名；StarRocks 按当前用户的权限读取">
            <div className="inl"><input className="inp" value={base.table} placeholder="db.table" onChange={ev => setBase({ ...base, table: ev.target.value })} /><button className="btn" disabled={busy || !base.table.trim()} onClick={readColumns}>读取字段</button></div>
          </Field>
          <Field label="日期列" hint="DATE 类型，查询控件和趋势图用它">
            {dateCols.length ? <Select label="日期列" value={base.dateField} options={dateCols.map(c => [c, c] as const)} onChange={v => setBase({ ...base, dateField: v })} empty="请选择" />
              : <input className="inp" value={base.dateField} placeholder="如 stat_date" onChange={ev => setBase({ ...base, dateField: ev.target.value })} />}
          </Field>
          <Field label="名称"><input className="inp" value={base.title} maxLength={30} onChange={ev => setBase({ ...base, title: ev.target.value })} /></Field>
          <Field label="id" hint={orig ? '已创建的数据集不能改 id' : '英文，字母开头'}><input className="inp" value={base.id} disabled={!!orig} maxLength={32} onChange={ev => setBase({ ...base, id: ev.target.value })} /></Field>
          <Field label="说明" wide><input className="inp" value={base.desc} maxLength={200} placeholder="这张表是什么口径、什么粒度" onChange={ev => setBase({ ...base, desc: ev.target.value })} /></Field>
        </div>
        <Group label="字段" hint="维度用来分组和筛选，指标用来汇总。没用到的列选“不用”。">
          <div className="scroll fields">
            <table>
              <thead><tr><th>列</th><th>用途</th><th>字段 key</th><th>名称</th><th>汇总</th><th>单位</th><th>格式</th></tr></thead>
              <tbody>{rows.map((r, i) => (
                <tr key={r.col + i} className={r.role ? undefined : 'off'}>
                  <td title={r.comment}>{r.col}{r.type && <small> {r.type}</small>}</td>
                  <td><select className="inp" aria-label={`${r.col} 用途`} value={r.role} onChange={ev => upd(i, { role: ev.target.value as Role })}><option value="">不用</option><option value="dim">维度</option><option value="measure">指标</option></select></td>
                  <td><input className="inp" aria-label={`${r.col} 字段 key`} value={r.key} disabled={!r.role} onChange={ev => upd(i, { key: ev.target.value })} /></td>
                  <td><input className="inp" aria-label={`${r.col} 名称`} value={r.label} disabled={!r.role} maxLength={20} onChange={ev => upd(i, { label: ev.target.value })} /></td>
                  <td>{r.role === 'measure' && <select className="inp" aria-label={`${r.col} 汇总方式`} value={r.agg ?? 'sum'} onChange={ev => upd(i, { agg: ev.target.value as MeasureDef['agg'] })}><option value="sum">求和</option><option value="count">计数</option><option value="distinct">去重计数</option><option value="max">最大</option><option value="min">最小</option><option value="avg">平均</option></select>}</td>
                  <td>{r.role === 'measure' && <input className="inp" aria-label={`${r.col} 单位`} value={r.unit ?? ''} maxLength={10} onChange={ev => upd(i, { unit: ev.target.value || undefined })} />}</td>
                  <td>{r.role === 'measure' && <select className="inp" aria-label={`${r.col} 格式`} value={r.percent ? 'p' : r.decimals != null ? String(r.decimals) : ''} onChange={ev => upd(i, ev.target.value === 'p' ? { percent: true, decimals: undefined } : { percent: false, decimals: ev.target.value ? +ev.target.value : undefined })}>
                    <option value="">数值</option><option value="0">整数</option><option value="2">2 位小数</option><option value="p">百分比</option></select>}</td>
                </tr>
              ))}</tbody>
            </table>
            {!rows.length && <p className="note" style={{ padding: 12 }}>填好物理表后点“读取字段”。</p>}
          </div>
        </Group>
        <Group label="比率指标" hint="先分别汇总分子和分母再相除，如 利润率 = 利润 / 金额，任何维度下都不会算错">
          {ratios.map((x, i) => (
            <div key={i} className="ratio">
              <input className="inp" aria-label="比率 key" value={x.key} placeholder="key" onChange={ev => updR(i, { key: ev.target.value })} />
              <input className="inp" aria-label="比率名称" value={x.label} placeholder="名称" maxLength={20} onChange={ev => updR(i, { label: ev.target.value })} />
              <span>=</span>
              <Select label="分子" value={x.a} options={plain.map(r => [r.key, r.label] as const)} empty="分子" onChange={v => updR(i, { a: v })} />
              <span>/</span>
              <Select label="分母" value={x.b} options={plain.map(r => [r.key, r.label] as const)} empty="分母" onChange={v => updR(i, { b: v })} />
              <label className="ck"><input type="checkbox" checked={x.percent} onChange={ev => updR(i, { percent: ev.target.checked })} />百分比</label>
              <button className="link" onClick={() => setRatios(r => r.filter((_, j) => j !== i))}>删除</button>
            </div>
          ))}
          <button className="link" disabled={plain.length < 2} onClick={() => setRatios(r => [...r, { key: '', label: '', a: '', b: '', percent: true }])}>+ 添加比率指标</button>
        </Group>
      </div> : <>
        <p className="note">完整的数据集定义。维度可以加 values（固定取值，可作堆积系列）、desc（口径说明）。</p>
        <textarea className="cfg" spellCheck={false} aria-label="数据集 JSON" value={json} onChange={ev => setJson(ev.target.value)} />
      </>}
      <div className="df">
        {orig && <button className="btn danger-text" disabled={busy || usedBy.length > 0} title={usedBy.length ? `在用：${usedBy.join('、')}` : undefined} onClick={async () => { if (await run('delete_dataset', { dataset: id })) onDeleted(); }}>删除数据集</button>}
        <p className="err" role="alert">{err || (tab === 'fields' && rows.length ? checked.err : '')}</p>
        <button className="btn pri" disabled={busy || (tab === 'fields' && !checked.ds)} onClick={save}>{orig ? '保存' : '创建数据集'}</button>
      </div>
      {orig && usedBy.length > 0 && <p className="sub">在用的看板：{usedBy.join('、')}。改名或删除字段时，会检查这些看板，用到的字段不能删。</p>}
    </div>
  );
}
