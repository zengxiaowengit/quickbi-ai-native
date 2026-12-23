// 字段的说明文字和上下级关系，各个编辑界面共用。
import { additive, AGG_NAME, lackOf, lackText, NATURE_NAME, TIME_AGG_NAME, timeAggOf, VIEW_NAMES, type Dataset, type Engine, type MeasureDef } from '@anbi/core';
import type { Opt } from './kit';

/** 数据集里登记了上下级的维度，从最上级到最下级，如 [['area','province','city']] */
export function levelChains(ds: Dataset): string[][] {
  const kids = (k: string) => Object.keys(ds.dims).filter(x => ds.dims[x].parent === k), out: string[][] = [];
  const walk = (path: string[]) => { const next = kids(path.at(-1)!).filter(k => !path.includes(k)); if (!next.length || path.length === 6) { if (path.length > 1) out.push(path); return; } next.forEach(k => walk([...path, k])); };
  Object.keys(ds.dims).filter(k => !ds.dims[k].parent || !ds.dims[ds.dims[k].parent!]).forEach(k => walk([k]));
  return out;
}
/** 从这个维度往下的层级，默认下钻路径用 */
export function below(ds: Dataset, k: string): string[] { const c = levelChains(ds).find(x => x.includes(k)); return c ? c.slice(c.indexOf(k)) : [k]; }

/** 指标怎么算，一句话 */
export function howMeasure(ds: Dataset, m: MeasureDef): string {
  const n = (k: string) => ds.measures[k]?.label ?? k;
  if (m.ratio) return `${n(m.ratio[0])} ÷ ${n(m.ratio[1])}`;
  if (m.expr) return m.expr.replace(/[A-Za-z_]\w*/g, n);
  const t = timeAggOf(m);
  return [NATURE_NAME[m.nature ?? 'flow'], AGG_NAME[m.agg ?? 'sum'], t !== 'sum' && `多天取${TIME_AGG_NAME[t]}`, !additive(m) && m.additive === false && '不能再加'].filter(Boolean).join(' · ');
}
/** 搭报表时能选的数据集。不能用的排在后面，写明原因 */
export const setOpts = (e: Engine, main?: string): Opt[] => Object.values(e.conf.datasets).map(d => {
  const s = e.conf.space, lack = lackOf(s, e.user.id, d);
  return { value: d.id, label: d.title, hint: d.desc ?? d.table, tag: d.id === main ? '看板默认' : d.view === 'same' ? VIEW_NAMES.same : undefined, off: s && lack.length ? lackText(s, lack) : undefined };
}).sort((a, b) => +!!a.off - +!!b.off);
export const dimOpts = (ds: Dataset, group = '维度'): Opt[] => Object.entries(ds.dims).map(([k, d]) => ({ value: k, label: d.label, group, hint: d.desc, tag: d.type === 'number' ? '数值' : d.type === 'date' ? '日期' : undefined }));
export const measureOpts = (ds: Dataset, group = '指标'): Opt[] => Object.entries(ds.measures).map(([k, m]) => ({ value: k, label: m.label, group, hint: m.desc ?? howMeasure(ds, m), tag: m.format === 'percent' ? '%' : m.unit }));
/** 能按数值范围筛的：数值维度和指标 */
export const numberOpts = (ds: Dataset): Opt[] => [...dimOpts(ds, '数值维度').filter(o => ds.dims[o.value].type === 'number'), ...measureOpts(ds, '指标（按汇总后的结果筛）')];
export const fieldName = (ds: Dataset | undefined, k: string) => ds?.dims[k]?.label ?? ds?.measures[k]?.label ?? k;
