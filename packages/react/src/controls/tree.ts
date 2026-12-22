// 树形筛选的计算。选中的内容存成路径（从上到下的取值），规则：
//   - 选上级等于选下面全部，所以上级选中后不再单独记下级
//   - 一个节点的下级全选上了，就收成选中它自己；这样半选、全选只有一种写法
export interface TreeNode { name: string; path: string[]; key: string; children: TreeNode[] }

export const keyOf = (p: string[]) => p.join('\u0001');
const under = (p: string[], top: string[]) => p.length > top.length && top.every((v, i) => p[i] === v);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** 各级取值的组合 → 树，保持原来的顺序 */
export function buildTree(rows: string[][]): TreeNode[] {
  const root: TreeNode[] = [], index = new Map<string, TreeNode>();
  for (const r of rows) {
    let list = root;
    for (let i = 0; i < r.length; i++) {
      const path = r.slice(0, i + 1), key = keyOf(path);
      let n = index.get(key);
      if (!n) { n = { name: r[i], path, key, children: [] }; index.set(key, n); list.push(n); }
      list = n.children;
    }
  }
  return root;
}
export function stateOf(sel: string[][], path: string[]): 'on' | 'half' | 'off' {
  if (sel.some(p => same(p, path) || under(path, p))) return 'on';
  return sel.some(p => under(p, path)) ? 'half' : 'off';
}
const childrenOf = (tree: TreeNode[], path: string[]): TreeNode[] => path.reduce<TreeNode[]>((list, v) => list.find(n => n.name === v)?.children ?? [], tree);

/** 点一个节点：没选中就选上（半选也算没选中），选中了就去掉 */
export function toggle(tree: TreeNode[], sel: string[][], path: string[]): string[][] {
  if (stateOf(sel, path) !== 'on') return tidy(tree, [...sel.filter(p => !under(p, path) && !same(p, path)), path]);
  const top = sel.find(p => same(p, path) || under(path, p))!, rest = sel.filter(p => p !== top);
  // 上级选中时去掉其中一个：上级拆成其余的兄弟节点
  for (let i = top.length; i < path.length; i++) rest.push(...childrenOf(tree, path.slice(0, i)).filter(n => n.name !== path[i]).map(n => n.path));
  return tidy(tree, rest);
}
/** 下级全选时收成上级，按树上的顺序排好 */
export function tidy(tree: TreeNode[], sel: string[][]): string[][] {
  const out: string[][] = [], known = new Set<string>();
  const walk = (list: TreeNode[]): string[][] => list.flatMap(n => {
    known.add(n.key);
    if (sel.some(p => same(p, n.path))) { mark(n); return [n.path]; }
    const kids = walk(n.children);
    return n.children.length && kids.length === n.children.length && kids.every(k => k.length === n.path.length + 1) ? [n.path] : kids;
  });
  const mark = (n: TreeNode) => { known.add(n.key); n.children.forEach(mark); };
  out.push(...walk(tree));
  // 树上暂时没有的（没有数据的节点）保留，不悄悄丢掉
  out.push(...sel.filter(p => !known.has(keyOf(p))));
  return out;
}
/** 顶层全部选上，等于不限 */
export const isAll = (tree: TreeNode[], sel: string[][]) => tree.length > 0 && tree.every(n => sel.some(p => same(p, n.path)));

export interface TreeRow { node: TreeNode; level: number; open: boolean }
/** 现在要显示的行。搜索时只留匹配的节点和它的上级，并自动展开；匹配到上级时下级收着，可以再展开 */
export function visibleRows(tree: TreeNode[], open: Set<string>, q = ''): TreeRow[] {
  const out: TreeRow[] = [], k = q.trim().toLowerCase(), hit = (n: TreeNode): boolean => n.name.toLowerCase().includes(k), deep = (n: TreeNode): boolean => n.children.some(c => hit(c) || deep(c));
  const walk = (list: TreeNode[], level: number, free: boolean) => {
    for (const n of list) {
      const inside = !!k && !free && deep(n), show = !k || free || hit(n) || inside;
      if (!show) continue;
      const on = inside || open.has(n.key);
      out.push({ node: n, level, open: on && n.children.length > 0 });
      if (on) walk(n.children, level + 1, free || (!!k && hit(n) && !inside));
    }
  };
  walk(tree, 0, false);
  return out;
}
