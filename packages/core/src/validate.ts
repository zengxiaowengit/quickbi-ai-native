// 配置校验：浏览器里的引擎和配置服务用同一份规则。服务端在每次提交前校验完整配置，不信任客户端。
// 错误信息会列出可用的取值，人能看懂，AI 也能据此自我修正。
import type { BIConfig, Dashboard, Dataset, Grain, MenuGroup, WidgetDef } from './types';
import { clone, fail, list } from './util';
import { CALC_NAME, type WidgetType } from './widgets';

export const TIME_DIMS: Record<Grain, { label: string }> = { day: { label: '日期' }, week: { label: '周' }, month: { label: '月份' } };
export const isTime = (k: unknown): k is Grain => typeof k === 'string' && Object.hasOwn(TIME_DIMS, k);
export const WIDGET_KEYS = ['id', 'type', 'title', 'w', 'h', 'dims', 'measures', 'series', 'cols', 'drill', 'link', 'jump', 'top', 'other', 'growth', 'percent', 'horizontal', 'bar', 'filters', 'tips', 'calc', 'style', 'variants'] as const;
export const STYLE_KEYS = ['note', 'labels', 'legend', 'smooth', 'spread', 'scroll', 'ref', 'colors', 'formats', 'rules'] as const;
/** 系列 / 列维度的取值上限：分类色只有这么多档，再多就分辨不清 */
export const MAX_SERIES = 8;
export const MAX_WIDGETS = 30;
export const ID_RE = /^[A-Za-z][\w-]{0,31}$/;
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const IDENT_RE = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)?$/;

/** 校验时需要的上下文：组件类型和整份配置（数据集、跳转目标都从这里找） */
export interface Catalog { types: Record<string, WidgetType>; conf: BIConfig }

export const datasetOf = (conf: BIConfig, id: string): Dataset =>
  Object.hasOwn(conf.datasets, id) ? conf.datasets[id] : fail(`没有数据集 ${id}。可用：${list(Object.keys(conf.datasets))}`);
/** 数据集维度 + 自带的时间维度 */
export const dimsOf = (ds: Dataset): Record<string, { label: string }> => ({ ...ds.dims, ...TIME_DIMS });
/** 可以作为系列 / 列维度的字段：声明了固定取值且不超过 MAX_SERIES 个 */
export const seriesDims = (ds: Dataset) => Object.entries(ds.dims).filter(([, d]) => d.values && d.values.length <= MAX_SERIES).map(([k]) => k);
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
  if (!IDENT_RE.test(ds.table ?? '')) fail(`${at}的 table 应为 表名 或 库名.表名，只能用字母、数字、下划线`);
  if (!FIELD_RE.test(ds.dateField ?? '')) fail(`${at}需要 dateField（DATE 类型的日期列名）`);
  if (!ds.dims || typeof ds.dims !== 'object' || !ds.measures || typeof ds.measures !== 'object') fail(`${at}需要 dims 和 measures 对象`);
  const dk = Object.keys(ds.dims), mk = Object.keys(ds.measures);
  if (!mk.length) fail(`${at}至少需要一个指标`);
  if (dk.length + mk.length > 200) fail(`${at}的字段不能超过 200 个`);
  if (ds.rowKey != null && !(FIELD_RE.test(ds.rowKey.field ?? '') && text(ds.rowKey.label, 20))) fail(`${at}的 rowKey 应为 { field: 列名, label: 名称 }`);
  for (const [k, d] of Object.entries(ds.dims)) {
    if (!FIELD_RE.test(k)) fail(`${at}的维度 ${k}：字段 key 只能用字母开头的英文、数字、下划线`);
    if (isTime(k)) fail(`${at}的维度不能叫 ${k}，day / week / month 由 dateField 自动提供`);
    if (!d || !text(d.label, 20)) fail(`${at}的维度 ${k} 需要 1–20 字的 label`);
    if (d.column != null && !FIELD_RE.test(d.column)) fail(`${at}的维度 ${k} 的 column 不是合法列名`);
    if (d.values != null && !(Array.isArray(d.values) && d.values.length && d.values.length <= 200 && d.values.every(v => typeof v === 'string' && v) && new Set(d.values).size === d.values.length))
      fail(`${at}的维度 ${k} 的 values 应为 1–200 个不重复的字符串`);
    if (!optText(d.desc, 200)) fail(`${at}的维度 ${k} 的 desc 最多 200 字`);
  }
  for (const [k, m] of Object.entries(ds.measures)) {
    if (!FIELD_RE.test(k)) fail(`${at}的指标 ${k}：字段 key 只能用字母开头的英文、数字、下划线`);
    if (Object.hasOwn(ds.dims, k) || isTime(k)) fail(`${at}的 ${k} 同时是维度和指标`);
    if (!m || !text(m.label, 20)) fail(`${at}的指标 ${k} 需要 1–20 字的 label`);
    if (m.column != null && !FIELD_RE.test(m.column)) fail(`${at}的指标 ${k} 的 column 不是合法列名`);
    if (m.agg != null && m.agg !== 'sum' && m.agg !== 'count') fail(`${at}的指标 ${k} 的 agg 只能是 sum 或 count`);
    if (m.format != null && m.format !== 'number' && m.format !== 'percent') fail(`${at}的指标 ${k} 的 format 只能是 number 或 percent`);
    if (m.decimals != null && !(Number.isInteger(m.decimals) && m.decimals >= 0 && m.decimals <= 6)) fail(`${at}的指标 ${k} 的 decimals 应为 0–6 的整数`);
    if (!optText(m.unit, 10) || !optText(m.desc, 200)) fail(`${at}的指标 ${k} 的 unit 最多 10 字、desc 最多 200 字`);
    if (m.ratio != null) {
      if (!Array.isArray(m.ratio) || m.ratio.length !== 2 || m.ratio.some(x => !ds.measures[x] || ds.measures[x].ratio || x === k)) fail(`${at}的比率指标 ${k} 的 ratio 应为 [分子, 分母]，两者都是普通指标`);
      if (m.agg || m.column) fail(`${at}的比率指标 ${k} 由分子分母计算，不能再设 agg 或 column`);
    }
  }
  return ds;
}

// ———————————————————— 组件 ————————————————————

/** 校验组件定义并做少量规整（如 w 取整）。会修改传入的对象，需要时先 clone */
export function checkWidget(w: WidgetDef, cat: Catalog, dsId: string): WidgetDef {
  if (!w || typeof w !== 'object' || Array.isArray(w)) fail('组件定义应为对象');
  const { types, conf } = cat, ds = datasetOf(conf, dsId), dims = dimsOf(ds), at = `组件「${w.title || w.id || w.type}」`;
  const t = Object.hasOwn(types, w.type) ? types[w.type] : fail(`${at}的 type 必须是：${Object.keys(types).join('、')}`);
  const bad = Object.keys(w).filter(k => !(WIDGET_KEYS as readonly string[]).includes(k));
  if (bad.length) fail(`${at}有不支持的属性：${bad.join('、')}。可用：${WIDGET_KEYS.join('、')}`);
  if (!text(w.title, 40)) fail(`${at}需要 1–40 字的 title`);
  w.w = Math.round(w.w || 6);
  if (!(w.w >= 3 && w.w <= 12)) fail(`${at}的 w 必须在 3–12`);
  if (w.h != null && !(w.h >= 160 && w.h <= 800)) fail(`${at}的 h 必须在 160–800`);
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
    if (d.length < a || d.length > b) fail(`${at}（${w.type}）需要 ${a === b ? a : `${a}–${b}`} 个维度`);
    if (m.length < t.measures[0] || m.length > t.measures[1]) fail(`${at}（${w.type}）需要 ${t.measures[0] === t.measures[1] ? t.measures[0] : t.measures.join('–')} 个指标`);
    if (t.series && !series.includes(e.series!)) fail(`${at}需要 series，可用：${series.join('、') || '（数据集没有声明固定取值的维度）'}`);
    if (!t.time && d.some(isTime)) fail(`${at}按时间看请用 trend 或 area 类型`);
    if ((e.series && d.includes(e.series)) || (e.cols && d.includes(e.cols))) fail(`${at}的 series / cols 不能和 dims 重复`);
    t.check?.(e, { ds, at });
  }
  checkExtras(w, t, cat, ds, at);
  if (w.series && !t.series) fail(`${at}（${w.type}）不支持 series`);
  if (w.cols && (w.type !== 'cross' || !series.includes(w.cols))) fail(`${at}的 cols 只用于交叉表，可用：${series.join('、')}`);
  if (w.drill && (!Array.isArray(w.drill) || w.drill.length < 2 || w.drill.some(f => !ds.dims[f]) || w.drill[0] !== w.dims?.[0] || new Set(w.drill).size < w.drill.length || w.variants?.some(v => v.dims))) fail(`${at}的 drill 要从 dims[0] 开始，逐级列出至少两个非时间维度，且页签不能改 dims`);
  if (w.bar && !w.measures?.includes(w.bar)) fail(`${at}的 bar 必须是 measures 之一`);
  if (w.jump && !Object.hasOwn(conf.dashboards, w.jump)) fail(`${at}的 jump 看板 ${w.jump} 不存在。可用：${list(Object.keys(conf.dashboards))}`);
  if (w.top != null && !(Number.isInteger(w.top) && w.top >= 3 && w.top <= 20)) fail(`${at}的 top 应为 3–20 的整数`);
  if (w.top != null && !t.top) fail(`${at}（${w.type}）不支持 top，支持的类型：${typesWith(types, x => !!x.top)}`);
  if (w.other && !w.top && w.type !== 'rank') fail(`${at}的 other 需要和 top 一起用`);
  if (w.growth != null && !(w.growth > 0 && w.growth < 10)) fail(`${at}的 growth 应在 0–10 之间`);
  for (const k of ['link', 'percent', 'horizontal', 'other'] as const) if (w[k] != null && typeof w[k] !== 'boolean') fail(`${at}的 ${k} 应为 true / false`);
  return w;
}

/** 组件级筛选、提示信息、快速计算、样式。所有页签的指标都要满足 */
function checkExtras(w: WidgetDef, t: WidgetType, cat: Catalog, ds: Dataset, at: string) {
  const ms = [...new Set([...(w.measures ?? []), ...(w.variants ?? []).flatMap(v => v.measures ?? [])])];
  if (w.filters != null) {
    if (!Array.isArray(w.filters) || w.filters.length > 10) fail(`${at}的 filters 应为不超过 10 项的数组`);
    for (const f of w.filters) {
      if (!f || !Object.hasOwn(ds.dims, f.field)) fail(`${at}的筛选字段 ${f?.field} 不是维度。可用：${list(Object.keys(ds.dims))}`);
      if (!Array.isArray(f.values) || !f.values.length || f.values.length > 1000 || f.values.some(v => typeof v !== 'string')) fail(`${at}的筛选 ${f.field} 需要 1–1000 个字符串取值`);
      const known = ds.dims[f.field].values, bad = known ? f.values.filter(v => !known.includes(v)) : [];
      if (bad.length) fail(`${at}的筛选：${ds.dims[f.field].label}没有取值 ${bad.join('、')}。可用：${list(known!)}`);
    }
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
      if (c.m && (c.fn === 'share' || c.fn === 'cum') && ds.measures[c.m].ratio) fail(`${at}的${ds.measures[c.m].label}是比率指标，不能算${c.fn === 'share' ? '占比' : '累计'}`);
      if (!c.m && (c.fn === 'share' || c.fn === 'cum') && ms.every(m => ds.measures[m].ratio)) fail(`${at}的指标都是比率指标，不能算${c.fn === 'share' ? '占比' : '累计'}`);
    }
  }
  const st = w.style;
  if (st == null) return;
  if (typeof st !== 'object' || Array.isArray(st)) fail(`${at}的 style 应为对象`);
  const bad = Object.keys(st).filter(k => !(STYLE_KEYS as readonly string[]).includes(k));
  if (bad.length) fail(`${at}的 style 不支持：${bad.join('、')}。可用：${STYLE_KEYS.join('、')}`);
  const ok = t.styles ?? [];
  for (const k of Object.keys(st)) if (k !== 'note' && k !== 'formats' && !ok.includes(k as never)) fail(`${at}（${w.type}）不支持样式 ${k}，支持：note、formats${ok.length ? '、' + ok.join('、') : ''}`);
  if (st.note != null && (typeof st.note !== 'string' || st.note.length > 200)) fail(`${at}的 note 应为 200 字以内的文字`);
  for (const k of ['labels', 'smooth', 'spread', 'scroll'] as const) if (st[k] != null && typeof st[k] !== 'boolean') fail(`${at}的 style.${k} 应为 true / false`);
  if (st.legend != null && !['top', 'bottom', 'none'].includes(st.legend)) fail(`${at}的 style.legend 只能是 top、bottom、none`);
  if (st.ref != null && !(st.ref && (st.ref.value === 'avg' || (typeof st.ref.value === 'number' && isFinite(st.ref.value))) && (st.ref.label == null || (typeof st.ref.label === 'string' && st.ref.label.length <= 20))))
    fail(`${at}的 style.ref 应为 { value: 数字或 'avg', label?: 20 字以内 }，百分比指标按小数写`);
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

export function checkDashboard(id: string, d: Dashboard, cat: Catalog) {
  if (!ID_RE.test(id)) fail(`看板 id ${id} 只能用字母开头的英文、数字、下划线、短横线，最长 32 位`);
  if (!d || typeof d !== 'object') fail(`看板 ${id} 应为对象`);
  if (!text(d.title, 30)) fail(`看板 ${id} 需要 1–30 字的 title`);
  if (!optText(d.desc, 200)) fail(`看板 ${id} 的 desc 最多 200 字`);
  const ds = datasetOf(cat.conf, d.dataset);
  if (d.controls != null && !(Array.isArray(d.controls) && d.controls.length <= 8 && new Set(d.controls).size === d.controls.length)) fail(`看板 ${id} 的 controls 应为不超过 8 个、不重复的字段`);
  for (const c of d.controls ?? []) if (c !== 'date' && !ds.dims[c]) fail(`看板「${d.title}」的查询控件 ${c} 不是数据集维度。可用：date、${list(Object.keys(ds.dims))}`);
  if (!Array.isArray(d.widgets) || d.widgets.length > MAX_WIDGETS) fail(`看板「${d.title}」最多 ${MAX_WIDGETS} 个组件`);
  const ids = new Set<string>();
  for (const w of d.widgets) {
    if (!/^[\w-]{1,32}$/.test(w?.id ?? '')) fail(`看板「${d.title}」的组件 id ${w?.id} 只能用字母、数字、下划线和短横线，最长 32 位`);
    if (ids.has(w.id)) fail(`看板「${d.title}」的组件 id ${w.id} 重复`);
    ids.add(w.id);
    checkWidget(clone(w), cat, d.dataset);
  }
}

export function checkMenu(menu: MenuGroup[], conf: BIConfig) {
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
  checkMenu(conf.menu, conf);
}
