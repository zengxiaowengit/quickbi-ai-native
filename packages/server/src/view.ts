// 每个人看到的配置不一样：能编辑的人拿到草稿和已发布的内容；只能看的人只拿到已发布的内容，没发布的看板不出现在目录里。
import { parseKey, type BIConfig, type ConfigEvent, type ConfigSnapshot, type DocMeta, type DocKey } from '@anbi/core';

export interface ViewOptions {
  /** 能不能编辑 */
  edit: boolean;
  /** 能打开哪些看板；不传表示全部 */
  visible?: ReadonlySet<string> | null;
}

export function viewOf(s: ConfigSnapshot, o: ViewOptions): ConfigSnapshot {
  if (o.edit && !o.visible) return s;
  const c = s.config, src = o.edit ? c.dashboards : c.published, ok = (id: string) => Object.hasOwn(src, id) && Object.hasOwn(c.dashboards, id) && (!o.visible || o.visible.has(id));
  const keep = <T>(x: Record<string, T>, f: (k: string) => boolean) => Object.fromEntries(Object.entries(x).filter(([k]) => f(k)));
  const dashboards = keep(src, ok), used = new Set(Object.values(dashboards).flatMap(d => [d.dataset, ...d.widgets.flatMap(w => (w.dataset ? [w.dataset] : []))]));
  const config: BIConfig = {
    menu: c.menu.map(g => ({ ...g, items: g.items.filter(ok) })).filter(g => o.edit || g.items.length),
    dashboards,
    datasets: o.edit ? c.datasets : keep(c.datasets, k => used.has(k)),
    published: o.edit ? keep(c.published, ok) : {}
  };
  const meta: Record<DocKey, DocMeta> = {};
  for (const [k, m] of Object.entries(s.meta)) {
    const { kind, id } = parseKey(k);
    if (kind === 'menu' || (kind === 'dataset' && Object.hasOwn(config.datasets, id))) meta[k] = m;
    else if (kind === 'dashboard' && ok(id)) meta[k] = o.edit ? m : s.meta[`published:${id}`] ?? m;
    else if (kind === 'published' && o.edit && ok(id)) meta[k] = m;
  }
  return { ...s, config, meta };
}

/** 变更通知：只能看的人不需要知道别人改了草稿，只通知发布、目录和数据集的变化。返回 null 表示不用通知 */
export function eventFor(ev: ConfigEvent, o: ViewOptions): ConfigEvent | null {
  if (!ev.keys.length) return ev;
  const keys = ev.keys.flatMap(k => {
    const { kind, id } = parseKey(k);
    if ((kind === 'dashboard' || kind === 'published') && o.visible && !o.visible.has(id)) return [];
    if (o.edit) return [k];
    return kind === 'published' ? [`dashboard:${id}`] : kind === 'dashboard' ? [] : [k];
  });
  return keys.length ? { ...ev, keys } : null;
}
