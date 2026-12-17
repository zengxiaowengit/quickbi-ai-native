// 分享页上的结论和有效期。分享弹窗在 edit/SharePanel.tsx。
import { useUI } from './context';

export const fmtTime = (iso: string) => { const t = new Date(iso); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };

/** 分享页的结论和有效期（显示在看板标题下面） */
export function ShareNote() {
  const ui = useUI(), s = ui.share;
  if (!s) return null;
  return (
    <div className="share-note">
      {s.text && <p className="concl">{s.text}</p>}
      <p className="note">
        {s.expiresAt ? `链接 ${fmtTime(s.expiresAt)} 前有效` : '分享链接'} · 数据按你的权限实时查询
        {s.open && <> · <a className="link" href={s.open} target="_top">在 BI 里打开</a></>}
      </p>
    </div>
  );
}
