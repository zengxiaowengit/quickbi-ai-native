// 发布：先跑一遍检查，列出问题和这次改了什么，确认后看的人才看得到。没有发布权限的人看到说明。
import { useEffect, useRef, useState } from 'react';
import type { BoardCheck, Problem } from '@anbi/core';
import { useEngine, useUI } from './context';
import { Modal, when } from './edit/kit';
import { Icon } from './icons';

export function PublishDialog({ onClose }: { onClose(): void }) {
  const e = useEngine(), ui = useUI(), id = e.state.dash, d = e.board(), first = e.publishState() === 'new', shared = d.access === 'menu' && !e.canSharedAccount, can = e.canPublish && !shared, [check, setCheck] = useState<BoardCheck | null>(null), [bad, setBad] = useState(''), [diff, setDiff] = useState(''), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [n, setN] = useState(0), input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    if (!can) return;
    let live = true;
    setCheck(null); setBad('');
    e.run('check_dashboard', {}, 'user').then(r => { if (live) setCheck(r); }, x => { if (live) setBad((x as Error).message); });
    const v = e.meta[`published:${id}`]?.version;
    if (v) e.run('get_version', { kind: 'published', id, version: v }, 'user').then(r => { if (live) setDiff(typeof r.diff === 'string' ? r.diff : ''); }, () => {});
    return () => { live = false; };
  }, [e, id, n, can]);
  const errors = check?.problems.filter(p => p.level === 'error') ?? [], rest = check?.problems.filter(p => p.level !== 'error') ?? [], fixable = check?.problems.filter(p => p.fix).length ?? 0, last = e.meta[`published:${id}`];
  const go = async () => {
    setBusy(true); setErr('');
    try { await e.run('publish_dashboard', { ...(note.trim() && { note: note.trim() }) }, 'user'); onClose(); ui.toast('已发布，看的人现在看到的就是这个版本'); }
    catch (x) { setErr((x as Error).message); setBusy(false); }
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
  if (!can) return (
    <Modal title="发布看板" size="sm" onClose={onClose} foot={<><span className="gap" /><button className="btn pri" onClick={onClose}>知道了</button></>}>
      <div className="pub"><p>{shared && e.canPublish ? '这个看板用公共账号查数，能打开的人都会看到公共账号能看的数，你没有发布这种看板的权限。' : '你可以改草稿，但没有发布权限。'}</p><p className="sub">草稿已经保存好了，请找{shared && e.canPublish ? '有这个权限的人' : '看板管理员'}来发布。发布之前，看的人{first ? '在目录里看不到这个看板' : '看到的还是线上的版本'}。</p></div>
    </Modal>
  );
  return (
    <Modal title={`发布「${d.title}」`} size="sm" onClose={onClose} foot={<>
      <span className="pub-err" role="alert">{err}</span><span className="gap" />
      <button className="btn" onClick={onClose}>取消</button>
      <button className={`btn ${errors.length ? 'danger' : 'pri'}`} disabled={busy || (!check && !bad)} onClick={() => void go()}>{errors.length ? '有错误，仍然发布' : '发布'}</button>
    </>}>
      <div className="pub">
        <p>{first ? '第一次发布。发布后，有这个看板菜单权限的人就能在目录里看到它。' : `发布后，看的人立刻看到新版本。${last ? `上次发布：${last.by}，${when(last.at)}。` : ''}`}</p>
        {diff && diff !== '没有差别' && <details open={diff.length < 160}><summary>这次改了 {diff.split('；').length} 处</summary><ul className="pub-diff">{diff.split('；').map((x, i) => <li key={i}>{x}</li>)}</ul></details>}
        <h3>发布前检查{fixable > 1 && <button className="btn" disabled={busy} onClick={() => void fix({})}>一键修复 {fixable} 条</button>}</h3>
        {bad ? <p className="pub-bad">检查没有跑成功：{bad} <button className="link" onClick={() => setN(x => x + 1)}>再试一次</button></p>
          : !check ? <p className="sub" role="status">正在逐个检查组件…</p>
          : <>
            {errors.length > 0 && <><p className="pub-bad"><b>{errors.length} 个组件有错误</b>，发布后看的人会看到同样的错误。</p><ul className="pub-l">{errors.map(row)}</ul></>}
            {rest.length > 0 && <><p className="sub">{errors.length ? '另外' : '没有错误，'}有 {rest.length} 条建议，不影响发布。</p><ul className="pub-l">{rest.map(row)}</ul></>}
            {!check.problems.length && <p className="pub-ok"><Icon.check />{check.widgets.length} 个组件都正常</p>}
          </>}
        <label className="pub-note"><span>这次改了什么（选填，写进发布记录）</span><input ref={input} maxLength={200} value={note} onChange={ev => setNote(ev.target.value)} onKeyDown={ev => { if (ev.key === 'Enter' && !ev.nativeEvent.isComposing && check && !errors.length) void go(); }} /></label>
      </div>
    </Modal>
  );
}
