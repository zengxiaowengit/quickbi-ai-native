// 看板设置里改页签：先在表单里改，保存时换算成命令。
import type { BoardTab } from '@anbi/core';

export interface TabRow { id: string; title: string }
/** 要移除的页签；to 是里面的组件移到哪：别的页签 id、''（页签上方）、null（一起删除） */
export interface GoneTab extends TabRow { to: string | null }
/** 先加、再移除（组件可能移到新加的页签）、再改名和排序 */
export function tabCommands(before: BoardTab[], rows: TabRow[], gone: GoneTab[]): [string, Record<string, unknown>][] {
  const out: [string, Record<string, unknown>][] = [], order = before.map(t => t.id), old = new Map(before.map(t => [t.id, t.title]));
  for (const r of rows) if (!old.has(r.id)) { out.push(['add_tab', { id: r.id, title: r.title.trim() }]); order.push(r.id); }
  for (const g of gone) { out.push(['remove_tab', { tab: g.id, ...(g.to != null && { moveTo: g.to }) }]); order.splice(order.indexOf(g.id), 1); }
  rows.forEach((r, i) => {
    const title = old.has(r.id) && old.get(r.id) !== r.title.trim() ? r.title.trim() : undefined, from = order.indexOf(r.id);
    if (from !== i) { order.splice(from, 1); order.splice(i, 0, r.id); }
    if (title || from !== i) out.push(['update_tab', { tab: r.id, ...(title && { title }), ...(from !== i && { index: i }) }]);
  });
  return out;
}
