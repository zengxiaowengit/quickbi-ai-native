// 外框里的小块：顶栏、条件标签、别人改了草稿的提示、没有看板和打不开看板时的说明。
import type { ReactNode } from 'react';
import { useEngine, useUI } from './context';
import { SaveState } from './Head';
import { Icon } from './icons';

const THEMES = [['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']] as const;

/** fixedTheme：接入方固定了主题时不显示切换入口 */
/** lost：地址里的看板打不开，这时没有能编辑的看板 */
export function TopBar({ brand, tag, assistant, extra, fixedTheme, lost }: { brand: ReactNode; tag?: ReactNode; assistant: boolean; extra?: ReactNode; fixedTheme?: boolean; lost?: boolean }) {
  const e = useEngine(), ui = useUI(), l = e.state.layout, back = e.undoStack.at(-1), next = e.redoStack.at(-1);
  return (
    <header className="top">
      {!ui.share && <button className="icon" aria-label="展开或收起目录" title={l.sidebar ? '收起目录' : '展开目录'} aria-expanded={l.sidebar} onClick={() => ui.act('set_layout', { sidebar: !l.sidebar })}><Icon.menu /></button>}
      <strong className="brand">{brand}</strong>{tag && <span className="tag">{tag}</span>}
      <span className="gap" />
      {extra}
      {!l.edit && !lost && <SaveState />}
      {e.canEdit && !lost && <>
        {l.edit && <>
          <button className="icon hist" aria-label="撤销看板修改" title={back ? `撤销：${back.text}` : '没有可以撤销的修改'} disabled={!back} onClick={() => ui.act('undo')}><Icon.undo /></button>
          <button className="icon hist" aria-label="重做" title={next ? `重做：${next.text}` : '没有可以重做的修改'} disabled={!next} onClick={() => ui.act('redo')}><Icon.redo /></button>
        </>}
        <button className={`ai-btn${l.edit ? ' done' : ''}`} aria-pressed={l.edit} title={l.edit ? '回到看的人看到的样子' : '新建、修改、移动、删除看板和组件'} onClick={() => ui.act('set_layout', { edit: !l.edit })}>{l.edit ? <Icon.check /> : <Icon.edit />}<span>{l.edit ? '完成编辑' : '编辑'}</span></button>
      </>}
      {!fixedTheme && <button className="icon" aria-label="主题" title={`主题：${THEMES.find(t => t[0] === e.state.theme)?.[1]}`} onClick={ev => ui.menu(ev.currentTarget, [{ caption: '主题' }, ...THEMES.map(([theme, label]) => ({ label, checked: e.state.theme === theme, run: () => void ui.act('set_theme', { theme }) }))])}><Icon.theme /></button>}
      {assistant && <button className="ai-btn" aria-pressed={l.assistant} title={l.assistant ? '收起 AI 助手' : '打开 AI 助手'} onClick={() => ui.act('set_layout', { assistant: !l.assistant })}><Icon.spark /><span>AI 助手</span></button>}
      <span className="user" title={e.user.name}><i aria-hidden="true">{e.user.name.slice(0, 1)}</i><span>{e.user.name}</span></span>
    </header>
  );
}

/** 不在查询控件里的条件（例如跳转带过来的）和联动条件，点一下移除 */
export function Chips() {
  const e = useEngine(), ui = useUI(), s = e.state, controls = new Set(e.allControls().map(c => c.field)), extra = s.filters.filter(f => !f.control && !controls.has(f.field)), from = s.link && e.dsOf(e.board().widgets.find(w => w.id === s.link!.widget));
  return (
    <div className="chips" aria-live="polite">
      {extra.map(f => <button key={f.field} className="chip" title="移除这个条件" onClick={() => ui.act('set_query', { filters: [{ field: f.field, values: [] }] })}>{e.label(f.field)}：{f.values.join('、')}</button>)}
      {s.link && <button className="chip" title="取消联动" onClick={() => ui.act('link_widget', { widget: s.link!.widget })}>联动 · {e.label(s.link.field, from!)}：{s.link.value}</button>}
      {s.link && ui.ask && !s.layout.preview && <button className="chip ai" title="让 AI 分析这一项，和整体对比" onClick={() => ui.ask!(`分析一下${e.label(s.link!.field, from!)}「${s.link!.value}」`)}><Icon.spark />让 AI 分析「{s.link.value}」</button>}
    </div>
  );
}

/** 看线上内容时，别人（或 AI）改了这个看板的草稿 */
export function Notice({ by, onClose }: { by: string; onClose(): void }) {
  const ui = useUI();
  return (
    <div className="notice" role="status">
      <Icon.edit /><span><b>{by}</b> 刚改了这个看板的草稿，你现在看到的是线上版本</span>
      <button className="btn" onClick={() => { onClose(); void ui.act('set_layout', { edit: true }); }}>查看草稿</button>
      <button className="icon" aria-label="不再提示" onClick={onClose}><Icon.close /></button>
    </div>
  );
}

/** 链接指向的看板打不开：没发布、被删除或没权限，对当前用户都是“不在目录里” */
export function Missing({ id, onClose }: { id: string; onClose(): void }) {
  const e = useEngine(), ui = useUI(), first = e.firstDashboard();
  return (
    <div className="blank big">
      <h1>打不开这个看板</h1>
      <p>它可能还没有发布、已经删除，或者你没有它的菜单权限。</p>
      <p className="sub">看板编号：{id}。需要的话把这个编号发给看板负责人或管理员。</p>
      {first && <p className="row"><button className="btn pri" onClick={() => { onClose(); void ui.act('open_dashboard', { dashboard: first }); }}>看「{e.conf.dashboards[first].title}」</button><button className="btn" onClick={() => location.reload()}>重新加载</button></p>}
    </div>
  );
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
      </> : <p className="sub">你还没有能看的看板。需要的话请管理员开通菜单权限，或等看板发布。</p>}
    </div>
  );
}

/** 启动失败：引擎还没建起来，由接入方直接渲染。说明原因并可以重试 */
export function StartError({ error, onRetry = () => location.reload() }: { error: unknown; onRetry?(): void }) {
  const msg = String((error as Error)?.message ?? error);
  return (
    <div className="anbi"><main><div className="blank big" role="alert">
      <h1>页面没有加载成功</h1>
      <p>{msg}</p>
      <p className="row"><button className="btn pri" onClick={onRetry}>重新加载</button></p>
      <p className="sub">如果一直这样，请把上面的提示发给管理员。</p>
    </div></main></div>
  );
}
