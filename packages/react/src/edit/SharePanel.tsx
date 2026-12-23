// 分享：弹窗里选有效期，生成链接和嵌入代码（调用 share 命令，和 AI 分享走同一条路）。
// 链接不带权限，里面只有定义和条件：打开的人要自己有看板的权限，按他的身份实时查数。手机打开是手机布局，嵌入时不显示顶栏。
import { useState, type ReactNode } from 'react';
import { SHARE_DAYS, usedSets, type UserRole } from '@anbi/core';
import { Copy } from '../Connect';
import { useEngine, useUI } from '../context';
import { Field, Modal, Notice, Select, useRead } from './kit';
import { fmtTime } from '../Share';

/** 可以选的有效期，不超过系统设置的上限；上限比最长的还短时，最长就是上限 */
export const expires = (max: number): number[] => { const xs = SHARE_DAYS.filter(d => d <= max); return max < SHARE_DAYS[SHARE_DAYS.length - 1] && !xs.includes(max) ? [...xs, max] : xs; };
type Link = { url: string; embed: string; expires_at: string; title: string };

export function SharePanel({ widget, onClose }: { widget?: string; onClose(): void }) {
  const e = useEngine(), ui = useUI(), d = e.board(), w = widget ? d.widgets.find(x => x.id === widget) : undefined, max = e.settings.shareDays, id = e.state.dash, off = e.canEdit && !e.conf.published[id];
  const [title, setTitle] = useState(w?.title ?? d.title), [days, setDays] = useState(String(Math.min(30, max))), [busy, setBusy] = useState(false), [link, setLink] = useState<Link | null>(null);
  const create = async () => {
    setBusy(true);
    const r: Link | null = await ui.act('share', { title: title.trim() || undefined, ...(widget && { widget }), expires_days: Number(days) });
    setBusy(false);
    if (r) setLink(r);
  };
  const toPublish = <button type="button" className="link" onClick={() => ui.panel({ kind: 'publish' })}>去发布</button>;
  return (
    <Modal title={w ? `分享组件「${w.title}」` : `分享看板「${d.title}」`} size="md" onClose={onClose}
      foot={link ? <button className="btn" onClick={onClose}>完成</button> : <><button className="btn" onClick={onClose}>取消</button><button className="btn pri" disabled={busy || off} onClick={create}>{busy ? '生成中…' : '生成链接'}</button></>}>
      <div className="conn share-form">
        {!link ? <>
          {off ? <Notice tone="warn">这个看板还没有发布，别人打不开，先发布给用户角色再分享。{!e.notMine(`dashboard:${id}`) && toPublish}</Notice> : <Openers sets={usedSets(w ? { dataset: w.dataset ?? d.dataset, widgets: [] } : d)} toPublish={toPublish} />}
          <Field label="标题"><input className="inp" value={title} maxLength={30} onChange={ev => setTitle(ev.target.value)} /></Field>
          <Field label="有效期"><Select label="有效期" value={days} options={expires(max).map(x => [String(x), `${x} 天`] as const)} onChange={setDays} /></Field>
          <p className="note share-tip">手机、电脑都能打开，也能嵌进别的系统。会带上当前的时间和筛选条件。</p>
        </> : <>
          <p className="note">{fmtTime(link.expires_at)} 前有效。链接不带权限：没有这个看板权限的人打不开。</p>
          <section aria-label="链接">
            <h3>链接</h3>
            <p className="note">发给别人，或在手机 App 里用 WebView 打开。</p>
            <div className="cbox"><pre><code>{link.url}</code></pre><Copy text={link.url} what="链接" /></div>
          </section>
          <section aria-label="嵌入代码">
            <h3>嵌入代码</h3>
            <p className="note">放进别的系统的页面里。不显示顶栏；内容高度变化时会向宿主页面发送 {'{ type: "anbi:height", height }'} 消息，宿主可以据此调整 iframe 高度。</p>
            <div className="cbox"><pre><code>{link.embed}</code></pre><Copy text={link.embed} what="嵌入代码" /></div>
          </section>
          <p><a className="link" href={link.url} target="_blank" rel="noreferrer">在新窗口打开</a></p>
        </>}
      </div>
    </Modal>
  );
}

/** 链接发出去谁能打开、能看到什么。角色和人数只有空间的成员看得到 */
function Openers({ sets, toPublish }: { sets: string[]; toPublish: ReactNode }) {
  const e = useEngine(), id = e.state.dash, to = e.conf.published[id]?.roles ?? [], on = e.canEdit && !!e.store.spaces, { data, err } = useRead<{ roles: UserRole[] }>('list_user_roles', {}, [], on), all = data?.roles ?? [];
  const same = sets.flatMap(k => (e.conf.datasets[k]?.view === 'same' ? [e.conf.datasets[k].title] : []));
  return (
    <Notice>
      链接不带权限：发给没有这个看板权限的人，也打不开。
      {on && (err ? `${err}。` : !data ? '正在读取谁能打开…' : !all.length ? '还没有接管理控制台，登录的人都能打开。' : to.length ? `现在能打开的是：${to.map(r => { const x = all.find(y => y.id === r); return x ? `${x.name}${x.people != null ? `（${x.people} 人）` : ''}` : r; }).join('、')}。` : <>现在没有选用户角色，只有空间的成员能打开。{!e.notMine(`dashboard:${id}`) && toPublish}</>)}
      {!same.length ? '每个人看到的是自己范围内的数据。' : same.length === sets.length ? '打开的人看到的都一样，是全部数据。' : `「${same.join('」「')}」打开的人看到的都一样，其余是自己范围内的数据。`}
    </Notice>
  );
}
