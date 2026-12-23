// 全部空间：平台管理员建空间、改名、换空间账号、指定超管、停用和启用，看全部访问记录。看不到各空间的看板和数据。
import { useState } from 'react';
import { SPACE_KINDS, type Person, type SpaceAccount, type SpaceInfo } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { Choice, Field, Modal, Notice, Select, Tabs, TextBox, useRun } from '../edit/kit';
import { Log } from './Log';
import { usePage } from './page';
import { Bar, Grid, PersonPick, Sheet, useSpaceList } from './ui';

export function AllSpaces({ tab }: { tab: 'list' | 'log' }) {
  const e = useEngine(), { go } = usePage();
  if (!e.canAdmin) return <Sheet title="全部空间"><Notice tone="warn">平台管理员才能管理全部空间。</Notice></Sheet>;
  return (
    <Sheet title="全部空间">
      <Tabs label="全部空间" items={[['list', '空间'], ['log', '访问记录']] as const} cur={tab} onPick={t => go({ kind: 'spaces', tab: t })} />
      {tab === 'log' ? <Log all /> : <List />}
    </Sheet>
  );
}

function List() {
  const e = useEngine(), ui = useUI(), r = useSpaceList(), [edit, setEdit] = useState<SpaceInfo | 'new' | null>(null), [made, setMade] = useState(''), all = r.data?.spaces ?? [];
  const flip = async (s: SpaceInfo) => {
    if (s.on && !(await ui.confirm({ title: `停用「${s.title}」`, text: `停用后，${s.published ? `这个空间的 ${s.published} 个已发布看板都打不开，成员也进不来` : '成员进不来'}。内容都保留，可以再启用。`, ok: '停用', danger: true }))) return;
    await ui.act('update_space', { space: s.id, on: !s.on });
  };
  return <>
    <Bar note="平台管理员只管空间本身，看不到各空间的看板和数据。要搭报表，请空间超管把你加进去"><button className="btn pri" disabled={!r.data} onClick={() => setEdit('new')}>新建空间</button></Bar>
    {made && <Notice tone="good">已新建「{made}」，它的超管现在就能进去。等数据平台把表推过来，就可以建数据集。</Notice>}
    {r.err ? <Notice tone="bad">{r.err}</Notice> : !r.data ? <p className="sub">正在读取…</p> : (
      <Grid label="全部空间" head={['空间', '类型', '数据来源', '空间账号', '超管', '成员', '看板', '状态', '']}>{all.map(s => <tr key={s.id}>
        <td>{s.title}{s.desc && <small>{s.desc}</small>}</td><td>{SPACE_KINDS[s.kind]}</td><td>{s.source ?? '—'}</td><td className="sp-mono">{s.account || '—'}</td><td>{s.owners?.map(p => p.name).join('、')}</td><td>{s.members}</td><td>{s.boards}</td><td>{s.on ? '使用中' : <span className="sp-miss">已停用</span>}</td>
        <td><span className="sp-acts">
          <button className="link" aria-label={`修改「${s.title}」`} onClick={() => setEdit(s)}>修改</button>
          <button className="link" aria-label={`${s.on ? '停用' : '启用'}「${s.title}」`} onClick={() => void flip(s)}>{s.on ? '停用' : '启用'}</button>
          {s.on && s.role && s.id !== e.space && <button className="link" aria-label={`进入「${s.title}」`} onClick={() => void ui.act('switch_space', { space: s.id })}>进入</button>}
        </span></td>
      </tr>)}</Grid>
    )}
    {edit && <SpaceForm all={all} accounts={r.data?.accounts ?? []} old={edit === 'new' ? undefined : edit} onClose={t => { setEdit(null); if (t) setMade(t); }} />}
  </>;
}

const same = (a: Person[], b: Person[]) => a.map(p => p.user).sort().join() === b.map(p => p.user).sort().join();
function SpaceForm({ all, accounts, old, onClose }: { all: SpaceInfo[]; accounts: SpaceAccount[]; old?: SpaceInfo; onClose(made?: string): void }) {
  const { run, busy, err } = useRun(), was = old?.owners ?? [], [title, setTitle] = useState(old?.title ?? ''), [desc, setDesc] = useState(old?.desc ?? ''), [account, setAccount] = useState(old?.account ?? ''), [owners, setOwners] = useState<Person[]>(was);
  const name = title.trim(), dup = all.some(s => s.id !== old?.id && s.title === name), one = all.some(s => s.kind === 'unified'), [kind, setKind] = useState<'dept' | 'unified'>('dept');
  const known = accounts.some(a => a.name === account) || !account ? accounts : [{ name: account, source: old?.source ?? '服务器上没有配' }, ...accounts], ok = !!name && !dup && !!account && !!owners.length;
  const save = async () => {
    const x = { ...(name !== old?.title && { title: name }), ...(desc.trim() !== (old?.desc ?? '') && { desc: desc.trim() }), ...(account !== old?.account && { account }), ...(!same(owners, was) && { owners: owners.map(p => p.user) }) };
    if (old && !Object.keys(x).length) return onClose();
    if (await run(old ? 'update_space' : 'create_space', old ? { space: old.id, ...x } : { kind, ...x })) onClose(old ? undefined : name);
  };
  return (
    <Modal title={old ? `修改「${old.title}」` : '新建空间'} size="sm" onClose={() => onClose()} foot={<>{err ? <p className="err" role="alert">{err}</p> : <span className="gap" />}<button className="btn" onClick={() => onClose()}>取消</button><button className="btn pri" disabled={!ok || busy} onClick={() => void save()}>{busy ? '正在保存…' : old ? '保存' : '新建'}</button></>}>
      <div className="sp-form">
        <Field label="名称" hint={dup ? <span className="sp-miss">已经有同名的空间</span> : undefined}><TextBox label="名称" value={title} max={20} placeholder="例如：研究所" onChange={setTitle} /></Field>
        {!old && <Choice<'dept' | 'unified'> label="类型" cur={kind} onPick={setKind} items={[{ value: 'dept', title: SPACE_KINDS.dept, desc: '接本部门的数据集市' }, { value: 'unified', title: SPACE_KINDS.unified, desc: '接数据中台', ...(one && { off: '全平台只有一个，已经建好' }) }]} />}
        <Field label="说明"><TextBox label="说明" value={desc} max={200} placeholder="给谁用、放什么内容，可以不填" onChange={setDesc} /></Field>
        <Field label="数据来源和空间账号" hint={accounts.length ? '空间账号只用来查数，能读这个来源里的全部表。密码在服务器上配，这里只选名字' : '服务器上还没有配空间账号，请先配好再新建'}><Select label="数据来源和空间账号" value={account} empty="请选择" disabled={!known.length} options={known.map(a => [a.name, `${a.source}（${a.name}）`] as const)} onChange={setAccount} /></Field>
        <div className="sp-form">
          <Field label="空间超管" hint={old && !same(owners, was) ? '去掉的人不再是这个空间的成员' : undefined}><PersonPick label={owners.length ? '再加一个超管' : '空间超管'} not={owners.map(p => p.user)} onChange={p => setOwners(x => [...x, p])} /></Field>
          {!!owners.length && <span className="sp-who">{owners.map(p => <span key={p.user}>{p.name}（{p.user}）<button type="button" aria-label={`去掉${p.name}`} title="去掉" onClick={() => setOwners(x => x.filter(y => y.user !== p.user))}>×</button></span>)}</span>}
        </div>
      </div>
    </Modal>
  );
}
