// 标题区：标题、草稿状态、数据截至、自动刷新、数据范围、收藏、分享、导出、全屏；编辑时上方多一条编辑工具栏。
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { lookOf, type DateInfo, type Engine } from '@anbi/core';
import { addTab } from './canvas/Tabs';
import { useStage } from './canvas/stage';
import { useEditing, useEngine, useSide, useUI, type MenuEntry } from './context';
import { setsOf } from './data';
import { when } from './edit/kit';
import { Icon } from './icons';
import { Palettes } from './Palettes';
import { Popover } from './Popover';
import { PreviewScope, ScopeLine } from './scope';
import { ShareNote } from './Share';
import { usePage } from './space/page';

/** 实时表显示到几点几分，其他显示表里最大的日期 */
const asOf = (i: DateInfo) => (i.time ? `${+i.time.slice(5, 7)}月${+i.time.slice(8, 10)}日 ${i.time.slice(11, 16)}` : i.to);

export function Head() {
  const e = useEngine(), ui = useUI(), s = e.state, fav = s.favorites.includes(s.dash), d = e.board(), edit = useEditing(), look = !!s.layout.preview, share = !!e.store.createShare && !ui.share && !look;
  const full = () => void ui.act('set_layout', { fullscreen: !s.layout.fullscreen });
  const out: MenuEntry[] = e.noRows() ? [] : [
    { label: '导出 Excel', hint: '每个组件一张表', run: () => void ui.act('export_dashboard', { format: 'xlsx' }) },
    { label: '导出 PDF', hint: '横版', run: () => void ui.act('export_dashboard', { format: 'pdf' }) },
    { label: '导出 PDF', hint: '竖版', run: () => void ui.act('export_dashboard', { format: 'pdf', portrait: true }) }
  ];
  const menu = (items: MenuEntry[]) => (ev: MouseEvent<HTMLElement>) => ui.menu(ev.currentTarget, items);
  return (
    <>
      <div className="head">
        {s.back && <button className="back" onClick={() => ui.act('go_back')}>返回</button>}
        <h1>{d.title}</h1>
        {!ui.share && <button className="icon star" aria-label="收藏" aria-pressed={fav} title={fav ? '取消收藏' : '收藏'} onClick={() => ui.act('set_favorite', { dashboard: s.dash, on: !fav })}><Icon.star /></button>}
        {e.canEdit && !edit && !look && !ui.share && <DraftTag />}
        <span className="gap" />
        <DataDate />
        <AutoRefresh />
        <button className="icon" aria-label="刷新数据" title="刷新数据" onClick={() => ui.act('refresh')}><Icon.reload /></button>
        {share && <button className="icon hd-x" aria-label="分享" title="分享：生成链接和嵌入代码" onClick={() => ui.panel({ kind: 'share' })}><Icon.share /></button>}
        {out.length > 0 && <button className="icon hd-x" aria-label="导出看板" title="导出看板" aria-haspopup="true" onClick={menu(out)}><Icon.download /></button>}
        <button className="icon hd-x" aria-label="全屏" title="全屏" aria-pressed={s.layout.fullscreen} onClick={full}><Icon.full /></button>
        <button className="icon hd-more" aria-label="更多操作" aria-haspopup="true" onClick={menu([...(share ? [{ label: '分享', run: () => ui.panel({ kind: 'share' }) }] : []), ...out, { label: s.layout.fullscreen ? '退出全屏' : '全屏', run: full }])}><Icon.more /></button>
      </div>
      {/* 有通栏标题时说明写在标题里，不再重复 */}
      {d.desc && d.widgets[0]?.style?.look !== 'banner' && <p className="bdesc">{d.desc}</p>}
      <ShareNote />
      <ScopeLine />
    </>
  );
}

/** 看线上内容时，提醒能编辑的人：草稿里还有没发布的修改 */
function DraftTag() {
  const e = useEngine(), ui = useUI(), st = e.publishState(), m = e.meta[`dashboard:${e.state.dash}`], open = () => void ui.act('set_layout', { edit: true });
  if (st === 'published') return null;
  const who = m ? `${m.by}${m.actor === 'ai' ? '（AI）' : ''} ${when(m.at)} 改过` : '';
  return st === 'new' ? <span className="hd-tag" title="还没发布，看的人在目录里看不到它">草稿，还没发布</span>
    : <button className="hd-tag" title={`${who}。看的人看到的还是线上版本，点开看草稿`} onClick={open}>草稿有未发布的修改 · 查看草稿</button>;
}

/** 数据截至：用到几份数据、日期又不一样时，点开看每份的日期 */
function DataDate() {
  const e = useEngine(), [el, setEl] = useState<HTMLElement | null>(null);
  const info = (id: string) => { try { return e.dataRange(id) as DateInfo & { error?: string }; } catch { return null; } };
  const sets = setsOf(e).map(id => ({ id, i: info(id) })), good = sets.flatMap(s => (s.i && !s.i.error ? [s.i] : [])), main = good[0];
  // 没有权限、读不到日期的数据不在这里说，标题下面有说明
  if (!main) return null;
  const mix = good.some(i => asOf(i) !== asOf(main)), text = `数据${main.time ? '到' : '截至'} ${asOf(main)}`;
  return mix ? <>
    <button className="hd-chip" aria-haspopup="true" aria-expanded={!!el} title="这个看板用了几份数据，日期不一样" onClick={ev => { const t = ev.currentTarget; setEl(x => (x ? null : t)); }}><Icon.clock /><span>{text} 等</span></button>
    {el && <Popover anchor={el} label="数据截至" onClose={r => { if (r) el.focus(); setEl(null); }}><dl className="hd-dates">{sets.map(({ id, i }) => <div key={id}><dt>{e.dataset(id).title}</dt><dd>{!i || i.error ? '读不到' : asOf(i)}</dd></div>)}</dl></Popover>}
  </> : <span className="asof">{text}</span>;
}

/** 自动刷新：显示还有几秒，可以暂停。页面在后台、正在拖动、开着弹窗时等一等 */
function AutoRefresh() {
  const e = useEngine(), ui = useUI(), stage = useStage(), every = e.board().refresh, [left, setLeft] = useState(every ?? 0), [stop, setStop] = useState(false), busy = useRef(false);
  useEffect(() => {
    if (!every || stop) return;
    let n = every;
    setLeft(n);
    const t = setInterval(() => {
      if (n > 0) n--;
      if (!n && !document.hidden && !busy.current && !stage?.busy && !ui.root?.querySelector('dialog[open],.pop')) {
        busy.current = true;
        n = every;
        void e.renew(true).then(() => e.emit('widget'), () => {}).finally(() => { busy.current = false; });
      }
      setLeft(n);
    }, 1000);
    return () => clearInterval(t);
  }, [e, every, stop, stage, ui.root]);
  if (!every) return null;
  return <button className="hd-chip" aria-pressed={stop} title={stop ? '继续自动刷新' : `每 ${every} 秒自动刷新，点击暂停`} onClick={() => setStop(x => !x)}>{stop ? <Icon.play /> : <Icon.pause />}<span className="num">{stop ? '已暂停刷新' : left ? `${left} 秒后刷新` : '刷新中'}</span></button>;
}

/** 保存状态：修改先在页面上生效，后台提交到配置库；失败时可以重试 */
export function SaveState() {
  const e = useEngine();
  if (e.saveState === 'saving') return <span className="save" role="status">保存中…</span>;
  if (e.saveState === 'error') return <span className="save bad" role="alert" title={e.saveError}>没有保存成功 <button className="link" onClick={() => void e.retrySave()}>重试</button></span>;
  return null;
}

const STATE: Record<ReturnType<Engine['publishState']>, [string, string]> = {
  new: ['还没发布', '只有能编辑的人看得到这个看板'],
  changed: ['有未发布的修改', '看的人看到的还是上次发布的版本'],
  published: ['和线上一致', '草稿没有新的修改']
};
export function EditBar() {
  const e = useEngine(), ui = useUI(), { side, setSide } = useSide(), { go } = usePage(), edit = useEditing();
  if (!edit || !e.hasBoard()) return null;
  const d = e.board(), st = e.publishState(), lock = e.notEditable(), no = e.notMine(`dashboard:${e.state.dash}`), lib = side === 'library' && e.state.layout.sidebar;
  const discard = async () => { if (await ui.confirm({ title: '放弃修改', text: '草稿会恢复成线上的样子，上次发布之后的修改都丢掉。可以用撤销找回来。', ok: '放弃修改', danger: true })) await ui.act('discard_draft'); };
  const more: MenuEntry[] = [
    { label: '手机显示', run: () => void ui.act('set_layout', { preview: 'phone' }) },
    { label: '检查看板', run: () => ui.panel({ kind: 'check' }) },
    { label: '历史版本', run: () => ui.panel({ kind: 'history' }) },
    ...(e.isOwner && e.store.spaces ? [{ label: '权限检查', hint: '谁能看、看到多少', run: () => go({ kind: 'space', tab: 'check', ask: { board: e.state.dash } }) }] : [])
  ];
  return (
    <div className="eb" role="toolbar" aria-label="编辑看板">
      {lock ? <span className="eb-lock" title={lock}><Icon.lock /><span>只能看：{lock}</span></span> : <>
      <Tool icon={<Icon.plus />} label="加组件" on={lib} onClick={() => (lib ? setSide('boards') : setSide('library'))} />
      <Tool icon={<Icon.tab />} label="加页签" onClick={() => void addTab(ui, d.tabs ?? [])} />
      <Tool icon={<Icon.tidy />} label="自动排版" title="重新排整齐，可以撤销" onClick={() => void ui.act('auto_layout')} />
      <PaletteTool />
      <Tool icon={<Icon.gear />} label="看板设置" onClick={() => ui.panel({ kind: 'board', id: e.state.dash })} />
      <Tool icon={<Icon.more />} label="更多" menu onClick={ev => ui.menu(ev.currentTarget, more)} />
      </>}
      <span className="gap" />
      <PreviewScope />
      {e.saveState !== 'idle' ? <SaveState /> : <span className={`eb-st ${st}`} title={STATE[st][1]}>{STATE[st][0]}</span>}
      {st === 'changed' && !lock && <button className="btn eb-drop" onClick={() => void discard()}>放弃修改</button>}
      <button className="btn" onClick={() => void ui.act('set_layout', { preview: 'desktop' })}><Icon.eye /><span>预览</span></button>
      {no && !lock && <span className="sub eb-no">{e.creator(`dashboard:${e.state.dash}`)?.name}建的，请本人或空间超管发布</span>}
      <button className="btn pri" disabled={!!no} title={no || (st === 'published' ? '草稿和线上一致，可以改发布给谁' : undefined)} onClick={() => ui.panel({ kind: 'publish' })}>发布</button>
    </div>
  );
}
/** 选配色：点一套马上换上，看着看板挑；和别的修改一样能撤销 */
function PaletteTool() {
  const e = useEngine(), ui = useUI(), [el, setEl] = useState<HTMLElement | null>(null);
  return <>
    <Tool icon={<Icon.palette />} label="配色" menu open={!!el} onClick={ev => { const t = ev.currentTarget; setEl(x => (x ? null : t)); }} />
    {el && <Popover anchor={el} label="配色" onClose={r => { if (r) el.focus(); setEl(null); }}>
      <Palettes label="图表配色" value={e.board().palette} colors={e.settings.colors} follow={lookOf(e.settings).palette} onPick={v => void ui.act('update_dashboard', { palette: v ?? 'default' })} />
    </Popover>}
  </>;
}
function Tool({ icon, label, title, on, menu, open, onClick }: { icon: ReactNode; label: string; title?: string; on?: boolean; menu?: boolean; open?: boolean; onClick(ev: MouseEvent<HTMLElement>): void }) {
  return <button className="eb-t" title={title ?? label} aria-pressed={on} aria-haspopup={menu || undefined} aria-expanded={open} onClick={onClick}>{icon}<span>{label}</span></button>;
}
