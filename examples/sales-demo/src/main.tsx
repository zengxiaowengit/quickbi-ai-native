// 示例前端：连示例服务端（/api）。配置存在服务端数据库里，数据由服务端查询；人在界面上的操作和 AI 的操作走同一批命令。
import { createRoot } from 'react-dom/client';
import { BIError, createEngine, createHttpSource, createHttpStore, openShare, SHARE_BOARD, shareConfig, type Engine, type ThemeMode, type User } from '@anbi/core';
import { Anbi, connectSpace, StartError, useSpaces } from '@anbi/react';
import { Assistant, type Agent } from '@anbi/ai';
import '@anbi/react/styles.css';
import '@anbi/ai/styles.css';
import { createDemoAgent } from './demo-agent';
import { fetchWithLogin, goLogin } from './login';
import { PREVIEW, SwitchUser } from './switch-user';
import logo from './logo.svg';

const LOGO = <img src={logo} alt="" />;

/** 演示用：顶栏换身份就是改地址里的 ?user=。生产环境由登录态决定，不需要这个头 */
const who = new URLSearchParams(location.search).get('user');
const headers = (): Record<string, string> => (who ? { 'x-anbi-user': who } : {});

type AssistantInfo = { protocol: 'openai' | 'anthropic'; path: string; model: string | null; fallbacks: boolean } | null;
/**
 * 选助手：服务端配置了模型（/api/me 的 assistant 不为空）就按上游格式选适配器，请求经 /api/llm 转发，浏览器里没有 Key；
 * 没配置时用只认关键词的演示助手。适配器按需加载。
 */
async function makeAgent(engine: Engine, info: AssistantInfo): Promise<Agent> {
  if (!info) return createDemoAgent(engine);
  const baseURL = new URL(`./api${info.path}`, location.href).href;
  if (info.protocol === 'openai') {
    const { createOpenAIAgent } = await import('@anbi/ai/openai');
    return createOpenAIAgent(engine, { baseURL, model: info.model ?? undefined, headers: headers() });
  }
  const { createClaudeAgent } = await import('@anbi/ai/claude');
  return createClaudeAgent(engine, { baseURL, defaultHeaders: headers(), model: info.model ?? undefined, fallbacks: info.fallbacks });
}

/** 在空间里是什么角色由配置库给出，这里只有和空间无关的 */
type Me = { user: User; admin: boolean; logout: string | null; assistant: AssistantInfo };
const params = new URLSearchParams(location.search), http = { baseUrl: './api', headers, fetch: fetchWithLogin };

/**
 * 分享页：地址带 ?s=<id>（手机、电脑都是这个地址；手机上自动是手机布局）。
 * 加 embed=1 是嵌入模式（不显示顶栏，高度变化时通知宿主）；theme=light|dark 固定主题。
 * 页面上只有一个只读看板，数据照常经 /api/data 按当前登录人的权限实时查。分享属于一个空间，取数时带上它。
 */
async function sharePage(id: string, me: Me) {
  const embed = params.get('embed') === '1', theme = params.get('theme');
  const opened = await openShare(http, id).catch((e: BIError) => {
    const [title, text] = e.status === 410 ? ['链接已过期', '请联系分享人重新分享。'] : e.status === 404 ? ['打不开这个链接', e.message] : ['加载失败', e.message];
    createRoot(document.getElementById('root')!).render(<div className="anbi"><main><div className="blank big"><h1>{title}</h1><p>{text}</p></div></main></div>);
    return null;
  });
  if (!opened) return;
  const engine = await createEngine({
    config: shareConfig(opened), source: createHttpSource({ ...http, baseUrl: './api/data', space: opened.space }),
    user: me.user, role: 'viewer', admin: false, live: false, layout: { sidebar: false, assistant: false }
  }, SHARE_BOARD);
  const s = opened.share, prefs = await createHttpStore({ ...http, space: opened.space }).loadPrefs().catch(() => null);
  if (prefs?.theme) engine.state.theme = prefs.theme;
  // 打开时用分享时的条件；快捷区间（本月、近 30 天……）按打开时的数据重新算
  await engine.run('set_query', { range: s.range.preset ? { preset: s.range.preset } : { from: s.range.from, to: s.range.to }, filters: s.filters }).catch(() => {});
  Object.assign(window, { anbi: engine });
  const fixed = theme === 'light' || theme === 'dark' ? (theme as ThemeMode) : undefined;
  createRoot(document.getElementById('root')!).render(
    <Anbi engine={engine} logo={LOGO} tag="分享" theme={fixed} share={{ text: s.text, expiresAt: s.expiresAt, embed, ...(s.board && { open: `./?space=${encodeURIComponent(opened.space ?? '')}#${encodeURIComponent(s.board)}` }) }} />
  );
}

/** 连到一个空间。space 不写时进上次用的；换空间时重新连一遍 */
async function openSpace(me: Me, space?: string, dash?: string) {
  const engine = await createEngine({ ...connectSpace({ ...http, space }), user: me.user, admin: me.admin, layout: { sidebar: innerWidth > 900, assistant: false } }, dash);
  // 浏览器里的自动化入口：浏览器类智能体或调试时可直接 anbi.run('set_query', {...}, 'ai')
  Object.assign(window, { anbi: engine });
  return { engine };
}

function App({ me, first, agent }: { me: Me; first: { engine: Engine }; agent: Agent }) {
  const { engine } = useSpaces(first, (space, dash) => openSpace(me, space, dash));
  // connect：目录底部“AI 接入”里给出 MCP、OpenAPI、工具接口的地址和一键复制的命令。在线预览没有服务器，外部 AI 连不进来，不显示
  return (
    <Anbi key={engine.space} engine={engine} logo={LOGO} tag={PREVIEW ? '在线预览' : '示例数据'} assistant={<Assistant agent={agent} />} connect={PREVIEW ? undefined : { api: './api', ask: !!me.assistant }}
      topExtra={me.logout ? <button className="btn" onClick={() => location.assign(`./api${me.logout}`)}>退出登录</button> : <SwitchUser now={me.user.id} />} />
  );
}

async function main() {
  let dash = '';
  try { dash = decodeURIComponent(location.hash.slice(1)); } catch { /* 忽略 */ }
  const res = await fetch('./api/me', { headers: headers() }).catch(() => null);
  if (res && (await goLogin(res))) return;
  if (!res?.ok) throw new Error(res ? `服务返回 ${res.status}` : '连不上服务端，请确认已经启动（pnpm dev）');
  const me: Me = await res.json();
  const share = params.get('s');
  if (share) return sharePage(share, me);
  const first = await openSpace(me, params.get('space') ?? undefined, dash), { engine } = first;
  // 草稿链接（AI 建完看板给的）：?draft=1#<看板 id>，空间的成员打开后直接看草稿
  if (params.get('draft') === '1' && engine.canEdit && engine.hasBoard()) await engine.run('set_layout', { preview: 'desktop' });
  createRoot(document.getElementById('root')!).render(<App me={me} first={first} agent={await makeAgent(engine, me.assistant)} />);
}

main().catch(e => {
  createRoot(document.getElementById('root')!).render(<StartError error={e} />);
  console.error(e);
});
