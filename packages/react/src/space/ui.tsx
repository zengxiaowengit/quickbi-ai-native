// 空间页面公用的部件：页面标题、表格、选人、空间列表。
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { SPACE_KEY, type LogEntry, type Person, type SpaceAccount, type SpaceInfo } from '@anbi/core';
import { useEngine } from '../context';
import { Combo, useRead } from '../edit/kit';

export const Sheet = ({ title, sub, right, children }: { title: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode }) => (
  <div className="sp"><div className="sp-head"><h1>{title}</h1>{sub && <span className="sub">{sub}</span>}<span className="gap" />{right}</div>{children}</div>
);
/** 表格。列多时在框里左右滚动，页面不跟着动。list 用在弹窗里，超出高度时表头不动 */
export const Grid = ({ label, head, children, list }: { label: string; head: string[]; children: ReactNode; list?: boolean }) => (
  <div className={`sp-tw${list ? ' sp-list' : ''}`} tabIndex={0} role="group" aria-label={label}><table className="sp-table" aria-label={label}><thead><tr>{head.map((h, i) => <th key={i} scope="col">{h || <span className="unseen">操作</span>}</th>)}</tr></thead><tbody>{children}</tbody></table></div>
);
export const Bar = ({ note, children }: { note?: ReactNode; children?: ReactNode }) => <div className="sp-bar">{note && <span className="sub">{note}</span>}<span className="gap" />{children}</div>;
/** 数据平台没有登记的 */
export const Miss = ({ children = '没有登记' }: { children?: ReactNode }) => <span className="sp-miss">{children}</span>;

/** 选人：到管理控制台按姓名、工号找。控制台读不到时可以直接用工号 */
export function PersonPick({ label, value, onChange, not = [], near = [] }: { label: string; value?: Person; onChange(p: Person): void; /** 不列出来的人 */ not?: string[]; /** 还没输入时先列这些人 */ near?: Person[] }) {
  const e = useEngine(), [q, setQ] = useState(''), [got, setGot] = useState<{ q: string; people: Person[]; err?: string } | null>(null), k = q.trim();
  useEffect(() => {
    if (!k) return;
    let live = true;
    const t = setTimeout(() => e.run('search_people', { q: k }, 'user').then(r => { if (live) setGot({ q: k, people: r.people }); }, x => { if (live) setGot({ q: k, people: [], err: (x as Error).message }); }), 250);
    return () => { live = false; clearTimeout(t); };
  }, [e, k]);
  const ready = got?.q === k, list = (!k ? near : ready ? got.people : []).filter(p => !not.includes(p.user)), typed = !!k && ready && !!got.err && !not.includes(k) && /^[\w.@-]+$/.test(k);
  return (
    <Combo label={label} value={value?.user} text={value && `${value.name}（${value.user}）`} placeholder="按姓名或工号找" onSearch={setQ}
      options={[...list.map(p => ({ value: p.user, label: p.name, hint: [p.user, p.dept].filter(Boolean).join(' · ') })), ...(typed ? [{ value: k, label: `工号 ${k}`, hint: '管理控制台读不到，直接用这个工号' }] : [])]}
      foot={!k ? !near.length && <p className="sp-tip">输入姓名或工号</p> : !ready ? <p className="sp-tip">正在找…</p> : got.err ? <p className="sp-tip bad" role="alert">{got.err}</p> : !list.length && <p className="sp-tip">没有找到{got.people.length ? '，已经在里面的人不列出来' : ''}</p>}
      onChange={u => { onChange(list.find(p => p.user === u) ?? { user: u, name: u }); setQ(''); }} />
  );
}

/** 能进的空间；平台管理员是全部空间和能选的空间账号。建了、改了空间就重新读 */
export function useSpaceList() {
  const e = useEngine(), r = useRead<{ spaces: SpaceInfo[]; accounts?: SpaceAccount[] }>('list_spaces', {}, [e.meta[SPACE_KEY]?.version]), reload = useRef(r.reload);
  reload.current = r.reload;
  useEffect(() => e.on((type, d: LogEntry) => { if (type === 'log' && d.ok && (d.name === 'create_space' || d.name === 'update_space')) reload.current(); }), [e]);
  return r;
}

/** 每个人的部门，从管理控制台读；读不到就不显示，不影响别的 */
export function useDepts(users: string[]): Record<string, string | undefined> {
  const e = useEngine(), [m, setM] = useState<Record<string, string | undefined>>({}), asked = useRef(new Set<string>()), key = users.join();
  const ask = useCallback((u: string) => { asked.current.add(u); return e.run('search_people', { q: u }, 'user').then((r: { people: Person[] }) => { const dept = r.people.find(p => p.user === u)?.dept; if (dept) setM(x => ({ ...x, [u]: dept })); }, () => {}); }, [e]);
  useEffect(() => { void Promise.all(key.split(',').filter(u => u && !asked.current.has(u)).slice(0, 100).map(ask)); }, [key, ask]);
  return m;
}
