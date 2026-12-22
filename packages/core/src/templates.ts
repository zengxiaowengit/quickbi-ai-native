// 看板模板：按数据集的字段自动填好一个能直接用的看板，再在上面改。新建看板（人和 AI）都可以选。
import { additive, derived } from './measure';
import type { Control, Dashboard, Dataset, WidgetDef } from './types';
import { MAX_SERIES } from './validate';

export type TemplateId = 'overview' | 'topic' | 'detail';
export const TEMPLATES: Record<TemplateId, { title: string; desc: string }> = {
  overview: { title: '经营总览', desc: '指标卡、走势、构成和排行，一屏看清整体情况' },
  topic: { title: '专题分析', desc: '分“分析”和“明细”两个页签，从整体到分组再到明细' },
  detail: { title: '明细查询', desc: '查询条件加一张明细表，适合查数和导出' }
};

/** 按数据集生成看板内容（不含标题和目录） */
export function fromTemplate(id: TemplateId, ds: Dataset): Pick<Dashboard, 'controls' | 'tabs' | 'widgets'> {
  const ms = Object.keys(ds.measures), unit = (k: string) => (ds.measures[k].format === 'percent' ? '%' : ds.measures[k].unit ?? '');
  const base = ms.filter(k => !derived(ds.measures[k])), sum = base.filter(k => additive(ds.measures[k])), main = sum[0] ?? ms[0], dims = Object.keys(ds.dims);
  const series = dims.filter(k => (ds.dims[k].values?.length ?? 99) <= MAX_SERIES), free = dims.filter(k => !series.includes(k));
  const parent = dims.find(k => dims.some(x => ds.dims[x].parent === k) && !ds.dims[k].parent), first = parent ?? series[0] ?? dims[0], second = dims.find(k => k !== first && ds.dims[k].parent !== first) ?? dims.find(k => k !== first);
  const label = (k: string) => ds.measures[k]?.label ?? ds.dims[k]?.label ?? k, path = (k: string): string[] => { const c = dims.find(x => ds.dims[x].parent === k); return c ? [k, ...path(c)] : [k]; };
  const controls: (string | Control)[] = ['date', ...(parent && path(parent).length > 1 ? [{ id: parent, kind: 'tree' as const, levels: path(parent) }] : []), ...series.filter(k => k !== parent && !path(parent ?? '').includes(k)).slice(0, 3)];
  const W = (w: Omit<WidgetDef, 'id'> & { id: string }): WidgetDef => w, drill = first && path(first).length > 1 ? { drill: path(first) } : {};
  const kpi = W({ id: 'kpi1', type: 'kpi', title: '核心指标', w: 12, measures: ms.slice(0, 6) }), trend = W({ id: 'trend1', type: 'trend', title: `${label(main)}走势`, w: 8, measures: [main] });
  const detail = W({ id: 'detail1', type: 'detail', title: '明细', w: 12, h: 560, dims: ['day', ...dims.slice(0, 8)], measures: base.slice(0, 6) });
  if (id === 'detail') return { controls: ['date', ...(parent && path(parent).length > 1 ? [{ id: parent, kind: 'tree' as const, levels: path(parent) }] : []), ...dims.filter(k => k !== parent && !path(parent ?? '').includes(k)).slice(0, 4)], widgets: [detail] };
  const parts: WidgetDef[] = [
    kpi, trend,
    ...(first ? [additive(ds.measures[main]) && series.includes(first) ? W({ id: 'pie1', type: 'pie', title: `${label(main)}构成`, w: 4, dims: [first], measures: [main], link: true }) : W({ id: 'rank1', type: 'rank', title: `${label(first)}排行`, w: 4, dims: [first], measures: [main], link: true })] : []),
    ...(first ? [W({ id: 'bar1', type: 'bar', title: `各${label(first)}${label(main)}`, w: second ? 6 : 12, dims: [first], measures: [main, ...base.filter(k => k !== main && unit(k) === unit(main)).slice(0, 1)], link: true, ...drill, ...(!series.includes(first) && { top: 12 }) })] : []),
    ...(second ? [W({ id: 'rank2', type: 'rank', title: `${label(second)}排行`, w: 6, dims: [second], measures: [main], top: 10, link: true })] : [])
  ];
  const cross = first ? [W({ id: 'cross1', type: 'cross', title: '分组汇总', w: 12, dims: path(first).slice(0, 3), measures: ms.slice(0, 6), bar: ms[0], ...(path(first).length > 1 && { subtotal: true }) })] : [];
  if (id === 'overview') return { controls, widgets: [...parts, ...cross] };
  return { controls, tabs: [{ id: 'analysis', title: '分析' }, { id: 'detail', title: '明细' }], widgets: [...[...parts, ...cross].map(w => ({ ...w, tab: 'analysis' })), { ...detail, tab: 'detail', dims: ['day', ...free.slice(0, 4), ...series.slice(0, 4)] }] };
}
