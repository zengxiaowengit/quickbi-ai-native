// 权限检查：选一个人、一个看板、一个数据集，按查数时的七步走一遍。只算，不查数，也不显示这个人的数据。
import { useEffect, useState } from 'react';
import { usedSets, type AccessCheck, type Person, type SpaceDoc } from '@anbi/core';
import { useEngine } from '../context';
import { Combo, Field, Notice, Select, useRead } from '../edit/kit';
import { Icon } from '../icons';
import { cutSql, sourceRows } from './model';
import { usePage, type CheckAsk } from './page';
import { Grid, PersonPick } from './ui';

const RESULT = { yes: ['good', '能看到'], zero: ['warn', '能打开，0 行'], no: ['bad', '看不到数'] } as const;

export function CheckAccess({ s, ask = {} }: { s: SpaceDoc; ask?: CheckAsk }) {
  const e = useEngine(), { go } = usePage(), boards = Object.entries(e.conf.dashboards), id = ask.board && e.conf.dashboards[ask.board] ? ask.board : e.hasBoard() ? e.state.dash : boards[0]?.[0] ?? '', d = e.conf.published[id] ?? e.conf.dashboards[id], sets = d ? usedSets(d) : [], ds = ask.dataset && sets.includes(ask.dataset) ? ask.dataset : sets[0];
  const member = s.members.find(m => m.user === ask.user), [picked, setPicked] = useState<Person>(), who = !ask.user ? undefined : picked?.user === ask.user ? picked : member ?? { user: ask.user, name: ask.user };
  const set = (x: CheckAsk) => go({ kind: 'space', tab: 'check', ask: { ...ask, board: id, ...x } });
  if (!d) return <Notice>这个空间还没有看板，没有可以检查的。</Notice>;
  return <>
    <p className="sub sp-lead">一个人能不能看、看到多少、为什么。只做判断，不查数，也不显示这个人的数据。</p>
    <div className="sp-pick">
      <Field label="人"><PersonPick label="人" value={who} near={s.members.map(({ user, name }) => ({ user, name }))} onChange={p => { setPicked(p); set({ user: p.user }); }} /></Field>
      <Field label="看板"><Combo label="看板" value={id} options={boards.map(([value, b]) => ({ value, label: b.title, tag: e.conf.published[value] ? undefined : '未发布' }))} onChange={v => set({ board: v, dataset: undefined })} /></Field>
      <Field label="数据集"><Select label="数据集" value={ds} disabled={sets.length < 2} options={sets.map(k => [k, e.conf.datasets[k]?.title ?? k] as const)} onChange={v => { if (v) set({ dataset: v }); }} /></Field>
    </div>
    {ask.user ? <Result key={`${ask.user}|${id}|${ds}`} user={ask.user} name={who!.name} board={id} dataset={ds} onWho={setPicked} onBoard={v => set({ board: v, dataset: undefined })} /> : <Notice>选一个人，看他打开「{d.title}」时每一步是怎么判断的。</Notice>}
  </>;
}

function Result({ user, name, board, dataset, onWho, onBoard }: { user: string; name: string; board: string; dataset: string; /** 从链接打开时只有工号，查到姓名再补上 */ onWho(p: Person): void; onBoard(id: string): void }) {
  const r = useRead<AccessCheck>('check_access', { user, dashboard: board, dataset }, [user, board, dataset]), c = r.data;
  useEffect(() => { if (c?.person.name && c.person.name !== name) onWho(c.person); }, [c]); // eslint-disable-line react-hooks/exhaustive-deps
  if (r.err) return <Notice tone="bad">{r.err}</Notice>;
  if (!c) return <p className="sub">正在检查…</p>;
  const [tone, title] = RESULT[c.result], who = c.person.name || name, rows = sourceRows(c.rules);
  return <>
    <div className={`sp-verdict ${tone}`} role="status">{c.result === 'yes' ? <Icon.check /> : <Icon.warn />}<div><b>{title}</b><p>{who}看到的说明：{c.said}</p></div><button className="btn" disabled={r.loading} onClick={r.reload}>重新检查</button></div>
    <div className="sp-two">
      <section aria-label="判断过程"><h2>判断过程</h2>
        <ol className="sp-steps">{c.steps.map((x, i) => <li key={x.key} className={x.ok ? undefined : 'no'}><i aria-label={x.ok ? '通过' : '没有通过'}>{x.ok ? i + 1 : '×'}</i><div><b>{x.title}</b><p>{x.text}</p>{x.more && <ul>{x.more.map(t => <li key={t}>{t}</li>)}</ul>}</div></li>)}</ol>
      </section>
      <div>
        <section aria-label="发给 SR 的 SQL"><h2>发给 SR 的 SQL</h2>
          {c.sql ? <><pre className="sp-sql"><code>{cutSql(c.sql, c.marks).map((x, i) => (x.on ? <mark key={i}>{x.text}</mark> : x.text))}</code></pre><p className="sub">{c.marks?.length ? '标出来的是加进去的条件。' : '没有加条件。'}用的账号：{c.account}</p></> : <p className="sub">没有查，停在“{c.steps.at(-1)?.title}”这一步。</p>}
        </section>
        {rows.length > 0 && <section aria-label="权限来源"><h2>权限来源</h2>
          <Grid label="权限来源" head={['表', '过滤字段', '能看', '来源', '到期']}>{rows.map(x => <tr key={x.key} className={x.off ? 'off' : undefined}><td>{x.table}</td><td>{x.label}</td><td>{x.value}</td><td>{x.from}</td><td>{x.until}</td></tr>)}</Grid>
        </section>}
        <section aria-label="能打开的看板"><h2>{who}能打开的看板</h2>
          {c.boards.length ? <ul className="sp-can">{c.boards.map(b => <li key={b.id}>{b.id === board ? <span>{b.title}</span> : <button className="link" onClick={() => onBoard(b.id)}>{b.title}</button>}<span className="sub">来自：{b.roles.join('、') || '登录的人都能看'}</span></li>)}</ul> : <p className="sub">没有。发布时选给他的用户角色，他才能打开。</p>}
        </section>
      </div>
    </div>
  </>;
}
