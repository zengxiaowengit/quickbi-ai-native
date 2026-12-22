// 组件自己的条件：维度取值、文字、数值、日期，也可以按指标汇总后的结果筛（如“成交额大于 100 万的营业部”）。
import { useState } from 'react';
import { isTime, type Dataset, type Filter } from '@anbi/core';
import { useEngine } from '../../context';
import { ListPanel } from '../../controls/ListPanel';
import { Popover } from '../../Popover';
import { dimOpts, fieldName, measureOpts } from '../fields';
import { Combo, NumBox, Select, TextBox } from '../kit';

type Op = NonNullable<Filter['op']>;
export function Filters({ value, ds, onChange }: { value: Filter[]; ds: Dataset; onChange(v: Filter[]): void }) {
  const upd = (i: number, f: Filter | null) => onChange(value.flatMap((x, j) => (j === i ? (f ? [f] : []) : [x])));
  const add = (k: string) => onChange([...value, Object.hasOwn(ds.dims, k) && ds.dims[k].type !== 'number' ? { field: k, values: [] } : { field: k, values: [], op: 'range' }]);
  return (
    <div className="we-flt">
      {value.map((f, i) => <Row key={`${f.field}${i}`} f={f} ds={ds} onChange={x => upd(i, x)} />)}
      {value.length < 10 && <Combo label="添加条件" value="" empty="+ 添加条件" options={[...dimOpts(ds), ...measureOpts(ds, '指标（按汇总后的结果筛）')]} onChange={k => k && add(k)} />}
    </div>
  );
}
/** 还没填完的条件：先不参与取数和保存 */
export const ready = (f: Filter) => (f.op === 'range' ? f.min != null || f.max != null : f.op === 'tree' ? !!f.paths?.length : f.values.some(v => v.trim()));

function Row({ f, ds, onChange }: { f: Filter; ds: Dataset; onChange(f: Filter | null): void }) {
  const e = useEngine(), [el, setEl] = useState<HTMLElement | null>(null), op: Op = f.op ?? 'in', isM = Object.hasOwn(ds.measures, f.field) && !Object.hasOwn(ds.dims, f.field), num = isM || ds.dims[f.field]?.type === 'number', pc = isM && ds.measures[f.field].format === 'percent', k = pc ? 100 : 1, unit = isM ? (pc ? '%' : ds.measures[f.field].unit) : undefined;
  const ops: [Op, string][] = isM ? [['range', '在范围里']] : [['in', '是'], ['not', '不是'], ['contains', '包含文字'], ...(num ? [['range', '在范围里'] as [Op, string]] : [])], scale = (v?: number) => (v == null ? undefined : +(v * k).toFixed(6));
  return (
    <div className="we-fr">
      <b title={f.field}>{isTime(f.field) ? '日期' : fieldName(ds, f.field)}</b>
      {op === 'tree' ? <span className="we-n">{f.paths?.map(p => p.join(' / ')).join('、')}（在 JSON 里改）</span> : <>
        {ops.length > 1 && <Select label="怎么筛" value={op} options={ops} onChange={v => onChange({ field: f.field, values: v === 'range' || op === 'range' ? [] : f.values, ...(v !== 'in' && { op: v as Op }) })} />}
        {op === 'range' ? <span className="we-rg"><NumBox label="最小" placeholder="最小" suffix={unit} value={scale(f.min)} onChange={v => onChange({ ...f, min: v == null ? undefined : v / k })} />–<NumBox label="最大" placeholder="最大" suffix={unit} value={scale(f.max)} onChange={v => onChange({ ...f, max: v == null ? undefined : v / k })} /></span>
          : op === 'contains' ? <TextBox lazy label="包含的文字" placeholder="包含的文字" value={f.values[0] ?? ''} onChange={v => onChange({ ...f, values: v.trim() ? [v.trim()] : [] })} />
          : <button type="button" className={`inp k-combo${f.values.length ? '' : ' bad'}`} aria-haspopup="dialog" aria-expanded={!!el} onClick={ev => { const t = ev.currentTarget; setEl(x => (x ? null : t)); }}><span>{f.values.length ? (f.values.length > 2 ? `${f.values[0]} 等 ${f.values.length} 项` : f.values.join('、')) : '选择取值'}</span></button>}
      </>}
      <button type="button" className="we-cx" aria-label={`去掉「${fieldName(ds, f.field)}」这个条件`} onClick={() => onChange(null)}>×</button>
      {el && <Popover anchor={el} onClose={() => setEl(null)} label="选择取值"><div className="qpop"><ListPanel label={fieldName(ds, f.field)} value={f.values} version="0" load={q => e.values(f.field, ds.id, q ? [{ field: f.field, values: [q], op: 'contains' }] : undefined)} onChange={v => onChange({ ...f, values: v })} onDone={() => setEl(null)} /></div></Popover>}
    </div>
  );
}
