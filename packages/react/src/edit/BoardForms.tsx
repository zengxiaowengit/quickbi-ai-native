// 看板和目录的表单：新建 / 修改看板（标题、说明、目录、数据集、查询控件），新建 / 重命名 / 删除目录。
import { useEffect, useState } from 'react';
import { useEngine } from '../context';
import { DatasetPanel } from './DatasetPanel';
import { Field, Group, Modal, Picker, Select, useRun } from './kit';

const NEW = '__new';

export function BoardForm({ id, folder, onClose, onDelete }: { id?: string; folder?: string; onClose(): void; onDelete?(id: string): void }) {
  const e = useEngine(), orig = id ? e.board(id) : undefined, dss = Object.values(e.conf.datasets), { run, busy, err, setErr } = useRun();
  const [title, setTitle] = useState(orig?.title ?? ''), [desc, setDesc] = useState(orig?.desc ?? '');
  const [fid, setFid] = useState(() => (id ? e.folderOf(id)?.id : folder ?? (e.hasBoard() ? e.folderOf(e.state.dash)?.id : undefined) ?? e.conf.menu[0]?.id) ?? NEW);
  const [newFolder, setNewFolder] = useState(e.conf.menu.length ? '' : '我的看板');
  const [dsId, setDsId] = useState(orig?.dataset ?? (e.hasBoard() ? e.board().dataset : dss[0]?.id ?? ''));
  const ds = e.conf.datasets[dsId], defaults = (d = ds) => (d ? e.settings.controls.filter(c => c === 'date' || d.dims[c]) : []);
  const names = (b: string) => e.controls(null, b).filter(c => c.kind === 'date' || c.field).map(c => (c.kind === 'date' ? 'date' : c.field!));
  const [controls, setControls] = useState<string[]>(() => (id ? names(id) : defaults()));
  const ctlOpts = ds ? [['date', '日期'] as const, ...Object.entries(ds.dims).map(([k, d]) => [k, d.label] as const)] : [];
  const [dsOpen, setDsOpen] = useState(false);
  // 在叠开的数据集面板里新建了第一个数据集：自动选上
  useEffect(() => { if (!orig && !ds && dss[0]) { setDsId(dss[0].id); setControls(defaults(dss[0])); } }, [dss.length]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    if (!title.trim()) return setErr('请填写看板标题');
    let folderId = fid;
    if (fid === NEW) {
      if (!newFolder.trim()) return setErr('请填写新目录的名称');
      const r = await run<{ folder: string }>('create_folder', { title: newFolder.trim() });
      if (!r) return;
      folderId = r.folder;
    }
    if (!orig) {
      if (!ds) return setErr('请先新建数据集');
      if (await run('create_dashboard', { title: title.trim(), ...(desc.trim() && { desc: desc.trim() }), dataset: dsId, folder: folderId, controls })) onClose();
      return;
    }
    const args: Record<string, unknown> = { dashboard: id };
    if (title.trim() !== orig.title) args.title = title.trim();
    if (desc.trim() !== (orig.desc ?? '')) args.desc = desc.trim();
    if (folderId !== e.folderOf(id!)?.id) args.folder = folderId;
    if (JSON.stringify(controls) !== JSON.stringify(names(id!))) args.controls = controls;
    if (Object.keys(args).length === 1 || (await run('update_dashboard', args))) onClose();
  }

  return (
    <Modal size="sm" title={orig ? '看板设置' : '新建看板'} onClose={onClose} foot={<>
      {orig && <>
        <button className="btn" disabled={busy} onClick={async () => { if (await run('copy_dashboard', { dashboard: id })) onClose(); }}>复制看板</button>
        {onDelete && <button className="btn danger-text" disabled={busy} onClick={() => onDelete(id!)}>删除</button>}
      </>}
      <p className="err" role="alert">{err}</p>
      <button className="btn" onClick={onClose}>取消</button>
      <button className="btn pri" disabled={busy || !dss.length} onClick={save}>{orig ? '保存' : '新建'}</button>
    </>}>
      <div className="form">
        <Field label="标题"><input className="inp" autoFocus value={title} maxLength={30} onChange={ev => setTitle(ev.target.value)} placeholder="如：渠道经营分析" /></Field>
        <Field label="说明" hint="可选，给看的人和 AI 看"><textarea className="inp" rows={2} maxLength={200} value={desc} onChange={ev => setDesc(ev.target.value)} /></Field>
        <Field label="所在目录">
          <Select label="所在目录" value={fid} options={[...e.conf.menu.map(g => [g.id, g.title] as const), [NEW, '+ 新建目录'] as const]} onChange={v => setFid(v || NEW)} />
        </Field>
        {fid === NEW && <Field label="新目录名称"><input className="inp" value={newFolder} maxLength={20} onChange={ev => setNewFolder(ev.target.value)} /></Field>}
        <Field label="数据集" hint={orig ? '已有看板不能换数据集；需要时复制看板后由 AI 或手工调整组件' : ds?.desc}>
          <div className="dsrow">
            {dss.length
              ? <Select label="数据集" value={dsId} disabled={!!orig} options={dss.map(d => [d.id, `${d.title}（${d.table}）`] as const)} onChange={v => { if (v) { setDsId(v); setControls(defaults(e.conf.datasets[v])); } }} />
              : <span className="sub">还没有数据集</span>}
            <button type="button" className="link" onClick={() => setDsOpen(true)}>{dss.length ? (ds ? '查看 / 修改字段' : '管理数据集') : '新建数据集'}</button>
          </div>
        </Field>
        {ds && <Group label="查询控件" hint="页面顶部的筛选条件，按顺序显示"><Picker label="查询控件" value={controls} options={ctlOpts} max={8} onChange={setControls} /></Group>}
      </div>
      {dsOpen && <DatasetPanel id={ds ? dsId : dss.length ? undefined : ''} onClose={() => setDsOpen(false)} />}
    </Modal>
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
