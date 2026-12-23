// 左侧：看板目录（搜索、收藏、草稿标记，编辑时可以拖动排序、拖到别的目录）；编辑时可以切换到组件库。
import { useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { SPACE_KEY } from '@anbi/core';
import { Library } from './canvas/Library';
import { movedIndex } from './canvas/geometry';
import { useEditing, useEngine, useSide, useUI, type MenuEntry } from './context';
import { deleteBoard } from './edit/kit';
import { Icon } from './icons';
import { usePage, type Page } from './space/page';

/** 拖动时要放到哪：看板放进目录 g 的第 i 个前面；目录（board 为空）放到第 i 个前面 */
interface Drop { id: string; board: boolean; g: string; i: number }

export function Sidebar({ lost }: { lost?: boolean }) {
  // 组件库只在编辑看板时有用，打开空间设置这类页面时不出现
  const e = useEngine(), { side, setSide } = useSide(), { page } = usePage(), pick = useEditing() && e.hasBoard() && !page, lib = pick && side === 'library';
  return (
    <nav className="side" aria-label={lib ? '组件库' : '看板目录'}>
      {pick && <div className="seg side-tab"><button aria-pressed={!lib} onClick={() => setSide('boards')}>看板目录</button><button aria-pressed={lib} onClick={() => setSide('library')}>组件库</button></div>}
      {lib ? <Library /> : <Boards lost={lost} />}
    </nav>
  );
}

function Boards({ lost }: { lost?: boolean }) {
  const e = useEngine(), ui = useUI(), { page, go } = usePage(), [q, setQ] = useState(''), conf = e.conf, k = q.trim().toLowerCase(), edit = useEditing(), box = useRef<HTMLDivElement>(null), [drop, setDrop] = useState<Drop | null>(null), dragged = useRef(false);
  const groups = [{ id: '_fav', title: '我的收藏', items: e.state.favorites.filter(id => conf.dashboards[id]) }, ...conf.menu];
  // 是否发布要逐个比较内容，配置没变时不重算
  const states = useMemo(() => new Map(e.canEdit ? Object.keys(conf.dashboards).map(id => [id, e.publishState(id)] as const) : []), [e, conf]);
  // 目录名对得上时，里面的看板都列出来
  const shown = groups.map(g => ({ ...g, items: g.items.filter(id => conf.dashboards[id] && (!k || conf.dashboards[id].title.toLowerCase().includes(k) || (g.id !== '_fav' && g.title.toLowerCase().includes(k)))) })).filter(g => g.items.length || (edit && !k && g.id !== '_fav'));
  // 窄屏上目录盖着内容，点开以后收起来
  const narrow = () => { if (innerWidth <= 900) void ui.act('set_layout', { sidebar: false }); }, spaces = !!e.store.spaces && !!conf.space;
  const item = (p: Page, icon: ReactNode, text: string) => <button aria-current={page?.kind === p.kind ? 'page' : undefined} onClick={() => { go(p); narrow(); }}>{icon}{text}</button>;
  const pop = (items: MenuEntry[]) => (ev: MouseEvent<HTMLElement>) => { ev.preventDefault(); ev.stopPropagation(); ui.menu(ev.currentTarget, items); };
  const folderMenu = (id: string, i: number): MenuEntry[] => [
    { label: '在这里新建看板', run: () => ui.panel({ kind: 'board', folder: id }) },
    { label: '重命名', run: () => ui.panel({ kind: 'folder', id }) },
    { label: '上移', disabled: !i, run: () => void ui.act('update_folder', { folder: id, index: i - 1 }) },
    { label: '下移', disabled: i === conf.menu.length - 1, run: () => void ui.act('update_folder', { folder: id, index: i + 1 }) },
    '-', { label: '删除目录', danger: true, run: () => ui.panel({ kind: 'deleteFolder', id }) }
  ];
  const boardMenu = (id: string, gid: string): MenuEntry[] => {
    const g = conf.menu.find(x => x.id === gid), i = g?.items.indexOf(id) ?? -1, others = conf.menu.filter(x => x.id !== gid), title = conf.dashboards[id].title, on = !!conf.published[id];
    // 不能做的留在菜单里，写明原因：别人建的看板，或者用到了没分给自己的表
    const lock = e.notEditable(id), no = e.notMine(`dashboard:${id}`), locked = lock ? { why: lock, hint: '数据集不能用' } : {}, theirs = no ? { why: no, hint: `${e.creator(`dashboard:${id}`)?.name}建的` } : {};
    return [
      { label: '看板设置', run: () => ui.panel({ kind: 'board', id }), ...locked },
      { label: '复制', run: () => void ui.act('copy_dashboard', { dashboard: id }), ...locked },
      { label: '上移', disabled: i <= 0, run: () => void ui.act('update_dashboard', { dashboard: id, index: i - 1 }) },
      { label: '下移', disabled: !g || i === g.items.length - 1, run: () => void ui.act('update_dashboard', { dashboard: id, index: i + 1 }) },
      ...(others.length ? [{ caption: '移到目录' }, ...others.slice(0, 8).map(x => ({ label: x.title, run: () => void ui.act('update_dashboard', { dashboard: id, folder: x.id }) }))] : []),
      '-',
      { label: on ? '发布给谁' : '发布', run: async () => { if (id === e.state.dash ? (go(null), true) : await ui.act('open_dashboard', { dashboard: id })) ui.panel({ kind: 'publish' }); }, ...theirs },
      ...(on ? [{ label: '下线', hint: '看的人不再看到', run: async () => { if (await ui.confirm({ title: `下线「${title}」`, text: '看的人在目录里不再看到这个看板，链接也打不开。草稿保留，随时可以重新发布。', ok: '下线' })) await ui.act('unpublish_dashboard', { dashboard: id }); }, ...theirs }] : []),
      { label: '删除', danger: true, run: () => void deleteBoard(ui, title, id), ...theirs }
    ];
  };
  /** 拖动排序：按指针的高度找最近的一行，放在它上面或下面 */
  const drag = (ev: PointerEvent, id: string, board: boolean) => {
    dragged.current = false;
    if (!edit || k || ev.button || ev.pointerType === 'touch') return;
    const y0 = ev.clientY;
    let at: Drop | null = null;
    const move = (m: globalThis.PointerEvent) => {
      if (!dragged.current && Math.abs(m.clientY - y0) < 5) return;
      dragged.current = true;
      const rows = [...box.current!.querySelectorAll<HTMLElement>(board ? '[data-g]' : 'h2[data-g]')].map(el => ({ el, r: el.getBoundingClientRect() })), near = rows.reduce((a, b) => (Math.abs(b.r.top + b.r.height / 2 - m.clientY) < Math.abs(a.r.top + a.r.height / 2 - m.clientY) ? b : a), rows[0]);
      if (!near) return;
      const g = near.el.dataset.g!, i = +(near.el.dataset.i ?? 0), low = m.clientY > near.r.top + near.r.height / 2;
      at = { id, board, g, i: near.el.tagName === 'H2' && board ? 0 : i + (low ? 1 : 0) };
      setDrop(at);
    };
    const up = () => {
      stop();
      if (!at) return;
      const gi = conf.menu.findIndex(x => x.id === id);
      if (!at.board) { const to = movedIndex(gi, at.i); if (to !== gi) void ui.act('update_folder', { folder: id, index: to }); return; }
      const from = conf.menu.find(x => x.items.includes(id))!, i = from.items.indexOf(id), to = from.id === at.g ? movedIndex(i, at.i) : at.i;
      if (from.id !== at.g || to !== i) void ui.act('update_dashboard', { dashboard: id, folder: at.g, index: to });
    };
    const key = (x: globalThis.KeyboardEvent) => { if (x.key === 'Escape') { x.stopPropagation(); at = null; stop(); } };
    const stop = () => { setDrop(null); removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', stop); removeEventListener('keydown', key, true); };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', stop); addEventListener('keydown', key, true);
  };
  const line = (g: string, i: number, n: number, board: boolean) => (drop && drop.board === board && (!board || drop.g === g) ? (drop.i === i ? ' before' : drop.i === n && i === n - 1 ? ' after' : '') : '');
  return (
    <>
      {Object.keys(conf.dashboards).length > 0 && <input type="search" placeholder="搜索看板" aria-label="搜索看板" value={q} onChange={ev => setQ(ev.target.value)} />}
      {e.canEdit && <div className="side-new">
        <button className="btn" onClick={() => ui.panel({ kind: 'board' })}>{edit ? '+ 看板' : '+ 新建看板'}</button>
        {edit && <button className="btn" onClick={() => ui.panel({ kind: 'folder' })}>+ 目录</button>}
      </div>}
      <div className={`side-list${drop ? ' dragging' : ''}`} ref={box}>
        {shown.map(g => {
          const own = g.id !== '_fav', gi = conf.menu.findIndex(x => x.id === g.id), slot = own && { 'data-g': g.id };
          return (
            <section key={g.id} className={own ? line(g.id, gi, conf.menu.length, false).trim() || undefined : undefined}>
              <h2 {...slot} data-i={own ? gi : undefined} className={drop?.board && drop.g === g.id ? 'into' : undefined} onPointerDown={own ? ev => { if (!(ev.target as Element).closest('button')) drag(ev, g.id, false); } : undefined}><span>{g.title}</span>{edit && own && <button className="icon mini" aria-label={`目录「${g.title}」：更多操作`} onClick={pop(folderMenu(g.id, gi))}><Icon.more /></button>}</h2>
              {g.items.map((id, i) => {
                const st = states.get(id);
                return (
                  <div key={id} {...slot} data-i={own ? i : undefined} className={`si${own ? line(g.id, i, g.items.length, true) : ''}${drop?.id === id && own ? ' moving' : ''}`}>
                    <a href={`#${encodeURIComponent(id)}`} draggable={false} aria-current={id === e.state.dash && !lost ? 'page' : undefined} onPointerDown={own ? ev => drag(ev, id, true) : undefined} onClick={ev => {
                      if (ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
                      ev.preventDefault();
                      if (dragged.current) return;
                      void ui.act('open_dashboard', { dashboard: id });
                      narrow();
                    }}>{conf.dashboards[id].title}</a>
                    {st === 'new' && <span className="side-draft" title="还没发布，只有能编辑的人看得到">草稿</span>}
                    {edit && st === 'changed' && <span className="side-dot" role="img" aria-label="有未发布的修改" title="有未发布的修改" />}
                    {edit && own && <button className="icon mini" aria-label={`看板「${conf.dashboards[id].title}」：更多操作`} onClick={pop(boardMenu(id, g.id))}><Icon.more /></button>}
                  </div>
                );
              })}
              {edit && own && !g.items.length && <p className="sub empty">空目录，可以把看板拖进来</p>}
            </section>
          );
        })}
        {!shown.length && <p className="sub empty">{k ? `没有叫「${q.trim()}」的看板` : e.canEdit ? '还没有看板' : e.canAdmin ? '平台管理员看不到各空间的看板' : '没有能看的看板。能看哪些由你的用户角色决定'}</p>}
      </div>
      {(e.canEdit || e.canAdmin || ui.connect) && <div className="side-foot" role="group" aria-label="配置和管理">
        {e.canEdit && <h3>配置</h3>}
        {e.canEdit && <button onClick={() => ui.panel({ kind: 'datasets', id: e.hasBoard() ? e.board().dataset : undefined })}><Icon.data />数据集<span className="n">{Object.keys(conf.datasets).length}</span></button>}
        {e.canEdit && <button onClick={() => ui.panel({ kind: 'history', ...(page?.kind === 'space' && { doc: SPACE_KEY }) })}><Icon.history />历史版本</button>}
        {spaces && e.canEdit && item({ kind: 'space', tab: 'members' }, <Icon.people />, '空间设置')}
        {ui.connect && <button onClick={() => ui.panel({ kind: 'connect' })}><Icon.spark />AI 接入</button>}
        {e.canAdmin && <>
          <h3>平台管理</h3>
          {spaces && item({ kind: 'spaces', tab: 'list' }, <Icon.space />, '全部空间')}
          <button onClick={() => ui.panel({ kind: 'settings' })}><Icon.gear />系统设置</button>
        </>}
      </div>}
    </>
  );
}
