// 下拉：多选、单选、搜索、反选。已经选中的排在最前面；取值太多一次列不全时，按输入的字去服务端查。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useActive, VirtualList } from './VirtualList';

/** 服务端一次最多给这么多取值 */
const CAP = 2000;
/** 一个条件最多选这么多项 */
const LIMIT = 1000;

export function ListPanel({ label, value, single, load, version, onChange, onDone }: {
  label: string; value: string[]; single?: boolean; load(q: string): Promise<string[]>; /** 变了就重新取可选值（上级条件改了） */ version: string; onChange(v: string[], all: boolean): void; onDone(): void;
}) {
  const [all, setAll] = useState<string[] | null>(null), [err, setErr] = useState(''), [q, setQ] = useState(''), [found, setFound] = useState<string[] | null>(null), [note, setNote] = useState('');
  const get = useRef(load), first = useRef(value), k = q.trim().toLowerCase(), many = (all?.length ?? 0) >= CAP;
  get.current = load;
  useEffect(() => { let live = true; setErr(''); get.current('').then(v => { if (live) setAll(v); }, x => { if (live) setErr((x as Error).message); }); return () => { live = false; }; }, [version]);
  useEffect(() => {
    setFound(null);
    if (!many || !k) return;
    let live = true;
    const t = setTimeout(() => get.current(q.trim()).then(v => { if (live) setFound(v); }, x => { if (live) setErr((x as Error).message); }), 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, many, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = useMemo(() => new Set(value), [value]);
  // 打开时已经选中的排在前面；打开后再勾选不改变位置，免得点着点着跑了
  const shown = useMemo(() => {
    const pinned = first.current, set = new Set(pinned), base = found ?? all ?? [], list = [...(found ? [] : pinned), ...base.filter(v => found || !set.has(v))];
    return k ? list.filter(v => v.toLowerCase().includes(k)) : list;
  }, [all, found, k]);
  const put = (next: string[]) => {
    if (next.length > LIMIT) { setNote(`最多选 ${LIMIT} 项。要看全部时清空就行`); return; }
    setNote('');
    onChange(next, !!all && !many && next.length > 0 && all.every(v => next.includes(v)));
  };
  const rows = single ? ['', ...shown] : shown;
  const pick = (i: number) => {
    const v = rows[i];
    if (single) { onChange(v ? [v] : [], false); onDone(); return; }
    put(cur.has(v) ? value.filter(x => x !== v) : [...value, v]);
  };
  const { active, setActive, keys } = useActive(rows.length, { pick }), id = 'anbi-qlist';
  return (
    <div className="qpanel" onKeyDown={keys}>
      <input type="search" className="qsearch" placeholder={many ? `输入文字查找${label}` : `搜索${label}`} aria-label={`搜索${label}`} role="combobox" aria-expanded="true" aria-controls={id} aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined} value={q} onChange={ev => { setQ(ev.target.value); setActive(ev.target.value ? 0 : -1); }} />
      {!single && <div className="qtools">
        <button disabled={!shown.length} onClick={() => put([...new Set([...value, ...shown])])}>{k ? '选中搜到的' : '全选'}</button>
        <button disabled={!shown.length} onClick={() => { const s = new Set(shown); put([...value.filter(v => !s.has(v)), ...shown.filter(v => !cur.has(v))]); }}>反选</button>
        <button disabled={!value.length} onClick={() => put([])}>清空</button>
        <span className="sub">{value.length ? `已选 ${value.length}${all && !many ? ` / ${all.length}` : ''}` : '不选就是全部'}</span>
      </div>}
      {note && <p className="qnote warn" role="alert">{note}</p>}
      {err ? <p className="qnote warn" role="alert">{err}</p> : !all || (many && k && !found) ? <p className="qnote">加载中…</p> : !shown.length ? <p className="qnote">{k ? '没有匹配的取值' : '没有可选的取值'}</p> : (
        <VirtualList n={rows.length} active={active} id={id} label={label} multi={!single} row={i => {
          const v = rows[i], on = single ? (v ? cur.has(v) : !value.length) : cur.has(v);
          return <div role="option" id={`${id}-${i}`} aria-selected={on} className={`qopt${i === active ? ' act' : ''}${single ? ' one' : ''}`} title={v} onClick={() => { setActive(i); pick(i); }}><i className={`qck${on ? ' on' : ''}`} aria-hidden="true" /><span>{v || '全部'}</span></div>;
        }} />
      )}
      {many && !k && <p className="qnote">取值很多，这里只列出一部分，输入文字可以查到其余的。</p>}
    </div>
  );
}
