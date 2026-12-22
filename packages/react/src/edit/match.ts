// 换数据集时的字段对应：先按 key，再按名称、按底层的列名、最后按相近的名称猜一个。猜的要让人确认。
import { renameWidget, type Dashboard, type Dataset, type WidgetDef } from '@anbi/core';

export type How = 'same' | 'label' | 'column' | 'like' | 'pick' | 'none';
export interface Match { to: string | null; how: How }
export const HOW_NAME: Record<How, string> = { same: '同名', label: '名称相同', column: '同一列', like: '名称相近，请确认', pick: '手动选的', none: '对不上' };

/** 去掉括号、单位、空格和常见的词尾，比较的是说的是不是一回事 */
const plain = (s: string) => s.toLowerCase().replace(/[（(].*?[）)]/g, '').replace(/[\s_\-—·]/g, '').replace(/(名称|名|编码|代码|id|code|name)$/, '');
/** 两个字相连的片段重合多少 */
function alike(a: string, b: string) {
  const x = plain(a), y = plain(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const grams = (s: string) => (s.length < 2 ? [s] : Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2))), p = grams(x), q = grams(y), n = p.filter(g => q.includes(g)).length;
  return (2 * n) / (p.length + q.length);
}

export function matchField(from: Dataset, to: Dataset, k: string): Match {
  const isDim = Object.hasOwn(from.dims, k), src: { label: string; column?: string } | undefined = from.dims[k] ?? from.measures[k], pool: Record<string, { label: string; column?: string }> = isDim ? to.dims : to.measures;
  if (Object.hasOwn(pool, k)) return { to: k, how: 'same' };
  if (!src) return { to: null, how: 'none' };
  const all = Object.entries(pool), by = (f: (x: { label: string; column?: string }, key: string) => boolean) => all.find(([key, x]) => f(x, key))?.[0];
  const label = by(x => x.label === src.label);
  if (label) return { to: label, how: 'label' };
  const col = src.column ?? k, same = by((x, key) => (x.column ?? key).toLowerCase() === col.toLowerCase());
  if (same) return { to: same, how: 'column' };
  const best = all.map(([key, x]) => [key, alike(x.label, src.label)] as const).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 0.5 ? { to: best[0], how: 'like' } : { to: null, how: 'none' };
}
export const matchFields = (from: Dataset, to: Dataset, ks: string[]): Record<string, Match> => Object.fromEntries(ks.map(k => [k, matchField(from, to, k)]));

/** 组件里用到的全部字段（维度、指标、排序、筛选、提示、文字里的占位……），时间维度除外 */
export function widgetFields(w: WidgetDef, ds: Dataset): string[] {
  const out = new Set<string>();
  renameWidget(w, k => { if (Object.hasOwn(ds.dims, k) || Object.hasOwn(ds.measures, k)) out.add(k); return k; });
  return [...out];
}
/** 看板里用这个数据集的图和查询条件用到的字段；换数据集时要一一对应 */
export function boardFields(d: Dashboard, ds: Dataset): string[] {
  const out = new Set(d.widgets.filter(w => (w.dataset ?? d.dataset) === ds.id).flatMap(w => widgetFields(w, ds)));
  if (d.dataset === ds.id) for (const c of [...(d.controls ?? []), ...(d.tabs ?? []).flatMap(t => t.controls ?? [])]) for (const k of typeof c === 'string' ? [c] : [c.field, ...(c.levels ?? [])]) if (k && (Object.hasOwn(ds.dims, k) || Object.hasOwn(ds.measures, k))) out.add(k);
  return [...out];
}
