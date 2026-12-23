// 发布：选给哪些用户角色，看检查结果和这次改了什么，确认后选中的人才看得到。只改发布给谁也在这里。
import { useEffect, useState } from 'react';
import { usedSets, type BoardCheck, type CheckNote, type Problem, type PublishCheck, type UserRole } from '@anbi/core';
import { useEngine, useUI } from './context';
import { Check, Modal, useRead, when } from './edit/kit';
import { Icon } from './icons';

export function PublishDialog({ onClose }: { onClose(): void }) {
  const e = useEngine(), id = e.state.dash, no = e.notMine(`dashboard:${id}`);
  if (!no) return <Form key={id} id={id} onClose={onClose} />;
  return (
    <Modal title={`发布「${e.conf.dashboards[id].title}」`} size="sm" onClose={onClose} foot={<><span className="gap" /><button className="btn pri" onClick={onClose}>知道了</button></>}>
      <div className="pub"><p>{no}。</p><p className="sub">{e.publishState() === 'published' ? '' : `草稿已经保存好了。发布之前，看的人${e.publishState() === 'new' ? '在目录里看不到这个看板' : '看到的还是线上的版本'}。`}</p></div>
    </Modal>
  );
}

/** 每种用户角色看这个看板时能看到什么 */
export function seesOf(r: Pick<UserRole, 'sees'>, sets: { title: string; view?: 'each' | 'same' }[]): string {
  const same = sets.filter(d => d.view === 'same'), own = r.sees ?? '自己范围内的数据';
  return !same.length ? own : same.length === sets.length ? '全部数据，大家看一样的' : `「${same.map(d => d.title).join('」「')}」看全部，其余看${own}`;
}

function Form({ id, onClose }: { id: string; onClose(): void }) {
  const e = useEngine(), ui = useUI(), d = e.conf.dashboards[id], state = e.publishState(id), old = e.conf.published[id]?.roles ?? [], last = e.meta[`published:${id}`], spaces = !!e.store.spaces, sets = usedSets(d).flatMap(k => e.conf.datasets[k] ?? []);
  const [roles, setRoles] = useState<string[]>(old), [q, setQ] = useState(''), list = useRead<{ roles: UserRole[] }>('list_user_roles', {}, [], spaces), all = list.data?.roles ?? [];
  const [check, setCheck] = useState<BoardCheck | null>(null), [bad, setBad] = useState(''), [rights, setRights] = useState<PublishCheck | null>(null), [off, setOff] = useState(''), [diff, setDiff] = useState(''), [yes, setYes] = useState(''), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setCheck(null); setBad('');
    e.run('check_dashboard', {}, 'user').then(r => { if (live) setCheck(r); }, x => { if (live) setBad((x as Error).message); });
    const v = e.meta[`published:${id}`]?.version;
    if (v) e.run('get_version', { kind: 'published', id, version: v }, 'user').then(r => { if (live) setDiff(typeof r.diff === 'string' && r.diff !== '没有差别' ? r.diff : ''); }, () => {});
    return () => { live = false; };
  }, [e, id, n]);
  // 换一次角色重新算一次：能不能发布、一共多少人、要不要确认
  const pick = roles.join();
  useEffect(() => {
    if (!spaces) return;
    let live = true;
    setOff('');
    const t = setTimeout(() => { e.run('check_publish', { dashboard: id, roles }, 'user').then(r => { if (live) setRights(r); }, x => { if (live) { setRights(null); setOff((x as Error).message); } }); }, rights ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [e, id, n, pick, spaces]); // eslint-disable-line react-hooks/exhaustive-deps

  const errors = check?.problems.filter(p => p.level === 'error') ?? [], tips = check?.problems.filter(p => p.level !== 'error') ?? [], fixable = check?.problems.filter(p => p.fix).length ?? 0, stop = rights?.errors ?? [], warns = rights?.warnings ?? [];
  const idle = state === 'published' && pick === old.join(), ask = rights?.confirm, ready = (check || bad) && (!spaces || (rights && list.data)) && !stop.length && (!ask || yes === ask) && !idle;
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const r = await e.run('publish_dashboard', { dashboard: id, ...(spaces && { roles }), ...(ask && { confirmed: true }), ...(note.trim() && { note: note.trim() }) }, 'user') as { people?: number };
      onClose();
      ui.toast(!all.length ? '已发布，看的人现在看到的就是这个版本' : !roles.length ? '已发布。没有选用户角色，还没有人能看到' : `已发布${r.people != null ? `，${r.people} 人能看到` : ''}`);
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  const locate = (p: Problem) => { onClose(); if (p.tab && p.tab !== e.tab()) void ui.act('set_tab', { tab: p.tab }).then(() => ui.act('select_widgets', { widgets: [p.widget] })); else void ui.act('select_widgets', { widgets: [p.widget] }); };
  // 修完重新检查一遍，剩下的问题和这次的改动都跟着更新
  const fix = async (args: { rules?: string[]; widgets?: string[] }) => { setBusy(true); await ui.act('fix_dashboard', args); setBusy(false); setN(x => x + 1); };
  const row = (p: Problem, i: number) => (
    <li key={i} className={p.level}>{p.level === 'error' ? <Icon.warn /> : <Icon.bulb />}<span>{p.text}{p.how && <small>{p.how}</small>}</span>
      {p.fix && <button className="link" disabled={busy} title={p.fix.label} onClick={() => void fix({ rules: [p.rule], ...(p.widget && { widgets: [p.widget] }) })}>修复</button>}
      {p.widget && <button className="link" onClick={() => locate(p)}>去看看</button>}
    </li>
  );
  const say = (level: 'error' | 'warn') => (x: CheckNote) => <li key={x.text} className={level}>{level === 'error' ? <Icon.warn /> : <Icon.bulb />}<span>{x.text}{x.how && <small>{x.how}</small>}</span></li>;
  // 控制台里已经没有的角色也列出来，才去得掉
  const rows: UserRole[] = [...all, ...(list.data ? roles.filter(r => !all.some(x => x.id === r)).map(r => ({ id: r, name: r, dept: '管理控制台里已经没有' })) : [])], k = q.trim(), shown = rows.filter(r => !k || `${r.name} ${r.dept ?? ''}`.includes(k) || roles.includes(r.id));
  return (
    <Modal title={`发布「${d.title}」`} size="md" onClose={onClose} foot={<>
      <span className="pub-err" role="alert">{err}</span><span className="gap" />
      <button className="btn" onClick={onClose}>取消</button>
      <button className={`btn ${errors.length ? 'danger' : 'pri'}`} disabled={busy || !ready} onClick={() => void go()}>{busy ? '正在发布…' : errors.length && !stop.length ? '有错误，仍然发布' : '发布'}</button>
    </>}>
      <div className="pub">
        <p>{state === 'new' ? '第一次发布。发布后，选中的人能在目录里看到它。' : state === 'published' ? '草稿和线上一致。可以在这里改发布给谁。' : `发布后，看的人立刻看到新版本。${last ? `上次发布：${last.by}，${when(last.at)}。` : ''}`}</p>
        {diff && <details open={diff.length < 160}><summary>这次改了 {diff.split('；').length} 处</summary><ul className="pub-diff">{diff.split('；').map((x, i) => <li key={i}>{x}</li>)}</ul></details>}
        {spaces && <>
          <h3>发布给谁</h3>
          {list.err ? <p className="pub-bad">{list.err}，现在不能发布 <button className="link" onClick={list.reload}>再试一次</button></p>
            : !list.data ? <p className="sub" role="status">正在读取用户角色…</p>
            : !rows.length ? <p className="sub">没有能选的用户角色。还没有接管理控制台时，登录的人都能看到已发布的看板。</p>
            : <>
              {rows.length > 8 && <input type="search" className="pub-q" placeholder="搜索用户角色" aria-label="搜索用户角色" value={q} onChange={ev => setQ(ev.target.value)} />}
              <div className="pub-roles"><table aria-label="用户角色">
                <thead><tr><th>用户角色</th><th className="n">人数</th><th>能看到的数据</th></tr></thead>
                <tbody>{shown.map(r => <tr key={r.id}><td><Check label={<span>{r.name}{r.dept && <small>{r.dept}</small>}</span>} checked={roles.includes(r.id)} onChange={v => setRoles(x => (v ? [...x, r.id] : x.filter(y => y !== r.id)))} /></td><td className="n">{r.people ?? '—'}</td><td>{seesOf(r, sets)}</td></tr>)}</tbody>
              </table></div>
              <p className="sub">{roles.length > 0 && rights?.people != null && `选了 ${roles.length} 个角色，一共 ${rights.people} 人。`}角色和里面的人在管理控制台配。</p>
            </>}
        </>}
        <h3>发布前检查{fixable > 1 && <button className="btn" disabled={busy} onClick={() => void fix({})}>一键修复 {fixable} 条</button>}</h3>
        {off && <p className="pub-bad">权限检查没有跑成功：{off} <button className="link" onClick={() => setN(x => x + 1)}>再试一次</button></p>}
        {stop.length > 0 && <><p className="pub-bad"><b>有 {stop.length} 个问题，解决以后才能发布</b></p><ul className="pub-l">{stop.map(say('error'))}</ul></>}
        {bad ? <p className="pub-bad">组件检查没有跑成功：{bad} <button className="link" onClick={() => setN(x => x + 1)}>再试一次</button></p>
          : !check ? <p className="sub" role="status">正在逐个检查组件…</p>
          : <>
            {errors.length > 0 && <><p className="pub-bad"><b>{errors.length} 个组件有错误</b>，发布后看的人会看到同样的错误。</p><ul className="pub-l">{errors.map(row)}</ul></>}
            {warns.length + tips.length > 0 && <><p className="sub">{errors.length || stop.length ? '另外' : '没有错误，'}有 {warns.length + tips.length} 条提醒，不影响发布。</p><ul className="pub-l">{warns.map(say('warn'))}{tips.map(row)}</ul></>}
            {!check.problems.length && !stop.length && !warns.length && <p className="pub-ok"><Icon.check />{check.widgets.length} 个组件都正常</p>}
          </>}
        {ask && !stop.length && !idle && <div className="pub-ask"><Check label={<span>{ask}</span>} checked={yes === ask} onChange={v => setYes(v ? ask : '')} /></div>}
        <label className="pub-note"><span>这次改了什么（选填，写进发布记录）</span><input maxLength={200} value={note} onChange={ev => setNote(ev.target.value)} onKeyDown={ev => { if (ev.key === 'Enter' && !ev.nativeEvent.isComposing && ready && !busy && !errors.length) void go(); }} /></label>
      </div>
    </Modal>
  );
}
