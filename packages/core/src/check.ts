// 看板检查：逐个运行组件，再看选图、口径、标题和排版。人在编辑器里点“检查”、发布前的检查、AI 搭完后的自查用同一份结果。
// 每条问题说清楚怎么改（how）；能自动改的带上命令（fix），界面和 AI 都直接执行这条命令，fix_dashboard 一次全改。
// 原则：只报能确定的问题。会随筛选和权限变化的（如某人只能看一个省）、见仁见智的，不报或者只当参考。
import { inScope, mapField } from './controls';
import type { Engine } from './engine';
import { exprRefs } from './formula';
import { areaWidgets, defaultHeight, layoutHeight, layoutRects, overlaps } from './layout';
import { blockedReason, derived, expandMeasures, TIME_AGG_NAME, timeAggOf } from './measure';
import { patchWidget } from './patch';
import type { Dataset, WidgetData, WidgetDef } from './types';
import { hostAllowed } from './url';
import { list } from './util';
import { isTime } from './validate';
import { hasData } from './widgets';

/** 一键修：执行这条命令就行，label 是按钮上的字 */
interface Fix { command: string; args: Record<string, unknown>; label: string }
/** error 要修；warn 建议修；tip 供参考 */
export interface Problem { level: 'error' | 'warn' | 'tip'; /** 哪条规则，见 RULES */ rule: string; text: string; /** 怎么改 */ how?: string; fix?: Fix; widget?: string; tab?: string; /** 要到这个数据集里改 */ dataset?: string }
export interface BoardCheck {
  ok: boolean;
  problems: Problem[];
  widgets: { id: string; type: string; title: string; ok: boolean; rows?: number; sample?: unknown[] }[];
}
/** 规则和它管什么。fix_dashboard 的 rules 参数、技能里的说明都用这些名字 */
export const RULES: Record<string, string> = {
  query: '取数失败', empty: '没有数据', notes: '指标不能相加所以没出数', scale: '百分比多乘了 100', 'goal-none': '没有目标',
  crowded: '类别太多', slices: '环图块太多', lines: '折线太多', steps: '漏斗后一步比前一步多', 'one-point': '走势只有一个点', axis: '柱图的轴不从 0 开始',
  height: '高度不合适', narrow: '表格太窄', 'title-long': '标题放不下', 'title-same': '标题重复', copy: '两个组件内容一样',
  conflict: '同名指标口径不同', 'time-name': '没写明是日均还是期末', label: '显示的是字段名', unit: '指标没有单位', colors: '同一取值颜色不同',
  'text-token': '文字里的指标写错了', 'text-number': '文字里写死了数字', 'no-date': '没有日期条件', filter: '条件对部分组件不起作用', jump: '跳转的看板没发布', site: '网页或链接打不开', live: '实时看板没开自动刷新',
  gap: '右边留空', overlap: '组件互相遮挡', tall: '内容太长', 'empty-tab': '页签是空的', none: '还没有组件'
};

const CHARTS = ['trend', 'area', 'bar', 'combo', 'stack', 'pie', 'treemap', 'waterfall', 'scatter', 'radar', 'sankey', 'heat', 'funnel'];
/** 横向类别超过这么多，柱子和标签就挤在一起 */
const CROWDED = 30, SLICES = 6, LINES = 6;
/** 图矮于这个高度，坐标轴和图例会挤掉图形；表格放不下几行 */
const LOW = { chart: 200, table: 220 };
/** 一个区域超过这么高（像素，约三屏）就该分页签 */
const TALL = 2600;
/** 12 栅格按 1200 像素宽算，一格的宽度；表格一列至少要的宽度 */
const COL_PX = 100, CELL_PX = 84;
const nameOf = (ws: WidgetDef[]) => ws.map(w => `「${w.title}」`).join('、');
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const groups = <T, K>(xs: Iterable<T>, by: (x: T) => K) => { const g = new Map<K, T[]>(); for (const x of xs) { const k = by(x), l = g.get(k); l ? l.push(x) : g.set(k, [x]); } return g; };
/** 标题占的宽度：汉字 14 像素，字母数字约一半 */
const widthOf = (s: string) => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 14 : 8), 0);
/** 字段名当显示名：没有汉字，还带下划线或者和 key 一样（UV、GMV 这样的缩写不算） */
const rawName = (k: string, label: string) => !/[一-龥]/.test(label) && (/_/.test(label) || (label === k && label !== label.toUpperCase()));

export async function checkBoard(e: Engine, brief: (r: Record<string, unknown>) => unknown = r => r): Promise<BoardCheck> {
  const d = e.board(), problems: Problem[] = [], widgets: BoardCheck['widgets'] = [], live = d.widgets.filter(w => !e.types[w.type]?.still), opens = e.allControls().find(c => c.kind === 'date' && c.tab == null)?.default?.preset;
  const add = (level: Problem['level'], rule: string, text: string, how: string, o: { w?: WidgetDef; tab?: string | null; fix?: Fix | null; dataset?: string } = {}) =>
    problems.push({ level, rule, text: o.w && !text.startsWith('「') ? `「${o.w.title}」${text}` : text, how, ...(o.fix && { fix: o.fix }), ...(o.w && { widget: o.w.id }), ...(o.dataset && { dataset: o.dataset }), ...((o.tab ?? o.w?.tab) && { tab: o.tab ?? o.w!.tab }) });
  /** 改组件的修法：依次试几种改法，用第一种能通过校验的；都不行就不给，免得点了报错 */
  const patch = (w: WidgetDef, label: string, ...tries: Record<string, unknown>[]): Fix | null => {
    for (const p of tries) try { e.checkWidget(patchWidget(w, p), e.conf, d.dataset); return { command: 'update_widget', args: { widget: w.id, patch: p }, label }; } catch { /* 换下一种改法 */ }
    return null;
  };

  // —— 取数，以及要看数据才知道的问题 ——
  await Promise.all(d.widgets.map(async (w, i) => {
    let x: WidgetData;
    try { x = await e.widgetData(w); } catch (err) {
      add('error', 'query', `取数失败：${(err as Error).message}`, '按报错用 update_widget 改字段或条件；用不上的组件用 remove_widget 去掉', { w });
      widgets[i] = { id: w.id, type: w.type, title: w.title, ok: false };
      return;
    }
    widgets[i] = { id: w.id, type: w.type, title: w.title, ok: true, rows: x.total ?? x.rows.length, sample: x.rows.slice(0, 2).map(brief) };
    if (e.types[w.type].still) return;
    const ds = e.dsOf(w), lv = x.level ?? w.dims?.[0] ?? '', ms = w.measures ?? [], cats = x.rows.length && lv ? uniq(x.rows.map(r => r[lv])).length : 0;
    if (!hasData(x)) return add('warn', 'empty', '当前条件下没有数据', '放宽时间或条件再看；这段时间本来没有的，用 describe_data 看数据到哪天', { w });
    if (x.notes?.length) {
      const by = [...(w.dims ?? []), ...(w.series ? [w.series] : [])], fs = e.conditions(w).filters, off = ms.filter(m => expandMeasures(ds, [m]).some(k => blockedReason(ds, k, by, fs)));
      add('warn', 'notes', x.notes.join('；'), '比率用 ratio（分子 ÷ 分母）、去重人数用 agg: distinct，在底表上算（save_dataset）；不需要的话去掉这个指标', { w, fix: off.length && off.length < ms.length ? patch(w, `去掉${off.map(k => ds.measures[k].label).join('、')}`, { measures: ms.filter(m => !off.includes(m)) }) : null });
    }
    for (const k of ms) if (ds.measures[k]?.format === 'percent' && x.rows.length && x.rows.every(r => r[k] == null || Math.abs(r[k]) > 1.5) && x.rows.some(r => Math.abs(r[k]) > 10)) add('warn', 'scale', `的${ds.measures[k].label}大得不正常，像是已经乘过 100`, 'format: percent 的指标按小数存（0.56 表示 56%）；用 save_dataset 改成 expr 除以 100，或去掉 format 写单位 %', { w, dataset: ds.id });
    if (['goal', 'gauge'].includes(w.type) && x.rows.length && x.rows.every(r => r.goal == null)) {
      const t = Object.keys(ds.measures).find(k => /目标|计划|预算/.test(ds.measures[k].label) && (ds.measures[k].unit ?? '') === (ds.measures[ms[0]].unit ?? ''));
      add('warn', 'goal-none', '没有目标，看不出完成率', '写 target（表里的目标指标）；没有目标指标时要有去年同期的数据', { w, fix: t ? patch(w, `目标用${ds.measures[t].label}`, { target: t }) : null });
    }
    if (['bar', 'stack', 'combo'].includes(w.type) && !w.top && !isTime(lv) && cats > CROWDED) add('warn', 'crowded', `有 ${cats} 个类别，太挤`, '设置 top 只看前几名，或改用排行榜 rank', { w, fix: patch(w, '只看前 15，其余合并', { top: 15, other: true }, { top: 15 }) });
    const up = w.type === 'funnel' ? x.rows.findIndex(r => r.rate > 1) : -1;
    if (up > 0) add('tip', 'steps', `里“${x.rows[up].step}”比上一步“${x.rows[up - 1].step}”还多，不像漏斗`, '按先后顺序重新排步骤；几项之间没有先后关系就改用柱图 bar 或指标卡 kpi', { w });
    if (w.type === 'pie' && cats > SLICES) add('tip', 'slices', `有 ${cats} 块，小的会合并成“其他”`, '想看清每一项就改用排行榜 rank', { w, fix: patch(w, '改成排行榜', { type: 'rank', top: 10 }, { type: 'rank', top: 10, style: null }, { type: 'rank', top: 10, style: null, rose: null }) });
    if (w.type === 'trend' && w.series) { const n = uniq(x.rows.map(r => r[w.series!])).length; if (n > LINES) add('tip', 'lines', `有 ${n} 条线，不好分辨`, '用条件只留重点，或改成热力图 heat', { w, fix: patch(w, '改成热力图', { type: 'heat', dims: [w.series], series: null }, { type: 'heat', dims: [w.series], series: null, style: null, calc: null, lastYear: null }) }); }
    // 看的人临时选了一天不算，打开时就只有一天才算
    if (['trend', 'area'].includes(w.type) && x.axis?.length === 1 && (w.range || opens === 'last1')) add('tip', 'one-point', '只有一个时间点，看不出走势', '把时间范围改长，或给组件单独的 range（如近 30 天）', { w, fix: patch(w, '固定看近 30 天', { range: { preset: 'last30' } }) });
  }));

  // —— 每个组件的写法 ——
  const rects = new Map([null, ...(d.tabs ?? []).map(t => t.id)].map(t => [t, layoutRects(areaWidgets(d, t), e.types, d.canvas)] as const)), rect = (w: WidgetDef) => rects.get(d.tabs?.length ? w.tab ?? null : null)?.get(w.id);
  for (const w of d.widgets) {
    const r = rect(w), look = w.style?.look, table = ['cross', 'detail'].includes(w.type), need = defaultHeight({ ...w, h: undefined }, e.types);
    if (r && CHARTS.includes(w.type) && r.h < LOW.chart) add('warn', 'height', `只有 ${r.h} 像素高，图形会挤掉`, `至少 ${LOW.chart}，或恢复默认高度（去掉 h）`, { w, fix: w.h ? patch(w, '恢复默认高度', { h: null }) : null });
    else if (r && table && r.h < LOW.table) add('tip', 'height', `只有 ${r.h} 像素高，放不下几行`, `至少 ${LOW.table}，或恢复默认高度（去掉 h）`, { w, fix: w.h ? patch(w, '恢复默认高度', { h: null }) : null });
    else if (w.h && ['kpi', 'text'].includes(w.type) && w.h < need - 24) add('warn', 'height', '高度不够，内容显示不全', '恢复默认高度（去掉 h）', { w, fix: patch(w, '恢复默认高度', { h: null }) });
    else if (w.h && w.type === 'kpi' && w.h > need + 120) add('tip', 'height', '下面空出一大截', '恢复默认高度（去掉 h）', { w, fix: patch(w, '恢复默认高度', { h: null }) });
    const cols = table ? (w.dims?.length ?? 0) + (w.measures?.length ?? 0) + (w.calc?.length ?? 0) : 0;
    if (r && w.type === 'cross' && !w.cols && r.w < 12 && cols * CELL_PX > r.w * COL_PX) add('tip', 'narrow', `${cols} 列挤在 ${r.w} 格宽里，要左右滚动`, '宽度改成 12，或减少列', { w });
    if (r && !['banner', 'plain', 'note'].includes(look ?? '') && w.type !== 'text' && widthOf(w.title) > r.w * COL_PX - 72) add('tip', 'title-long', '标题太长，一行放不下', `缩短到 ${Math.max(4, Math.floor((r.w * COL_PX - 72) / 14))} 个字以内，说明写进 style.note`, { w });
    if (['bar', 'stack'].includes(w.type) && (w.style?.axis?.min ?? 0) > 0) add('warn', 'axis', '的数值轴不从 0 开始，会放大差别', '柱子的长短代表大小，轴要从 0 开始；想看小差别用趋势图', { w, fix: patch(w, '从 0 开始', { style: { axis: null } }) });
    if (w.type === 'text') {
      const text = w.text ?? '', ds = e.dsOf(w), bad = uniq([...text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map(m => m[1]).filter(t => t !== '日期' && !(/^\w+(:(yoy|pop))?$/.test(t) && Object.hasOwn(ds.measures, t.split(':')[0]))));
      if (bad.length) {
        const key = (t: string) => { const [n, fn] = t.split(/[:：]/), k = Object.keys(ds.measures).find(k => ds.measures[k].label === n.trim()); return k && (!fn || /^(yoy|pop)$/.test(fn)) ? `{{${k}${fn ? `:${fn}` : ''}}}` : null; };
        add('warn', 'text-token', `里的 ${bad.map(t => `{{${t}}}`).join('、')} 不是指标，会原样显示`, `用指标的 key：${list(Object.keys(ds.measures))}；或 {{日期}}`, { w, fix: bad.every(key) ? patch(w, '换成指标的 key', { text: text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (all, t: string) => (bad.includes(t) ? key(t)! : all)) }) : null });
      }
      const fixed = text.replace(/\{\{[^}]*\}\}/g, '').match(/(?:达到?|为|共|合计|增长|下降|上升|提升|减少|同比|环比)\s*(?:了|约)?\s*[+-]?\d[\d,.]*\s*(?:%|％|万|亿|元|pp|个百分点)/);
      if (fixed) add('tip', 'text-number', `写死了“${fixed[0]}”，数据变了它不会变，别人看到的也可能不对`, '换成 {{指标}}、{{指标:yoy}}、{{指标:pop}}，自动填当前条件下的数', { w });
    }
    const site = w.type === 'web' ? w.url : w.href?.replace(/\{[^}]*\}/g, 'x');
    if (site && !hostAllowed(site, e.settings.embedHosts)) add('error', 'site', `${w.type === 'web' ? '里的网页' : '点击后的链接'}打不开：${site.replace(/^https?:\/\//, '').split(/[/?#]/)[0]} 不在允许的网站里`, '请管理员把它加进允许的网站，或换一个地址', { w });
    if (w.jump && Object.hasOwn(e.conf.dashboards, w.jump) && e.publishState(w.jump) === 'new' && e.publishState() !== 'new') add('warn', 'jump', `点击会跳到「${e.conf.dashboards[w.jump].title}」，它还没发布，看的人打不开`, `先发布它：publish_dashboard { dashboard: "${w.jump}" }，或去掉 jump`, { w });
    for (const [k, a] of Object.entries(w.time ?? {})) {
      const ds = e.dsOf(w), m = ds.measures[k], name = TIME_AGG_NAME[a as keyof typeof TIME_AGG_NAME], shown = w.style?.names?.[k] ?? m?.label ?? '';
      if (m && (w.measures ?? []).includes(k) && a !== timeAggOf(m) && ![w.title, shown, w.style?.note ?? ''].some(s => s.includes(name))) add('tip', 'time-name', `的${m.label}取的是${name}，显示名没写`, '显示名写清楚是日均还是期末', { w, fix: patch(w, `显示为“${name}${m.label}”`, { style: { names: { [k]: `${name}${m.label}` } } }) });
    }
  }

  // —— 组件之间 ——
  const same = (key: (w: WidgetDef) => string, ws: WidgetDef[]) => [...groups(ws, key).values()].filter(g => g.length > 1);
  const copies = new Set<string>();
  for (const ws of same(w => JSON.stringify([w.type, w.dataset, w.dims, w.measures, w.series, w.cols, w.filters, w.range, w.calc, w.time, w.variants, w.tab]), live)) {
    ws.forEach(w => copies.add(w.id));
    add('warn', 'copy', `${nameOf(ws)}内容完全一样`, '留一个，或改成看不同的维度、指标', { w: ws[1], fix: { command: 'remove_widget', args: { widgets: ws.slice(1).map(w => w.id) }, label: '去掉多余的' } });
  }
  for (const ws of same(w => JSON.stringify([w.title.trim(), w.tab]), live.filter(w => !copies.has(w.id)))) add('tip', 'title-same', `有 ${ws.length} 个组件都叫「${ws[0].title}」`, '标题写出各自的维度或指标', { tab: ws[0].tab });

  // 用到的指标，同名的口径要一致：不同数据集（或同一数据集的两个指标）显示成同一个名字，人会以为是同一个数
  const used = new Map<string, { ds: Dataset; k: string; ws: WidgetDef[] }>();
  for (const w of live) { const ds = e.dsOf(w); for (const k of w.measures ?? []) if (ds.measures[k]) { const id = `${ds.id}.${k}`, u = used.get(id) ?? { ds, k, ws: [] }; u.ws.push(w); used.set(id, u); } }
  const says = ({ ds, k }: { ds: Dataset; k: string }) => { const m = ds.measures[k], x = derived(m); return JSON.stringify([m.format === 'percent' ? '%' : m.unit ?? '', timeAggOf(m), x ? uniq(exprRefs(x)).map(r => ds.measures[r]?.label) : m.agg ?? 'sum']); };
  for (const g of groups(used.values(), u => u.ds.measures[u.k].label).values()) {
    const b = g.find(u => says(u) !== says(g[0]));
    if (!b) continue;
    const m = b.ds.measures[b.k], ws = b.ws.filter(w => !w.style?.names?.[b.k]), name = `${m.label}（${b.ds === g[0].ds ? b.k : b.ds.title}）`, items = ws.map(w => ({ widget: w.id, patch: { style: { names: { [b.k]: name } } } }));
    if (ws.length && g[0].ws.some(w => !w.style?.names?.[g[0].k])) add('warn', 'conflict', `「${m.label}」有两种口径：${nameOf(g[0].ws.slice(0, 2))}和${nameOf(b.ws.slice(0, 2))}的单位、合并方式或算法不同`, '统一口径，或改显示名区分开', { fix: ws.every(w => patch(w, '', items.find(x => x.widget === w.id)!.patch)) ? { command: 'update_widgets', args: { items }, label: `后者显示为“${name}”` } : null });
  }
  for (const [ds, ks] of groups(used.values(), u => u.ds)) {
    const none = ks.filter(({ k }) => { const m = ds.measures[k]; return !m.unit && m.format !== 'percent' && !derived(m); }), dims = uniq(live.filter(w => e.dsOf(w) === ds).flatMap(w => [...(w.dims ?? []), ...(w.series ? [w.series] : []), ...(w.cols ? [w.cols] : [])])).filter(k => ds.dims[k] && rawName(k, ds.dims[k].label));
    const raw = [...dims.map(k => ds.dims[k].label), ...ks.filter(({ k }) => rawName(k, ds.measures[k].label)).map(({ k }) => ds.measures[k].label)];
    if (none.length) add('tip', 'unit', `${none.map(({ k }) => ds.measures[k].label).join('、')}没写单位，看的人不知道是元还是万元`, `用 save_dataset 给数据集 ${ds.id} 的指标写 unit`, { dataset: ds.id });
    if (raw.length) add('tip', 'label', `${raw.join('、')} 显示的是字段名`, `用 save_dataset 给数据集 ${ds.id} 的字段写中文 label`, { dataset: ds.id });
  }
  // 同一个取值在不同图里固定成不同颜色
  const seen = new Map<string, { w: WidgetDef; c: unknown }>();
  for (const w of live) for (const [v, c] of Object.entries(w.style?.colors ?? {})) {
    const o = seen.get(v);
    if (!o) seen.set(v, { w, c });
    else if (o.c !== c) add('tip', 'colors', `里的“${v}”和「${o.w.title}」颜色不同，容易看错`, '同一个取值在整个看板用同一种颜色', { w, fix: patch(w, '改成一样', { style: { colors: { [v]: o.c } } }) });
  }

  // —— 条件 ——
  const cs = e.allControls(), sets = uniq(live.map(w => e.dsOf(w).id));
  if (live.some(w => !w.range) && !cs.some(c => c.kind === 'date') && sets.some(id => e.dataset(id).dateField)) add('tip', 'no-date', '没有日期条件，看的人改不了时间', '用 add_control 加一个日期', { fix: { command: 'add_control', args: { control: { kind: 'date' }, index: 0 }, label: '加上日期' } });
  for (const c of cs) {
    if (!c.field || c.kind === 'date') continue;
    for (const id of sets) {
      if (id === d.dataset || c.map?.[id] !== undefined || mapField(d, e.conf.datasets, c.field, d.dataset, id, c, cs)) continue;
      // 那个数据集里有同名的维度，八成是忘了对应；没有的话看板上已经标了“不受影响”，不再报
      const ds = e.dataset(id), to = Object.keys(ds.dims).find(k => ds.dims[k].label === e.controlLabel(c)), ws = live.filter(w => e.dsOf(w).id === id && inScope(c, w));
      if (to && ws.length) add('warn', 'filter', `条件「${e.controlLabel(c)}」对${nameOf(ws.slice(0, 3))}${ws.length > 3 ? `等 ${ws.length} 个组件` : ''}不起作用`, `用 update_control 写 map: { ${id}: 字段 }；确实不该影响就写 null`, { fix: { command: 'update_control', args: { control: c.id, patch: { map: { ...c.map, [id]: to } } }, label: `对应到「${ds.title}」的${ds.dims[to].label}` } });
    }
  }
  if (!d.refresh && live.length && sets.every(id => e.dataset(id).realtime)) add('tip', 'live', '数据是实时的，看板没开自动刷新', 'update_dashboard 写 refresh（秒）', { fix: { command: 'update_dashboard', args: { refresh: 60 }, label: '每分钟刷新' } });

  // —— 排版 ——
  for (const [t, m] of rects) {
    const rs = [...m.values()], where = t ? `页签「${d.tabs!.find(x => x.id === t)!.title}」` : '';
    if (t && !rs.length) { add('warn', 'empty-tab', `${where}里还没有组件`, '往里加组件（widget.tab 写它的 id），用不上就移除', { tab: t, fix: { command: 'remove_tab', args: { tab: t }, label: '移除这个页签' } }); continue; }
    if (d.canvas === 'free') {
      // 文字和无底色的组件叠在图上是有意的；其余盖住小半个才算
      const solid = areaWidgets(d, t).filter(w => w.type !== 'text' && w.style?.look !== 'plain').map(w => ({ w, r: m.get(w.id)! }));
      for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) {
        const a = solid[i].r, b = solid[j].r, over = overlaps(a, b) ? (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * (Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)) : 0;
        if (over > 0.3 * Math.min(a.w * a.h, b.w * b.h)) add('warn', 'overlap', `盖住了「${solid[i].w.title}」`, '用 arrange_widgets 错开', { w: solid[j].w });
      }
    } else {
      // 每个组件所在的横条，右边有没有空着一截
      const gaps = rs.filter(r => r.x + r.w < 12 && !rs.some(o => o !== r && o.x >= r.x + r.w && o.y < r.y + r.h && r.y < o.y + o.h));
      if (gaps.length) add('tip', 'gap', `${where}有 ${gaps.length} 处右边留空`, '把同一行的宽度调到合计 12，或自动排版', { tab: t, fix: { command: 'auto_layout', args: d.tabs?.length ? { tab: t ?? '' } : {}, label: '自动排版' } });
    }
    if (layoutHeight(m) > TALL && !t && !d.tabs?.length) add('tip', 'tall', `内容约 ${Math.round(layoutHeight(m) / 800)} 屏高，下面的很少有人看到`, '用 add_tab 分成几个页签，或去掉不回答主要问题的图');
  }
  if (!d.widgets.length) add('warn', 'none', '看板还没有组件', '用 add_widget 添加，或 create_dashboard 选模板');
  const order = { error: 0, warn: 1, tip: 2 };
  return { ok: !problems.some(p => p.level === 'error'), problems: problems.sort((a, b) => order[a.level] - order[b.level]), widgets };
}
