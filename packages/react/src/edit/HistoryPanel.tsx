// 版本与发布：每个文档的历史版本（谁、人还是 AI、改了什么，可对比、可恢复）、回收站、发布标签。
// 列表用读取类命令（list_versions / list_deleted / list_releases），恢复用 restore_version / restore_release。
import { useState } from 'react';
import { docKey, parseKey, type DeletedDoc, type DocKey, type DocKind, type Release, type VersionInfo } from '@litebi/core';
import { useEngine } from '../context';
import { Field, Modal, Seg, Select, Who, useRead, useRun, when, type ConfirmOptions } from './kit';

type Tab = 'versions' | 'deleted' | 'releases';

export function HistoryPanel({ onClose, confirm, tab: tab0 = 'versions' }: { onClose(): void; confirm(o: ConfirmOptions): Promise<boolean>; tab?: Tab }) {
  const [tab, setTab] = useState<Tab>(tab0);
  return (
    <Modal size="md" title="版本与发布" onClose={onClose} sub={<Seg<Tab> label="内容" items={[['versions', '历史版本'], ['deleted', '回收站'], ['releases', '发布标签']] as const} cur={tab} onPick={setTab} />}>
      {tab === 'versions' && <Versions confirm={confirm} />}
      {tab === 'deleted' && <Deleted />}
      {tab === 'releases' && <Releases confirm={confirm} />}
    </Modal>
  );
}

function Versions({ confirm }: { confirm(o: ConfirmOptions): Promise<boolean> }) {
  const e = useEngine(), [key, setKey] = useState<DocKey>(() => (e.hasBoard() ? docKey('dashboard', e.state.dash) : 'menu:main'));
  const { kind, id } = parseKey(key), args = { kind, ...(kind !== 'menu' && { id }) };
  const list = useRead<{ items: VersionInfo[] }>('list_versions', { ...args, limit: 50 }, [key, e.meta[key]?.version]);
  const { run, busy, err } = useRun(), [diff, setDiff] = useState<Record<number, string>>({});
  const opts = [
    ...Object.entries(e.conf.dashboards).map(([k, d]) => [docKey('dashboard', k), `看板 · ${d.title}`] as const),
    ['menu:main', '目录'] as const,
    ...Object.values(e.conf.datasets).map(d => [docKey('dataset', d.id), `数据集 · ${d.title}`] as const)
  ];
  const show = async (v: number) => {
    if (diff[v] != null) return setDiff(({ [v]: _, ...rest }) => rest);
    const r = await run<{ diff?: string; body: unknown }>('get_version', { ...args, version: v });
    if (r) setDiff(d => ({ ...d, [v]: r.diff ?? (r.body == null ? '删除记录' : '和当前内容不同（数据集、目录暂不显示逐项差别）') }));
  };
  const restore = async (v: number) => {
    if (await confirm({ title: `恢复到版本 ${v}`, text: '恢复会生成一个新版本，之后还能撤销或再恢复回来。', ok: '恢复' })) {
      if (await run('restore_version', { ...args, version: v })) { setDiff({}); list.reload(); }
    }
  };
  return <>
    <div className="bar"><Field label="查看"><Select label="查看哪个文档的历史" value={key} options={opts} onChange={v => { if (v) { setKey(v); setDiff({}); } }} /></Field></div>
    {err && <p className="err">{err}</p>}
    {list.err ? <p className="err">{list.err}</p> : list.loading && !list.data ? <p className="note">读取中…</p> : (
      <ol className="vlist">
        {list.data?.items.map((v, i) => (
          <li key={v.version}>
            <div className="vrow">
              <b className="vno">v{v.version}</b>
              <span className="vtx">{v.deleted ? '删除：' : ''}{v.text}</span>
              <Who by={v.by} actor={v.actor} />
              <time dateTime={v.at}>{when(v.at)}</time>
              {i === 0 ? <span className="sub">当前</span> : <span className="acts">
                {kind === 'dashboard' && !v.deleted && <button className="link" disabled={busy} onClick={() => show(v.version)}>{diff[v.version] != null ? '收起' : '和当前对比'}</button>}
                {!v.deleted && <button className="link" disabled={busy} onClick={() => restore(v.version)}>恢复</button>}
              </span>}
            </div>
            {diff[v.version] != null && <p className="diff">相比这个版本，当前：{diff[v.version]}</p>}
          </li>
        ))}
      </ol>
    )}
  </>;
}

function Deleted() {
  const [kind, setKind] = useState<DocKind>('dashboard'), list = useRead<{ items: DeletedDoc[] }>('list_deleted', { kind }, [kind]), { run, busy, err } = useRun();
  return <>
    <div className="bar"><Seg<DocKind> label="类型" items={[['dashboard', '看板'], ['dataset', '数据集']]} cur={kind} onPick={setKind} /></div>
    {err && <p className="err">{err}</p>}
    {list.loading && !list.data ? <p className="note">读取中…</p> : !list.data?.items.length ? <p className="note">回收站是空的。</p> : (
      <ol className="vlist">{list.data.items.map(d => (
        <li key={d.id}><div className="vrow">
          <b className="vtx">{d.title}</b><span className="sub">{d.id}</span><Who by={d.by} /><time dateTime={d.at}>{when(d.at)}</time>
          <span className="acts"><button className="link" disabled={busy} onClick={async () => { if (await run('restore_version', { kind, id: d.id })) list.reload(); }}>恢复</button></span>
        </div></li>
      ))}</ol>
    )}
  </>;
}

function Releases({ confirm }: { confirm(o: ConfirmOptions): Promise<boolean> }) {
  const list = useRead<{ items: (Omit<Release, 'docs'> & { docs: number })[] }>('list_releases', {}, []), { run, busy, err, setErr } = useRun(), [name, setName] = useState(''), [note, setNote] = useState('');
  const create = async () => {
    if (!name.trim()) return setErr('请填写标签名称');
    if (await run('create_release', { name: name.trim(), ...(note.trim() && { note: note.trim() }) })) { setName(''); setNote(''); list.reload(); }
  };
  const back = async (r: { id: number; name: string }) => {
    if (await confirm({ title: `回到「${r.name}」`, text: '全部看板、数据集和目录恢复到打这个标签时的状态；之后新建的会移到回收站。整体是一次修改，可以撤销。', ok: '回到这个标签', danger: true })) {
      if (await run('restore_release', { release: r.id })) list.reload();
    }
  };
  return <>
    <p className="note">发布标签是某一时刻全部配置的快照。大改之前打一个，出问题时可以整体回退。</p>
    <form className="bar rel" onSubmit={ev => { ev.preventDefault(); void create(); }}>
      <input className="inp" aria-label="标签名称" placeholder="名称，如 v1.2 上线前" maxLength={40} value={name} onChange={ev => setName(ev.target.value)} />
      <input className="inp" aria-label="说明" placeholder="说明（可选）" maxLength={500} value={note} onChange={ev => setNote(ev.target.value)} />
      <button className="btn pri" disabled={busy}>打标签</button>
    </form>
    {err && <p className="err">{err}</p>}
    {list.loading && !list.data ? <p className="note">读取中…</p> : !list.data?.items.length ? <p className="note">还没有发布标签。</p> : (
      <ol className="vlist">{list.data.items.map(r => (
        <li key={r.id}><div className="vrow">
          <b className="vno">#{r.id}</b><span className="vtx"><b>{r.name}</b>{r.note && <span className="sub"> · {r.note}</span>}</span>
          <Who by={r.by} /><time dateTime={r.at}>{when(r.at)}</time>
          <span className="acts"><button className="link" disabled={busy} onClick={() => back(r)}>回到这里</button></span>
        </div></li>
      ))}</ol>
    )}
  </>;
}

/** 检查看板：逐个运行组件，列出出错、没数据、类别太多、布局留空等问题 */
export function CheckPanel({ onClose, onEdit }: { onClose(): void; onEdit(id: string): void }) {
  const e = useEngine(), r = useRead<{ widgets: { id: string; title: string; type: string; ok: boolean; rows?: number; error?: string; warnings?: string[] }[]; layout?: string[]; hint?: string }>('check_dashboard', {}, [e.state.dash]);
  const bad = r.data?.widgets.filter(w => !w.ok || w.warnings).length ?? 0;
  return (
    <Modal size="md" title={`检查看板 · ${e.board().title}`} onClose={onClose} foot={<><span className="gap" /><button className="btn" onClick={r.reload} disabled={r.loading}>重新检查</button></>}>
      {r.loading && !r.data ? <p className="note">正在按当前条件逐个运行组件…</p> : r.err ? <p className="err">{r.err}</p> : r.data && <>
        <p className="note">{r.data.hint ?? (bad ? `${bad} 个组件需要注意。` : '所有组件都正常。')}{r.data.layout?.map(l => <span key={l}><br />布局：{l}</span>)}</p>
        <table className="chk">
          <thead><tr><th>组件</th><th>状态</th><th className="n">行数</th><th>提醒</th><th /></tr></thead>
          <tbody>{r.data.widgets.map(w => (
            <tr key={w.id}>
              <td>{w.title}<small> {e.types[w.type]?.label ?? w.type}</small></td>
              <td className={w.ok ? (w.warnings ? 't-warn' : 't-good') : 't-bad'}>{w.ok ? (w.warnings ? '注意' : '正常') : '出错'}</td>
              <td className="n">{w.rows ?? '--'}</td>
              <td className="wrap">{w.error ?? w.warnings?.join('；') ?? ''}</td>
              <td>{e.canEdit && <button className="link" onClick={() => onEdit(w.id)}>编辑</button>}</td>
            </tr>
          ))}</tbody>
        </table>
      </>}
    </Modal>
  );
}
