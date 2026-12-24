// 顶栏右边的演示工具：换身份；在线预览里多一个 GitHub 链接和“重置”。正式环境的登录人不在演示名单里，什么都不显示。
import { DEMO_USERS } from './users';
import './switch-user.css';

/** 在线预览（vite.pages.config.ts）打包时为真 */
export const PREVIEW = import.meta.env.MODE === 'pages';

export function SwitchUser({ now }: { now: string }) {
  if (!DEMO_USERS.some(u => u.id === now)) return null;
  // 留在同一个空间、同一个看板，好比较两个人看到的
  const go = (id: string) => { const u = new URL(location.href); u.searchParams.set('user', id); location.assign(u); };
  return (
    <span className="who">
      <select aria-label="换身份" title="换一个人打开同一个看板，看到的数据按他的权限来" value={now} onChange={ev => go(ev.target.value)}>
        {DEMO_USERS.map(u => <option key={u.id} value={u.id}>{u.name}（{u.note}）</option>)}
      </select>
      {PREVIEW && <a href="./?reset" title="清掉存在这个浏览器里的修改，回到初始内容">重置</a>}
      {PREVIEW && <a href="https://github.com/zengxiaowengit/quickbi-ai-native" target="_blank" rel="noopener">GitHub</a>}
    </span>
  );
}
