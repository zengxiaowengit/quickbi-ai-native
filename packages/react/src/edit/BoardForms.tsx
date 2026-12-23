// 看板和目录的表单：新建看板（选模板）、看板设置（换数据集、页签、明细和导出、画布、自动刷新），新建 / 重命名 / 删除目录。
import { useMemo, useState } from 'react';
import { MAX_TABS, ownersText, TEMPLATES, usedSets, type Dashboard, type TemplateId } from '@anbi/core';
import { TypeIcon } from '../canvas/TypeIcon';
import { useEngine } from '../context';
import { DatasetPanel } from './DatasetPanel';
import { FieldMap, mapOf, startMap, type FieldMapping } from './FieldMap';
import { Choice, Combo, Field, Line, Modal, Notice, Section, Seg, Select, Switch, TextBox, useRun } from './kit';
import { setOpts } from './fields';
import { boardFields } from './match';
import { tabCommands, type GoneTab, type TabRow } from './tabs';

const NEW = '__new', REFRESH = [['30', '每 30 秒'], ['60', '每 1 分钟'], ['300', '每 5 分钟'], ['600', '每 10 分钟'], ['1800', '每 30 分钟'], ['3600', '每小时']] as [string, string][];
const ICONS: Record<TemplateId | '', string[]> = { overview: ['kpi', 'trend', 'pie', 'rank'], topic: ['kpi', 'bar', 'cross', 'detail'], detail: ['detail'], '': [] };
const CANVAS = [{ value: 'grid', title: '自动对齐', desc: '组件按行列排好，不会重叠，改大小时旁边的自动让位。' }, { value: 'free', title: '自由摆放', desc: '放在哪就在哪，可以叠放，适合做大屏和封面。' }] as const;

export function BoardForm({ id, folder, dataset, onClose, onDelete }: { id?: string; folder?: string; dataset?: string; onClose(): void; onDelete?(id: string): void }) {
  const e = useEngine(), orig = id ? e.board(id) : undefined, dss = setOpts(e), usable = dss.filter(d => !d.off), lock = id ? e.notEditable(id) : '', { run, busy, err, setErr } = useRun();
  const [title, setTitle] = useState(orig?.title ?? ''), [desc, setDesc] = useState(orig?.desc ?? ''), [tpl, setTpl] = useState<TemplateId | ''>('overview');
  const home = id ? e.folderOf(id)?.id : folder ?? (e.hasBoard() ? e.folderOf(e.state.dash)?.id : undefined) ?? e.conf.menu[0]?.id, [fid, setFid] = useState(home ?? NEW), [newFolder, setNewFolder] = useState(e.conf.menu.length ? '' : '我的看板');
  const [dsId, setDsId] = useState(orig?.dataset ?? dataset ?? (e.hasBoard() && usable.some(d => d.value === e.board().dataset) ? e.board().dataset : usable[0]?.value ?? '')), [dsOpen, setDsOpen] = useState<string | null>(null), ds = e.conf.datasets[dsId];
  const [detail, setDetail] = useState(!!orig?.detail), [canvas, setCanvas] = useState<'grid' | 'free'>(orig?.canvas ?? 'grid'), [refresh, setRefresh] = useState(orig?.refresh ? String(orig.refresh) : '');
  // 换默认数据集：图跟着换，还是只换默认。大半字段对不上时，多半只是想换默认
  const [how, setHow] = useState<'all' | 'main'>('all'), [map, setMap] = useState<FieldMapping>({}), from = orig && e.conf.datasets[orig.dataset], swap = !!orig && dsId !== orig.dataset, lost = swap && how === 'all' && Object.values(map).some(m => !m.to);
  const pickDs = (v: string) => { setDsId(v); if (!orig || !from || v === orig.dataset) return; const m = startMap(from, e.dataset(v), boardFields(orig, from)), xs = Object.values(m); setMap(m); setHow(xs.filter(x => !x.to).length * 2 > xs.length ? 'main' : 'all'); };
  const [rows, setRows] = useState<TabRow[]>(() => (orig?.tabs ?? []).map(t => ({ id: t.id, title: t.title }))), [gone, setGone] = useState<GoneTab[]>([]);
  const tabs = useMemo(() => tabCommands(orig?.tabs ?? [], rows, gone), [orig, rows, gone]);

  // 新建时不写标题就用数据集和模板的名字，重名的加序号
  const base = orig || !ds ? '' : `${ds.title}${tpl ? ` ${TEMPLATES[tpl].title}` : ''}`.slice(0, 27), names = new Set(Object.values(e.conf.dashboards).map(d => d.title));
  let auto = base; for (let i = 2; auto && names.has(auto); i++) auto = `${base} ${i}`;

  async function folderId() {
    if (fid !== NEW) return fid;
    if (!newFolder.trim()) return void setErr('请填写新目录的名称');
    return (await run<{ folder: string }>('create_folder', { title: newFolder.trim() }))?.folder;
  }
  async function save() {
    const name = title.trim() || auto;
    if (!name) return setErr('请填写看板标题');
    if (rows.some(r => !r.title.trim())) return setErr('有页签没有写名称');
    const f = await folderId(); if (!f) return;
    if (!orig) {
      if (await run('create_dashboard', { title: name.slice(0, 30), dataset: dsId, folder: f, ...(desc.trim() && { desc: desc.trim() }), ...(tpl && { template: tpl }), ...(canvas === 'free' && { canvas }), ...(refresh && { refresh: +refresh }) })) { if (!e.state.layout.edit) await run('set_layout', { edit: true }); onClose(); }
      return;
    }
    const x: Partial<Dashboard> & { folder?: string } = {
      ...(name !== orig.title && { title: name }), ...(desc.trim() !== (orig.desc ?? '') && { desc: desc.trim() }), ...(f !== home && { folder: f }), ...(detail !== !!orig.detail && { detail }),
      ...(canvas !== (orig.canvas ?? 'grid') && { canvas }), ...(+refresh !== (orig.refresh ?? 0) && { refresh: +refresh }), ...(swap && how === 'main' && { dataset: dsId })
    };
    const todo: [string, Record<string, unknown>][] = [...(Object.keys(x).length ? [['update_dashboard', { dashboard: id, ...x }] as [string, Record<string, unknown>]] : []), ...(swap && how === 'all' ? [['swap_dataset', { from: orig.dataset, to: dsId, map: mapOf(map) }] as [string, Record<string, unknown>]] : []), ...tabs];
    // 换数据集和改页签针对正在看的看板
    if (id !== e.state.dash && todo.some(([n]) => n !== 'update_dashboard') && !(await run('open_dashboard', { dashboard: id }))) return;
    for (const [n, a] of todo) if (!(await run(n, a))) return;
    onClose();
  }
  const same = (orig ? usedSets(orig) : []).flatMap(k => (e.conf.datasets[k]?.view === 'same' ? [e.conf.datasets[k].title] : []));
  const settings = <>
    {(same.length > 0 || orig?.detail) && <Section title="看明细和导出">
      <Switch label="允许看明细和导出" checked={detail} disabled={!e.isOwner} onChange={setDetail} />
      <p className="we-n">{same.length > 0 ? `「${same.join('」「')}」是“大家看一样的”，看报表的人默认不能看明细、不能导出。打开以后，能打开这个看板的人都能看到、导出它的每一行数据。` : '这个看板的数据集都是“各看各的”，本来就能看明细和导出，这个开关现在不起作用。'}{!e.isOwner && `${ownersText(e.conf.space)}才能改。`}</p>
    </Section>}
    <Section title="画布" open={!!orig} brief={CANVAS.find(a => a.value === canvas)!.title}><Choice label="画布方式" items={CANVAS} cur={canvas} onPick={setCanvas} /></Section>
    <Line label="自动刷新" hint="看板开着时按这个间隔重新取数。每天更新一次的数据不用开。"><Select label="自动刷新" value={refresh} empty="不自动刷新" options={refresh && !REFRESH.some(([v]) => v === refresh) ? [[refresh, `每 ${refresh} 秒`], ...REFRESH] : REFRESH} onChange={setRefresh} /></Line>
  </>;
  const place = <>
    <Line label="所在目录"><Select label="所在目录" value={fid} options={[...e.conf.menu.map(g => [g.id, g.title] as const), [NEW, '+ 新建目录'] as const]} onChange={v => setFid(v || NEW)} />{fid === NEW && <TextBox label="新目录名称" placeholder="新目录名称" max={20} value={newFolder} onChange={setNewFolder} />}</Line>
    <Line label="说明" hint="给看的人和 AI 看：这个看板回答什么问题。"><TextBox label="说明" max={200} placeholder="可以不填" value={desc} onChange={setDesc} /></Line>
  </>;
  const pick = <Combo label="数据集" value={dsId} options={dss} onChange={pickDs} />, no = id ? e.notMine(`dashboard:${id}`) : '';
  return (
    <Modal title={orig ? '看板设置' : '新建看板'} onClose={onClose} foot={<>
      {orig && <>
        <button type="button" className="btn" disabled={busy || !!lock} onClick={async () => { if (await run('copy_dashboard', { dashboard: id })) onClose(); }}>复制看板</button>
        {onDelete && <button type="button" className="btn danger-text" disabled={busy || !!no} title={no || undefined} onClick={() => onDelete(id!)}>删除</button>}
      </>}
      <p className="err" role="alert">{err}</p>
      <button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn pri" disabled={busy || !ds || lost || !!lock} onClick={save}>{orig ? '保存' : '新建'}</button>
    </>}>
      {lock && <Notice tone="warn">{lock}。</Notice>}
      <fieldset className="bf" disabled={!!lock}>
        <Line label="标题"><TextBox label="标题" max={30} placeholder={auto || '如：渠道经营分析'} value={title} onChange={setTitle} /></Line>
        {!orig && <>
          <Line label="用哪份数据">{usable.length ? pick : <span className="sub">{dss.length ? '现有的数据集你都不能用，表还没有分给你' : '还没有数据集'}</span>}<button type="button" className="link" onClick={() => setDsOpen('')}>{usable.length ? '新建' : '新建数据集'}</button></Line>
          <div className="fld"><span className="fl">从哪开始</span><div className="bf-tpl"><Choice label="模板" cur={tpl} onPick={setTpl} items={[...(Object.keys(TEMPLATES) as TemplateId[]).map(k => ({ value: k as TemplateId | '', title: TEMPLATES[k].title, desc: TEMPLATES[k].desc, icon: <Mini k={k} /> })), { value: '', title: '空白', desc: '从零开始，自己加组件', icon: <Mini k="" /> }]} /></div></div>
          <Section title="更多设置" open={false} brief="目录、说明、画布、自动刷新">{place}{settings}</Section>
        </>}
        {orig && <>
          {place}
          <Section title="数据" brief={ds?.title}>
            <Line label="默认数据集" hint="新加的图和查询条件默认用它。某一张图要用别的数据集，在那张图里改。">{pick}{ds && <button type="button" className="link" onClick={() => setDsOpen(dsId)}>看字段</button>}</Line>
            {swap && from && <>
              <Seg label="怎么换" items={[['all', '图一起换过来'], ['main', '只换默认，图不变']] as const} cur={how} onPick={setHow} />
              {how === 'all' ? <FieldMap from={from} to={ds} value={map} onChange={setMap} /> : <Notice>现有的图继续用「{from.title}」，数不变；以后新加的图用「{ds.title}」。</Notice>}
            </>}
          </Section>
          <Section title="页签" brief={rows.length ? rows.map(r => r.title).join('、') : '没有'} open={rows.length > 0}><TabList d={orig} rows={rows} gone={gone} setRows={setRows} setGone={setGone} /></Section>
          {settings}
        </>}
      </fieldset>
      {dsOpen != null && <DatasetPanel id={dsOpen} onClose={() => setDsOpen(null)} onSaved={dsOpen ? undefined : v => { pickDs(v); setDsOpen(null); }} />}
    </Modal>
  );
}
const Mini = ({ k }: { k: TemplateId | '' }) => <span className="bf-mini" aria-hidden="true">{ICONS[k].length ? ICONS[k].map(t => <TypeIcon key={t} type={t} />) : '+'}</span>;

function TabList({ d, rows, gone, setRows, setGone }: { d: Dashboard; rows: TabRow[]; gone: GoneTab[]; setRows(r: TabRow[]): void; setGone(g: GoneTab[]): void }) {
  const old = (id: string) => d.tabs?.some(t => t.id === id), count = (id: string) => d.widgets.filter(w => w.tab === id).length, move = (i: number, by: number) => { const n = [...rows], [x] = n.splice(i, 1); n.splice(i + by, 0, x); setRows(n); };
  const remove = (r: TabRow) => { const rest = rows.filter(x => x !== r); setRows(rest); setGone([...gone.map(g => (g.to === r.id ? { ...g, to: '' } : g)), ...(old(r.id) ? [{ ...r, to: rest[0]?.id ?? '' }] : [])]); };
  const add = () => { let i = 1; while (rows.some(r => r.id === `t${i}`) || old(`t${i}`)) i++; setRows([...rows, { id: `t${i}`, title: `页签 ${rows.length + 1}` }]); };
  return (
    <div className="bf-tabs">
      {rows.map((r, i) => (
        <div key={r.id}><TextBox label={`第 ${i + 1} 个页签`} max={20} value={r.title} onChange={title => setRows(rows.map(x => (x === r ? { ...x, title } : x)))} />
          <small>{old(r.id) ? `${count(r.id)} 个组件` : '新的'}</small>
          <button type="button" className="link" disabled={!i} aria-label={`${r.title} 往前移`} onClick={() => move(i, -1)}>前移</button><button type="button" className="link" disabled={i === rows.length - 1} aria-label={`${r.title} 往后移`} onClick={() => move(i, 1)}>后移</button><button type="button" className="link" aria-label={`移除 ${r.title}`} onClick={() => remove(r)}>移除</button>
        </div>
      ))}
      {gone.map(g => (
        <div key={g.id} className="off"><s>{g.title}</s>
          {count(g.id) > 0 ? <Select label={`${g.title} 里的组件`} value={g.to === null ? 'x' : g.to === '' ? 'top' : g.to} options={[...rows.map(r => [r.id, `${count(g.id)} 个组件移到「${r.title}」`] as [string, string]), ['top', rows.length ? `${count(g.id)} 个组件移到页签上方` : `${count(g.id)} 个组件留在看板上`], ['x', `${count(g.id)} 个组件一起删除`]]} onChange={v => setGone(gone.map(x => (x === g ? { ...x, to: v === 'x' ? null : v === 'top' ? '' : v } : x)))} /> : <small>没有组件</small>}
          <button type="button" className="link" onClick={() => { setGone(gone.filter(x => x !== g)); setRows([...rows, { id: g.id, title: g.title }]); }}>不移除</button>
        </div>
      ))}
      {rows.length < MAX_TABS && <button type="button" className="link" onClick={add}>+ 添加页签</button>}
      {!d.tabs?.length && rows.length > 0 && <Notice>现有的 {d.widgets.length} 个组件会放进第一个页签。</Notice>}
    </div>
  );
}

export function FolderForm({ id, onClose }: { id?: string; onClose(): void }) {
  const e = useEngine(), g = id ? e.conf.menu.find(x => x.id === id) : undefined, [title, setTitle] = useState(g?.title ?? ''), { run, busy, err, setErr } = useRun();
  const save = async () => {
    if (!title.trim()) return setErr('请填写目录名称');
    if (g && title.trim() === g.title) return onClose();
    if (await run(g ? 'update_folder' : 'create_folder', g ? { folder: id, title: title.trim() } : { title: title.trim() })) onClose();
  };
  return (
    <Modal size="sm" title={g ? '重命名目录' : '新建目录'} onClose={onClose} foot={<>
      <p className="err" role="alert">{err}</p>
      <button className="btn" onClick={onClose}>取消</button>
      <button className="btn pri" disabled={busy} onClick={save}>{g ? '保存' : '新建'}</button>
    </>}>
      <form className="form" onSubmit={ev => { ev.preventDefault(); void save(); }}>
        <Field label="名称" hint="1–20 字"><input className="inp" autoFocus value={title} maxLength={20} onChange={ev => setTitle(ev.target.value)} /></Field>
      </form>
    </Modal>
  );
}

/** 删除目录：里面还有看板时选择移到哪里 */
export function DeleteFolder({ id, onClose }: { id: string; onClose(): void }) {
  const e = useEngine(), g = e.conf.menu.find(x => x.id === id), others = e.conf.menu.filter(x => x.id !== id), [to, setTo] = useState(others[0]?.id ?? ''), { run, busy, err } = useRun();
  if (!g) return null;
  const n = g.items.length;
  return (
    <Modal size="sm" title={`删除目录「${g.title}」`} onClose={onClose} foot={<>
      <p className="err" role="alert">{err}</p>
      <button className="btn" onClick={onClose}>取消</button>
      <button className="btn danger" disabled={busy || (n > 0 && !to)} onClick={async () => { if (await run('delete_folder', { folder: id, ...(n && { moveTo: to }) })) onClose(); }}>删除目录</button>
    </>}>
      {n ? <div className="form">
        <p className="note">目录里有 {n} 个看板，删除目录前要把它们移到别的目录（看板本身不删除）。</p>
        {others.length ? <Field label="移到"><Select label="移到" value={to} options={others.map(x => [x.id, x.title] as const)} onChange={v => setTo(v)} /></Field>
          : <p className="err">没有别的目录可以移过去，请先新建一个目录。</p>}
      </div> : <p className="note">目录是空的，删除后可以撤销。</p>}
    </Modal>
  );
}
