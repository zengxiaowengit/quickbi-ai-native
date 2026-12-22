// 查询条件的草稿：先改、后查。草稿值和引擎状态互相换算、怎么说成人话、每个条件管到哪些图。
import { inScope, isActive, list as names, mapFilter, PRESETS, type Engine, type Filter, type PlacedControl, type Range, type WidgetDef } from '@anbi/core';
import { presetName, rangeName } from './calendar';

/** 一个控件的值。日期用 range；下拉、文字用 values；树形用 paths；数值用 min / max。not：下拉的“不包含”（AI 设置的）；all：选中了全部，等于不限 */
export interface Value { range?: Range; values?: string[]; paths?: string[][]; min?: number; max?: number; not?: boolean; all?: boolean }

const owned = (c: PlacedControl, fs: Filter[]) => fs.find(f => f.control === c.id) ?? fs.find(f => !f.control && c.kind === 'select' && f.field === c.field && (f.op ?? 'in') === 'in');
export function fromState(e: Engine, c: PlacedControl): Value {
  if (c.kind === 'date') return { range: e.rangeOf(c) };
  const f = owned(c, e.state.filters);
  if (!f) return {};
  if (c.kind === 'tree') return { paths: f.paths ?? [] };
  if (c.kind === 'number') return { min: f.min, max: f.max };
  return { values: f.values, ...(f.op === 'not' && { not: true }) };
}
const nameOf = (c: PlacedControl) => c.field ?? c.levels![0];
/** 换成引擎的条件；没有内容时是一条空条件，表示清除 */
export function toFilter(c: PlacedControl, v: Value): Filter {
  const f = { field: nameOf(c), values: [], control: c.id };
  if (v.all) return f;
  if (c.kind === 'tree') return v.paths?.length ? { ...f, op: 'tree', levels: c.levels, paths: v.paths } : f;
  if (c.kind === 'number') return v.min != null || v.max != null ? { ...f, op: 'range', ...(v.min != null && { min: v.min }), ...(v.max != null && { max: v.max }) } : f;
  const values = (v.values ?? []).filter(x => x.trim());
  return !values.length ? f : { ...f, values, ...(c.kind === 'text' ? { op: 'contains' as const } : v.not ? { op: 'not' as const } : {}) };
}
export const isEmpty = (c: PlacedControl, v: Value) => c.kind !== 'date' && !isActive(toFilter(c, v));
/** 用来判断有没有改动：顺序不同不算改动 */
export function valueKey(c: PlacedControl, v: Value): string {
  if (c.kind === 'date') return JSON.stringify(v.range?.preset ?? [v.range?.from, v.range?.to]);
  const { control: _c, ...f } = toFilter(c, v);
  return JSON.stringify({ ...f, values: [...f.values].sort(), ...(f.paths && { paths: f.paths.map(p => p.join('/')).sort() }) });
}
export const count = (c: PlacedControl, v: Value) => (c.kind === 'date' || isEmpty(c, v) ? 0 : c.kind === 'tree' ? v.paths!.length : c.kind === 'select' ? v.values!.length : 1);

const some = (xs: string[]) => (xs.length === 1 ? xs[0] : xs.length === 2 ? xs.join('、') : `${xs[0]} 等 ${xs.length} 项`);
/** 按钮上显示的内容 */
export function summary(e: Engine, c: PlacedControl, v: Value): string {
  if (c.kind === 'date') return v.range ? (v.range.preset ? presetName(v.range.preset, e.dataset().realtime) : rangeName(v.range, c.grain)) : '';
  if (isEmpty(c, v)) return '全部';
  if (c.kind === 'tree') return some(v.paths!.map(p => p.at(-1)!));
  if (c.kind === 'number') return v.min != null && v.max != null ? `${v.min} – ${v.max}` : v.min != null ? `≥ ${v.min}` : `≤ ${v.max}`;
  return c.kind === 'text' ? `包含 ${v.values!.join('、')}` : `${v.not ? '不含 ' : ''}${some(v.values!)}`;
}
/** 提示里写全：快捷区间带上起止日期，多选列出前几项 */
export function detail(e: Engine, c: PlacedControl, v: Value): string {
  if (c.kind === 'date') return v.range ? `${v.range.preset ? `${PRESETS[v.range.preset]}：` : ''}${v.range.from} 至 ${v.range.to}` : '';
  if (isEmpty(c, v)) return '不限';
  return c.kind === 'tree' ? names(v.paths!.map(p => p.join(' / ')), 12) : c.kind === 'select' ? `${v.not ? '不含 ' : ''}${names(v.values!, 12)}` : summary(e, c, v);
}

/** 控件按级联从上级到下级的下游（不含自己），上级在前 */
export function childrenOf(id: string, all: PlacedControl[]): PlacedControl[] {
  const out: PlacedControl[] = [], q = [id];
  while (q.length) { const p = q.shift()!; for (const c of all) if (c.parent === p && c.id !== id && !out.includes(c)) { out.push(c); q.push(c.id); } }
  return out;
}

export interface Reach { hit: WidgetDef[]; miss: { w: WidgetDef; why: string }[] }
const needsData = (e: Engine, w: WidgetDef) => (e.types[w.type]?.still ? w.type === 'text' && /\{\{/.test(w.text ?? '') : true);
/** 一个条件管到哪些图、哪些图不受影响和原因。只看条件所在的范围：看板的条件看现在页面上的图，页签的条件看这个页签里的图 */
export function reach(e: Engine, c: PlacedControl): Reach {
  const d = e.board(), all = e.allControls(), out: Reach = { hit: [], miss: [] };
  const sample: Filter = c.kind === 'tree' ? { field: c.levels![0], values: [], op: 'tree', levels: c.levels, paths: [c.levels!.map(() => 'x')] } : { field: nameOf(c), values: ['x'] };
  for (const w of e.visible()) {
    if (!needsData(e, w) || (c.tab != null && w.tab !== c.tab)) continue;
    const ds = e.dsOf(w), off = c.map?.[ds.id] === null;
    let why = '';
    if (c.kind === 'date') {
      if (w.range) why = '它有自己的时间范围';
      else if (!inScope(c, w)) why = '这个条件只管指定的图';
      else if (off) why = '设置了不影响这个数据集';
      else {
        const cs = all.filter(x => x.kind === 'date' && inScope(x, w) && x.map?.[ds.id] !== null), used = cs.find(x => x.tab != null) ?? cs[0];
        if (used && used.id !== c.id) why = `它跟着「${e.controlLabel(used)}」${used.tab ? '（页签自己的）' : ''}`;
      }
    } else if (!inScope(c, w)) why = '这个条件只管指定的图';
    else if (off) why = '设置了不影响这个数据集';
    else {
      const f = mapFilter(d, e.conf.datasets, sample, d.dataset, ds.id, c, all);
      if (!f) why = `数据集「${ds.title}」里没有对应的字段`;
      else if (c.kind === 'number' && !Object.hasOwn(ds.dims, f.field) && w.type !== 'detail' && !(w.drill ?? w.dims ?? []).some(k => Object.hasOwn(ds.dims, k))) why = '它没有按类别分组，不能按指标的数值筛选';
    }
    why ? out.miss.push({ w, why }) : out.hit.push(w);
  }
  return out;
}
