// 目录是一个文档，却是大家共用的：建看板、移动、改名都会改到它。这里处理两种“提交的目录不能直接写进去”的情况：
// 1. 只能看一部分看板的人，提交的目录里没有他看不到的看板 —— 放回原来的位置，不能丢。
// 2. 两个人同时改了目录 —— 改的不是同一处就合起来（各建各的看板最常见），改到同一处才算冲突。
import { BIError, clone, type MenuGroup } from '@anbi/core';

const groupOf = (m: MenuGroup[]) => new Map(m.flatMap(g => g.items.map(id => [id, g.id] as const)));
const byId = (m: MenuGroup[]) => new Map(m.map(g => [g.id, g] as const));
/** 把 id 放进 items：跟在参照顺序里它前面、又已经在 items 里的那个后面；前面一个都没有就放最前 */
function insert(items: string[], id: string, order: string[]) {
  for (let i = order.indexOf(id) - 1; i >= 0; i--) { const at = items.indexOf(order[i]); if (at >= 0) return void items.splice(at + 1, 0, id); }
  items.unshift(id);
}

/**
 * 看板还在、提交的目录里却没有：说明提交的人看不到它，放回原来的目录和位置。
 * alive 是这次提交之后还存在的看板。看板所在的目录被删掉时拒绝，否则它没有地方可去。
 */
export function keepHidden(base: MenuGroup[], mine: MenuGroup[], alive: (id: string) => boolean): MenuGroup[] {
  const has = groupOf(mine), out = clone(mine), gs = byId(out);
  for (const g of base) for (const id of g.items) {
    if (has.has(id) || !alive(id)) continue;
    const t = gs.get(g.id);
    if (!t) throw new BIError(`目录「${g.title}」里还有你看不到的看板，不能删除`, 403);
    insert(t.items, id, g.items);
  }
  return out;
}

/** 三方合并：base 是我改之前的，theirs 是别人改过的最新内容，mine 是我提交的。两边动了同一处时返回 null */
export function mergeMenu(base: MenuGroup[], theirs: MenuGroup[], mine: MenuGroup[]): MenuGroup[] | null {
  const out = clone(theirs), b = byId(base), t = byId(out), m = byId(mine), atB = groupOf(base), atT = groupOf(theirs), atM = groupOf(mine);
  // 目录：新建、改名
  for (const [i, g] of mine.entries()) {
    const was = b.get(g.id), now = t.get(g.id);
    if (!was) {
      if (now) return null;
      const x = { id: g.id, title: g.title, items: [] };
      out.splice(Math.min(i, out.length), 0, x);
      t.set(g.id, x);
    } else if (g.title !== was.title) {
      if (!now || (now.title !== was.title && now.title !== g.title)) return null;
      now.title = g.title;
    }
  }
  // 看板：新建、移到别的目录、删除
  for (const id of new Set([...atB.keys(), ...atM.keys()])) {
    const from = atB.get(id), to = atM.get(id), now = atT.get(id);
    if (to === from) continue;
    if (now !== from && now !== to) return null;
    if (now === to) continue;
    if (now) { const x = t.get(now)!; x.items = x.items.filter(y => y !== id); }
    if (to) { const x = t.get(to); if (!x) return null; insert(x.items, id, m.get(to)!.items); }
  }
  // 目录：删除。别人刚往里面放了东西或改了名就不删
  for (const g of base) {
    const now = t.get(g.id);
    if (m.has(g.id) || !now) continue;
    if (now.items.length || now.title !== g.title) return null;
    out.splice(out.indexOf(now), 1);
  }
  // 顺序：只有一边调过的，按调过的那边
  const reorder = <T>(now: T[], key: (x: T) => string, before: string[], want: string[]): boolean => {
    const ks = now.map(key), both = (xs: string[]) => xs.filter(k => before.includes(k) && want.includes(k) && ks.includes(k)), was = both(before).join('\n'), my = both(want);
    if (my.join('\n') === was || both(ks).join('\n') === my.join('\n')) return true;
    if (both(ks).join('\n') !== was) return false;
    const items = new Map(now.map(x => [key(x), x])), slots = ks.flatMap((k, i) => (my.includes(k) ? [i] : []));
    slots.forEach((at, i) => { now[at] = items.get(my[i])!; });
    return true;
  };
  for (const g of mine) { const was = b.get(g.id), now = t.get(g.id); if (was && now && !reorder(now.items, x => x, was.items, g.items)) return null; }
  return reorder(out, g => g.id, base.map(g => g.id), mine.map(g => g.id)) ? out : null;
}
