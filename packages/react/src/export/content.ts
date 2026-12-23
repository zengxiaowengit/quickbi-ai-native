// 导出和打印共用的内容：看板分成几段（公共区、各页签）、每个组件的数据、查询条件和数据范围的说法。
import { areaWidgets, BIError, isActive, layoutRects, PRESETS, type Engine, type Filter, type PlacedControl, type Range, type Rect, type RowsQuery, type ScopeInfo, type ViewState, type WidgetData, type WidgetDef } from '@anbi/core';
import { renderers } from '../widgets/registry';
import { openRows } from '../widgets/rows';
import { orCancel, pool, type Job } from './job';

export interface Section { tab: string | null; title: string; /** 从上到下、从左到右 */ widgets: { w: WidgetDef; r: Rect }[] }
/** 看板的各段：公共区在前，后面是每个页签。没有组件的段不要 */
export function sections(e: Engine): Section[] {
  const d = e.board(), areas: [string | null, string][] = [[null, ''], ...(d.tabs ?? []).map(t => [t.id, t.title] as [string, string])];
  return areas.map(([tab, title]) => {
    const ws = areaWidgets(d, tab), rs = layoutRects(ws, e.types, d.canvas);
    return { tab, title, widgets: ws.map(w => ({ w, r: rs.get(w.id)! })).sort((a, b) => (d.canvas === 'free' ? 0 : a.r.y - b.r.y || a.r.x - b.r.x)) };
  }).filter(s => s.widgets.length);
}
/** 组件标题；有切换项时带上现在看的是哪一项 */
export const titleOf = (e: Engine, w: WidgetDef) => { const v = w.variants?.[e.vs(w.id).variant ?? 0]; return v ? `${w.title} · ${v.name}` : w.title; };

const pad = (n: number) => String(n).padStart(2, '0');
export const stamp = (t: Date) => `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
/** 文件名：去掉系统不允许的字符，带上日期 */
export const fileName = (title: string, ext: string, t = new Date()) => `${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80).trim() || '导出'}-${stamp(t).slice(0, 10).replace(/-/g, '')}.${ext}`;
export const count = (n: number) => n.toLocaleString('zh-CN');

/** 水印文字，系统设置里留空就不加 */
export const watermarkText = (e: Engine, t: Date) => e.settings.watermark.replace(/\{user\}/g, e.user.name).replace(/\{time\}/g, stamp(t));

// ———————————————————— 条件的说法 ————————————————————

export const rangeText = (r: Range) => { const d = r.from === r.to ? r.from : `${r.from} 至 ${r.to}`; return r.preset ? `${PRESETS[r.preset]}（${d}）` : d; };
const some = (xs: string[], n = 20) => (xs.length > n ? `${xs.slice(0, n).join('、')} 等 ${xs.length} 项` : xs.join('、'));
/** 条件的取值部分：华东、华南；不是华东；100 至 200 */
function filterText(f: Filter): string {
  if (!isActive(f)) return '全部';
  if (f.op === 'tree') return some((f.paths ?? []).map(p => p.join(' / ')));
  if (f.op === 'range') return f.min != null && f.max != null ? `${f.min} 至 ${f.max}` : f.min != null ? `不小于 ${f.min}` : `不大于 ${f.max}`;
  return `${f.op === 'not' ? '不是 ' : f.op === 'contains' ? '包含 ' : ''}${some(f.values)}`;
}
/** 看板（tab 为 null）或某个页签自己的查询条件：[名称, 取值]。没选的控件写“全部”，看的人知道有这个条件、没有限制 */
export function boardConditions(e: Engine, tab: string | null): [string, string][] {
  const s = e.state, cs = e.controls(tab), of = (c: PlacedControl) => s.filters.find(f => f.control === c.id);
  const out: [string, string][] = cs.map(c => { const f = c.kind === 'date' ? undefined : of(c); return [e.controlLabel(c), c.kind === 'date' ? rangeText(e.rangeOf(c)) : f ? filterText(f) : '全部']; });
  if (tab == null) {
    if (!cs.some(c => c.kind === 'date') && !e.allControls().some(c => c.kind === 'date')) out.unshift(['日期', rangeText(s.range)]);
    for (const f of s.filters) if (!f.control && isActive(f)) out.push([e.label(f.op === 'tree' ? f.levels?.[0] ?? f.field : f.field), filterText(f)]);
    if (s.link) out.push([`联动 · ${linkLabel(e)}`, s.link.value]);
  }
  return out;
}
const linkLabel = (e: Engine) => { const l = e.state.link!, w = e.board().widgets.find(x => x.id === l.widget); return e.label(l.field, e.dsOf(w)); };
/** 组件实际生效的条件，一行文字：控件、组件自己的、联动、下钻都算在内 */
export function widgetConditions(e: Engine, w: WidgetDef): string {
  const c = e.conditions(e.eff(w)), ds = e.dsOf(w);
  return [rangeText(c.range), ...[...c.filters, ...(c.having?.filters ?? [])].map(f => `${e.label(f.op === 'tree' ? f.levels?.[0] ?? f.field : f.field, ds)}：${filterText(f)}`)].join('；');
}
/** 数据截至哪天 */
export const asOf = (e: Engine, dsId: string): string => { const d = e.dataRange(dsId); return d.time ?? d.to; };
/** 一份数据是按谁的权限查的、看到哪些。写给拿到文件的人看，所以不说“你” */
export function scopeSaid(name: string, s: ScopeInfo): string {
  if (s.by === 'space') return s.view === 'same' ? '全部数据，能打开看板的人看到的都一样' : '用空间账号查，全部数据';
  if (s.by === 'self') return `用 ${name} 自己的账号查`;
  const rules = new Map(s.rules.map(r => [r.label, r.values === 'all' ? '全部' : r.values.length ? some(r.values.map(v => v.label), 10) : '没有能看的']));
  return `按 ${name} 的权限查${rules.size ? `，${[...rules].map(([l, v]) => `${l}：${v}`).join('；')}` : ''}`;
}
/** 数据范围：让拿到文件的人知道这些数为什么是这些数。几份数据范围不一样时分开写 */
export async function scopeText(e: Engine, ids: string[], j?: Job): Promise<string> {
  const by = `按 ${e.user.name} 的权限查`;
  if (!e.source.scope) return by;
  const wait = new Promise<null>(r => setTimeout(r, 5000, null)), out = new Map<string, string[]>();
  const all = await orCancel(Promise.all(ids.map(id => Promise.race([e.source.scope!(id, e.via(id)), wait]).catch(() => null))), j);
  all.forEach((s, i) => { const t = s && !s.error ? scopeSaid(e.user.name, s) : by; out.set(t, [...(out.get(t) ?? []), e.dataset(ids[i]).title]); });
  return [...out].map(([t, sets]) => (out.size > 1 ? `「${sets.join('」「')}」${t}` : t)).join('。') || by;
}

// ———————————————————— 数据 ————————————————————

export interface Got {
  w: WidgetDef; /** 套用切换项后的定义 */ x: WidgetDef; d: WidgetData;
  /** 没导全：共多少行 */
  total?: number; error?: string;
  /** 取的是组件背后的明细行：原组件的排序、隐藏列、折叠和它没关系 */
  behind?: boolean;
}
/** 一次请求最多要多少行，和查询服务的上限一致 */
const BATCH = 50_000;
export const stateOf = (e: Engine, g: Got): ViewState => (g.behind ? { drill: [] } : e.vs(g.w.id));
/**
 * 取一个组件的数据，最多 limit 行。明细表要全部行，不是当前页；rows 有值时取的是它背后的明细行。
 * paper：打印和图片用。交叉表只要现在展开的行；图表不截，少几行数据画出来就是错的。
 * 5 万行以内一次拿全：排序里有并列时，分几次查会漏行或重复。上限调得更大时才分批。
 */
export async function load(e: Engine, w: WidgetDef, limit: number, { job: j, rows: q, paper }: { job?: Job; rows?: RowsQuery; paper?: boolean } = {}): Promise<Got> {
  const x = e.eff(w), st = e.vs(w.id);
  if (!q && x.type !== 'detail') {
    const d = await orCancel(e.widgetData(w), j);
    if (d.error) throw new BIError(d.error);
    const rows = paper && x.type === 'cross' ? openRows(d.rows, x, st.open) : d.rows, cut = rows.length > limit && !(paper && renderers[x.type]?.kind === 'chart');
    return { w, x, d: { ...d, rows: cut ? rows.slice(0, limit) : rows }, ...(cut && { total: rows.length }) };
  }
  const hidden = new Set(st.hidden), sort = q ? q.sort : st.sort ?? x.sort, fields = q ? q.fields : [...(x.dims ?? []), ...(x.measures ?? []).filter(k => !hidden.has(k))];
  const more = (offset: number) => orCancel(e.detailRows({ widget: w.id, filters: q?.filters, range: q?.range, fields, sort: sort && (!fields || fields.includes(sort.key)) ? sort : undefined, offset, limit: Math.min(BATCH, limit - offset) }), j);
  const d = await more(0), all = d.total ?? d.rows.length, names = q ? {} : x.style?.names ?? {};
  while (d.rows.length < Math.min(limit, all)) { const r = await more(d.rows.length); if (!r.rows.length) break; d.rows = d.rows.concat(r.rows); }
  d.cols = d.cols.map(c => (names[c.key] ? { ...c, label: names[c.key] } : c));
  const cut = all > d.rows.length && { total: all };
  if (!q) return { w, x, d, ...cut };
  // 当成一个临时的明细表：标题写明是谁的明细，条件在原组件的条件上再加点中的那一格
  const base = e.conditions(x).range, r = q.range, range = r ? { from: r.from > base.from ? r.from : base.from, to: r.to < base.to ? r.to : base.to } : undefined, pick = (m: boolean) => d.cols.filter(c => !!c.m === m).map(c => c.key);
  const def: WidgetDef = { id: w.id, type: 'detail', title: `${titleOf(e, w)} 明细`, w: 12, ...(w.dataset && { dataset: w.dataset }), ...(w.tab && { tab: w.tab }), dims: pick(false), measures: pick(true), ...((range ?? x.range) && { range: range ?? x.range }), filters: [...(x.filters ?? []), ...(q.filters ?? [])] };
  return { w: def, x: def, d, behind: true, ...cut };
}
/** 取多个组件的数据，出错的单独记下原因，不影响别的 */
export const loadAll = (e: Engine, ws: WidgetDef[], limit: (w: WidgetDef) => number, j: Job, paper = false): Promise<Got[]> => {
  let done = 0;
  return pool(ws, 5, async w => {
    const g = await load(e, w, limit(w), { job: j, paper }).catch((err: Error): Got => { if (j.signal.aborted) throw new BIError('已取消导出'); return { w, x: e.eff(w), d: { cols: [], rows: [], sql: '' }, error: err.message }; });
    j.step(++done, ws.length, `正在取数：${done} / ${ws.length} 个组件`);
    return g;
  });
};
export const joinNotes = (xs: (string | number | undefined | false | null)[]) => xs.filter(x => !!x).join('；');
