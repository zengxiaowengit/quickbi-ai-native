// 组件编辑器的计算：换类型时保留能保留的设置、字段能放进哪个位置、现在的字段适不适合某种图。不碰界面，单独测试。
import { additive, canCalc, derived, isTime, MAX_SERIES, renameWidget, seriesDims, type CalcFn, type Dataset, type TimeAgg, type WidgetDef, type WidgetStyle, type WidgetType } from '@anbi/core';

export const PREVIEW = '__preview';
type Types = Record<string, WidgetType>;
const EMPTY_LIST = ['tips', 'calc', 'filters', 'drill', 'variants', 'dims', 'lines', 'right', 'measures'] as const;

/** 去掉空值，免得校验报“不支持的属性”或空数组 */
export function prune(w: WidgetDef): WidgetDef {
  const x: Record<string, unknown> = { ...w };
  for (const k of Object.keys(x)) if (x[k] === undefined || x[k] === null || (x[k] === '' && k !== 'text')) delete x[k];
  for (const k of EMPTY_LIST) if (Array.isArray(x[k]) && !(x[k] as unknown[]).length) delete x[k];
  for (const k of ['time', 'style'] as const) if (x[k] && !Object.keys(x[k] as object).length) delete x[k];
  return x as unknown as WidgetDef;
}
export function withStyle(w: WidgetDef, patch: Partial<Record<keyof WidgetStyle, unknown>>): WidgetDef {
  const s: Record<string, unknown> = { ...w.style, ...patch };
  for (const k of Object.keys(s)) if (s[k] == null || (typeof s[k] === 'object' && !Array.isArray(s[k]) && !Object.keys(s[k] as object).length) || (Array.isArray(s[k]) && !(s[k] as unknown[]).length)) delete s[k];
  return prune({ ...w, style: s as WidgetStyle });
}

/** 字段是维度、时间还是指标 */
export const fieldKind = (ds: Dataset, k: string): 'dim' | 'measure' | 'time' => (Object.hasOwn(ds.measures, k) ? 'measure' : isTime(k) ? 'time' : 'dim');
/** 这种图能不能放这个指标：明细表一行一条记录，没法算比率和公式 */
export const measureOk = (type: string, ds: Dataset, k: string) => type !== 'detail' || !derived(ds.measures[k]);

export type SlotKey = 'dims' | 'measures' | 'series' | 'cols' | 'tips';
export interface SlotDef { key: SlotKey; label: string; hint?: string; accept: ('dim' | 'time' | 'measure')[]; min: number; max: number }
const DIM_LABEL: Record<string, [string, string?]> = {
  detail: ['显示的字段', '一行一条记录，按这里的顺序显示'], cross: ['行', '从左到右是从上级到下级'], heat: ['行', '一行一个取值'], sankey: ['流向', '从左到右，至少两层'], treemap: ['层级', '从上级到下级'],
  radar: ['对象或方面'], funnel: ['步骤', '不放维度时，按顺序放几个指标当步骤'], waterfall: ['类别', '不放维度时，按顺序放几个指标，增为正、减为负'], scatter: ['每个点是'], bar: ['横轴（类别）'], combo: ['横轴（类别）'], stack: ['横轴（类别）'], pie: ['分成哪些块'], rank: ['给谁排名'], goal: ['按什么看']
};
const MEASURE_LABEL: Record<string, [string, string?]> = {
  scatter: ['横轴、纵轴、气泡大小', '第一个是横轴，第二个是纵轴，第三个可选'], combo: ['柱和线', '点指标可以改成柱或线、左轴或右轴'], kpi: ['指标', '一个指标一张小卡'], gauge: ['看哪个数']
};
/** 这种图有哪些放字段的位置 */
export function slots(type: string, t: WidgetType): SlotDef[] {
  const out: SlotDef[] = [], add = (key: SlotKey, label: string, accept: SlotDef['accept'], min: number, max: number, hint?: string) => out.push({ key, label, accept, min, max, ...(hint && { hint }) });
  if (t.dims) add('dims', DIM_LABEL[type]?.[0] ?? '维度', t.time ? ['dim', 'time'] : ['dim'], ...t.dims, DIM_LABEL[type]?.[1]);
  if (type === 'cross') add('cols', '列', ['dim', 'time'], 0, 1, '把它的取值展开成一列一列（透视），可以放时间');
  if (t.measures[1]) add('measures', MEASURE_LABEL[type]?.[0] ?? (type === 'detail' ? '指标列' : '指标'), ['measure'], ...t.measures, MEASURE_LABEL[type]?.[1]);
  if (t.series || t.split) add('series', type === 'heat' ? '列' : type === 'radar' ? '对象' : '拆成几组', ['dim'], t.series ? 1 : 0, 1, type === 'heat' ? '不放时按时间展开' : `按它的取值拆成几条线、几种颜色，只能用取值固定、不超过 ${MAX_SERIES} 个的维度`);
  if (t.tips) add('tips', '提示里多显示', ['measure'], 0, 5, '鼠标放上去时额外显示的指标，一起查询');
  return out;
}
export const slotValue = (w: WidgetDef, k: SlotKey): string[] => (k === 'series' || k === 'cols' ? (w[k] ? [w[k]!] : []) : w[k] ?? []);
/** 把一个位置换成新的字段列表，顺带清掉不再成立的设置 */
export function setSlot(w: WidgetDef, k: SlotKey, v: string[]): WidgetDef {
  const x: WidgetDef = { ...w, [k]: k === 'series' || k === 'cols' ? v[0] : v };
  return settle(x, w);
}
/** 字段变了以后，引用它们的设置跟着收拾：排序、下钻、右轴、格式、快速计算…… */
export function settle(x: WidgetDef, old: WidgetDef = x): WidgetDef {
  const ms = x.measures ?? [], all = new Set([...ms, ...(x.variants ?? []).flatMap(v => v.measures ?? [])]), ds = x.dims ?? [], tips = x.tips?.filter(m => !all.has(m)), keep = (xs?: string[]) => xs?.filter(m => ms.includes(m));
  const n: WidgetDef = { ...x, tips, lines: keep(x.lines), right: keep(x.right), ...(x.bar && !ms.includes(x.bar) && { bar: undefined }) };
  if (n.sort && ![...ms, ...ds, ...(n.drill ?? [])].includes(n.sort.key)) delete n.sort;
  if (n.drill && n.drill[0] !== ds[0]) n.drill = old.dims?.[0] !== ds[0] ? undefined : n.drill;
  if (n.series && ds.includes(n.series)) delete n.series;
  if (n.cols && ds.includes(n.cols)) delete n.cols;
  if (n.calc) n.calc = n.calc.filter(c => !c.m || all.has(c.m));
  if (n.collapse && n.collapse >= ds.length) n.collapse = ds.length > 1 ? ds.length - 1 : undefined;
  if (n.subtotal && ds.length < 2) delete n.subtotal;
  if (n.time) n.time = Object.fromEntries(Object.entries(n.time).filter(([k]) => all.has(k) || tips?.includes(k))) as Record<string, TimeAgg>;
  const st = n.style;
  if (st?.formats || st?.rules) {
    const fm = [...all, ...(tips ?? [])], refs = new Set([...all, ...(n.calc ?? []).flatMap(c => (c.m ? [c.m] : [...all]).map(m => `${m}:${c.fn}`))]);
    return withStyle(n, { ...(st.formats && { formats: Object.fromEntries(Object.entries(st.formats).filter(([k]) => fm.includes(k))) }), ...(st.rules && { rules: st.rules.filter(r => refs.has(r.m)) }) });
  }
  return prune(n);
}

/** 点左边的字段：放进第一个收得下它的位置；一个位置只能放一个时换掉原来的。放不下返回原因 */
export function addField(w: WidgetDef, type: WidgetType, ds: Dataset, k: string): WidgetDef | string {
  const kind = fieldKind(ds, k), label = kind === 'time' ? '时间' : (ds.dims[k] ?? ds.measures[k]).label, ss = slots(w.type, type), used = ss.find(s => slotValue(w, s.key).includes(k));
  if (used) return used.min && slotValue(w, used.key).length <= used.min ? `「${used.label}」至少要 ${used.min} 个` : setSlot(w, used.key, slotValue(w, used.key).filter(x => x !== k));
  if (kind === 'measure' && !measureOk(w.type, ds, k)) return '明细表一行一条记录，不能放比率和公式指标';
  if (kind === 'measure' && ONE_AXIS.includes(w.type) && w.measures?.length && unitOf(ds, k) !== unitOf(ds, w.measures[0])) return `「${label}」和现在的指标单位不同，不能用一个坐标轴。换成组合图就能一起放`;
  if (type.grain && kind === 'time') return { ...w, grain: k as WidgetDef['grain'] };
  const can = ss.filter(s => s.accept.includes(kind) && (s.key !== 'series' || seriesDims(ds).includes(k)) && (s.key !== 'cols' || kind === 'time' || seriesDims(ds).includes(k)));
  const free = can.find(s => slotValue(w, s.key).length < s.max && !(s.key === 'series' && (w.measures?.length ?? 0) > 1));
  if (free) return setSlot(w, free.key, [...slotValue(w, free.key), k]);
  const one = can.find(s => s.max === 1);
  if (one) return setSlot(w, one.key, [k]);
  return can.length ? `「${can[0].label}」最多放 ${can[0].max} 个，先去掉一个` : `这种图放不下${kind === 'measure' ? '指标' : kind === 'time' ? '时间' : '这个维度'}「${label}」`;
}

const unitOf = (ds: Dataset, k: string) => (ds.measures[k].format === 'percent' ? '%' : ds.measures[k].unit ?? '');
/** 只有一个数值轴的图，指标单位要一样 */
const ONE_AXIS = ['trend', 'bar', 'waterfall'];
/** 要把各类别加起来的图，指标必须能相加 */
const SUMS = ['stack', 'pie', 'treemap', 'sankey'];
/** 要么一个维度加一个指标，要么不放维度、放几个指标当步骤 */
const STEPS = ['funnel', 'waterfall'];
/** 按图的要求挑指标：先用现在的，不够的从数据集里补 */
function pickMeasures(w: WidgetDef, type: string, t: WidgetType, ds: Dataset, split: boolean): string[] {
  const own = (k: string) => Object.hasOwn(ds.measures, k), sum = SUMS.includes(type) || (type === 'area' && split) || (type === 'waterfall' && !!w.dims?.length), [min, max] = t.measures;
  const ok = (k: string) => own(k) && measureOk(type, ds, k) && (!sum || additive(ds.measures[k])) && (type !== 'goal' || !!w.target || !derived(ds.measures[k])), all = Object.keys(ds.measures).filter(ok), out = (w.measures ?? []).filter(ok);
  const one = t.series || split || (STEPS.includes(type) && !!w.dims?.length), hi = one ? 1 : max, lo = one ? min : STEPS.includes(type) ? 2 : type === 'radar' ? 3 : min;
  // 组合图左右两个轴，最多两种单位
  const units = type === 'combo' ? 2 : ONE_AXIS.includes(type) ? 1 : 99, res: string[] = [], fits = (k: string) => new Set([...res, k].map(x => unitOf(ds, x))).size <= units;
  for (const k of out) if (res.length < hi && fits(k)) res.push(k);
  for (const k of all) if (res.length < lo && !res.includes(k) && fits(k)) res.push(k);
  return res;
}

/** 换类型：能用的设置都留着，不支持的去掉，缺的字段自动补上，换完马上能看到图 */
export function toType(w: WidgetDef, type: string, types: Types, ds: Dataset): WidgetDef {
  const t = types[type], x: WidgetDef = { ...w, type }, series = seriesDims(ds), dimKeys = Object.keys(ds.dims), [dmin, dmax] = t.dims ?? [0, 0], [mmin, mmax] = t.measures;
  // 时间：趋势图自己带时间轴，柱图要放进横轴
  const dims = (w.dims ?? []).filter(k => (Object.hasOwn(ds.dims, k) || isTime(k)) && (t.time || !isTime(k)));
  x.dims = dims.slice(0, dmax);
  for (const k of dimKeys) if (x.dims.length < dmin && !x.dims.includes(k)) x.dims.push(k);
  const split = [w.series, w.cols].find(k => k && series.includes(k) && !x.dims!.includes(k));
  if (t.series) x.series = split ?? series.find(k => !x.dims!.includes(k)); else if (t.split && split && (w.measures?.length ?? 0) <= 1) x.series = split; else delete x.series;
  if (!['goal', 'gauge'].includes(type)) { delete x.target; delete x.growth; }
  x.measures = pickMeasures(x, type, t, ds, !!x.series);
  if (type === 'detail' && !x.dims.length && !x.measures.length) { x.dims = dimKeys.slice(0, 4); x.measures = Object.keys(ds.measures).filter(m => measureOk(type, ds, m)).slice(0, 3); }
  if (type === 'cross') { if (w.cols ?? split) x.cols = w.cols && !x.dims.includes(w.cols) ? w.cols : split; } else for (const k of ['cols', 'bar', 'subtotal', 'collapse'] as const) delete x[k];
  if (!['cross', 'detail'].includes(type)) delete x.freeze;
  if (!t.tips) delete x.tips;
  if (!t.top) delete x.top;
  if (!t.top || (type !== 'rank' && !x.top)) delete x.other;
  if (!t.grain) delete x.grain;
  if (type !== 'trend') delete x.lastYear;
  if (type !== 'combo') { delete x.lines; delete x.right; }
  if (!['bar', 'stack'].includes(type)) delete x.horizontal;
  if (type !== 'stack' && (type !== 'area' || !x.series)) delete x.percent;
  if (type !== 'pie') delete x.rose;
  if (type !== 'text') delete x.text;
  if (type !== 'web') delete x.url;
  x.calc = w.calc?.filter(c => t.calc?.includes(c.fn));
  if (x.drill && dmax !== 1) delete x.drill;
  if (x.variants && (t.still || x.variants.some(v => (v.measures && (v.measures.length < mmin || v.measures.length > mmax)) || (v.dims && (v.dims.length < dmin || v.dims.length > dmax))))) delete x.variants;
  if (w.style) { const ok = new Set<string>(['note', 'formats', 'names', 'look', ...(t.styles ?? [])]); x.style = Object.fromEntries(Object.entries(w.style).filter(([k]) => ok.has(k))) as WidgetStyle; }
  // 文字默认不带卡片和标题；换成图时去掉文字的外观
  if (w.type !== type && (type === 'text' || w.type === 'text')) x.style = { ...x.style, look: type === 'text' ? 'plain' : undefined };
  if (t.still) for (const k of ['sort', 'filters', 'time', 'link', 'jump', 'href', 'drill'] as const) delete x[k];
  return settle(x, w);
}
/** 换数据集：按对应关系（旧字段 → 新字段，没有的是对不上）改名，对不上的字段从组件里去掉，缺的补上 */
export function fitDataset(w: WidgetDef, map: Record<string, string | null | undefined>, types: Types, to: Dataset): WidgetDef {
  const n = renameWidget(w, k => (Object.hasOwn(map, k) ? map[k] ?? '' : k)), ok = (k?: string) => !!k && (isTime(k) || Object.hasOwn(to.dims, k) || Object.hasOwn(to.measures, k)), m = (k: string) => Object.hasOwn(to.measures, k);
  const vs = n.variants?.map(v => ({ ...v, ...(v.dims && { dims: v.dims.filter(ok) }), ...(v.measures && { measures: v.measures.filter(m) }) })).filter(v => v.dims?.length !== 0 && v.measures?.length !== 0);
  const own = (o?: Record<string, unknown>) => o && Object.fromEntries(Object.entries(o).filter(([k]) => ok(k)));
  const x: WidgetDef = {
    ...n, tips: n.tips?.filter(m), filters: n.filters?.filter(f => ok(f.field)), calc: n.calc?.filter(c => c.m === undefined || m(c.m)), variants: vs && vs.length > 1 ? vs : undefined, target: n.target && m(n.target) ? n.target : undefined,
    drill: n.drill?.every(ok) ? n.drill : undefined, series: ok(n.series) ? n.series : undefined, cols: ok(n.cols) ? n.cols : undefined, time: own(n.time) as Record<string, TimeAgg> | undefined, text: n.text?.replace(/\{\{(:\w+)?\}\}/g, '—'), href: n.href?.includes('{}') ? undefined : n.href,
    ...(n.style && { style: { ...n.style, names: own(n.style.names) as Record<string, string> | undefined, formats: own(n.style.formats) as WidgetStyle['formats'] } })
  };
  return toType(x, w.type, types, to);
}
/** 换过来又换回去时，把中间因为放不下而去掉的设置找回来。before 是换之前的样子 */
export function restore(w: WidgetDef, before: WidgetDef): WidgetDef {
  const out: WidgetDef = { ...before, ...w, style: { ...before.style, ...w.style } };
  for (const k of ['dims', 'measures', 'calc', 'tips'] as const) { const a = before[k] as unknown[] | undefined, b = (w[k] ?? []) as unknown[]; if (a && b.every((v, i) => JSON.stringify(v) === JSON.stringify(a[i]))) (out as unknown as Record<string, unknown>)[k] = a; }
  return out;
}

export interface Fit { state: 'ok' | 'fill' | 'drop' | 'no'; text: string }
/** 现在的字段用这种图合不合适，类型选择里显示 */
export function fitType(w: WidgetDef, type: string, types: Types, ds: Dataset): Fit {
  const t = types[type];
  if (t.still) return { state: 'ok', text: '不用选字段' };
  if (t.series && !seriesDims(ds).some(s => !(w.dims ?? []).includes(s) || Object.keys(ds.dims).length > 1)) return { state: 'no', text: `要有取值固定、不超过 ${MAX_SERIES} 个的维度才能用` };
  if (Object.keys(ds.dims).length < (t.dims?.[0] ?? 0)) return { state: 'no', text: `要有 ${t.dims![0]} 个维度` };
  const n = toType(w, type, types, ds), least = type === 'radar' && !n.series ? 3 : STEPS.includes(type) && !n.dims ? 2 : t.measures[0];
  if ((n.measures?.length ?? 0) < least) return { state: 'no', text: SUMS.includes(type) ? '要有能相加的指标' : `要有 ${least} 个${ONE_AXIS.includes(type) ? '单位相同的' : ''}指标` };
  const diff = (a: string[] = [], b: string[] = []) => a.filter(k => !b.includes(k)).length, d = [...(w.dims ?? []), ...(w.series ? [w.series] : []), ...(w.cols ? [w.cols] : [])], nd = [...(n.dims ?? []), ...(n.series ? [n.series] : []), ...(n.cols ? [n.cols] : [])];
  const lost = [[diff(d, nd), '维度'], [diff(w.measures, n.measures), '指标']] as const, more = [[diff(nd, d), '维度'], [diff(n.measures, w.measures), '指标']] as const;
  const say = (xs: typeof lost | typeof more) => xs.filter(([c]) => c).map(([c, k]) => `${c} 个${k}`).join('、');
  if (say(more)) return { state: 'fill', text: `会补上 ${say(more)}` };
  if (say(lost)) return { state: 'drop', text: `放不下 ${say(lost)}` };
  return { state: 'ok', text: '现在的字段正好能用' };
}

/** 没有起标题时，按字段自动起一个 */
export function autoTitle(w: WidgetDef, ds: Dataset): string {
  const name = (k?: string) => (k ? w.style?.names?.[k] ?? ds.dims[k]?.label ?? ds.measures[k]?.label ?? '' : ''), m = (w.measures ?? []).slice(0, 2).map(name).join('、'), d = name(w.dims?.find(k => !isTime(k))), by = w.series ? `（按${name(w.series)}）` : '';
  if (w.type === 'text') return '文字';
  if (w.type === 'web') return '网页';
  if (w.type === 'kpi') return (w.measures?.length ?? 0) > 1 ? '核心指标' : m;
  if (w.type === 'detail') return '明细';
  if (w.type === 'trend' || w.type === 'area') return `${m}走势${by}`;
  return ((w.type === 'pie' ? `${d}${m}占比` : w.type === 'rank' ? `${d}${m}排行` : w.type === 'goal' ? `${d}目标完成率` : w.type === 'heat' ? `${d}${m}分布` : d ? `各${d}${m}` : m) + by).slice(0, 40) || '新组件';
}

/** 多天怎么合并的说明 */
export const TIME_AGG_DESC: Record<TimeAgg, string> = {
  sum: '把每天的数加起来，适合成交额、开户数', avg: '每天的数加起来除以天数，适合日均权益', end: '用时间段里最后一天的数，适合期末权益、保证金', begin: '用时间段里第一天的数', max: '用每天的数里最大的', min: '用每天的数里最小的', days: '数一数有几天有数据'
};
export const CALC_DESC: Record<CalcFn, [string, string]> = {
  share: ['占比', '每一项占合计的百分之几'], cum: ['累计', '从第一项加到这一项'], rank: ['排名', '从大到小排第几'], yoy: ['同比', '和去年同一段时间比'], pop: ['环比', '和紧挨着的上一段时间比'], ytd: ['年累计', '从当年 1 月 1 日加到这一天'], mtd: ['月累计', '从当月 1 日加到这一天'], roll: ['近几期', '每个点是最近几期的合计']
};
/** 这个快速计算对组件里的指标能不能用；不能用时说明原因 */
export function calcOff(w: WidgetDef, ds: Dataset, fn: CalcFn): string {
  const ms = w.measures ?? [];
  if (!ms.length || ms.some(m => canCalc(ds.measures[m], fn, w.time?.[m]))) return '';
  return fn === 'share' ? '比率、不能相加的指标算不了占比' : ms.every(m => additive(ds.measures[m])) ? '期末、日均这类数不能跨时间相加' : '比率、不能相加的指标算不了累计';
}
