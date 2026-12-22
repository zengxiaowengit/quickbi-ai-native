// 看板模板：按数据集的字段自动填好一个能直接用的看板，再在上面改。新建看板（人和 AI）都可以选。
// 单个组件的默认写法（starter）也在这里：组件库、模板、给 AI 的例子用同一份。
import { defaultWidth } from './layout';
import { additive, blockedReason, derived, expandMeasures } from './measure';
import type { Control, Dashboard, Dataset, WidgetDef } from './types';
import { grainsOf, MAX_SERIES } from './validate';
import { builtinWidgets, type WidgetType } from './widgets';

export type TemplateId = 'overview' | 'topic' | 'detail';
export const TEMPLATES: Record<TemplateId, { title: string; desc: string }> = {
  overview: { title: '经营总览', desc: '指标卡、走势、构成和排行，一屏看清整体情况' },
  topic: { title: '专题分析', desc: '分“分析”和“明细”两个页签，从整体到分组再到明细' },
  detail: { title: '明细查询', desc: '查询条件加一张明细表，适合查数和导出' }
};
/** 饼图放得下的类别数，再多就看不清 */
const PIE_MAX = 6;
/** 折线拆系列时，超过 5 条就难分辨 */
const LINES_MAX = 5;
/** 自动刷新间隔（秒）：实时数据集的看板默认打开 */
const REALTIME_REFRESH = 60;

/** 数据集的字段按用途分好：哪个当主指标、哪些放指标卡、按什么拆开看 */
function fieldsOf(ds: Dataset) {
  const ms = Object.keys(ds.measures), dims = Object.keys(ds.dims), label = (k: string) => ds.measures[k]?.label ?? ds.dims[k]?.label ?? k;
  const unit = (k: string) => (ds.measures[k].format === 'percent' ? '%' : ds.measures[k].unit ?? '');
  // 表里算好的比率、去重数合并多行时不出数，模板里不放
  const ok = (m: string, by: string[] = []) => expandMeasures(ds, [m]).every(k => !blockedReason(ds, k, by, []));
  const goal = (k: string) => /目标|计划|预算/.test(ds.measures[k].label), usable = ms.filter(k => ok(k) && !goal(k));
  const main = usable.find(k => additive(ds.measures[k])) ?? usable[0] ?? ms[0], isFlow = (k: string) => additive(ds.measures[k]) && (ds.measures[k].nature ?? 'flow') === 'flow';
  const rates = usable.filter(k => derived(ds.measures[k])), flows = usable.filter(k => k !== main && isFlow(k)), rest = usable.filter(k => k !== main && !flows.includes(k) && !rates.includes(k));
  // 指标卡：主指标、两个发生额、一个比率，最多四个；不够时用时点值补
  const cards = [main, ...flows.slice(0, rates.length ? 2 : 3), ...rates.slice(0, 1)], kpis = [...cards, ...[...flows, ...rest, ...rates].filter(k => !cards.includes(k))].slice(0, 4);
  const path = (k: string): string[] => { const c = dims.find(x => ds.dims[x].parent === k); return c ? [k, ...path(c)] : [k]; };
  const size = (k: string) => ds.dims[k].values?.length ?? 99, series = dims.filter(k => size(k) <= MAX_SERIES), roots = dims.filter(k => !ds.dims[k].parent);
  const tree = roots.find(k => path(k).length > 1), first = tree ?? series[0] ?? roots[0], off = first ? dims.filter(k => !path(first).includes(k)) : [];
  // 净额、盈亏可能是负数，看不了占比
  const canPie = additive(ds.measures[main]) && !/净|盈亏|差额|增减|利润/.test(label(main)), pie = canPie ? series.find(k => k !== first && size(k) <= PIE_MAX) ?? series.find(k => size(k) <= PIE_MAX) : undefined;
  // 排行放取值多的维度，如省份、营业部
  const many = (first && path(first)[1]) ?? off.find(k => !series.includes(k)) ?? off.find(k => k !== pie) ?? off[0];
  const line = series.find(k => k !== first && size(k) <= LINES_MAX) ?? series.find(k => size(k) <= LINES_MAX), target = ms.find(k => goal(k) && ok(k));
  return { ms, dims, label, unit, ok, main, flows, rates, kpis, path, series, tree, first, many, pie, line, target, base: ms.filter(k => !derived(ds.measures[k])), time: grainsOf(ds).includes('day') ? 'day' : 'month' };
}
type Def = Omit<WidgetDef, 'id'>;
/** 能直接保存的组件定义；这个数据集做不出这种图时说明原因 */
export type Starter = { def: Def } | { why: string };

/** 某种组件放在这个数据集上的默认写法：组件库拖出来的、模板用的、给 AI 看的例子都是这一份 */
export function starter(type: string, ds: Dataset, types: Record<string, WidgetType> = builtinWidgets): Starter {
  const f = fieldsOf(ds), { main, label, first, many, series, path } = f, t = types[type];
  const put = (title: string, o: Partial<WidgetDef>): Starter => ({ def: { type, title: title.slice(0, 40), w: defaultWidth(type, types), ...o } }), why = (s: string): Starter => ({ why: s });
  if (type === 'web') return put('相关页面', { url: 'https://wiki.example.com/page' });
  if (type === 'text') return put('文字说明', { style: { look: 'plain' }, text: `### 标题\n在这里写说明。${main ? `{{日期}}，${label(main)} **{{${main}}}**，同比 {{${main}:yoy}}。` : ''}` });
  if (!main) return why('这个数据集没有指标');
  const pct = f.rates.find(k => ds.measures[k].format === 'percent'), other = f.dims.find(k => k !== first && series.includes(k)), second = f.dims.find(k => k !== first), rankBy = many ?? first;
  const noDim = why('这个数据集没有维度'), noSum = why('这类图要把各类别加起来，这个数据集里没有能相加的指标');
  if (['pie', 'stack', 'treemap', 'sankey', 'waterfall'].includes(type) && !additive(ds.measures[main])) return noSum;
  if (!first && ['pie', 'treemap', 'rank', 'waterfall', 'scatter', 'radar', 'sankey', 'heat', 'goal'].includes(type)) return noDim;
  switch (type) {
    case 'kpi': return put('核心指标', { measures: f.kpis });
    case 'gauge': return pct ? put(label(pct), { measures: [pct] }) : put(`${label(main)}完成情况`, { measures: [main], ...(f.target && f.unit(f.target) === f.unit(main) ? { target: f.target } : { growth: 1.1 }) });
    case 'trend': return put(`${label(main)}走势`, { measures: [main] });
    case 'area': return put(`${label(main)}走势`, { measures: [main], ...(additive(ds.measures[main]) && f.line && { series: f.line }) });
    case 'bar': return first ? put(`各${label(first)}${label(main)}`, { dims: [first], measures: [main], link: true, ...(path(first).length > 1 && { drill: path(first) }), ...(!series.includes(first) && { top: 12, ...(additive(ds.measures[main]) && { other: true }) }) }) : put(`每月${label(main)}`, { dims: ['month'], measures: [main] });
    case 'combo': { const line = pct ?? f.rates[0] ?? f.kpis.find(k => k !== main); return line ? put(`${label(main)}和${label(line)}`, { dims: ['month'], measures: [main, line], lines: [line], right: [line] }) : why('组合图需要两个指标'); }
    case 'stack': return other ? put(`各${label(first!)}${label(main)}构成`, { dims: [first!], measures: [main], series: other, link: true, ...(!series.includes(first!) && { top: 12 }) }) : series[0] ? put(`每月${label(main)}构成`, { dims: ['month'], measures: [main], series: series[0] }) : why(`没有可以拆开看的维度（要登记固定取值，不超过 ${MAX_SERIES} 个）`);
    case 'pie': return put(`${label(main)}构成`, { dims: [f.pie ?? series[0] ?? first!], measures: [main], link: true });
    case 'treemap': return put(`${label(main)}分布`, { dims: path(first!).slice(0, 2), measures: [main] });
    case 'rank': return put(`${label(rankBy!)}排行`, { dims: [rankBy!], measures: [main], top: 10, link: true });
    case 'funnel': return f.flows.length ? put('转化', { measures: [main, ...f.flows].slice(0, 4) }) : why('漏斗图需要两个以上能累加的指标，每一步一个');
    case 'waterfall': return put(`${label(main)}由哪些${label(first!)}组成`, { dims: [first!], measures: [main], style: { labels: true } });
    case 'scatter': { const y = pct ?? f.kpis.find(k => k !== main); return y ? put(`${label(main)}和${label(y)}`, { dims: [rankBy!], measures: [main, y] }) : why('散点图需要两个指标'); }
    case 'radar': return f.kpis.length > 2 ? put(`${label(first!)}对比`, { dims: [first!], measures: f.kpis, top: 5 }) : other ? put(`${label(main)}对比`, { dims: [first!], series: other, measures: [main] }) : why('雷达图需要三个以上的指标，或者一个可以拆开看的维度');
    case 'sankey': return second ? put(`${label(main)}流向`, { dims: [first!, second], measures: [main] }) : why('桑基图需要两个维度');
    case 'heat': return put(`${label(first!)} × 时间`, { dims: [first!], measures: [main] });
    case 'goal': return derived(ds.measures[main]) ? why('目标完成率需要一个能累加的指标') : put(`各${label(first!)}目标完成率`, { dims: [first!], ...(f.target ? { measures: [f.flows.find(k => label(f.target!).includes(label(k)) || label(f.target!).includes(label(k).slice(0, 3))) ?? main], target: f.target } : { measures: [main], growth: 1.1 }) });
    case 'cross': return put('分组汇总', { dims: first ? (path(first).length > 1 ? path(first).slice(0, 3) : [first, ...(second ? [second] : [])]) : ['month'], measures: f.kpis, bar: main, ...(first && f.dims.length > 1 && { subtotal: true }) });
    case 'detail': return put('明细', { dims: [f.time, ...f.dims.slice(0, 8)], measures: f.base.slice(0, 6) });
  }
  // 接入方扩展的类型：按声明的个数凑齐
  const dims = f.dims.slice(0, t.dims?.[0] ?? 0), ms = [main, ...f.ms.filter(k => k !== main)].slice(0, Math.max(t.measures[0], Math.min(1, t.measures[1])));
  if (dims.length < (t.dims?.[0] ?? 0) || ms.length < t.measures[0] || (t.series && !series.length)) return why('这个数据集的字段不够');
  return put(t.label, { ...(dims.length && { dims }), ...(ms.length && { measures: ms }), ...(t.series && { series: series[0] }) });
}

/**
 * 按数据集生成看板内容（不含标题和目录）。
 * 排法：通栏标题写这张看板回答什么问题，指标卡一行，走势配构成或排行（8 + 4），拆解两张一行，汇总表和口径说明在最下面。
 * 标题里不写结论和数字：每个人能看的数据不同，写死的结论对别人可能是错的。
 */
export function fromTemplate(id: TemplateId, ds: Dataset): Pick<Dashboard, 'controls' | 'tabs' | 'widgets' | 'refresh'> {
  const f = fieldsOf(ds), { main, label, first, many, path, series } = f, live = ds.realtime ? { refresh: REALTIME_REFRESH } : {};
  const W = (id: string, type: string, o: Partial<WidgetDef> = {}): WidgetDef[] => { const s = starter(type, ds); return 'def' in s ? [{ ...s.def, ...o, id }] : []; };
  const text = (id: string, title: string, text: string, look: 'banner' | 'plain' | 'note'): WidgetDef => ({ id, type: 'text', title, w: 12, text, style: { look } });
  const scope = ds.realtime ? '统计范围：{{日期}}，数据随时更新' : '统计范围：{{日期}}';
  const banner = (q: string) => text('banner', '标题', `# ${q}\n${scope}`, 'banner');
  // 口径：用到的指标里有说明的，加上时点值的取法
  const noted = [...new Set([...f.kpis, main])].flatMap(k => { const m = ds.measures[k], s = m.desc ?? (m.nature === 'stock' ? '时点值，看一段时间时取最后一天' : ''); return s ? [`- **${m.label}**：${s}`] : []; });
  const note = noted.length ? [text('note', '口径说明', noted.join('\n'), 'plain')] : [];
  const tree: Control[] = f.tree ? [{ id: f.tree, kind: 'tree', levels: path(f.tree) }] : [], inTree = f.tree ? path(f.tree) : [];
  const pick = (ks: string[], n: number) => ks.filter(k => !inTree.includes(k)).slice(0, n), controls = ['date', ...tree, ...pick(series, 3)];
  const sameUnit = f.flows.find(k => f.unit(k) === f.unit(main) && !derived(ds.measures[main]) && (ds.measures[main].nature ?? 'flow') === 'flow');

  if (id === 'detail') return {
    ...live, controls: ['date', ...tree, ...pick([...series, ...f.dims.filter(k => !series.includes(k))], 4)],
    widgets: [banner(`查${ds.title}明细`), ...W('kpi', 'kpi', { measures: f.kpis.slice(0, 3) }), ...W('detail', 'detail', { h: 640 }), text('note', '说明', ['- 先用上面的条件缩小范围；表格一次显示一页，要全部数据用右上角的导出', ...noted].join('\n'), 'plain')]
  };

  // 排行和柱图看的是同一个维度时只留柱图
  const bar = W('bar', 'bar', { ...(sameUnit && { measures: [main, sameUnit] }) }), rank = many && many !== first ? W('rank', 'rank', { w: 6 }) : [];
  if (!rank.length) bar.forEach(w => { w.w = 12; });
  if (id === 'overview') {
    const side = f.pie ? W('pie', 'pie') : first && rank.length ? W('share', 'waterfall', { w: 4 }) : [];
    return { ...live, controls, widgets: [banner(ds.realtime ? `今天${label(main)}到多少了` : `${label(main)}现在怎么样，变化来自哪里`), ...W('kpi', 'kpi'), ...W('trend', 'trend', { w: side.length ? 8 : 12 }), ...side, ...bar, ...rank, ...W('cross', 'cross'), ...note] };
  }
  const A = (ws: WidgetDef[], tab: string) => ws.map(w => ({ ...w, tab })), head = (id: string, t: string) => text(id, t, `### ${t}`, 'plain');
  const stack = W('stack', 'stack', { w: f.pie ? 7 : 12, percent: true }), pie = f.pie ? W('pie', 'pie', { w: stack.length ? 5 : 12 }) : [], parts = [...stack, ...pie];
  return {
    ...live, controls, tabs: [{ id: 'analysis', title: '分析' }, { id: 'detail', title: '明细' }],
    widgets: [
      banner(first ? `不同${label(first)}的${label(main)}差在哪里` : `${label(main)}是怎么变化的`),
      ...A([
        ...W('kpi', 'kpi', { w: 3, measures: f.kpis.slice(0, 3) }), ...W('trend', 'trend', { w: 9, ...(f.line && f.ok(main, [f.line]) && { title: `各${label(f.line)}${label(main)}走势`, series: f.line }) }),
        ...(bar.length ? [head('h1', first ? `各${label(first)}差多少` : '每个月差多少'), ...bar, ...rank] : []), ...(parts.length ? [head('h2', `${label(main)}由什么组成`), ...parts] : [])
      ], 'analysis'),
      ...A([...W('cross', 'cross'), ...W('detail', 'detail', { h: 560 }), ...note], 'detail')
    ]
  };
}
