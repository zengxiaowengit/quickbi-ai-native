// 展示端入口组件。接入方只需要：createEngine(...) 得到引擎，然后 <Anbi engine={engine} />。
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Engine, ThemeMode } from '@anbi/core';
import { colorCss, docTitle, docOf, lookOf } from '@anbi/core';
import { Board } from './canvas/Board';
import { PhoneFrame, PreviewBar } from './canvas/Phone';
import { SelectBar } from './canvas/SelectBar';
import { Stage, StageContext } from './canvas/stage';
import { EngineContext, SideContext, UIContext, useEngine, type Anchor, type ConfirmRequest, type ConnectOptions, type MenuEntry, type Panel, type ShareView, type Side, type UI } from './context';
import { WidgetDialog } from './Dialog';
import { Confirm } from './edit/kit';
import { createHost, type Download } from './exporter';
import { EditBar, Head } from './Head';
import { Panels, SpacePages, warmUp } from './load';
import { Menu } from './Popover';
import { PublishDialog } from './Publish';
import { AccessDialog } from './scope';
import { QueryBar } from './QueryBar';
import { Sidebar } from './Sidebar';
import { Chips, Empty, Missing, Notice, TopBar } from './parts';
import { boardIn, hashOf, PageContext, pageOf, spaceIn, spaceUrl, type Page } from './space/page';
import { useColors } from './theme';

interface AnbiProps {
  engine: Engine;
  /** 顶栏产品名，默认用系统设置里的 */
  brand?: ReactNode;
  /** 顶栏产品名前面的图标，一张图或一个 svg */
  logo?: ReactNode;
  /** 顶栏标签，如“示例数据”“测试环境” */
  tag?: ReactNode;
  /** 右侧助手面板，通常是 @anbi/ai 的 <Assistant /> */
  assistant?: ReactNode;
  /** 顶栏右侧的自定义内容 */
  topExtra?: ReactNode;
  /** 固定主题：设置后不跟随用户的选择，顶栏不显示切换入口。不设置时用户可以在顶栏切换，没选过的用系统设置里的默认主题 */
  theme?: ThemeMode;
  /** 地址栏的空间和看板（?space=空间#看板）、网页标题跟着变，默认开启；放进其他系统的页面时可关闭 */
  hash?: boolean;
  /** 自定义下载方式 */
  download?: Download;
  /** 目录底部显示“AI 接入”：给出 MCP、OpenAPI、工具接口的地址和一键复制的命令 */
  connect?: ConnectOptions;
  /** 分享页：只显示一个只读看板和结论。引擎用 shareConfig(openShare(...)) 创建 */
  share?: ShareView;
}

export function Anbi(p: AnbiProps) {
  return <EngineContext.Provider value={p.engine}><Shell {...p} /></EngineContext.Provider>;
}

/** 执行完这些命令要看到看板，正开着空间设置时回到看板 */
const OPENS = new Set(['open_dashboard', 'create_dashboard', 'copy_dashboard', 'go_back']);
type Toast = { msg: string; action?: { label: string; run(): void }; n: number };

function Shell(p: AnbiProps) {
  const e = useEngine(), s = e.state, [root, setRoot] = useState<HTMLDivElement | null>(null), mode = p.theme ?? e.theme, css = colorCss(lookOf(e.settings, e.hasBoard() ? e.board().palette : undefined)), colors = useColors(root, mode + css), brand = p.brand ?? e.settings.brand;
  const [toast, setToast] = useState<Toast | null>(null), [menu, setMenu] = useState<{ anchor: Anchor; items: MenuEntry[] } | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [panel, setPanel] = useState<Panel | null>(null), [ask, setAsk] = useState<{ o: ConfirmRequest; done(ok: boolean): void } | null>(null);
  const confirm = useCallback((o: ConfirmRequest) => new Promise<boolean>(resolve => setAsk({ o, done: ok => { setAsk(null); resolve(ok); } })), []);
  const showToast = useCallback<UI['toast']>((msg, action) => {
    setToast({ msg, action, n: Date.now() });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), action ? 6000 : 3500);
  }, []);
  const act = useCallback<UI['act']>((name, args = {}) => e.run(name, args, 'user').catch(err => { showToast(err.message); return null; }), [e, showToast]);
  // 界面把问题交给 AI 助手：打开面板并发送；面板还没订阅时先排队
  const askers = useRef(new Set<(q: string) => void>()), queued = useRef<string[]>([]), hasAI = !!p.assistant;
  const askAI = useCallback((q: string) => {
    if (!e.state.layout.assistant) void act('set_layout', { assistant: true });
    if (askers.current.size) askers.current.forEach(f => f(q)); else queued.current.push(q);
  }, [e, act]);
  const onAsk = useCallback((fn: (q: string) => void) => { askers.current.add(fn); for (const q of queued.current.splice(0)) fn(q); return () => { askers.current.delete(fn); }; }, []);
  const connect = p.connect, share = p.share, ui = useMemo<UI>(() => ({ act, toast: showToast, menu: (anchor, items) => setMenu({ anchor, items }), panel: setPanel, confirm, root, colors, connect, share, ...(hasAI && { ask: askAI, onAsk }) }), [act, showToast, confirm, root, colors, connect, share, hasAI, askAI, onAsk]);
  // 打开组件库时目录要展开着才看得见
  const [side, putSide] = useState<Side['side']>('boards'), setSide = useCallback<Side['setSide']>(v => { putSide(v); if (v === 'library' && !e.state.layout.sidebar) void act('set_layout', { sidebar: true }); }, [e, act]);
  const sides = useMemo(() => ({ side, setSide }), [side, setSide]), stage = useMemo(() => new Stage(e), [e]);
  stage.ui = ui;
  // 别人改了草稿的提示；地址里的看板打不开
  const [notice, setNotice] = useState<{ dash: string; by: string } | null>(null), [missing, setMissing] = useState('');
  const has = e.hasBoard(), embed = !!share?.embed, hash = p.hash !== false && !share;
  // 主区域里开着空间设置、全部空间时，看板让出来。平台管理员不在任何空间里时，直接到全部空间
  const [page, setPage] = useState<Page | null>(() => (hash && typeof location !== 'undefined' && (spaceIn(location.search) || e.space) === e.space ? pageOf(location.hash) : null) ?? (!share && e.store.spaces && e.canAdmin && !e.canEdit && !e.hasBoard() ? { kind: 'spaces', tab: 'list' } : null)), pages = useMemo(() => ({ page, go: setPage }), [page]);

  // 嵌入时把内容高度告诉宿主页面，宿主可以据此调整 iframe 高度
  useEffect(() => {
    if (!embed || !root || parent === window) return;
    let last = 0;
    const post = () => { const h = Math.ceil(root.scrollHeight); if (h !== last) { last = h; parent.postMessage({ type: 'anbi:height', height: h }, '*'); } };
    const ro = new ResizeObserver(post);
    ro.observe(root);
    post();
    return () => ro.disconnect();
  }, [embed, root]);

  useEffect(() => { e.host = createHost(e, { toast: showToast, download: p.download, root }); }, [e, p.download, showToast, root]);

  useEffect(() => e.on((type, d) => {
    if (type === 'log' && d.ok && OPENS.has(d.name)) setPage(null);
    if (type === 'error') showToast(String(d));
    if (type === 'page' || type === 'query') setMenu(null);
    if (type === 'page' && d?.focus && stage.mute) d = undefined;
    // 拖动自己看得见结果，不再提示；上一条提示的“撤销”已经对不上了，收掉
    if (type === 'edited' && stage.mute) setToast(null);
    else if (type === 'edited') {
      if (d.name === 'undo' || d.name === 'redo') showToast(d.name === 'undo' ? '已撤销' : '已重做');
      else if (d.by !== 'ai' || !e.state.layout.assistant) showToast(`${d.by === 'ai' ? 'AI ' : ''}已${d.text.length > 60 ? `${d.text.slice(0, 60)}…` : d.text}`, d.undoable ? { label: '撤销', run: () => act('undo') } : undefined);
    }
    // 别人（或 AI 服务）刚保存的修改已经载入
    if (type === 'synced' && d.gone) return showToast(`${(d.by as string[]).join('、') || '其他人'} 删除了看板「${d.gone}」，已换到别的看板`);
    if (type === 'synced' && d.keys.length) {
      const who = (d.by as string[]).join('、') || '其他人', mine = d.keys.includes(`dashboard:${e.state.dash}`);
      // 看线上内容时草稿被人改了：不打断，在看板上方提示
      if (mine && e.canEdit && !e.drafting && e.publishState() === 'changed') { setNotice({ dash: e.state.dash, by: who }); if (d.keys.length === 1) return; }
      // 和我正在看的无关的，悄悄载入就好；我自己（或替我干活的 AI）在别处改的看板照样说一声，方便点开看
      const uses = e.hasBoard() ? new Set([`dashboard:${e.state.dash}`, `dataset:${e.board().dataset}`, ...e.board().widgets.map(w => `dataset:${e.dsOf(w).id}`)]) : new Set<string>();
      if (!(d.keys as string[]).some(k => uses.has(k) || (k.startsWith('dashboard:') && d.by.includes(e.user.name)))) return;
      const names = (d.keys as string[]).slice(0, 2).map(k => docTitle(k, docOf(e.conf, k))).join('、') + (d.keys.length > 2 ? ` 等 ${d.keys.length} 项` : '');
      // 改的是别的看板：给一个“打开”，方便跟着看
      const other = (d.keys as string[]).find(k => k.startsWith('dashboard:') && k.slice(10) !== e.state.dash && e.conf.dashboards[k.slice(10)]);
      showToast(`${who} 修改了${names}，已载入最新内容`, other ? { label: '打开', run: () => act('open_dashboard', { dashboard: other.slice(10) }) } : undefined);
    }
    if (type === 'page' && d?.focus) requestAnimationFrame(() => {
      const el = document.getElementById(`anbi-w-${d.focus}`);
      if (!el) return;
      el.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1800);
    });
  }), [e, stage, showToast, act]);

  // 退出编辑时还有没发布的修改：说清楚看的人还看不到
  const wasEdit = useRef(s.layout.edit);
  useEffect(() => {
    const was = wasEdit.current;
    wasEdit.current = s.layout.edit;
    if (s.layout.edit) { setNotice(null); return; }
    if (!was || !e.hasBoard()) return;
    const st = e.publishState();
    if (st !== 'published') showToast(st === 'new' ? '这个看板还没发布，看的人看不到它' : '修改已经保存在草稿里，看的人还看不到', { label: '去发布', run: () => setPanel({ kind: 'publish' }) });
  }, [e, s.layout.edit, showToast]);

  useEffect(() => (e.canEdit && !share ? warmUp() : undefined), [e, share]);

  // 还有修改没保存到配置库时，关页面前提醒
  useEffect(() => {
    const warn = (ev: BeforeUnloadEvent) => { if (e.dirty() || e.saveState === 'saving') ev.preventDefault(); };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [e]);

  // 地址里的空间：刷新、发链接都回到同一个空间。换过来时记一条浏览历史；前进后退到另一个空间时跟着换
  const spaces = hash && !!e.store.spaces;
  useEffect(() => {
    if (!spaces) return;
    const was = spaceIn(location.search), back = () => { const to = spaceIn(location.search); if (to && to !== e.space) e.emit('space', to); };
    try { if (was !== e.space) history[was ? 'pushState' : 'replaceState'](null, '', spaceUrl(location.href, e.space, !was)); } catch { /* 嵌在沙箱里改不了，忽略 */ }
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, [e, spaces]);
  // 地址栏同步：#看板id，或者空间页面
  useEffect(() => {
    if (!hash) return;
    const sync = () => { if (spaces && (spaceIn(location.search) || e.space) !== e.space) return; const to = pageOf(location.hash); if (to) { setMissing(''); return setPage(to); } const id = boardIn(location.hash); if (!id) return; setPage(null); const ok = Object.hasOwn(e.conf.dashboards, id); setMissing(ok ? '' : id); if (ok && id !== e.state.dash) act('open_dashboard', { dashboard: id }); };
    sync();
    addEventListener('hashchange', sync);
    return () => removeEventListener('hashchange', sync);
  }, [e, act, hash, spaces]);
  // 链接里的看板打不开时显示的是提示，不算打开了第一个看板
  useEffect(() => { const want = hash ? boardIn(location.hash) : ''; if (has && !page && !missing && (!want || want === s.dash)) e.shown(); }, [e, has, hash, page, missing, s.dash]);
  const first = useRef(true);
  useEffect(() => {
    if (!hash) return;
    // 链接里的看板打不开时先不改地址，方便把地址发给别人；打开了别的看板再改
    if (!page && first.current && location.hash.length > 1) { first.current = false; if (boardIn(location.hash) !== s.dash) return; }
    if (page || s.dash) setMissing('');
    const now = pageOf(location.hash), want = page ? hashOf(page) : s.dash && '#' + encodeURIComponent(s.dash);
    // 同一页里换条件（权限检查换个人）不记浏览历史
    if (first.current || (!want && now) || (page && now && page.kind === now.kind && page.tab === now.tab)) { first.current = false; try { if (location.hash !== want) history.replaceState(null, '', want || location.pathname + location.search); } catch { /* 忽略 */ } return; }
    // 嵌在沙箱 iframe 里时改地址可能被拒，忽略即可
    try { if (want && location.hash !== want) location.hash = want; } catch { /* 忽略 */ }
  }, [s.dash, hash, page]);

  const name = page ? (page.kind === 'spaces' ? '全部空间' : `${e.conf.space?.title ?? ''}设置`) : has ? e.board().title : '', title = `${name && `${name} · `}${typeof brand === 'string' ? brand : e.settings.brand}`;
  useEffect(() => { if (p.hash !== false) document.title = title; }, [title, p.hash]);

  // 全屏：浏览器支持时用原生全屏，否则只隐藏外框
  useEffect(() => {
    const on = s.layout.fullscreen;
    if (on && !document.fullscreenElement) root?.requestFullscreen?.().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }, [s.layout.fullscreen, root]);
  useEffect(() => {
    const fs = () => { if (!document.fullscreenElement && e.state.layout.fullscreen) act('set_layout', { fullscreen: false }); };
    const key = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && e.state.layout.fullscreen && !e.state.dialog) act('set_layout', { fullscreen: false });
      // 浏览器直接打印会切掉右边，换成排好版的
      if (ev.key.toLowerCase() === 'p' && (ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && !page && e.hasBoard() && !e.noRows()) { ev.preventDefault(); void act('export_dashboard', { format: 'pdf' }); }
    };
    document.addEventListener('fullscreenchange', fs);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('fullscreenchange', fs); document.removeEventListener('keydown', key); };
  }, [e, act, page]);

  const l = s.layout, ai = !!p.assistant, look = l.preview;
  const board = !missing && !page && has && <>
    <Head />
    {notice?.dash === s.dash && !l.edit && <Notice by={notice.by} onClose={() => setNotice(null)} />}
    <QueryBar at="board" />
    <Chips />
    <Board />
  </>;
  return (
    <div ref={setRoot} className={`anbi${l.fullscreen ? ' focus' : ''}${l.edit && !look ? ' editing' : ''}${look ? ` previewing pv-${look}` : ''}${share ? ' shared' : ''}${embed ? ' embed' : ''}`} data-theme={mode !== 'auto' ? mode : undefined}>
      {css && <style>{css}</style>}
      <UIContext.Provider value={ui}><StageContext.Provider value={stage}><SideContext.Provider value={sides}><PageContext.Provider value={pages}>
        {look ? <PreviewBar /> : !embed && <TopBar brand={brand} logo={p.logo} tag={p.tag} assistant={ai} extra={p.topExtra} fixedTheme={!!p.theme} lost={!!missing} />}
        {!missing && !page && <EditBar />}
        <div className={`shell${l.sidebar ? '' : ' noside'}${ai && l.assistant ? '' : ' noai'}`}>
          {!look && <Sidebar lost={!!missing || !!page} />}
          <div className="veil" onClick={() => act('set_layout', { sidebar: innerWidth > 900 && l.sidebar, assistant: innerWidth > 1180 && l.assistant })} />
          <main data-scroll={embed ? undefined : ''}>
            {page ? <Suspense fallback={<p className="sub sp-wait">正在打开…</p>}><SpacePages page={page} /></Suspense> : missing ? <Missing id={missing} onClose={() => setMissing('')} /> : look === 'phone' && board ? <PhoneFrame>{board}</PhoneFrame> : board || <Empty />}
          </main>
          {ai && !look && <aside className="aside" aria-label="AI 助手">{p.assistant}</aside>}
        </div>
        {has && !page && <SelectBar />}
        {has && <WidgetDialog />}
        {panel && <Suspense><Panels panel={panel} /></Suspense>}
        {panel?.kind === 'publish' && has && <PublishDialog onClose={() => setPanel(null)} />}
        {panel?.kind === 'access' && <AccessDialog dataset={panel.dataset} onClose={() => setPanel(null)} />}
        {ask && <Confirm o={ask.o} done={ask.done} />}
        {menu && <Menu anchor={menu.anchor} items={menu.items} onClose={() => setMenu(null)} />}
        <div role="status" aria-live="polite">
          {toast && <div className={`toast${l.edit && !look && s.selected.length ? ' lift' : ''}`} key={toast.n}><span>{toast.msg}</span>{toast.action && <button onClick={() => { setToast(null); toast.action!.run(); }}>{toast.action.label}</button>}</div>}
        </div>
      </PageContext.Provider></SideContext.Provider></StageContext.Provider></UIContext.Provider>
    </div>
  );
}
