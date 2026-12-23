// 成员和分配表。看报表的人不在这里，他们的用户角色在管理控制台配。
import { useState } from 'react';
import { lostSets, plainTable, ROLE_NAMES, type Person, type Role, type SpaceDoc, type SpaceMember } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { Check, Choice, Field, Modal, Notice, Select, TextBox, useRead, useRun } from '../edit/kit';
import { Bar, Grid, Miss, PersonPick, useDepts } from './ui';

/** list_space_tables 返回的一张表 */
export interface TableRow { name: string; at: string; title?: string; dept?: string; owner?: string; level?: string; filter: string; sensitive?: number; usable?: boolean; assigned?: string[] }
export const FilterText = ({ t }: { t: TableRow }) => (t.filter.startsWith('没有登记') ? <Miss>没有登记，查不出数</Miss> : <>{t.filter}</>);
type Pick = Exclude<Role, 'viewer'>;

export function Members({ s }: { s: SpaceDoc }) {
  const e = useEngine(), ui = useUI(), owner = e.isOwner, me = e.user.id, depts = useDepts(s.members.map(m => m.user)), [add, setAdd] = useState(false), [who, setWho] = useState(''), last = s.members.filter(m => m.role === 'owner').length < 2, cur = s.members.find(m => m.user === who);
  const setRole = async (m: SpaceMember, role: Pick) => {
    if (m.user === me && !(await ui.confirm({ title: '改成搭建人', text: '改了以后，你自己就不能再管理这个空间，要请别的空间超管改回来。', ok: '改成搭建人', danger: true }))) return;
    await ui.act('set_members', { members: [{ user: m.user, name: m.name, role }] });
  };
  const out = async (m: SpaceMember) => {
    if (await ui.confirm({ title: `移出${m.name}`, text: `移出后${m.user === me ? '你' : m.name}不能再编辑这个空间的看板。建过的看板和数据集都保留，由空间超管管理。能看哪些看板由用户角色决定，不受影响。`, ok: '移出', danger: true })) await ui.act('set_members', { members: [{ user: m.user, role: 'none' }] });
  };
  return <>
    <Bar note="成员是搭报表的人。看报表的人不用加进来，在管理控制台配用户角色">{owner && <button className="btn pri" onClick={() => setAdd(true)}>加成员</button>}</Bar>
    <Grid label="成员" head={['姓名', '部门', '角色', '能用的表', ...(owner ? [''] : [])]}>{s.members.map(m => {
      const lock = m.role === 'owner' && last;
      return <tr key={m.user}>
        <td>{m.name}<small>{m.user}</small></td><td>{depts[m.user] ?? '—'}</td>
        <td>{owner && !lock ? <Select label={`${m.name}的角色`} value={m.role} options={[['owner', ROLE_NAMES.owner], ['builder', ROLE_NAMES.builder]]} onChange={v => { if (v && v !== m.role) void setRole(m, v); }} /> : ROLE_NAMES[m.role]}</td>
        <td>{m.role === 'owner' ? '空间里的全部表' : owner ? <button className="link" aria-label={`${m.name}能用的表：${m.tables?.length ?? 0} 张`} onClick={() => setWho(m.user)}>{m.tables?.length ?? 0} 张</button> : `${m.tables?.length ?? 0} 张`}</td>
        {owner && <td>{lock ? <span className="sub">至少留一个超管</span> : <button className="link" aria-label={`移出${m.name}`} onClick={() => void out(m)}>移出</button>}</td>}
      </tr>;
    })}</Grid>
    {add && <AddMember s={s} onClose={u => { setAdd(false); if (u) setWho(u); }} />}
    {cur?.role === 'builder' && <Assign key={who} m={cur} onClose={() => setWho('')} />}
  </>;
}

function AddMember({ s, onClose }: { s: SpaceDoc; onClose(assign?: string): void }) {
  const { run, busy, err } = useRun(), [p, setP] = useState<Person>(), [role, setRole] = useState<Pick>('builder');
  const save = async () => { if (p && await run('set_members', { members: [{ user: p.user, name: p.name, role }] })) onClose(role === 'builder' ? p.user : undefined); };
  return (
    <Modal title="加成员" size="sm" onClose={() => onClose()} foot={<>{err ? <p className="err" role="alert">{err}</p> : <span className="gap" />}<button className="btn" onClick={() => onClose()}>取消</button><button className="btn pri" disabled={!p || busy} onClick={() => void save()}>{role === 'builder' ? '下一步：分配表' : '添加'}</button></>}>
      <div className="sp-form">
        <Field label="人"><PersonPick label="人" value={p} not={s.members.map(m => m.user)} onChange={setP} /></Field>
        <Choice<Pick> label="角色" cur={role} onPick={setRole} items={[{ value: 'builder', title: ROLE_NAMES.builder, desc: '用分到的表建数据集和看板，发布和分享自己建的' }, { value: 'owner', title: ROLE_NAMES.owner, desc: '管成员和表，用空间账号看全部数据，管所有看板' }]} />
      </div>
    </Modal>
  );
}

function Assign({ m, onClose }: { m: SpaceMember; onClose(): void }) {
  const e = useEngine(), { run, busy, err } = useRun(), list = useRead<{ tables: TableRow[] }>('list_space_tables', { user: m.user }, [m.user]), [sel, setSel] = useState(() => (m.tables ?? []).map(plainTable)), [q, setQ] = useState('');
  const all = list.data?.tables ?? [], k = q.trim().toLowerCase(), shown = all.filter(t => !k || `${t.title ?? ''} ${t.name}`.toLowerCase().includes(k)), on = all.filter(t => sel.includes(t.name)), lost = lostSets(e.conf, m.user, sel);
  const save = async () => { if (await run('set_members', { members: [{ user: m.user, name: m.name, tables: on.map(t => t.name) }] })) onClose(); };
  return (
    <Modal title={`${m.name}能用的表`} onClose={onClose} foot={<>
      <span className="sub">选了 {on.length} 张</span>{err ? <p className="err" role="alert">{err}</p> : <span className="gap" />}<button className="btn" onClick={onClose}>取消</button><button className="btn pri" disabled={busy || !list.data} onClick={() => void save()}>保存</button>
    </>}>
      <div className="sp-form">
        <p className="sub">分到的表才能用来建数据集。能看到哪些行，仍然由本人的 SR 账号决定。</p>
        {all.length > 10 && <TextBox label="找表" placeholder="按名称找表" value={q} onChange={setQ} />}
        {list.err ? <Notice tone="bad">{list.err}</Notice> : !list.data ? <p className="sub">正在读取…</p> : !all.length ? <Notice>空间里还没有表。请数据平台把表推过来。</Notice> : (
          <Grid list label="空间里的表" head={['表', '级别', '过滤方式', '本人的 SR 账号']}>{shown.map(t => <tr key={t.name}>
            <td><Check label={<span>{t.title ?? t.name}{t.title && <small className="sp-mono">{t.name}</small>}</span>} checked={sel.includes(t.name)} onChange={v => setSel(x => (v ? [...x, t.name] : x.filter(y => y !== t.name)))} /></td>
            <td>{t.level ?? '—'}</td><td><FilterText t={t} /></td><td>{t.usable ? '能查' : <Miss>{t.usable == null ? '暂时查不到' : '不能查，预览没有数'}</Miss>}</td>
          </tr>)}</Grid>
        )}
        {list.data && !shown.length && !!all.length && <p className="sub">没有叫「{q.trim()}」的表</p>}
        {lost.length > 0 && <Notice tone="warn">保存后，{m.name}不能再用数据集：{lost.map(d => d.title).join('、')}。用到它们的看板也不能再编辑，看板本身不受影响。</Notice>}
      </div>
    </Modal>
  );
}
