// 字段表：每一列当维度、当指标还是不用；点开一行设置数值性质、多天怎么合并、取值、上下级和口径。
import { Fragment, useState } from 'react';
import { AGG_NAME, NATURE_NAME, TIME_AGG_NAME, timeAggOf, type Column, type Dataset, type DimDef, type MeasureDef, type Nature, type TimeAgg } from '@anbi/core';
import { useEngine, useUI } from '../../context';
import { dimOpts, howMeasure } from '../fields';
import { Combo, Field, Line, Notice, NumBox, Seg, Select, Switch, TextBox } from '../kit';
import { TIME_AGG_DESC } from '../widget/model';
import { fieldRows, patchDim, patchMeasure, renameKey, setRole, usesOf, type BoardUse, type FieldRow, type Role } from './model';

const ROLES = [['dim', '维度'], ['measure', '指标'], ['', '不用']] as const;
const NATURE_DESC: Record<Nature, string> = { flow: '每天新发生的数，如成交额、开户数。看一段时间时加起来。', stock: '某一天的状态，如权益、保证金。看一段时间时默认取最后一天，不能把每天的加起来。', rate: '比率或价格，如风险度、均价。不能相加。' };
interface FieldsProps { ds: Dataset; cols: Column[]; boards: BoardUse[]; /** 只读：能搜、能看，不能改 */ lock?: boolean; saved: boolean; set(ds: Dataset): void; onRatio(key: string): void }

export function FieldTable({ ds, cols, boards, saved, lock, set, onRatio }: FieldsProps) {
  const [q, setQ] = useState(''), [only, setOnly] = useState<Role | 'all'>('all'), [open, setOpen] = useState<string | null>(null), [picked, setPicked] = useState<string[]>([]), ui = useUI();
  const all = fieldRows(ds, cols), k = q.trim().toLowerCase(), id = (r: FieldRow) => `${r.role}:${r.column}:${r.key}`, name = (r: FieldRow) => (r.role === 'dim' ? ds.dims[r.key] : r.role ? ds.measures[r.key] : null)?.label ?? r.info?.label ?? r.info?.comment ?? '';
  const rows = all.filter(r => (only === 'all' || r.role === only) && (!k || `${r.column} ${r.key} ${name(r)}`.toLowerCase().includes(k))), sel = rows.filter(r => picked.includes(id(r))), ms = sel.filter(r => r.role === 'measure');
  const role = (rs: FieldRow[], to: Role) => {
    const used = rs.filter(r => r.role && r.role !== to && usesOf(boards, r.key).length);
    if (used.length) ui.toast(`${used.map(r => name(r)).join('、')} 有图在用，保存前要先从图里去掉`);
    set(rs.reduce((d, r) => setRole(d, r, to), ds)); setPicked([]); setOpen(null);
  };
  const each = (p: Partial<MeasureDef>) => set(ms.reduce((d, r) => patchMeasure(d, r.key, p), ds)), count = (x: Role) => all.filter(r => r.role === x).length;
  return (
    <div className="ds-f">
      <div className="ds-bar">
        <input type="search" className="inp" placeholder="搜索列名、名称" aria-label="搜索字段" value={q} onChange={ev => setQ(ev.target.value)} />
        <Seg label="看哪些" items={[['all', `全部 ${all.length}`], ['dim', `维度 ${count('dim')}`], ['measure', `指标 ${count('measure')}`], ['', `没用的 ${count('')}`]] as [Role | 'all', string][]} cur={only} onPick={setOnly} />
      </div>
      {sel.length > 0 && <div className="ds-batch" role="group" aria-label="批量设置">
        <b>选了 {sel.length} 个</b>{ROLES.map(([v, t]) => <button key={v} type="button" className="btn" onClick={() => role(sel, v)}>{v ? `设成${t}` : t}</button>)}
        {ms.length > 0 && ms.length === sel.length && <>
          <Select label="批量设数值性质" value="" empty="数值性质…" options={Object.entries(NATURE_NAME) as [Nature, string][]} onChange={v => v && each({ nature: v === 'flow' ? undefined : v })} />
          <Select label="批量设多天合并" value="" empty="多天合并…" options={Object.entries(TIME_AGG_NAME) as [TimeAgg, string][]} onChange={v => v && each({ time: v })} />
          <TextBox lazy label="批量设单位" placeholder="单位" max={10} value="" onChange={v => v.trim() && each({ unit: v.trim() })} />
        </>}
        <button type="button" className="link" onClick={() => setPicked([])}>取消选择</button>
      </div>}
      <fieldset className="ds-ro" disabled={lock}><div className="ds-table"><table className="k-table">
        <thead><tr><th><input type="checkbox" aria-label="全选" checked={rows.length > 0 && sel.length === rows.length} onChange={ev => setPicked(ev.target.checked ? rows.map(id) : [])} /></th><th>名称</th><th>用途</th><th>怎么算、有哪些取值</th><th>用在</th><th><span className="k-sr">设置</span></th></tr></thead>
        <tbody>{rows.map(r => {
          const m = r.role === 'measure' ? ds.measures[r.key] : null, d = r.role === 'dim' ? ds.dims[r.key] : null, x = m ?? d, on = open === id(r), n = r.role ? usesOf(boards, r.key).length : 0;
          return (
            <Fragment key={id(r)}>
              <tr className={r.role ? (on ? 'on' : undefined) : 'off'}>
                <td><input type="checkbox" aria-label={`选中 ${name(r) || r.column}`} checked={picked.includes(id(r))} onChange={ev => setPicked(p => (ev.target.checked ? [...p, id(r)] : p.filter(y => y !== id(r))))} /></td>
                <td>{x ? <TextBox lazy label={`${r.column} 的名称`} max={20} value={x.label} onChange={v => v.trim() && set(m ? patchMeasure(ds, r.key, { label: v.trim() }) : patchDim(ds, r.key, { label: v.trim() }))} /> : <span>{name(r) || r.column}</span>}<small className="k-mono">{r.column}{r.type && ` · ${r.type.toLowerCase()}`}</small></td>
                <td><Select label={`${r.column} 的用途`} value={r.role} options={ROLES} onChange={v => role([r], v)} /></td>
                <td className="ds-how">{m ? <>{howMeasure(ds, m)}{m.format === 'percent' ? ' · %' : m.unit && ` · ${m.unit}`}</> : d ? how(d, ds) : <span className="sub">{r.info?.comment}</span>}{x?.desc && <small title={x.desc}>{x.desc}</small>}</td>
                <td>{n > 0 && `${n} 处`}</td>
                <td>{r.role && <button type="button" className="link" aria-expanded={on} onClick={() => setOpen(on ? null : id(r))}>{on ? '收起' : '设置'}</button>}</td>
              </tr>
              {on && x && <tr className="ds-more"><td colSpan={6}>{m ? <MeasureForm k={r.key} m={m} ds={ds} set={set} onRatio={() => onRatio(r.key)} /> : <DimForm k={r.key} d={d!} ds={ds} info={r.info} saved={saved} set={set} />}
                <KeyForm k={r.key} ds={ds} used={n} onRename={to => { set(renameKey(ds, r.key, to)); setOpen(`${r.role}:${r.column}:${to}`); }} /></td></tr>}
            </Fragment>
          );
        })}</tbody>
      </table>{!rows.length && <p className="ds-none">{all.length ? '没有符合的字段' : '还没有字段'}</p>}</div></fieldset>
    </div>
  );
}
const how = (d: DimDef, ds: Dataset) => [d.type === 'number' ? '数值' : d.type === 'date' ? '日期' : '', d.values ? `${d.values.length} 个固定取值` : '', d.dict ? `平台字典 ${d.dict}` : d.codes ? '编码显示成名称' : '', d.parent && `上级是${ds.dims[d.parent]?.label ?? d.parent}`].filter(Boolean).join(' · ') || '文字';

function MeasureForm({ k, m, ds, set, onRatio }: { k: string; m: MeasureDef; ds: Dataset; set(d: Dataset): void; onRatio(): void }) {
  const p = (x: Partial<MeasureDef>) => set(patchMeasure(ds, k, x)), nature = m.nature ?? 'flow', time = timeAggOf(m), distinct = m.agg === 'distinct';
  return (
    <div className="ds-form">
      <div>
        <Line label="数值性质"><Seg label="数值性质" items={Object.entries(NATURE_NAME) as [Nature, string][]} cur={nature} onPick={v => p({ nature: v === 'flow' ? undefined : v })} /></Line>
        <p className="we-n">{NATURE_DESC[nature]}</p>
        <Line label="多行怎么合并" hint="同一天里有多行时，怎么合成一个数。数人数、户数用“去重计数”，按客户编号这类列去重，一个人只算一次。"><Select label="多行怎么合并" value={m.agg ?? 'sum'} options={Object.entries(AGG_NAME) as [NonNullable<MeasureDef['agg']>, string][]} onChange={v => v && p({ agg: v === 'sum' ? undefined : v })} /></Line>
        {!distinct && <><Line label="多天怎么合并"><Select label="多天怎么合并" value={m.time ?? ''} empty={`按数值性质（${TIME_AGG_NAME[timeAggOf({ ...m, time: undefined })]}）`} options={Object.entries(TIME_AGG_NAME) as [TimeAgg, string][]} onChange={v => p({ time: v || undefined })} /></Line><p className="we-n">{TIME_AGG_DESC[time]}</p></>}
        {distinct && <p className="we-n">选一段时间时，在整段时间里去重，不是把每天的人数加起来。</p>}
        {nature === 'rate' && <Notice tone="warn">如果它是两个数相除得来的（如 利润率 = 利润 ÷ 金额），改成比率指标更好：分子分母先各自加总再相除，合计和换任何维度都对。<button type="button" className="link" onClick={onRatio}>改成比率指标</button></Notice>}
        {!m.agg && <Switch label="表里已经算好、不能再加" hint="例如表里已经去重过的人数。只在合并行时才会显示 —，按原来的维度看不受影响。" checked={m.additive === false} onChange={v => p({ additive: v ? false : undefined })} />}
      </div>
      <div>
        <Line label="格式"><Seg label="格式" items={[['number', '数值'], ['percent', '百分比']] as const} cur={m.format ?? 'number'} onPick={v => p({ format: v === 'percent' ? v : undefined, ...(v === 'percent' && { unit: undefined }) })} /></Line>
        {m.format !== 'percent' ? <Line label="单位"><TextBox lazy label="单位" max={10} placeholder="如：元、手、户" value={m.unit ?? ''} onChange={v => p({ unit: v.trim() || undefined })} /></Line> : <p className="we-n">表里存的是小数，0.123 显示成 12.3%。</p>}
        <Line label="小数位"><NumBox int min={0} max={6} label="小数位" placeholder="自动" value={m.decimals} onChange={v => p({ decimals: v })} /></Line>
        <Field label="口径"><TextBox lazy area={3} label="口径" max={200} placeholder="包含什么、不包含什么。看图的人和 AI 都看得到。" value={m.desc ?? ''} onChange={v => p({ desc: v.trim() || undefined })} /></Field>
      </div>
    </div>
  );
}

function DimForm({ k, d, ds, info, saved, set }: { k: string; d: DimDef; ds: Dataset; info?: Column; saved: boolean; set(d: Dataset): void }) {
  const e = useEngine(), ui = useUI(), p = (x: Partial<DimDef>) => set(patchDim(ds, k, x)), lines = (t: string) => t.split('\n').map(x => x.trim()).filter(Boolean);
  const load = async () => { try { const v = await e.values(k, ds.id); if (v.length > 200) return ui.toast(`有 ${v.length} 个取值，太多了，不用固定`); p({ values: v }); } catch (x) { ui.toast((x as Error).message); } };
  return (
    <div className="ds-form">
      <div>
        <Line label="类型"><Seg label="类型" items={[['string', '文字'], ['number', '数值'], ['date', '日期']] as const} cur={d.type ?? 'string'} onPick={v => p({ type: v === 'string' ? undefined : v })} /></Line>
        <Line label="上级" hint="例如城市的上级是省份。填了以后，树形条件和下钻会自动用上。"><Combo label="上级" value={d.parent ?? ''} empty="没有" options={dimOpts(ds).filter(o => o.value !== k)} onChange={v => p({ parent: v || undefined })} /></Line>
        <Line label="平台字典" hint="表里存编码、平台字典里有名称时，填字典编码，名称、顺序和停用状态都跟着平台走。"><TextBox lazy mono label="平台字典编码" placeholder="没有就不填" value={d.dict ?? ''} onChange={v => p({ dict: v.trim() || undefined, ...(v.trim() && { codes: undefined }) })} /></Line>
        <Field label="口径"><TextBox lazy area={3} label="口径" max={200} value={d.desc ?? ''} onChange={v => p({ desc: v.trim() || undefined })} /></Field>
      </div>
      <div>
        <Field label="固定取值，一行一个" hint="填了以后才能拆成几条线、几种颜色（不超过 8 个时），图里也按这个顺序。"><TextBox lazy mono area={5} label="固定取值" placeholder={'不固定时不用填'} value={(d.values ?? []).join('\n')} onChange={v => { const x = [...new Set(lines(v))]; p({ values: x.length ? x : undefined }); }} /></Field>
        {saved && <button type="button" className="link" onClick={load}>从数据里取</button>}
        {!saved && !!info?.values?.length && <button type="button" className="link" onClick={() => p({ values: info.values!.map(v => v.label ?? v.value) })}>用登记的 {info.values.length} 个取值</button>}
        {!d.dict && <Field label="编码对应的名称，一行一个" hint="表里存的是编码时用，如 1=个人"><TextBox lazy mono area={3} label="编码对应的名称" placeholder={'1=个人\n2=机构'} value={Object.entries(d.codes ?? {}).map(([a, b]) => `${a}=${b}`).join('\n')} onChange={v => { const x = lines(v).map(l => l.split(/[=＝:：]/)).filter(l => l[0]?.trim() && l[1]?.trim()).map(([a, b]) => [a.trim(), b.trim()]); p({ codes: x.length ? Object.fromEntries(x) : undefined }); }} /></Field>}
      </div>
    </div>
  );
}

/** 字段编号：看板、公式和 AI 都用它引用字段，已经有图在用时不能改 */
function KeyForm({ k, ds, used, onRename }: { k: string; ds: Dataset; used: number; onRename(to: string): void }) {
  const ui = useUI();
  return <Line label="字段编号" hint="看板、公式和 AI 都用它找到这个字段。有图在用时不能改，改名称不受影响。"><TextBox lazy mono label="字段编号" max={32} disabled={used > 0} value={k} onChange={v => { const x = v.trim(); if (x === k) return; if (!/^[A-Za-z]\w*$/.test(x)) return ui.toast('字段编号用字母开头，只能有字母、数字、下划线'); if (Object.hasOwn(ds.dims, x) || Object.hasOwn(ds.measures, x)) return ui.toast(`已经有字段叫 ${x}`); onRename(x); }} />{used > 0 && <span className="sub">有 {used} 处在用</span>}</Line>;
}
