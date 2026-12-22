// 查询控件：简写展开、作用范围、不同数据集之间的字段对应。
import type { Control, Dashboard, Dataset, Filter, WidgetDef } from './types';
import { GRAIN_NAME } from './util';

/** 一个控件和它所在的位置：tab 为 null 是整个看板的，否则是某个页签自己的 */
export interface PlacedControl extends Control { tab: string | null }

/** 把 'date'、'area' 这样的简写展开。页签里的简写，id 前面带页签 id，避免和看板的控件重名 */
export function expandControl(c: string | Control, tab: string | null = null): PlacedControl {
  if (typeof c !== 'string') return { ...c, tab };
  const id = tab ? `${tab}.${c}` : c;
  return c === 'date' ? { id, kind: 'date', tab } : { id, kind: 'select', field: c, tab };
}
/** 看板上的全部控件：看板自己的在前，各页签的在后。fallback 是接入方设置的默认控件 */
export function boardControls(d: Dashboard, fallback: string[] = ['date'], ds?: Dataset): PlacedControl[] {
  const own = d.controls ?? fallback.filter(c => c === 'date' || !ds || Object.hasOwn(ds.dims, c));
  return [...own.map(c => expandControl(c)), ...(d.tabs ?? []).flatMap(t => (t.controls ?? []).map(c => expandControl(c, t.id)))];
}
export const controlLabel = (c: Control, ds: Dataset): string =>
  c.label ?? (c.kind === 'date' ? (c.grain && c.grain !== 'day' ? `${GRAIN_NAME[c.grain]}份`.replace('周份', '周').replace('季份', '季度') : '日期')
    : c.kind === 'tree' ? ds.dims[c.levels?.[0] ?? '']?.label ?? c.id : ds.dims[c.field ?? '']?.label ?? ds.measures[c.field ?? '']?.label ?? c.id);

/** 控件管不管这个组件（只看位置和 only，不看字段） */
export const inScope = (c: PlacedControl, w: WidgetDef) => (c.tab == null || c.tab === w.tab) && (!c.only || c.only.includes(w.id));

/**
 * 字段在另一个数据集里叫什么。先看控件上写的对应关系，再按同名字段对应；都没有返回 null，表示那个数据集不受影响。
 * from、to 是数据集 id。对应关系以看板默认数据集的字段为准，两个都不是默认数据集时经它中转。
 */
export function mapField(d: Dashboard, datasets: Record<string, Dataset>, field: string, from: string, to: string, control?: Control, all: Control[] = []): string | null {
  if (from === to) return field;
  const has = (ds: string, f: string) => !!datasets[ds] && (Object.hasOwn(datasets[ds].dims, f) || Object.hasOwn(datasets[ds].measures, f));
  const cs = control ? [control] : all;
  for (const c of cs) {
    if (!c.map || !c.field) continue;
    const at = (ds: string) => (ds === d.dataset ? c.field! : c.map![ds]);
    if (at(from) !== field && !(control && from === d.dataset)) continue;
    const t = at(to);
    if (t === null) return null;
    if (t !== undefined) return t;
  }
  return has(to, field) ? field : null;
}
/** 把条件换成另一个数据集的写法；对不上时返回 null */
export function mapFilter(d: Dashboard, datasets: Record<string, Dataset>, f: Filter, from: string, to: string, control?: Control, all: Control[] = []): Filter | null {
  if (from === to) return f;
  if (f.op === 'tree') {
    if (control?.map?.[to] === null) return null;
    const levels = (f.levels ?? []).map(l => mapField(d, datasets, l, from, to, undefined, all));
    // 选中的节点用到的层级都要能对上
    const need = Math.max(0, ...(f.paths ?? []).map(p => p.length));
    return levels.slice(0, need).every(Boolean) ? { ...f, field: levels[0]!, levels: levels.slice(0, need) as string[] } : null;
  }
  const t = mapField(d, datasets, f.field, from, to, control, all);
  return t ? { ...f, field: t } : null;
}
