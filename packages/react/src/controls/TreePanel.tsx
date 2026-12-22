// 树形下拉：选上级等于选它下面的全部；搜索时自动展开到匹配的节点。
import { useEffect, useMemo, useState } from 'react';
import { buildTree, isAll, keyOf, stateOf, toggle, visibleRows, type TreeNode } from './tree';
import { useActive, VirtualList } from './VirtualList';

const MARK = { on: 'true', half: 'mixed', off: 'false' } as const;

export function TreePanel({ label, value, load, onChange }: { label: string; value: string[][]; load(): Promise<string[][]>; onChange(v: string[][], all: boolean): void }) {
  const [tree, setTree] = useState<TreeNode[] | null>(null), [err, setErr] = useState(''), [q, setQ] = useState('');
  // 打开时展开到已经选中的节点
  const [open, setOpen] = useState(() => new Set(value.flatMap(p => p.slice(0, -1).map((_, i) => keyOf(p.slice(0, i + 1))))));
  useEffect(() => { let live = true; load().then(r => { if (live) setTree(buildTree(r)); }, x => { if (live) setErr((x as Error).message); }); return () => { live = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => visibleRows(tree ?? [], open, q), [tree, open, q]);
  const put = (v: string[][]) => onChange(v, !!tree && isAll(tree, v));
  const flip = (k: string, on: boolean) => setOpen(s => { const n = new Set(s); on ? n.add(k) : n.delete(k); return n; });
  const { active, setActive, keys } = useActive(rows.length, {
    pick: i => put(toggle(tree!, value, rows[i].node.path)),
    right: i => { const r = rows[i]; if (!r.node.children.length) return; if (!r.open) flip(r.node.key, true); else return i + 1; },
    left: i => { const r = rows[i]; if (r.open) { flip(r.node.key, false); return; } for (let j = i - 1; j >= 0; j--) if (rows[j].level < r.level) return j; }
  });
  const id = 'anbi-qtree', deep = (tree ?? []).some(n => n.children.length);
  return (
    <div className="qpanel" onKeyDown={keys}>
      <input type="search" className="qsearch" placeholder={`搜索${label}`} aria-label={`搜索${label}`} value={q} onChange={ev => { setQ(ev.target.value); setActive(ev.target.value ? 0 : -1); }} />
      <div className="qtools">
        <button disabled={!tree?.length} onClick={() => put(tree!.map(n => n.path))}>全选</button>
        <button disabled={!value.length} onClick={() => put([])}>清空</button>
        {deep && !q && <button onClick={() => setOpen(open.size ? new Set() : new Set(tree!.map(n => n.key)))}>{open.size ? '收起' : '展开'}</button>}
        <span className="sub">{value.length ? `已选 ${value.length} 处` : '不选就是全部'}</span>
      </div>
      {err ? <p className="qnote warn" role="alert">{err}</p> : !tree ? <p className="qnote">加载中…</p> : !rows.length ? <p className="qnote">没有匹配的内容</p> : (
        <VirtualList n={rows.length} active={active} id={id} label={label} multi tree row={i => {
          const { node, level, open: on } = rows[i], st = stateOf(value, node.path);
          return (
            <div role="treeitem" id={`${id}-${i}`} aria-level={level + 1} aria-checked={MARK[st]} aria-expanded={node.children.length ? on : undefined} className={`qopt${i === active ? ' act' : ''}`} style={{ paddingLeft: 6 + level * 18 }} title={node.path.join(' / ')} onClick={() => { setActive(i); put(toggle(tree, value, node.path)); }}>
              {node.children.length ? <button type="button" className={`qtw${on ? ' on' : ''}`} tabIndex={-1} aria-label={`${on ? '收起' : '展开'} ${node.name}`} onClick={ev => { ev.stopPropagation(); flip(node.key, !on); }} /> : <i className="qtw" aria-hidden="true" />}
              <i className={`qck ${st}`} aria-hidden="true" /><span>{node.name}</span>{node.children.length > 0 && <small>{node.children.length}</small>}
            </div>
          );
        }} />
      )}
    </div>
  );
}
