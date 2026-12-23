// 访问记录：谁在什么时候打开、查询、导出、分享了什么，用哪个账号、当时能看多大范围。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccessLog } from '@anbi/core';
import { useEngine } from '../context';
import { Combo, Notice, Select, TextBox, when } from '../edit/kit';
import { ACTIONS, logHow, logRows, logText } from './model';
import { Bar, Grid } from './ui';

const PICK = (['open', 'query', 'export', 'share', 'check'] as const).map(k => [k, ACTIONS[k]] as const);
/** all：平台管理员看全部空间的 */
export function Log({ all }: { all?: boolean }) {
  const e = useEngine(), [ask, setAsk] = useState({ user: '', dashboard: '', action: '' }), [got, setGot] = useState<{ items: AccessLog[]; more: boolean } | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), turn = useRef(0);
  const load = useCallback(async (before?: string) => {
    const n = ++turn.current;
    setBusy(true); setErr('');
    try {
      const r: { items: AccessLog[]; more: boolean } = await e.run('list_access_log', { ...Object.fromEntries(Object.entries(ask).filter(([, v]) => v)), ...(all && { all }), ...(before && { before }) }, 'user');
      if (n === turn.current) setGot(x => ({ items: before && x ? [...x.items, ...r.items] : r.items, more: r.more }));
    } catch (x) { if (n === turn.current) { setErr((x as Error).message); if (!before) setGot(null); } }
    if (n === turn.current) setBusy(false);
  }, [e, ask, all]);
  useEffect(() => { void load(); }, [load]);
  const mine = !all && !e.isOwner, set = (x: Partial<typeof ask>) => setAsk(a => ({ ...a, ...x }));
  return <>
    <Bar note={`${all ? '全部空间的' : mine ? '你自己的，和你建的看板的' : '这个空间的'}查看记录，写明当时用的账号和能看的范围`} />
    <div className="sp-pick">
      {!mine && <TextBox lazy label="工号" placeholder="工号" value={ask.user} onChange={v => set({ user: v.trim() })} />}
      {!all && <Combo label="看板" empty="全部看板" value={ask.dashboard || undefined} options={Object.entries(e.conf.dashboards).map(([value, d]) => ({ value, label: d.title }))} onChange={v => set({ dashboard: v })} />}
      <Select label="做了什么" empty="全部操作" value={ask.action} options={PICK} onChange={v => set({ action: v })} />
      <button className="btn" disabled={busy} onClick={() => void load()}>刷新</button>
    </div>
    {err && <Notice tone="bad">{err}</Notice>}
    {!got ? !err && <p className="sub">正在读取…</p> : !got.items.length ? <Notice>没有这样的记录。</Notice> : (
      <Grid label="访问记录" head={['时间', ...(all ? ['空间'] : []), '谁', '做了什么', '当时怎么查的', '结果']}>{got.items.map(l => <tr key={l.id}>
        <td className="sp-num"><time dateTime={l.at}>{when(l.at)}</time></td>{all && <td>{l.space ?? '—'}</td>}<td>{l.name ?? l.user}<small>{l.user}</small></td><td>{logText(l)}</td><td className="sp-how">{logHow(l) || '—'}</td>
        <td className="sp-num">{l.error ? <span className="sp-miss" title={l.error}>没有成功</span> : logRows(l)}</td>
      </tr>)}</Grid>
    )}
    {got?.more && <p className="sp-more"><button className="btn" disabled={busy} onClick={() => void load(got.items.at(-1)?.id)}>{busy ? '正在读取…' : '再看更早的'}</button></p>}
  </>;
}
