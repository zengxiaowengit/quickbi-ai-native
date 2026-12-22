// 批量修改的计算：把同样的改动用到选中的每个图上，只改它支持的，算出每个图要提交的修改。
import { widgetPatch, type Dataset, type Filter, type PresetKey, type WidgetDef, type WidgetStyle, type WidgetType } from '@anbi/core';
import { fitDataset, prune, withStyle } from './model';

export interface BatchChange {
  /** 换数据集：字段对应关系，没有对应的从图里去掉 */
  swap?: { from: string; to: Dataset; map: Record<string, string | null> };
  /** 样式：值为 null 表示恢复默认。通用的（外观）都改，其他只改支持的类型 */
  style: Partial<Record<keyof WidgetStyle, unknown>>;
  w?: number;
  h?: number;
  filters: { mode: 'keep' | 'add' | 'replace'; list: Filter[] };
  range?: { preset: PresetKey } | null;
}
/** 这个组件要不要取数：网页和没有插入数值的文字不用 */
export const usesData = (w: WidgetDef) => w.type !== 'web' && (w.type !== 'text' || /\{\{/.test(w.text ?? ''));
export function batchItems(ws: WidgetDef[], c: BatchChange, types: Record<string, WidgetType>, main: string): { widget: string; patch: Record<string, unknown> }[] {
  return ws.flatMap(w => {
    const t = types[w.type]; if (!t) return [];
    let n = w;
    if (c.swap && usesData(w) && (w.dataset ?? main) === c.swap.from) n = { ...fitDataset(n, c.swap.map, types, c.swap.to), dataset: c.swap.to.id === main ? undefined : c.swap.to.id };
    const st = Object.fromEntries(Object.entries(c.style).filter(([k]) => k === 'look' || (t.styles as string[] | undefined)?.includes(k)));
    if (Object.keys(st).length) n = withStyle(n, st);
    if (!t.still) {
      if (c.range !== undefined) n = { ...n, range: c.range ?? undefined };
      // 追加时，同一个字段用新的条件
      if (c.filters.mode !== 'keep') n = { ...n, filters: [...(c.filters.mode === 'add' ? (n.filters ?? []).filter(f => !c.filters.list.some(x => x.field === f.field)) : []), ...c.filters.list] };
    }
    n = prune({ ...n, ...(c.w && { w: c.w, ...(n.x != null && n.x + c.w > 12 && { x: 12 - c.w }) }), ...(c.h && { h: c.h }) });
    const patch = widgetPatch(w, n);
    return Object.keys(patch).length ? [{ widget: w.id, patch }] : [];
  });
}
