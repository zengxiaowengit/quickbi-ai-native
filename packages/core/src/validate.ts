// 配置校验：浏览器里的引擎和配置服务用同一份规则。服务端在每次提交前校验完整配置，不信任客户端。
// 错误信息会列出可用的取值，人能看懂，AI 也能据此自我修正。
import { PALETTE_NAMES } from './color';
import { expandControl, inScope, type PlacedControl } from './controls';
import { defaultWidth, MAX_H, MIN_H } from './layout';
import { additive, additiveOverTime, derived, NATURE_NAME, refsOf, TIME_AGG_NAME } from './measure';
import { checkSettings } from './settings';
import { boardOf, checkSpace } from './space';
import { checkSql } from './sql-check';
import type { BIConfig, CalcFn, Control, Dashboard, Dataset, Filter, Grain, MeasureDef, MenuGroup, TimeAgg, WidgetDef } from './types';
import { clone, fail, isDate, list, PRESETS } from './util';
import { CALC_NAME, type WidgetType } from './widgets';

export const TIME_DIMS: Record<Grain, { label: string }> = {
  minute: { label: '分钟' }, hour: { label: '小时' }, day: { label: '日期' }, week: { label: '周' }, month: { label: '月份' }, quarter: { label: '季度' }, year: { label: '年份' }
};
export const isTime = (k: unknown): k is Grain => typeof k === 'string' && Object.hasOwn(TIME_DIMS, k);
/** 数据集能用的时间粒度：有时间列才有小时、分钟；按月的表从月开始 */
export const grainsOf = (ds: Dataset): Grain[] => (Object.keys(TIME_DIMS) as Grain[]).filter(g =>
  g === 'minute' || g === 'hour' ? !!ds.timeField : g === 'day' || g === 'week' ? ds.timeGrain !== 'month' : true);
export const WIDGET_KEYS = [
  'id', 'type', 'title', 'dataset', 'tab', 'x', 'y', 'w', 'h', 'dims', 'measures', 'series', 'cols', 'drill', 'link', 'jump', 'href', 'sort', 'top', 'other', 'target', 'growth', 'lastYear', 'lines', 'right',
  'percent', 'horizontal', 'rose', 'bar', 'subtotal', 'collapse', 'freeze', 'filters', 'range', 'grain', 'time', 'tips', 'calc', 'style', 'variants', 'text', 'url'
] as const;
export const STYLE_KEYS = ['note', 'labels', 'legend', 'smooth', 'spread', 'scroll', 'ref', 'colors', 'formats', 'rules', 'axis', 'zoom', 'marks', 'names', 'look'] as const;
/** 系列 / 列维度的取值上限：分类色只有这么多档，再多就分辨不清 */
export const MAX_SERIES = 8;
export const MAX_WIDGETS = 100;
export const MAX_TABS = 12;
export const MAX_CONTROLS = 12;
export const ID_RE = /^[A-Za-z][\w-]{0,31}$/;
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
/** 物理列名可以比字段 key 长 */
const COLUMN_RE = /^[A-Za-z_]\w{0,63}$/;
/** 表名：表、库.表，或者外部数据目录里的 目录.库.表 */
export const TABLE_RE = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*){0,2}$/;

/** 校验时需要的上下文：组件类型和整份配置（数据集、跳转目标都从这里找） */
interface Catalog { types: Record<string, WidgetType>; conf: BIConfig }

export const datasetOf = (conf: BIConfig, id: string): Dataset =>
  Object.hasOwn(conf.datasets, id) ? conf.datasets[id] : fail(`没有数据集 ${id}。可用：${list(Object.keys(conf.datasets))}`);
/** 数据集维度 + 自带的时间维度 */
export const dimsOf = (ds: Dataset): Record<string, { label: string }> => ({ ...ds.dims, ...Object.fromEntries(grainsOf(ds).map(g => [g, TIME_DIMS[g]])) });
/** 可以作为系列 / 列维度的字段：声明了固定取值且不超过 MAX_SERIES 个 */
export const seriesDims = (ds: Dataset) => Object.entries(ds.dims).filter(([, d]) => d.values && d.values.length <= MAX_SERIES).map(([k]) => k);
/** 指标能不能做这种快速计算：占比要能跨类别相加；累计、年累计、月累计、近 N 期要能跨时间相加；比率和公式由分子分母重算，占比和累计都不行 */
export const canCalc = (m: MeasureDef | undefined, fn: CalcFn, time?: TimeAgg) => (fn === 'share' ? additive(m) : ['cum', 'ytd', 'mtd', 'roll'].includes(fn) ? additiveOverTime(m, time) : !!m);
/** 要把多行加起来的快速计算 */
const CALC_SUM = new Set(['share', 'cum', 'ytd', 'mtd', 'roll']);
const typesWith = (types: Record<string, WidgetType>, f: (t: WidgetType) => boolean) => Object.entries(types).filter(([, t]) => f(t)).map(([k]) => k).join('、');
const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const optText = (v: unknown, max: number) => v == null || (typeof v === 'string' && v.length <= max);

// ———————————————————— 数据集 ————————————————————

export function checkDataset(ds: Dataset, key = ds?.id): Dataset {
  if (!ds || typeof ds !== 'object') fail('数据集应为对象');
  const at = `数据集 ${ds.id || key}`;
  if (!ID_RE.test(ds.id ?? '')) fail(`${at}的 id 只能用字母开头的英文、数字、下划线、短横线，最长 32 位`);
  if (key && ds.id !== key) fail(`${at}的 id 和文档键 ${key} 不一致`);
  if (!text(ds.title, 30)) fail(`${at}需要 1–30 字的 title`);
  if (!optText(ds.desc, 200)) fail(`${at}的 desc 最多 200 字`);
  if (!optText(ds.owner, 40)) fail(`${at}的 owner 最多 40 字`);
  if (ds.view != null && ds.view !== 'each' && ds.view !== 'same') fail(`${at}的 view（看数方式）只能是 each（各看各的）或 same（大家看一样的）`);
  if (ds.view !== 'same') { delete ds.view; delete ds.viewBy; delete ds.viewAt; }
  if (!!ds.table === !!ds.sql) fail(`${at}要么写 table（库名.表名），要么写 sql（一条 SELECT），两者必须且只能有一个`);
  if (ds.table && !TABLE_RE.test(ds.table)) fail(`${at}的 table 应为 库名.表名（湖上的表写 目录.库名.表名），只能用字母、数字、下划线`);
  if (ds.sql) {
    if (typeof ds.sql !== 'string' || ds.sql.length > 20_000) fail(`${at}的 sql 最多 20000 字`);
    let info: ReturnType<typeof checkSql>;
    try { info = checkSql(ds.sql); } catch (e) { fail(`${at}的 SQL：${(e as Error).message}`); }
    if (!info!.star) {
      const has = new Set(info!.columns.map(c => c.toLowerCase())), miss = (c: string | undefined) => c && !has.has(c.toLowerCase());
      const lost = [...new Set([ds.dateField, ds.timeField, ds.rowKey?.field, ...Object.entries(ds.dims ?? {}).map(([k, d]) => d?.column ?? k), ...Object.entries(ds.measures ?? {}).filter(([, m]) => !m?.ratio && !m?.expr).map(([k, m]) => m?.column ?? k)].filter(miss))];
      if (lost.length) fail(`${at}的 SQL 没有输出这些列：${lost.join('、')}。输出了：${info!.columns.join('、')}`);
    }
  }
  if (!COLUMN_RE.test(ds.dateField ?? '')) fail(`${at}需要 dateField（DATE 类型的日期列名）`);
  if (ds.timeField != null && !COLUMN_RE.test(ds.timeField)) fail(`${at}的 timeField 应为 DATETIME 类型的列名`);
  if (ds.timeGrain != null && ds.timeGrain !== 'day' && ds.timeGrain !== 'month') fail(`${at}的 timeGrain 只能是 day 或 month`);
  if (ds.timeGrain === 'month' && ds.timeField) fail(`${at}按月的表不能再设 timeField`);
  if (ds.realtime != null && typeof ds.realtime !== 'boolean') fail(`${at}的 realtime 应为 true / false`);
  if (!ds.dims || typeof ds.dims !== 'object' || !ds.measures || typeof ds.measures !== 'object') fail(`${at}需要 dims 和 measures 对象`);
  const dk = Object.keys(ds.dims), mk = Object.keys(ds.measures);
  if (!mk.length) fail(`${at}至少需要一个指标`);
  if (dk.length + mk.length > 200) fail(`${at}的字段不能超过 200 个`);
  if (ds.rowKey != null && !(COLUMN_RE.test(ds.rowKey.field ?? '') && text(ds.rowKey.label, 20))) fail(`${at}的 rowKey 应为 { field: 列名, label: 名称 }`);
  if (ds.grain != null && !(Array.isArray(ds.grain) && ds.grain.every(k => Object.hasOwn(ds.dims, k)) && new Set(ds.grain).size === ds.grain.length)) fail(`${at}的 grain（表的粒度）应为维度 key 的数组。可用：${list(dk)}`);
  if (ds.detail != null && !(Array.isArray(ds.detail) && ds.detail.length <= 40 && ds.detail.every(k => isTime(k) || Object.hasOwn(ds.dims, k) || (Object.hasOwn(ds.measures, k) && !derived(ds.measures[k]))))) fail(`${at}的 detail 应为维度或普通指标的 key`);
  for (const [k, d] of Object.entries(ds.dims)) {
    if (!FIELD_RE.test(k)) fail(`${at}的维度 ${k}：字段 key 只能用字母开头的英文、数字、下划线`);
    if (isTime(k)) fail(`${at}的维度不能叫 ${k}，时间维度由 dateField 自动提供`);
    if (!d || !text(d.label, 20)) fail(`${at}的维度 ${k} 需要 1–20 字的 label`);
    if (d.column != null && !COLUMN_RE.test(d.column)) fail(`${at}的维度 ${k} 的 column 不是合法列名`);
    if (d.values != null && !(Array.isArray(d.values) && d.values.length && d.values.length <= 200 && d.values.every(v => typeof v === 'string' && v) && new Set(d.values).size === d.values.length))
      fail(`${at}的维度 ${k} 的 values 应为 1–200 个不重复的字符串`);
    if (!optText(d.desc, 200)) fail(`${at}的维度 ${k} 的 desc 最多 200 字`);
    if (d.type != null && !['string', 'number', 'date'].includes(d.type)) fail(`${at}的维度 ${k} 的 type 只能是 string、number、date`);
    if (d.dict != null && !(typeof d.dict === 'string' && /^[\w.:-]{1,64}$/.test(d.dict))) fail(`${at}的维度 ${k} 的 dict 应为平台字典编码`);
    if (d.codes != null) {
      if (d.dict) fail(`${at}的维度 ${k} 只能用 dict 或 codes 其中一个`);
      const cs = typeof d.codes === 'object' && !Array.isArray(d.codes) ? Object.entries(d.codes) : [];
      if (!cs.length || cs.length > 500 || cs.some(([, v]) => typeof v !== 'string' || !v)) fail(`${at}的维度 ${k} 的 codes 应为 { 编码: 名称 }，1–500 项`);
    }
    if (d.parent != null) {
      const seen = new Set([k]);
      for (let p: string | undefined = d.parent; p; p = ds.dims[p]?.parent) {
        if (!Object.hasOwn(ds.dims, p)) fail(`${at}的维度 ${k} 的上级 ${p} 不存在`);
        if (seen.has(p)) fail(`${at}的维度 ${k} 的上级形成了循环`);
        seen.add(p);
      }
    }
  }
  for (const [k, m] of Object.entries(ds.measures)) {
    if (!FIELD_RE.test(k)) fail(`${at}的指标 ${k}：字段 key 只能用字母开头的英文、数字、下划线`);
    if (Object.hasOwn(ds.dims, k) || isTime(k)) fail(`${at}的 ${k} 同时是维度和指标`);
    if (!m || !text(m.label, 20)) fail(`${at}的指标 ${k} 需要 1–20 字的 label`);
    if (m.column != null && !COLUMN_RE.test(m.column)) fail(`${at}的指标 ${k} 的 column 不是合法列名`);
    if (m.agg != null && !['sum', 'count', 'distinct', 'max', 'min', 'avg'].includes(m.agg)) fail(`${at}的指标 ${k} 的 agg 只能是 sum、count、distinct、max、min、avg`);
    if (m.sketch != null && !(m.agg === 'distinct' && (m.sketch === 'bitmap' || m.sketch === 'hll'))) fail(`${at}的指标 ${k} 的 sketch 只能是 bitmap 或 hll，而且只用于去重计数（agg: distinct）`);
    if (m.nature != null && !Object.hasOwn(NATURE_NAME, m.nature)) fail(`${at}的指标 ${k} 的 nature 只能是 flow（发生额）、stock（时点值）、rate（比率、价格）`);
    if (m.time != null && !Object.hasOwn(TIME_AGG_NAME, m.time)) fail(`${at}的指标 ${k} 的 time（多天怎么合并）只能是 ${Object.keys(TIME_AGG_NAME).join('、')}`);
    if (m.additive != null && typeof m.additive !== 'boolean') fail(`${at}的指标 ${k} 的 additive 应为 true / false`);
    if (m.format != null && m.format !== 'number' && m.format !== 'percent') fail(`${at}的指标 ${k} 的 format 只能是 number 或 percent`);
    if (m.decimals != null && !(Number.isInteger(m.decimals) && m.decimals >= 0 && m.decimals <= 6)) fail(`${at}的指标 ${k} 的 decimals 应为 0–6 的整数`);
    if (!optText(m.unit, 10) || !optText(m.desc, 200)) fail(`${at}的指标 ${k} 的 unit 最多 10 字、desc 最多 200 字`);
    if (m.ratio != null || m.expr != null) {
      const kind = m.ratio ? '比率' : '公式';
      if (m.ratio && m.expr) fail(`${at}的指标 ${k} 只能用 ratio 或 expr 其中一个`);
      if (m.ratio && (!Array.isArray(m.ratio) || m.ratio.length !== 2)) fail(`${at}的比率指标 ${k} 的 ratio 应为 [分子, 分母]`);
      if (m.expr != null && (typeof m.expr !== 'string' || m.expr.length > 300)) fail(`${at}的公式指标 ${k} 的 expr 最多 300 字`);
      let refs: string[];
      try { refs = refsOf(m); } catch (e) { fail(`${at}的指标 ${k}：${(e as Error).message}`); }
      if (!refs!.length) fail(`${at}的公式指标 ${k} 至少要引用一个指标`);
      const bad = refs!.filter(x => !Object.hasOwn(ds.measures, x));
      if (bad.length) fail(`${at}的${kind}指标 ${k} 引用了不存在的指标 ${bad.join('、')}。可用：${list(mk.filter(x => x !== k))}`);
      const walk = (x: string, path: string[]): void => { if (path.includes(x)) fail(`${at}的指标 ${[...path, x].join(' → ')} 互相引用，形成了循环`); for (const y of refsOf(ds.measures[x])) walk(y, [...path, x]); };
      walk(k, []);
      if (m.agg || m.column || m.sketch || m.nature || m.time || m.additive != null) fail(`${at}的${kind}指标 ${k} 由其他指标计算，不能再设 agg、column、nature、time、additive`);
    }
  }
  return ds;
}

// ———————————————————— 组件 ————————————————————

/** 校验一个筛选条件。measures：允许按指标的数值范围筛选 */
export function checkFilterDef(f: Filter, ds: Dataset, at: string, measures = false) {
  if (!f || typeof f !== 'object') fail(`${at}的筛选应为对象`);
  const op = f.op ?? 'in', isM = Object.hasOwn(ds.measures, f.field ?? '');
  if (op === 'tree') {
    if (!Array.isArray(f.levels) || !f.levels.length || f.levels.some(l => !Object.hasOwn(ds.dims, l))) fail(`${at}的树形筛选需要 levels（从上到下的维度）`);
    if (!Array.isArray(f.paths) || f.paths.some(p => !Array.isArray(p) || !p.length || p.length > f.levels!.length || p.some(v => typeof v !== 'string'))) fail(`${at}的树形筛选需要 paths，如 [["华东"], ["华南", "广东"]]`);
    return;
  }
  if (!Object.hasOwn(ds.dims, f.field ?? '') && !isTime(f.field) && !(isM && measures)) fail(`${at}的筛选字段 ${f.field} 不存在。可用：${list(Object.keys(ds.dims))}${measures ? `；按数值范围还可以用指标 ${list(Object.keys(ds.measures))}` : ''}`);
  if (op === 'range') {
    if (![f.min, f.max].some(v => v != null) || [f.min, f.max].some(v => v != null && !(typeof v === 'number' && isFinite(v)))) fail(`${at}的数值范围筛选需要 min、max（数字，至少一个）`);
    return;
  }
  if (isM) fail(`${at}的${ds.measures[f.field].label}是指标，只能用 op: "range" 按数值范围筛选`);
  if (!['in', 'not', 'contains'].includes(op)) fail(`${at}的筛选 op 只能是 in、not、contains、range、tree`);
  if (!Array.isArray(f.values) || !f.values.length || f.values.length > 1000 || f.values.some(v => typeof v !== 'string')) fail(`${at}的筛选 ${f.field} 需要 1–1000 个字符串取值`);
  const known = op === 'contains' ? undefined : ds.dims[f.field]?.values, bad = known ? f.values.filter(v => !known.includes(v)) : [];
  if (bad.length) fail(`${at}的筛选：${ds.dims[f.field].label}没有取值 ${bad.join('、')}。可用：${list(known!)}`);
}

/** 校验组件定义并做少量规整（如 w 取整）。会修改传入的对象，需要时先 clone。dsId 是看板的默认数据集 */
export function checkWidget(w: WidgetDef, cat: Catalog, dsId: string): WidgetDef {
  if (!w || typeof w !== 'object' || Array.isArray(w)) fail('组件定义应为对象');
  const { types, conf } = cat, ds = datasetOf(conf, w.dataset ?? dsId), dims = dimsOf(ds), at = `组件「${w.title || w.id || w.type}」`;
  if (w.dataset === dsId) delete w.dataset;
  const t = Object.hasOwn(types, w.type) ? types[w.type] : fail(`${at}的 type 必须是：${Object.keys(types).join('、')}`);
  const bad = Object.keys(w).filter(k => !(WIDGET_KEYS as readonly string[]).includes(k));
  if (bad.length) fail(`${at}有不支持的属性：${bad.join('、')}。可用：${WIDGET_KEYS.join('、')}`);
  if (!text(w.title, 40)) fail(`${at}需要 1–40 字的 title`);
  w.w = Math.round((w.w || defaultWidth(w.type, types)) * 2) / 2;
  if (!(w.w >= 1 && w.w <= 12)) fail(`${at}的 w 必须在 1–12（12 栅格，可以是 0.5 的倍数）`);
  if (w.h != null) { w.h = Math.round(w.h / 8) * 8; if (!(w.h >= MIN_H && w.h <= MAX_H)) fail(`${at}的 h（像素高度，含标题）必须在 ${MIN_H}–${MAX_H}`); }
  if ((w.x == null) !== (w.y == null)) fail(`${at}的 x、y 要一起给；都不给就自动排`);
  if (w.x != null) {
    w.x = Math.round(w.x * 2) / 2; w.y = Math.round(w.y! / 8) * 8;
    if (!(w.x >= 0 && w.x + w.w <= 12)) fail(`${at}超出画布：x + w 不能大于 12`);
    if (!(w.y >= 0 && w.y <= 100_000)) fail(`${at}的 y（距顶部的像素）不正确`);
  }
  if (w.variants && !(Array.isArray(w.variants) && w.variants.length && w.variants.length <= 8 && w.variants.every(v => v && text(v.name, 12)))) fail(`${at}的 variants 为 1–8 个页签，每项都要有 12 字以内的 name`);
  const series = seriesDims(ds);
  for (const v of w.variants ?? [{ name: '' }]) {
    const bv = Object.keys(v).filter(k => !['name', 'dims', 'measures'].includes(k));
    if (bv.length) fail(`${at}的页签只能覆盖 dims、measures，不支持：${bv.join('、')}`);
    const e = { ...w, ...v } as WidgetDef, d = e.dims ?? [], m = e.measures ?? [];
    if (!Array.isArray(d) || !Array.isArray(m)) fail(`${at}的 dims、measures 应为数组`);
    const x = d.filter(f => !Object.hasOwn(dims, f)); if (x.length) fail(`${at}的维度 ${x.join('、')} 不存在。可用：${list(Object.keys(dims))}`);
    const y = m.filter(f => !Object.hasOwn(ds.measures, f)); if (y.length) fail(`${at}的指标 ${y.join('、')} 不存在。可用：${list(Object.keys(ds.measures))}`);
    if (new Set(d).size < d.length || new Set(m).size < m.length) fail(`${at}的维度或指标有重复`);
    const [a, b] = t.dims ?? [0, 0];
    if (!b && d.length) fail(`${at}（${w.type}）不用写 dims${t.grain ? '，横轴就是时间；要按月看写 grain: month' : ''}`);
    if (d.length < a || d.length > b) fail(`${at}（${w.type}）需要 ${a === b ? a : `${a}–${b}`} 个维度`);
    if (m.length < t.measures[0] || m.length > t.measures[1]) fail(`${at}（${w.type}）需要 ${t.measures[0] === t.measures[1] ? t.measures[0] : t.measures.join('–')} 个指标`);
    if ((t.series || (t.split && e.series)) && !series.includes(e.series!)) fail(`${at}需要 series，可用：${series.join('、') || '（数据集没有声明固定取值的维度）'}`);
    if (e.series && m.length > 1) fail(`${at}拆系列（series）时只能有一个指标`);
    if (!t.time && d.some(isTime)) fail(`${at}（${w.type}）不能用时间维度。按时间看用 trend、area、bar、combo、heat、cross`);
    if ((e.series && d.includes(e.series)) || (e.cols && d.includes(e.cols))) fail(`${at}的 series / cols 不能和 dims 重复`);
    t.check?.(e, { ds, at });
  }
  checkExtras(w, t, cat, ds, at);
  if (w.series && !t.series && !t.split) fail(`${at}（${w.type}）不支持 series`);
  if (w.cols && (w.type !== 'cross' || (!series.includes(w.cols) && !isTime(w.cols)))) fail(`${at}的 cols 只用于交叉表，可用：${series.join('、')}，或时间维度`);
  if (w.drill && (!Array.isArray(w.drill) || w.drill.length < 2 || w.drill.some(f => !ds.dims[f]) || w.drill[0] !== w.dims?.[0] || new Set(w.drill).size < w.drill.length || w.variants?.some(v => v.dims))) fail(`${at}的 drill 要从 dims[0] 开始，逐级列出至少两个非时间维度，且页签不能改 dims`);
  if (w.bar && !w.measures?.includes(w.bar)) fail(`${at}的 bar 必须是 measures 之一`);
  if (w.jump && !Object.hasOwn(conf.dashboards, w.jump)) fail(`${at}的 jump 看板 ${w.jump} 不存在。可用：${list(Object.keys(conf.dashboards))}`);
  if (w.href != null) {
    if (typeof w.href !== 'string' || w.href.length > 500 || !/^https?:\/\/[^\s{}]+/.test(w.href)) fail(`${at}的 href 应为 http(s) 地址，可以带 {字段}，如 https://crm.example.com/c/{cust_id}`);
    const x = [...w.href.matchAll(/\{([^}]*)\}/g)].map(m => m[1]).filter(k => !Object.hasOwn(dims, k) && !Object.hasOwn(ds.measures, k)); if (x.length) fail(`${at}的 href 里的字段 ${x.join('、')} 不存在。可用：${list(Object.keys(dims))}`);
    if (w.jump) fail(`${at}的 jump（跳到看板）和 href（打开外部页面）只能用一个`);
  }
  if (w.top != null && !(Number.isInteger(w.top) && w.top >= 1 && w.top <= 100)) fail(`${at}的 top 应为 1–100 的整数`);
  if (w.top != null && !t.top) fail(`${at}（${w.type}）不支持 top，支持的类型：${typesWith(types, x => !!x.top)}`);
  if (w.other && !w.top && w.type !== 'rank') fail(`${at}的 other 需要和 top 一起用`);
  if (w.growth != null && !(w.growth > 0 && w.growth < 10)) fail(`${at}的 growth 应在 0–10 之间`);
  if (w.target != null) {
    if (w.type !== 'goal' && w.type !== 'gauge') fail(`${at}的 target 只用于目标完成率（goal）和仪表盘（gauge）`);
    if (!Object.hasOwn(ds.measures, w.target)) fail(`${at}的目标指标 ${w.target} 不存在。可用：${list(Object.keys(ds.measures))}`);
  }
  for (const k of ['lines', 'right'] as const) if (w[k] != null && (w.type !== 'combo' || !Array.isArray(w[k]) || w[k]!.some(x => !w.measures?.includes(x)))) fail(`${at}的 ${k} 只用于组合图（combo），应为 measures 里的指标`);
  if (w.sort != null) {
    const ok = [...(w.measures ?? []), ...(w.dims ?? []), ...(w.drill ?? [])];
    if (typeof w.sort !== 'object' || !ok.includes(w.sort.key) || typeof w.sort.desc !== 'boolean') fail(`${at}的 sort 应为 { key: 字段, desc: 是否降序 }。可用字段：${ok.join('、')}`);
  }
  if (w.range != null) {
    const r = w.range as { preset?: string; from?: string; to?: string };
    if (!(r.preset ? Object.hasOwn(PRESETS, r.preset) : isDate(r.from) && isDate(r.to) && r.from <= r.to)) fail(`${at}的 range 应为 { preset } 或 { from, to }。preset 可用：${Object.keys(PRESETS).join('、')}`);
  }
  if (w.grain != null && !(t.grain && grainsOf(ds).includes(w.grain))) fail(t.grain ? `${at}的 grain 只能是 ${grainsOf(ds).join('、')}` : `${at}（${w.type}）不支持 grain`);
  if (w.time != null) {
    if (typeof w.time !== 'object' || Array.isArray(w.time)) fail(`${at}的 time 应为 { 指标: 合并方式 }`);
    for (const [k, v] of Object.entries(w.time)) {
      if (!Object.hasOwn(ds.measures, k) || derived(ds.measures[k])) fail(`${at}的 time 里的 ${k} 应为普通指标（不能是比率、公式）`);
      if (!Object.hasOwn(TIME_AGG_NAME, v)) fail(`${at}的 time.${k} 只能是 ${Object.entries(TIME_AGG_NAME).map(([a, b]) => `${a}（${b}）`).join('、')}`);
    }
  }
  if (w.collapse != null && !(w.type === 'cross' && Number.isInteger(w.collapse) && w.collapse >= 1 && w.collapse < (w.dims?.length ?? 0))) fail(`${at}的 collapse 只用于交叉表，应为 1 到（维度数 - 1）`);
  if (w.freeze != null && !(['cross', 'detail'].includes(w.type) && Number.isInteger(w.freeze) && w.freeze >= 0 && w.freeze <= 6)) fail(`${at}的 freeze 只用于表格，应为 0–6`);
  if (w.subtotal && !(w.type === 'cross' && (w.dims?.length ?? 0) > 1)) fail(`${at}的 subtotal 只用于两个以上维度的交叉表`);
  if (w.rose && w.type !== 'pie') fail(`${at}的 rose 只用于环图`);
  if (w.text != null && (w.type !== 'text' || typeof w.text !== 'string' || w.text.length > 10_000)) fail(`${at}的 text 只用于文字组件，最多 10000 字`);
  if (w.url != null && (w.type !== 'web' || typeof w.url !== 'string' || !/^https?:\/\/\S{1,1000}$/.test(w.url))) fail(`${at}的 url 只用于网页组件，应为 http(s) 地址`);
  for (const k of ['link', 'percent', 'horizontal', 'other', 'rose', 'lastYear', 'subtotal'] as const) if (w[k] != null && typeof w[k] !== 'boolean') fail(`${at}的 ${k} 应为 true / false`);
  return w;
}

/** 组件级筛选、提示信息、快速计算、样式。所有页签的指标都要满足 */
function checkExtras(w: WidgetDef, t: WidgetType, cat: Catalog, ds: Dataset, at: string) {
  const ms = [...new Set([...(w.measures ?? []), ...(w.variants ?? []).flatMap(v => v.measures ?? [])])];
  if (w.filters != null) {
    if (!Array.isArray(w.filters) || w.filters.length > 10) fail(`${at}的 filters 应为不超过 10 项的数组`);
    for (const f of w.filters) checkFilterDef(f, ds, at, true);
  }
  if (w.tips != null) {
    if (!t.tips) fail(`${at}（${w.type}）不支持提示信息 tips，支持的类型：${typesWith(cat.types, x => !!x.tips)}`);
    if (!Array.isArray(w.tips) || w.tips.length > 5 || new Set(w.tips).size < w.tips.length) fail(`${at}的 tips 应为不超过 5 个、不重复的指标`);
    const x = w.tips.filter(m => !Object.hasOwn(ds.measures, m)); if (x.length) fail(`${at}的提示信息指标 ${x.join('、')} 不存在。可用：${list(Object.keys(ds.measures))}`);
    const y = w.tips.filter(m => ms.includes(m)); if (y.length) fail(`${at}的提示信息 ${y.join('、')} 已经是组件指标，不用再加`);
  }
  if (w.calc != null) {
    const fns = t.calc ?? [];
    if (!Array.isArray(w.calc) || w.calc.length > 10) fail(`${at}的 calc 应为不超过 10 项的数组`);
    if (w.calc.length && !fns.length) fail(`${at}（${w.type}）不支持快速计算，支持的类型：${typesWith(cat.types, x => !!x.calc?.length)}`);
    for (const c of w.calc) {
      if (!c || !fns.includes(c.fn)) fail(`${at}（${w.type}）的快速计算 fn 只能是：${fns.map(f => `${f}（${CALC_NAME[f]('')}）`).join('、')}`);
      if (c.m != null && !ms.includes(c.m)) fail(`${at}的快速计算指标 ${c.m} 不在组件指标里。可用：${ms.join('、')}`);
      const no = CALC_SUM.has(c.fn) ? (c.m ? [c.m] : ms).filter(m => !canCalc(ds.measures[m], c.fn, w.time?.[m])) : [];
      if (no.length && (c.m || no.length === ms.length)) fail(`${at}的${no.map(m => ds.measures[m].label).join('、')}不能相加，不能算${CALC_NAME[c.fn]('')}`);
      if (c.n != null && !(c.fn === 'roll' && Number.isInteger(c.n) && c.n >= 2 && c.n <= 60)) fail(`${at}的快速计算 n 只用于 roll（近 N 期），应为 2–60`);
    }
  }
  const st = w.style;
  if (st == null) return;
  if (typeof st !== 'object' || Array.isArray(st)) fail(`${at}的 style 应为对象`);
  const bad = Object.keys(st).filter(k => !(STYLE_KEYS as readonly string[]).includes(k));
  if (bad.length) fail(`${at}的 style 不支持：${bad.join('、')}。可用：${STYLE_KEYS.join('、')}`);
  const ok = t.styles ?? [];
  for (const k of Object.keys(st)) if (!['note', 'formats', 'names', 'look'].includes(k) && !ok.includes(k as never)) fail(`${at}（${w.type}）不支持样式 ${k}，支持：note、formats、names、look${ok.length ? '、' + ok.join('、') : ''}`);
  if (st.note != null && (typeof st.note !== 'string' || st.note.length > 200)) fail(`${at}的 note 应为 200 字以内的文字`);
  for (const k of ['labels', 'smooth', 'spread', 'scroll', 'zoom', 'marks'] as const) if (st[k] != null && typeof st[k] !== 'boolean') fail(`${at}的 style.${k} 应为 true / false`);
  if (st.legend != null && !['top', 'bottom', 'none'].includes(st.legend)) fail(`${at}的 style.legend 只能是 top、bottom、none`);
  if (st.ref != null && !(st.ref && (st.ref.value === 'avg' || (typeof st.ref.value === 'number' && isFinite(st.ref.value))) && (st.ref.label == null || (typeof st.ref.label === 'string' && st.ref.label.length <= 20))))
    fail(`${at}的 style.ref 应为 { value: 数字或 'avg', label?: 20 字以内 }，百分比指标按小数写`);
  if (st.look != null && !['card', 'plain', 'banner', 'note'].includes(st.look)) fail(`${at}的 style.look 只能是 card、plain、banner、note`);
  if (st.axis != null) {
    const one = (a: unknown) => !!a && typeof a === 'object' && Object.entries(a).every(([k, v]) => (k === 'min' || k === 'max') && (v == null || (typeof v === 'number' && isFinite(v)))) && !((a as any).min != null && (a as any).max != null && (a as any).min >= (a as any).max);
    const { right, ...left } = typeof st.axis === 'object' ? st.axis : ({} as NonNullable<typeof st.axis>);
    if (!one(left) || (right != null && !one(right))) fail(`${at}的 style.axis 应为 { min?, max?, right?: { min?, max? } }，min 小于 max`);
  }
  if (st.names != null) {
    if (typeof st.names !== 'object' || Array.isArray(st.names)) fail(`${at}的 style.names 应为 { 字段: 显示名 }`);
    for (const [k, v] of Object.entries(st.names)) {
      if (!Object.hasOwn(dimsOf(ds), k) && !Object.hasOwn(ds.measures, k)) fail(`${at}的 style.names 里的字段 ${k} 不存在`);
      if (!text(v, 30)) fail(`${at}的 style.names.${k} 应为 1–30 字`);
    }
  }
  if (st.colors != null) {
    if (typeof st.colors !== 'object' || Object.keys(st.colors).length > 40) fail(`${at}的 style.colors 应为不超过 40 项的对象`);
    for (const [k, v] of Object.entries(st.colors)) if (!k || !(Number.isInteger(v) && v >= 1 && v <= 8)) fail(`${at}的 style.colors.${k} 应为 1–8 的分类色序号`);
  }
  if (st.formats != null) {
    if (typeof st.formats !== 'object') fail(`${at}的 style.formats 应为对象：{ 指标: { decimals, scale } }`);
    const fm = [...ms, ...(w.tips ?? [])];
    for (const [m, f] of Object.entries(st.formats)) {
      if (!fm.includes(m)) fail(`${at}的 style.formats 里的 ${m} 不是组件指标。可用：${fm.join('、')}`);
      if (!f || typeof f !== 'object' || Object.keys(f).some(k => k !== 'decimals' && k !== 'scale')) fail(`${at}的 style.formats.${m} 只能有 decimals、scale`);
      if (f.decimals != null && !(Number.isInteger(f.decimals) && f.decimals >= 0 && f.decimals <= 4)) fail(`${at}的 style.formats.${m}.decimals 应为 0–4 的整数`);
      if (f.scale != null && !['auto', 'none', '万', '亿'].includes(f.scale)) fail(`${at}的 style.formats.${m}.scale 只能是 auto、none、万、亿`);
      if (f.scale != null && ds.measures[m].format === 'percent') fail(`${at}的${ds.measures[m].label}是百分比，只能设置 decimals`);
    }
  }
  if (st.rules != null) {
    if (!Array.isArray(st.rules) || st.rules.length > 10) fail(`${at}的 style.rules 应为不超过 10 项的数组`);
    const refs = [...ms, ...(w.calc ?? []).flatMap(c => (c.m ? [c.m] : ms).map(m => `${m}:${c.fn}`))];
    for (const r of st.rules) {
      if (!r || !refs.includes(r.m)) fail(`${at}的条件格式 m 应为组件指标或快速计算列。可用：${refs.join('、')}`);
      if (!['>', '>=', '<', '<='].includes(r.op)) fail(`${at}的条件格式 op 只能是 >、>=、<、<=`);
      if (typeof r.value !== 'number' || !isFinite(r.value)) fail(`${at}的条件格式 value 应为数字，百分比按小数写（10% 写 0.1）`);
      if (!['good', 'warn', 'bad'].includes(r.tone)) fail(`${at}的条件格式 tone 只能是 good、warn、bad`);
    }
  }
}

// ———————————————————— 看板、目录、整份配置 ————————————————————

/** 校验查询控件（已展开简写） */
function checkControl(c: PlacedControl, d: Dashboard, conf: BIConfig, all: PlacedControl[]) {
  const ds = datasetOf(conf, d.dataset), at = `看板「${d.title}」的查询控件 ${c.label ?? c.id}`;
  if (!/^[\w.-]{1,64}$/.test(c.id ?? '')) fail(`${at}的 id 只能用字母、数字、下划线、点和短横线`);
  if (!['date', 'select', 'tree', 'number', 'text'].includes(c.kind)) fail(`${at}的 kind 只能是 date、select、tree、number、text`);
  const bad = Object.keys(c).filter(k => !['id', 'kind', 'label', 'field', 'levels', 'single', 'grain', 'default', 'map', 'only', 'parent', 'tab'].includes(k));
  if (bad.length) fail(`${at}有不支持的属性：${bad.join('、')}`);
  if (!optText(c.label, 20)) fail(`${at}的 label 最多 20 字`);
  const dims = Object.keys(ds.dims);
  if (c.kind === 'select' || c.kind === 'text') { if (!Object.hasOwn(ds.dims, c.field ?? '')) fail(`${at}：${c.field ?? '（没有写 field）'} 不是数据集维度。可用：date、${list(dims)}`); }
  if (c.kind === 'number' && !Object.hasOwn(ds.dims, c.field ?? '') && !Object.hasOwn(ds.measures, c.field ?? '')) fail(`${at}的 field 应为数值维度或指标。可用：${list([...dims, ...Object.keys(ds.measures)])}`);
  if (c.kind === 'tree' && (!Array.isArray(c.levels) || c.levels.length < 2 || c.levels.length > 6 || c.levels.some(l => !Object.hasOwn(ds.dims, l)))) fail(`${at}的 levels 应为从上到下的 2–6 个维度。可用：${list(dims)}`);
  if (c.grain != null && (c.kind !== 'date' || !['day', 'week', 'month', 'quarter', 'year'].includes(c.grain))) fail(`${at}的 grain 只用于日期控件，可用 day、week、month、quarter、year`);
  if (c.single != null && typeof c.single !== 'boolean') fail(`${at}的 single 应为 true / false`);
  if (c.default?.preset && !Object.hasOwn(PRESETS, c.default.preset)) fail(`${at}的默认区间只能是 ${Object.keys(PRESETS).join('、')}`);
  if (c.default?.values && (!Array.isArray(c.default.values) || c.default.values.some(v => typeof v !== 'string'))) fail(`${at}的默认取值应为字符串数组`);
  for (const [k, f] of Object.entries(c.map ?? {})) {
    const o = datasetOf(conf, k);
    if (f !== null && c.kind !== 'date' && !Object.hasOwn(o.dims, f) && !(c.kind === 'number' && Object.hasOwn(o.measures, f))) fail(`${at}：数据集「${o.title}」没有字段 ${f}。可用：${list(Object.keys(o.dims))}；不对应写 null`);
  }
  if (c.only != null && (!Array.isArray(c.only) || c.only.some(id => !d.widgets.some(w => w.id === id)))) fail(`${at}的 only 应为看板里的组件 id`);
  if (c.parent != null && (c.parent === c.id || !all.some(x => x.id === c.parent && (x.kind === 'select' || x.kind === 'tree') && (x.tab == null || x.tab === c.tab)))) fail(`${at}的 parent 应为同一范围里的另一个下拉或树形控件`);
}

function checkDashboard(id: string, d: Dashboard, cat: Catalog) {
  if (!ID_RE.test(id)) fail(`看板 id ${id} 只能用字母开头的英文、数字、下划线、短横线，最长 32 位`);
  if (!d || typeof d !== 'object') fail(`看板 ${id} 应为对象`);
  if (!text(d.title, 30)) fail(`看板 ${id} 需要 1–30 字的 title`);
  if (!optText(d.desc, 200)) fail(`看板 ${id} 的 desc 最多 200 字`);
  datasetOf(cat.conf, d.dataset);
  const at = `看板「${d.title}」`;
  const bad = Object.keys(d).filter(k => !['title', 'desc', 'dataset', 'controls', 'tabs', 'widgets', 'canvas', 'palette', 'refresh', 'detail', 'mobile'].includes(k));
  if (bad.length) fail(`${at}有不支持的属性：${bad.join('、')}`);
  if (!Array.isArray(d.widgets) || d.widgets.length > MAX_WIDGETS) fail(`${at}最多 ${MAX_WIDGETS} 个组件`);
  if (d.canvas != null && d.canvas !== 'grid' && d.canvas !== 'free') fail(`${at}的 canvas 只能是 grid（自动对齐）或 free（自由摆放）`);
  if (d.palette != null && !Object.hasOwn(PALETTE_NAMES, d.palette)) fail(`${at}的 palette 只能是 ${Object.keys(PALETTE_NAMES).join('、')}`);
  if (d.detail != null && typeof d.detail !== 'boolean') fail(`${at}的 detail（允许看明细和导出）应为 true / false`);
  if (d.refresh != null && !(Number.isInteger(d.refresh) && d.refresh >= 5 && d.refresh <= 86400)) fail(`${at}的 refresh（自动刷新间隔）应为 5–86400 秒`);
  const tabs = d.tabs ?? [];
  if (!Array.isArray(tabs) || tabs.length > MAX_TABS) fail(`${at}最多 ${MAX_TABS} 个页签`);
  for (const t of tabs) {
    if (!t || !/^[\w-]{1,32}$/.test(t.id ?? '')) fail(`${at}的页签 id ${t?.id} 只能用字母、数字、下划线和短横线`);
    if (!text(t.title, 20)) fail(`${at}的页签 ${t.id} 需要 1–20 字的 title`);
  }
  if (new Set(tabs.map(t => t.id)).size < tabs.length) fail(`${at}的页签 id 重复`);
  const ids = new Set<string>();
  for (const w of d.widgets) {
    if (!/^[\w-]{1,32}$/.test(w?.id ?? '')) fail(`${at}的组件 id ${w?.id} 只能用字母、数字、下划线和短横线，最长 32 位`);
    if (ids.has(w.id)) fail(`${at}的组件 id ${w.id} 重复`);
    ids.add(w.id);
    if (w.tab != null && !tabs.some(t => t.id === w.tab)) fail(`${at}没有页签 ${w.tab}（组件「${w.title}」）。可用：${tabs.map(t => t.id).join('、') || '（看板没有页签）'}`);
    checkWidget(clone(w), cat, d.dataset);
  }
  const cs: PlacedControl[] = [];
  for (const [tab, list] of [[null, d.controls], ...tabs.map(t => [t.id, t.controls] as const)] as const) {
    if (list == null) continue;
    if (!Array.isArray(list) || list.length > MAX_CONTROLS || list.some(c => !c || (typeof c !== 'string' && typeof c !== 'object'))) fail(`${at}的 controls 应为不超过 ${MAX_CONTROLS} 个的数组`);
    cs.push(...list.map(c => expandControl(c as string | Control, tab)));
  }
  const dup = cs.map(c => c.id).filter((x, i, a) => a.indexOf(x) !== i); if (dup.length) fail(`${at}的查询控件重复：${[...new Set(dup)].join('、')}`);
  for (const c of cs) checkControl(c, d, cat.conf, cs);
  for (const w of d.widgets) if (cs.filter(c => c.kind === 'date' && c.tab === (w.tab ?? null) && inScope(c, w)).length > 1) fail(`${at}的组件「${w.title}」同时受两个日期控件影响，请用 only 分开`);
  const m = d.mobile;
  if (m != null && (typeof m !== 'object' || [m.order, m.hidden].some(x => x != null && (!Array.isArray(x) || x.some(id => typeof id !== 'string'))))) fail(`${at}的 mobile 应为 { order?: 组件 id 数组, hidden?: 组件 id 数组 }`);
}

function checkMenu(menu: MenuGroup[], conf: BIConfig) {
  if (!Array.isArray(menu) || menu.length > 100) fail('目录应为不超过 100 个文件夹的数组');
  const ids = new Set<string>(), seen = new Map<string, string>();
  for (const g of menu) {
    if (!g || !ID_RE.test(g.id ?? '')) fail(`目录 id ${g?.id} 只能用字母开头的英文、数字、下划线、短横线`);
    if (ids.has(g.id)) fail(`目录 id ${g.id} 重复`);
    ids.add(g.id);
    if (!text(g.title, 20)) fail(`目录 ${g.id} 需要 1–20 字的 title`);
    if (!Array.isArray(g.items)) fail(`目录「${g.title}」的 items 应为数组`);
    for (const x of g.items) {
      if (!Object.hasOwn(conf.dashboards, x)) fail(`目录「${g.title}」引用了不存在的看板 ${x}`);
      if (seen.has(x)) fail(`看板 ${x} 同时在目录「${seen.get(x)}」和「${g.title}」里`);
      seen.set(x, g.title);
    }
  }
  const lost = Object.keys(conf.dashboards).filter(x => !seen.has(x));
  if (lost.length) fail(`这些看板不在任何目录里：${lost.join('、')}`);
}

/** 校验整份配置：数据集 → 看板 → 目录 */
export function checkConfig(conf: BIConfig, types: Record<string, WidgetType>) {
  if (!conf || typeof conf !== 'object' || !conf.dashboards || !conf.datasets || !Array.isArray(conf.menu)) fail('配置应包含 menu、dashboards、datasets');
  for (const [k, ds] of Object.entries(conf.datasets)) checkDataset(ds, k);
  const cat = { types, conf };
  for (const [id, d] of Object.entries(conf.dashboards)) checkDashboard(id, d, cat);
  for (const [id, d] of Object.entries(conf.published ?? {})) {
    if (!Object.hasOwn(conf.dashboards, id)) fail(`已发布的看板 ${id} 没有对应的草稿`);
    if (d.roles != null && (!Array.isArray(d.roles) || d.roles.some(r => typeof r !== 'string'))) fail(`看板 ${id} 的 roles 应为用户角色编号的数组`);
    try { checkDashboard(id, boardOf(d), cat); } catch (e) { fail(`已发布的版本不能用了，请先改好并重新发布，或换一种改法：${(e as Error).message}`); }
  }
  checkMenu(conf.menu, conf);
  if (conf.settings != null) checkSettings(conf.settings);
  if (conf.space != null) checkSpace(conf.space);
}
