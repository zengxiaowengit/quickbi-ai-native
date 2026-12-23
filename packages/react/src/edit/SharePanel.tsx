// 分享：弹窗里选有效期，生成链接和嵌入代码（调用 share 命令，和 AI 分享走同一条路）。
// 链接里只有定义和条件，打开时按打开人的身份实时查数；手机打开是手机布局，嵌入时不显示顶栏。
import { useState } from 'react';
import { Copy } from '../Connect';
import { useEngine, useUI } from '../context';
import { Field, Modal, Select } from './kit';
import { fmtTime } from '../Share';

/** 可以选的有效期。系统设置了上限时，超过的不列，最长的就是上限 */
const expires = (max: number) => [...[1, 7, 30, 90].filter(d => !max || d < max), ...(max ? [max] : [])].map(d => [String(d), `${d} 天`] as const);
type Link = { url: string; embed: string; expires_at: string | null; title: string };

export function SharePanel({ widget, onClose }: { widget?: string; onClose(): void }) {
  const e = useEngine(), ui = useUI(), d = e.board(), w = widget ? d.widgets.find(x => x.id === widget) : undefined, max = e.settings.shareDays;
  const [title, setTitle] = useState(w?.title ?? d.title), [days, setDays] = useState(max ? String(max) : ''), [busy, setBusy] = useState(false), [link, setLink] = useState<Link | null>(null);
  const create = async () => {
    setBusy(true);
    const r: Link | null = await ui.act('share', { title: title.trim() || undefined, ...(widget && { widget }), ...(days && { expires_days: Number(days) }) });
    setBusy(false);
    if (r) setLink(r);
  };
  return (
    <Modal title={w ? `分享组件「${w.title}」` : `分享看板「${d.title}」`} size="md" onClose={onClose}
      foot={link ? <button className="btn" onClick={onClose}>完成</button> : <><button className="btn" onClick={onClose}>取消</button><button className="btn pri" disabled={busy} onClick={create}>{busy ? '生成中…' : '生成链接'}</button></>}>
      <div className="conn share-form">
        {!link ? <>
          <p className="note">手机、电脑都能打开，也能嵌进别的系统。带上当前的时间和筛选条件；打开时按打开人的权限实时查数，不是截图。</p>
          <Field label="标题"><input className="inp" value={title} maxLength={30} onChange={ev => setTitle(ev.target.value)} /></Field>
          <Field label="有效期"><Select label="有效期" value={days} options={expires(max)} empty={max ? undefined : '永久有效'} onChange={setDays} /></Field>
        </> : <>
          <p className="note">{link.expires_at ? `${fmtTime(link.expires_at)} 前有效。` : '永久有效。'}打开链接的人需要能登录本系统，看到的数据由他自己的权限决定。</p>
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
