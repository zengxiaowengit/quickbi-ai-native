// 外框：顶栏、目录、看板标题栏、条件标签、组件栅格、空状态
import { useState, type MouseEvent, type ReactNode } from 'react';
import { WidgetCard } from './Card';
import { useEngine, useUI, type MenuEntry } from './context';
import { deleteBoard } from './edit/Panels';
import { Icon } from './icons';
import { ShareNote } from './Share';

const THEMES = [['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']] as const;

/** fixedTheme：接入方固定了主题时不显示切换入口 */
export function TopBar({ brand, tag, assistant, extra, fixedTheme }: { brand: ReactNode; tag?: ReactNode; assistant: boolean; extra?: ReactNode; fixedTheme?: boolean }) {
  const e = useEngine(), ui = useUI(), l = e.state.layout;
  return (
    <header className="top">
      {!ui.share && <button className="icon" aria-label="展开或收起目录" aria-expanded={l.sidebar} onClick={() => ui.act('set_layout', { sidebar: !l.sidebar })}><Icon.menu /></button>}
      <strong className="brand">{brand}</strong>{tag && <span className="tag">{tag}</span>}
      <span className="gap" />
      {extra}
      <SaveState />
      {e.canEdit && <>
        <button className="icon hist" aria-label="撤销看板修改" title="撤销看板修改" disabled={!e.undoStack.length} onClick={() => ui.act('undo')}><Icon.undo /></button>
        <button className="icon hist" aria-label="重做" title="重做" disabled={!e.redoStack.length} onClick={() => ui.act('redo')}><Icon.redo /></button>
        <button className="ai-btn" aria-pressed={l.edit} title="编辑模式：新建、修改、移动、删除看板和组件" onClick={() => ui.act('set_layout', { edit: !l.edit })}><Icon.edit /><span>{l.edit ? '完成编辑' : '编辑'}</span></button>
      </>}
      {!fixedTheme && <button className="icon" aria-label="主题" title={`主题：${THEMES.find(t => t[0] === e.state.theme)?.[1]}`} onClick={ev => ui.menu(ev.currentTarget, [{ caption: '主题' }, ...THEMES.map(([theme, label]) => ({ label, checked: e.state.theme === theme, run: () => void ui.act('set_theme', { theme }) }))])}><Icon.theme /></button>}
      {assistant && <button className="ai-btn" aria-pressed={l.assistant} onClick={() => ui.act('set_layout', { assistant: !l.assistant })}><Icon.spark /><span>AI 助手</span></button>}
      <span className="user" title={e.user.name}><i aria-hidden="true">{e.user.name.slice(0, 1)}</i><span>{e.user.name}</span></span>
    </header>
  );
}

/** 保存状态：修改先在页面上生效，后台提交到配置库；失败时可以重试 */
function SaveState() {
  const e = useEngine();
  if (e.saveState === 'saving') return <span className="save" role="status">保存中…</span>;
  if (e.saveState === 'error') return <span className="save bad" role="alert" title={e.saveError}>未保存 <button className="link" onClick={() => void e.retrySave()}>重试</button></span>;
  if (e.state.layout.edit) return <span className="save" title="每次修改都会自动保存为一个新版本">已保存</span>;
  return null;
}

export function Sidebar() {
  const e = useEngine(), ui = useUI(), [q, setQ] = useState(''), conf = e.conf, k = q.trim().toLowerCase(), edit = e.state.layout.edit;
  const groups = [{ id: '_fav', title: '我的收藏', items: e.state.favorites.filter(id => conf.dashboards[id]) }, ...conf.menu];
  const shown = groups.map(g => ({ ...g, items: g.items.filter(id => conf.dashboards[id]?.title.toLowerCase().includes(k)) })).filter(g => g.items.length || (edit && !k && g.id !== '_fav'));
  const pop = (items: MenuEntry[]) => (ev: MouseEvent<HTMLElement>) => { ev.preventDefault(); ev.stopPropagation(); ui.menu(ev.currentTarget, items); };
  const folderMenu = (id: string, i: number): MenuEntry[] => [
    { label: '在这里新建看板', run: () => ui.panel({ kind: 'board', folder: id }) },
    { label: '重命名', run: () => ui.panel({ kind: 'folder', id }) },
    ...(i > 0 ? [{ label: '上移', run: () => ui.act('update_folder', { folder: id, index: i - 1 }) }] : []),
    ...(i < conf.menu.length - 1 ? [{ label: '下移', run: () => ui.act('update_folder', { folder: id, index: i + 1 }) }] : []),
    '-', { label: '删除目录', run: () => ui.panel({ kind: 'deleteFolder', id }) }
  ];
  const boardMenu = (id: string, gid: string): MenuEntry[] => {
    const g = conf.menu.find(x => x.id === gid), i = g?.items.indexOf(id) ?? -1;
    return [
      { label: '看板设置', run: () => ui.panel({ kind: 'board', id }) },
      { label: '复制', run: () => ui.act('copy_dashboard', { dashboard: id }) },
      ...(g && i > 0 ? [{ label: '上移', run: () => ui.act('update_dashboard', { dashboard: id, index: i - 1 }) }] : []),
      ...(g && i < g.items.length - 1 ? [{ label: '下移', run: () => ui.act('update_dashboard', { dashboard: id, index: i + 1 }) }] : []),
      ...conf.menu.filter(x => x.id !== gid).slice(0, 6).map(x => ({ label: `移到「${x.title}」`, run: () => ui.act('update_dashboard', { dashboard: id, folder: x.id }) })),
      '-', { label: '删除', run: () => void deleteBoard(ui, conf.dashboards[id].title, id) }
    ];
  };
  return (
    <nav className="side" aria-label="看板目录">
      <input type="search" placeholder="搜索看板" aria-label="搜索看板" value={q} onChange={ev => setQ(ev.target.value)} />
      {edit && <div className="side-new">
        <button className="btn" onClick={() => ui.panel({ kind: 'board' })}>+ 看板</button>
        <button className="btn" onClick={() => ui.panel({ kind: 'folder' })}>+ 目录</button>
      </div>}
      {shown.length ? shown.map(g => (
        <div key={g.id}>
          <h2>{g.title}{edit && g.id !== '_fav' && <button className="icon mini" aria-label={`目录「${g.title}」：更多操作`} onClick={pop(folderMenu(g.id, conf.menu.findIndex(x => x.id === g.id)))}><Icon.more /></button>}</h2>
          {g.items.map(id => (
            <div key={id} className="si">
              <a href={`#${encodeURIComponent(id)}`} aria-current={id === e.state.dash ? 'page' : undefined} onClick={ev => {
                ev.preventDefault();
                ui.act('open_dashboard', { dashboard: id });
                if (innerWidth <= 900) ui.act('set_layout', { sidebar: false });
              }}>{conf.dashboards[id].title}</a>
              {edit && g.id !== '_fav' && <button className="icon mini" aria-label={`看板「${conf.dashboards[id].title}」：更多操作`} onClick={pop(boardMenu(id, g.id))}><Icon.more /></button>}
            </div>
          ))}
          {edit && g.id !== '_fav' && !g.items.length && <p className="sub empty">空目录</p>}
        </div>
      )) : <p className="sub" style={{ padding: '0 8px' }}>{k ? '没有匹配的看板' : '还没有看板'}</p>}
      {(e.canEdit || ui.connect) && <div className="side-foot" role="group" aria-label="配置">
        <h3>配置</h3>
        {e.canEdit && <button onClick={() => ui.panel({ kind: 'datasets', id: e.hasBoard() ? e.board().dataset : undefined })}><Icon.data />数据集<span className="n">{Object.keys(conf.datasets).length}</span></button>}
        {e.canEdit && <button onClick={() => ui.panel({ kind: 'history' })}><Icon.history />版本与发布</button>}
        {ui.connect && <button onClick={() => ui.panel({ kind: 'connect' })}><Icon.spark />AI 接入</button>}
      </div>}
    </nav>
  );
}

export function Head() {
  const e = useEngine(), ui = useUI(), s = e.state, fav = s.favorites.includes(s.dash), d = e.board(), edit = s.layout.edit;
  return (
    <>
      <div className="head">
        {s.back && <button className="back" onClick={() => ui.act('go_back')}>返回</button>}
        <h1>{d.title}</h1>
        {!ui.share && <button className="icon star" aria-label="收藏" aria-pressed={fav} title={fav ? '取消收藏' : '收藏'} onClick={() => ui.act('set_favorite', { dashboard: s.dash, on: !fav })}><Icon.star /></button>}
        {edit && <div className="edit-tools">
          <button className="btn pri" onClick={() => ui.panel({ kind: 'widget' })}>+ 添加组件</button>
          <button className="btn" onClick={() => ui.panel({ kind: 'board', id: s.dash })}>看板设置</button>
          <button className="btn" title="查看、修改这个看板用的数据集（字段、口径）" onClick={() => ui.panel({ kind: 'datasets', id: d.dataset })}>数据集 · {e.conf.datasets[d.dataset]?.title ?? d.dataset}</button>
          <button className="btn" onClick={() => ui.panel({ kind: 'check' })}>检查</button>
          <button className="btn" onClick={() => ui.panel({ kind: 'history' })}>历史</button>
        </div>}
        <span className="asof">数据截至 {e.dataRange().to}</span>
        {e.store.createShare && !ui.share && <button className="icon" aria-label="分享" title="分享：生成链接和嵌入代码" onClick={() => ui.panel({ kind: 'share' })}><Icon.share /></button>}
        <button className="icon" aria-label="刷新数据" title="刷新数据" onClick={() => ui.act('refresh')}><Icon.reload /></button>
        <button className="icon" aria-label="全屏" title="全屏" aria-pressed={s.layout.fullscreen} onClick={() => ui.act('set_layout', { fullscreen: !s.layout.fullscreen })}><Icon.full /></button>
      </div>
      {d.desc && <p className="bdesc">{d.desc}</p>}
      <ShareNote />
    </>
  );
}

/** 不在查询控件里的条件（例如跳转带过来的）和联动条件，点一下移除 */
export function Chips() {
  const e = useEngine(), ui = useUI(), s = e.state, controls = new Set(e.allControls().map(c => c.field)), extra = s.filters.filter(f => !f.control && !controls.has(f.field));
  return (
    <div className="chips" aria-live="polite">
      {extra.map(f => <button key={f.field} className="chip" title="移除这个条件" onClick={() => ui.act('set_query', { filters: [{ field: f.field, values: [] }] })}>{e.label(f.field)}：{f.values.join('、')}</button>)}
      {s.link && <button className="chip" title="取消联动" onClick={() => ui.act('link_widget', { widget: s.link!.widget })}>联动 · {e.label(s.link.field)}：{s.link.value}</button>}
      {s.link && ui.ask && <button className="chip ai" title="让 AI 分析这一项，和整体对比" onClick={() => ui.ask!(`分析一下${e.label(s.link!.field)}「${s.link!.value}」`)}><Icon.spark />让 AI 分析「{s.link.value}」</button>}
    </div>
  );
}

export function Grid() {
  const e = useEngine(), ui = useUI(), ws = e.board().widgets;
  if (!ws.length) return (
    <div className="blank">
      <p>这个看板还没有组件。</p>
      {e.canEdit ? <p><button className="btn pri" onClick={() => { if (!e.state.layout.edit) ui.act('set_layout', { edit: true }); ui.panel({ kind: 'widget' }); }}>+ 添加组件</button></p> : <p className="sub">请联系看板负责人添加。</p>}
      <p className="sub">也可以告诉 AI 助手：“加一个各区域销售额的柱图，提示里带上利润”。</p>
    </div>
  );
  return <div className="grid">{ws.map(w => <WidgetCard key={`${e.state.dash}/${w.id}`} w={w} />)}</div>;
}

/** 一个看板都没有时 */
export function Empty() {
  const e = useEngine(), ui = useUI(), noData = !Object.keys(e.conf.datasets).length;
  return (
    <div className="blank big">
      <h1>还没有看板</h1>
      {e.canEdit ? <>
        <p>{noData ? '先新建一个数据集（选一张 StarRocks 表，标出维度和指标），再新建看板。' : '新建一个看板，选好数据集，再往里加图表。'}</p>
        <p className="row">
          {noData ? <button className="btn pri" onClick={() => ui.panel({ kind: 'datasets' })}>新建数据集</button>
            : <button className="btn pri" onClick={() => { ui.act('set_layout', { edit: true }); ui.panel({ kind: 'board' }); }}>新建看板</button>}
          <button className="btn" onClick={() => ui.panel({ kind: 'history', tab: 'deleted' })}>从回收站恢复</button>
        </p>
        <p className="sub">也可以让 AI 助手或接入 MCP 的智能体来建：“新建一个渠道分析看板，放在运营目录下”。</p>
      </> : <p className="sub">请联系管理员创建看板。</p>}
    </div>
  );
}
