// 历史：草稿每次修改（谁、人还是 AI、改了什么，能对比、能恢复）、线上的发布记录、回收站、给全部配置打的标签。
import { useState } from 'react';
import { docKey, isSingle, parseKey, SETTINGS_KEY, SPACE_KEY, type DeletedDoc, type DocKey, type DocKind, type Release, type VersionInfo } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { datasetDiff } from './dataset/model';
import { Combo, Modal, Notice, Seg, Tabs, TextBox, useRead, useRun, when, Who, type Opt } from './kit';

type Tab = 'versions' | 'published' | 'deleted' | 'releases';
export function HistoryPanel({ onClose, tab: tab0 = 'versions', doc }: { onClose(): void; tab?: Tab; doc?: DocKey }) {
  const [tab, setTab] = useState<Tab>(tab0), member = useEngine().canEdit;
  return (
    <Modal title="历史版本" onClose={onClose}>
      {/* 不是空间成员的平台管理员只看得到系统设置的 */}
      {member && <Tabs label="历史版本" items={[['versions', '每次修改'], ['published', '发布记录'], ['deleted', '回收站'], ['releases', '全部快照']] as const} cur={tab} onPick={setTab} />}
      <div className="hs" role="tabpanel" key={tab}>
        {tab === 'deleted' ? <Deleted /> : tab === 'releases' ? <Releases /> : <Versions live={tab === 'published'} doc={doc} />}
      </div>
    </Modal>
  );
}

/** live：看线上内容的发布记录；否则看草稿、数据集、目录和系统设置的每次修改 */
function Versions({ live, doc }: { live: boolean; doc?: DocKey }) {
  const e = useEngine(), ui = useUI(), boards = Object.entries(e.conf.dashboards).filter(([k]) => !live || e.conf.published[k]), main: DocKind = live ? 'published' : 'dashboard';
  const [key, setKey] = useState<DocKey>(() => (doc && !live ? doc : boards.some(([k]) => k === e.state.dash) ? docKey(main, e.state.dash) : live ? (boards[0] ? docKey(main, boards[0][0]) : '') : 'menu:main')), { kind, id } = key ? parseKey(key) : { kind: main, id: '' }, args = { kind, ...(!isSingle(kind) && { id }) };
  const list = useRead<{ items: VersionInfo[] }>('list_versions', { ...args, limit: 50 }, [key, e.meta[key]?.version]), { run, busy, err } = useRun(), [diff, setDiff] = useState<Record<number, string>>({});
  if (!key) return <Notice>还没有发布过看板。</Notice>;
  const opts: Opt[] = [...boards.map(([k, d]) => ({ value: docKey(main, k), label: d.title, group: '看板' })), ...(live ? [] : [...(!e.canEdit ? [] : [...Object.values(e.conf.datasets).map(d => ({ value: docKey('dataset', d.id), label: d.title, group: '数据集' })), { value: 'menu:main', label: '目录', group: '其他' }, ...(e.conf.space ? [{ value: SPACE_KEY, label: '空间设置', group: '其他' }] : [])]), ...(e.canAdmin ? [{ value: SETTINGS_KEY, label: '系统设置', group: '其他' }] : [])])];
  const show = async (v: number) => {
    if (diff[v] != null) return setDiff(({ [v]: _, ...rest }) => rest);
    const r = await run<{ diff?: string; body: unknown }>('get_version', { ...args, version: v });
    if (r) setDiff(d => ({ ...d, [v]: r.diff ?? (kind === 'dataset' && r.body && e.conf.datasets[id] ? datasetDiff(r.body as (typeof e.conf.datasets)[string], e.conf.datasets[id]) : kind === 'space' ? '空间的成员、分到的表、说明或状态不一样' : '目录的名称、顺序或里面的看板不一样') }));
  };
  // 换回线上的内容、恢复空间设置是空间超管的事；草稿、数据集按能不能编辑
  const can = live || kind === 'space' ? e.isOwner : kind === 'settings' ? e.canAdmin : kind === 'dashboard' ? !e.notEditable(id) : e.canEdit;
  const restore = async (v: number) => {
    if (await ui.confirm({ title: live ? `把线上换回第 ${v} 版` : `恢复到第 ${v} 版`, text: live ? '看的人马上看到这一版，草稿不受影响。之后还能再换回来。' : kind === 'settings' ? '马上对所有人生效。之后还能撤销，也能再恢复回来。' : '会生成一个新版本，之后还能撤销，也能再恢复回来。', ok: live ? '换回这一版' : '恢复' }) && await run('restore_version', { ...args, version: v })) { setDiff({}); list.reload(); }
  };
  return <>
    <div className="hs-bar"><Combo label="看哪一个的历史" value={key} options={opts} onChange={v => { setKey(v); setDiff({}); }} />{live && <span className="sub">看的人看到的是最新一版。</span>}</div>
    {err && <Notice tone="bad">{err}</Notice>}
    {list.err ? <Notice tone="bad">{list.err}</Notice> : !list.data ? <p className="ds-none">正在读取…</p> : !list.data.items.length ? <Notice>还没有记录。</Notice> : (
      <ol className="hs-list">{list.data.items.map((v, i) => (
        <li key={v.version}>
          <div><b>{v.version}</b><span>{v.deleted ? '删除：' : ''}{v.text}</span><Who by={v.by} actor={v.actor} /><time dateTime={v.at}>{when(v.at)}</time>
            <div>{i === 0 ? <em>{live ? '线上' : '现在'}</em> : !v.deleted && <><button type="button" className="link" aria-expanded={diff[v.version] != null} disabled={busy} onClick={() => show(v.version)}>{diff[v.version] != null ? '收起' : '有什么不同'}</button>{can && <button type="button" className="link" disabled={busy} onClick={() => restore(v.version)}>{live ? '换回这版' : '恢复'}</button>}</>}</div>
          </div>
          {diff[v.version] != null && <p>从这一版到现在的{live ? '草稿' : '内容'}：{diff[v.version] || '没有变化'}</p>}
        </li>
      ))}</ol>
    )}
  </>;
}

function Deleted() {
  const [kind, setKind] = useState<DocKind>('dashboard'), list = useRead<{ items: DeletedDoc[] }>('list_deleted', { kind }, [kind]), { run, busy, err } = useRun(), ui = useUI();
  return <>
    <div className="hs-bar"><Seg label="类型" items={[['dashboard', '看板'], ['dataset', '数据集']] as [DocKind, string][]} cur={kind} onPick={setKind} /></div>
    {(err || list.err) && <Notice tone="bad">{err || list.err}</Notice>}
    {!list.data ? !list.err && <p className="ds-none">正在读取…</p> : !list.data.items.length ? <Notice>回收站是空的。</Notice> : (
      <ol className="hs-list">{list.data.items.map(d => <li key={d.id}><div><span>{d.title}</span><Who by={d.by} /><time dateTime={d.at}>{when(d.at)}删除</time><div><button type="button" className="link" disabled={busy} onClick={async () => { if (await run('restore_version', { kind, id: d.id })) { ui.toast(`「${d.title}」恢复了`); list.reload(); } }}>恢复</button></div></div></li>)}</ol>
    )}
  </>;
}

function Releases() {
  const e = useEngine(), ui = useUI(), list = useRead<{ items: (Omit<Release, 'docs'> & { docs: number })[] }>('list_releases', {}, []), { run, busy, err } = useRun(), [name, setName] = useState(''), [note, setNote] = useState('');
  const create = async () => { if (await run('create_release', { name: name.trim(), ...(note.trim() && { note: note.trim() }) })) { setName(''); setNote(''); list.reload(); } };
  const back = async (r: { id: number; name: string }) => {
    if (await ui.confirm({ title: `全部回到「${r.name}」`, text: '所有看板、数据集和目录都恢复到那时的样子，之后新建的会进回收站。算一次修改，可以撤销。', ok: '全部恢复', danger: true }) && await run('restore_release', { release: r.id })) list.reload();
  };
  return <>
    <p className="we-n">把现在的全部看板、数据集和目录记下来。大改之前记一次，出问题能整体回去。{!e.isOwner && '空间超管才能记和恢复。'}</p>
    {e.isOwner && <form className="hs-bar" onSubmit={ev => { ev.preventDefault(); if (name.trim()) void create(); }}><TextBox label="名称" placeholder="名称，如：改版之前" max={40} value={name} onChange={setName} /><TextBox label="说明" placeholder="说明，可以不填" max={500} value={note} onChange={setNote} /><button className="btn pri" disabled={busy || !name.trim()}>记下来</button></form>}
    {(err || list.err) && <Notice tone="bad">{err || list.err}</Notice>}
    {!list.data ? !list.err && <p className="ds-none">正在读取…</p> : !list.data.items.length ? <Notice>还没有快照。</Notice> : (
      <ol className="hs-list">{list.data.items.map(r => <li key={r.id}><div><span>{r.name}{r.note && <small>{r.note}</small>}</span><Who by={r.by} /><time dateTime={r.at}>{when(r.at)}</time><div>{e.isOwner && <button type="button" className="link" disabled={busy} onClick={() => back(r)}>全部回到这时</button>}</div></div></li>)}</ol>
    )}
  </>;
}
