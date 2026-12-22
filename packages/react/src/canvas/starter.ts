// 从组件库加一个组件时的默认内容：按数据集的字段挑维度和指标，拖上去就能看到真实的图，再按需要改。
import { additive, derived, isTime, seriesDims, type Dataset, type WidgetDef, type WidgetType } from '@anbi/core';

export type Starter = { def: Omit<WidgetDef, 'id'> } | { why: string };
const WIDTH: Record<string, number> = { text: 12, top: 12, wide: 8, side: 4, half: 6, table: 12 };

/** 返回能直接保存的组件定义；这个数据集做不出这种图时说明原因 */
export function starter(type: string, ds: Dataset, types: Record<string, WidgetType>): Starter {
  const t = types[type], M = ds.measures, all = Object.keys(M), base = all.filter(k => !derived(M[k])), sum = base.filter(k => additive(M[k]));
  const dims = Object.keys(ds.dims), series = seriesDims(ds), few = dims.find(k => !ds.dims[k].parent && series.includes(k)) ?? series[0], many = dims.find(k => !series.includes(k)) ?? dims.at(-1);
  const top = dims.find(k => !ds.dims[k].parent && dims.some(x => ds.dims[x].parent === k)) ?? few ?? dims[0], child = dims.find(k => ds.dims[k].parent === top);
  const unit = (k: string) => (M[k].format === 'percent' ? '%' : M[k].unit ?? ''), name = (k: string) => M[k]?.label ?? ds.dims[k]?.label ?? k;
  const main = sum[0] ?? base[0] ?? all[0], put = (title: string, o: Partial<WidgetDef>): Starter => ({ def: { type, title: title.slice(0, 40), w: WIDTH[t.place ?? 'half'], ...o } });
  const why = (s: string): Starter => ({ why: s });
  if (type === 'text') return put('文字说明', { style: { look: 'plain' }, text: `## 标题\n在这里写说明。${main ? `当前条件下${name(main)}是 **{{${main}}}**。` : ''}` });
  if (type === 'web') return why('填好网页地址再添加');
  if (!main) return why('这个数据集没有指标');
  if ((t.dims?.[0] ?? 0) > 0 && !dims.length && !t.time) return why('这个数据集没有维度');
  // 占比、堆积、流向都要把各类别加起来，指标必须能相加
  if (['pie', 'stack', 'treemap', 'sankey', 'waterfall'].includes(type) && !sum.length) return why('这类图要求指标能相加，这个数据集里没有这样的指标');
  switch (type) {
    case 'kpi': return put('核心指标', { measures: all.slice(0, 4) });
    case 'gauge': return put(`${name(main)}完成率`, { measures: [main] });
    case 'trend': return put(`${name(main)}走势`, { measures: [main] });
    case 'area': return put(`${name(main)}走势`, { measures: [main], ...(few && additive(M[main]) && { series: few }) });
    case 'combo': {
      const second = all.find(k => k !== main && unit(k) !== unit(main)) ?? all.find(k => k !== main);
      return second ? put(`${name(main)}和${name(second)}`, { dims: ['month'], measures: [main, second] }) : why('组合图需要两个指标');
    }
    case 'stack': {
      const d = dims.find(k => k !== few && k !== many) ?? dims.find(k => k !== few) ?? 'month';
      return few ? put(`各${isTime(d) ? '月' : name(d)}${name(sum[0])}构成`, { dims: [d], series: few, measures: [sum[0]], ...(!isTime(d) && !series.includes(d) && { top: 10 }) }) : why('没有可以拆系列的维度（要登记固定取值，不超过 8 个）');
    }
    case 'pie': return put(`${name(sum[0])}构成`, { dims: [few ?? dims[0]], measures: [sum[0]], link: true });
    case 'treemap': return put(`${name(sum[0])}分布`, { dims: child ? [top, child] : [top], measures: [sum[0]] });
    case 'rank': return put(`${name(many ?? dims[0])}排行`, { dims: [many ?? dims[0]], measures: [main], top: 10, link: true });
    case 'funnel': return few ? put(`${name(few)}漏斗`, { dims: [few], measures: [main] }) : sum.length > 1 ? put('转化漏斗', { measures: sum.slice(0, 4) }) : why('漏斗图需要一个步骤维度，或两个以上的指标');
    case 'waterfall': return put(`${name(sum[0])}的增减构成`, { dims: [top], measures: [sum[0]] });
    case 'scatter': return all.length > 1 ? put(`${name(many ?? dims[0])}分布`, { dims: [many ?? dims[0]], measures: [main, all.find(k => k !== main && unit(k) !== unit(main)) ?? all.find(k => k !== main)!] }) : why('散点图需要两个指标');
    case 'radar': {
      const s = series.find(k => k !== top), d = top;
      return s && d ? put(`${name(main)}对比`, { dims: [d], series: s, measures: [main] }) : all.length > 2 ? put('多指标对比', { dims: [top], measures: all.slice(0, 5) }) : why('雷达图需要一个可以拆系列的维度，或三个以上的指标');
    }
    case 'sankey': { const b = child ?? dims.find(k => k !== top); return b ? put(`${name(top)}到${name(b)}的流向`, { dims: [top, b], measures: [sum[0]] }) : why('桑基图需要两个维度'); }
    case 'heat': return put(`${name(top)}热力图`, { dims: [top], measures: [main] });
    case 'goal': { const m = sum[0] ?? base[0]; return m ? put(`${name(m)}完成率`, { dims: [top], measures: [m] }) : why('目标完成率需要一个能累加的指标'); }
    case 'cross': return put('分组汇总', { dims: child ? [top, child] : [top], measures: all.slice(0, 5), bar: all[0], ...(child && { subtotal: true }) });
    case 'detail': return put('明细', { dims: [ds.timeField ? 'minute' : ds.timeGrain === 'month' ? 'month' : 'day', ...dims.slice(0, 7)], measures: base.slice(0, 5) });
    case 'bar': return put(`各${name(top)}${name(main)}`, { dims: [top], measures: [main], link: true, ...(!series.includes(top) && { top: 12 }) });
    default: {
      // 接入方扩展的类型：按声明的个数凑齐
      const ds0 = dims.slice(0, t.dims?.[0] ?? 0), ms = all.slice(0, Math.max(t.measures[0], Math.min(1, t.measures[1])));
      if (ds0.length < (t.dims?.[0] ?? 0) || ms.length < t.measures[0] || (t.series && !few)) return why('这个数据集的字段不够');
      return put(t.label, { ...(ds0.length && { dims: ds0 }), ...(ms.length && { measures: ms }), ...(t.series && { series: few }) });
    }
  }
}
