// 数据集：找表或写 SQL → 自动带出字段 → 调整、预览 → 保存。人和 AI 建数据集走同一条命令 save_dataset，会检查所有在用的看板。
import { useEffect, useMemo, useRef, useState } from 'react';
import { boardsUsing, checkDataset, checkSql, clone, derived, isTime, lackOf, lackText, ownersText, tablesOf, TIME_DIMS, VIEW_NAMES, type Column, type Dataset, type Grain, type Lineage, type Preview, type TableMeta } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { CalcList } from './dataset/Calc';
import { FieldTable } from './dataset/Fields';
import { boardsOf, clean, drop, type BoardUse } from './dataset/model';
import { NewSource, PreviewTable, SqlBox } from './dataset/Source';
import { ViewForm } from './dataset/View';
import { dimOpts, fieldName, measureOpts } from './fields';
import { Combo, Field, Line, Modal, Notice, Picker, Seg, Switch, Tabs, TextBox, useRead, useRun } from './kit';

type Tab = 'fields' | 'calc' | 'data' | 'base' | 'view' | 'uses' | 'json';
/** 看数方式不在这里改，也不跟着“保存”走：比较有没有改过、给人看 JSON 时都去掉 */
const plain = ({ view: _v, viewBy: _b, viewAt: _a, ...d }: Dataset): Dataset => d;
/** onSaved：从新建看板里打开时，建好后回到看板。onUse：单独打开时，下一步可以直接用它建看板 */
export function DatasetPanel({ id, onClose, onSaved, onUse }: { id?: string; onClose(): void; onSaved?(id: string): void; onUse?(id: string): void }) {
  const e = useEngine(), list = Object.values(e.conf.datasets), [cur, setCur] = useState<string>(id ?? list[0]?.id ?? ''), [q, setQ] = useState(''), dirty = useRef(false), ui = useUI();
  const go = async (to: string) => { if (to === cur) return; if (dirty.current && !(await ui.confirm({ title: '还有没保存的修改', text: '离开后这些修改就没有了。', ok: '不保存，离开', danger: true }))) return; dirty.current = false; setCur(to); };
  const close = async () => { if (!dirty.current || (await ui.confirm({ title: '还有没保存的修改', text: '关闭后这些修改就没有了。', ok: '不保存，关闭', danger: true }))) onClose(); };
  const k = q.trim().toLowerCase(), used = (x: string) => boardsUsing(e.conf, x).length;
  return (
    <Modal size="lg" title="数据集" onClose={() => void close()}>
      <div className="dsp">
        <nav className="dsl" aria-label="数据集列表">
          <button type="button" className="new" aria-current={cur === '' || undefined} onClick={() => void go('')}>+ 新建数据集</button>
          {list.length > 8 && <input type="search" className="inp" placeholder="搜索" aria-label="搜索数据集" value={q} onChange={ev => setQ(ev.target.value)} />}
          {list.filter(d => !k || `${d.title} ${d.table ?? ''} ${d.desc ?? ''}`.toLowerCase().includes(k)).map(d => <button type="button" key={d.id} aria-current={cur === d.id || undefined} onClick={() => void go(d.id)}><b>{d.title}</b><small>{lackOf(e.conf.space, e.user.id, d).length ? '表没有分给你，不能用' : `${VIEW_NAMES[d.view ?? 'each']} · ${used(d.id) ? `${used(d.id)} 个看板在用` : '没有看板在用'}`}</small></button>)}
        </nav>
        <DatasetForm key={cur || '_new'} id={cur || undefined} dirty={v => { dirty.current = v; }} onSaved={x => { setCur(x); onSaved?.(x); }} onDeleted={() => setCur(Object.keys(e.conf.datasets)[0] ?? '')} onUse={onUse} />
      </div>
    </Modal>
  );
}

function DatasetForm({ id, dirty, onSaved, onDeleted, onUse }: { id?: string; dirty(v: boolean): void; onSaved(id: string): void; onDeleted(): void; onUse?(id: string): void }) {
  const e = useEngine(), ui = useUI(), orig = id ? e.conf.datasets[id] : undefined, { run, busy, err } = useRun(), [ds, setDs] = useState<Dataset | null>(orig ? clone(orig) : null), [tab, setTab] = useState<Tab>('fields'), [notes, setNotes] = useState<string[]>([]), [cols, setCols] = useState<Column[]>([]), [rows, setRows] = useState<Preview | null>(null);
  const uses = useRead<Lineage>('list_lineage', { dataset: id }, [id, orig]), boards = useMemo(() => (id ? boardsOf(uses.data) : []), [uses.data, id]);
  const checked = useMemo(() => { if (!ds) return ''; try { checkDataset(clone(ds)); return ''; } catch (x) { return (x as Error).message.replace(/^数据集 \S+?的?(?=[\u4e00-\u9fff])/, ''); } }, [ds]), changed = !!ds && JSON.stringify(plain(ds)) !== JSON.stringify(orig ? plain(orig) : null);
  const space = e.conf.space, lack = orig ? lackOf(space, e.user.id, orig) : [], lock = lack.length && !e.isOwner ? `你不能改这个数据集：${lackText(space!, lack)}` : orig?.view === 'same' && !e.isOwner ? `“${VIEW_NAMES.same}”的数据集，SQL 和字段${ownersText(space)}才能改` : '';
  useEffect(() => dirty(changed)); // 切换、关闭前问一句
  // 表里全部的列：没用到的也列出来，随时能加
  const table = ds?.table, sql = ds?.sql;
  useEffect(() => {
    let live = true; if (sql) { try { setCols(checkSql(sql).columns.map(name => ({ name, type: '' }))); } catch { /* 正在改 SQL */ } }
    if (table && !lack.length && e.source.table) void e.source.table(table).then((t: TableMeta) => { if (live) setCols(t.columns); }, () => {});
    return () => { live = false; };
  }, [table, sql, e]);
  const preview = async () => { if (ds) setRows((await run<Preview>('preview_data', { dataset: ds, limit: 100 })) ?? null); };
  useEffect(() => { if ((tab === 'data' || tab === 'calc') && !rows && ds && !checked && !lack.length && e.source.preview) void preview(); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ds) return <div className="dsf"><h3>新建数据集</h3><NewSource onDraft={(d, n) => { setDs(d); setNotes(n); }} /></div>;

  // 换了表或改了 SQL，用到不在空间里、没有分给他的表时，说明原因，不能保存
  const had = new Set(orig ? tablesOf(orig) : []), out = checked || !changed ? [] : lackOf(space, e.user.id, ds).filter(t => !e.isOwner || !had.has(t)), bad = checked || (out.length ? lackText(space!, out) : ''), no = lock || (id ? e.notMine(`dataset:${id}`) : '');
  const base = Object.values(ds.measures).filter(m => !derived(m)).length, set = (d: Dataset) => { setDs(d); }, save = async () => { const r = await run<{ dataset: string }>('save_dataset', { dataset: ds }); if (r) { setNotes([]); dirty(false); onSaved(r.dataset); if (orig) ui.toast('已保存，用到它的看板马上生效'); } };
  const ratio = (k: string) => { const m = ds.measures[k], [a, b] = Object.keys(ds.measures).filter(x => x !== k && !derived(ds.measures[x])); if (!a || !b) return ui.toast('先要有分子和分母两个指标'); const d = drop(ds, k, 'measure'); set(clean({ ...d, measures: { ...d.measures, [k]: { label: m.label, desc: m.desc, format: m.format, decimals: m.decimals, unit: m.unit, ratio: [a, b] } } })); setTab('calc'); ui.toast('选好分子和分母'); };
  const tabs = [['fields', `字段 ${Object.keys(ds.dims).length + base}`], ['calc', `计算指标 ${Object.keys(ds.measures).length - base || ''}`], ['data', '预览数据'], ['base', '来源和说明'], ...(id && e.store.spaces ? [['view', '看数方式']] : []), ...(id ? [['uses', `用在哪里 ${boards.length || ''}`]] : []), ['json', 'JSON']] as [Tab, string][];
  return (
    <div className="dsf">
      <div className="ds-top"><TextBox label="数据集名称" disabled={!!lock} max={30} placeholder="数据集名称" value={ds.title} onChange={title => set({ ...ds, title })} /><span className="sub">{ds.table ?? 'SQL 数据集'}{ds.owner && ` · 负责人 ${ds.owner}`}{orig && ` · ${VIEW_NAMES[orig.view ?? 'each']}`}</span></div>
      {lock && <Notice>{lock}。</Notice>}
      <Tabs label="数据集" items={tabs} cur={tab} onPick={setTab} />
      <div className="ds-body" role="tabpanel" key={tab}>
        {notes.length > 0 && tab === 'fields' && <Notice tone="warn">字段已经自动带出来，请核对：<ul>{notes.map(n => <li key={n}>{n}</li>)}</ul></Notice>}
        {tab === 'view' && orig && <ViewForm ds={orig} />}
        {tab === 'fields' && <FieldTable ds={ds} cols={cols} boards={boards} saved={!!orig && !changed} lock={!!lock} set={set} onRatio={ratio} />}
        <fieldset className="ds-ro" disabled={!!lock}>
        {tab === 'calc' && <CalcList ds={ds} set={set} rows={rows?.rows} boards={boards} />}
        {tab === 'base' && <BaseForm ds={ds} cols={cols} isNew={!orig} set={set} />}
        {tab === 'json' && <JsonBox ds={plain(ds)} fixed={id} set={set} />}
        </fieldset>
        {tab === 'data' && !lack.length && <>
          <div className="ds-bar"><button type="button" className="btn" disabled={busy || !!checked} onClick={() => void preview()}>{busy ? '正在查…' : '重新预览'}</button><Dates ds={orig} /></div>
          {rows ? <PreviewTable p={rows} names={{ [ds.dateField]: '日期', ...Object.fromEntries([...Object.entries(ds.dims), ...Object.entries(ds.measures)].map(([k, x]) => [x.column ?? k, x.label])) }} /> : !busy && !err && <Notice>{checked || '当前环境不能预览数据，保存后在图里看。'}</Notice>}
        </>}
        {tab === 'data' && lack.length > 0 && <Notice>不能预览：{lackText(space!, lack)}。</Notice>}
        {tab === 'uses' && <Uses ds={ds} boards={boards} loading={uses.loading} err={uses.err} />}
      </div>
      <div className="df">
        {orig && <button type="button" className="btn danger-text" disabled={busy || boards.length > 0 || !!no} title={no || (boards.length ? '还有看板在用，不能删' : undefined)} onClick={async () => { if (await ui.confirm({ title: `删除数据集「${orig.title}」`, text: '没有看板在用它。删除后可以撤销，也能在历史里恢复。', ok: '删除', danger: true })) if (await run('delete_dataset', { dataset: id })) { dirty(false); onDeleted(); } }}>删除</button>}
        <p className="err" role="alert">{err || bad}</p>
        {changed && orig && <button type="button" className="btn" onClick={() => setDs(clone(orig))}>还原</button>}
        {orig && !changed && onUse ? <button type="button" className="btn pri" disabled={lack.length > 0} onClick={() => onUse(orig.id)}>用它新建看板</button>
          : <button type="button" className="btn pri" disabled={busy || !!bad || !changed || !!lock} onClick={save}>{orig ? '保存' : '创建数据集'}</button>}
      </div>
    </div>
  );
}
/** 数据从哪天到哪天 */
function Dates({ ds }: { ds?: Dataset }) {
  const e = useEngine(), [t, setT] = useState('');
  useEffect(() => { if (ds) e.prepare(ds.id).then(() => { const r = e.dataRange(ds.id); setT(`数据从 ${r.from} 到 ${r.to}`); }, x => setT((x as Error).message)); }, [e, ds]);
  return <span className="sub">{t}</span>;
}

function BaseForm({ ds, cols, isNew, set }: { ds: Dataset; cols: Column[]; isNew: boolean; set(d: Dataset): void }) {
  const p = (x: Partial<Dataset>) => set(clean({ ...ds, ...x })), dates = cols.filter(c => /^date$/i.test(c.type)), times = cols.filter(c => /^(datetime|timestamp)/i.test(c.type)), opts = (cs: Column[], cur?: string) => [...new Set([...cs.map(c => c.name), ...(cur ? [cur] : [])])].map(n => { const c = cols.find(x => x.name === n); return { value: n, label: n, hint: c?.label ?? c?.comment }; });
  const all = [...Object.keys(TIME_DIMS).filter(isTime).filter(g => ['day', ...(ds.timeField ? ['minute'] : [])].includes(g)).map(g => ({ value: g, label: TIME_DIMS[g as Grain].label, group: '时间' })), ...dimOpts(ds), ...measureOpts(ds).filter(o => !derived(ds.measures[o.value]))];
  return (
    <div className="ds-base">
      {ds.sql != null ? <Field label="SQL"><SqlBox value={ds.sql} onChange={sql => set({ ...ds, sql })} /></Field> : <Line label="表" hint="换成结构一样的另一张表时改这里。字段不一样的，新建一个数据集，再在看板设置里换。"><TextBox lazy mono label="表" value={ds.table ?? ''} onChange={v => v.trim() && set({ ...ds, table: v.trim() })} /></Line>}
      <Line label="说明"><TextBox lazy label="说明" max={200} placeholder="这份数据是什么口径、什么粒度，选数据集的人看得到" value={ds.desc ?? ''} onChange={v => p({ desc: v.trim() || undefined })} /></Line>
      <Line label="负责人"><TextBox lazy label="负责人" max={40} placeholder="口径有疑问时找谁" value={ds.owner ?? ''} onChange={v => p({ owner: v.trim() || undefined })} /></Line>
      <Line label="日期列" hint="看板的日期条件、按日周月看走势都用它，要是 DATE 类型。">{(dates.length ? <Combo label="日期列" value={ds.dateField} options={opts(dates, ds.dateField)} onChange={v => p({ dateField: v })} /> : <TextBox lazy mono label="日期列" value={ds.dateField} onChange={v => v.trim() && p({ dateField: v.trim() })} />)}</Line>
      <Line label="最细看到"><Seg label="时间最细看到" items={[['day', '按日'], ['month', '按月'], ['time', '按小时、分钟']] as const} cur={ds.timeField ? 'time' : ds.timeGrain ?? 'day'} onPick={v => p({ timeGrain: v === 'month' ? 'month' : undefined, timeField: v === 'time' ? ds.timeField ?? times[0]?.name ?? 'event_time' : undefined })} />{ds.timeField && <Combo label="时间列" value={ds.timeField} options={opts(times, ds.timeField)} onChange={v => p({ timeField: v })} />}</Line>
      <Switch label="实时数据" hint="数据一直在进，看板默认看今天，可以自动刷新。" checked={!!ds.realtime} onChange={v => p({ realtime: v || undefined })} />
      <Line label="一行代表什么" hint="除日期外，哪几个维度确定一行。有“表里已经算好、不能再加”的指标时才需要：看图时按这几个维度分开才出数。"><Picker label="一行由哪几个维度确定" value={ds.grain ?? []} options={dimOpts(ds)} onChange={v => p({ grain: v.length ? v : undefined })} /></Line>
      <Line label="明细里显示" hint="点数字看明细时默认显示哪些字段，按顺序。不选显示前 12 个。"><Picker label="明细里显示" max={40} value={ds.detail ?? []} options={all} onChange={v => p({ detail: v.length ? v : undefined })} /></Line>
      <Line label="编号" hint="看板和 AI 用它找到这个数据集，建好后不能改。"><TextBox mono label="数据集编号" max={32} disabled={!isNew} value={ds.id} onChange={v => set({ ...ds, id: v.trim() })} /></Line>
    </div>
  );
}

/** 用在哪些看板的哪些图；选一个字段，看改它会影响谁 */
function Uses({ ds, boards, loading, err }: { ds: Dataset; boards: BoardUse[]; loading: boolean; err?: string }) {
  const e = useEngine(), ui = useUI(), [k, setK] = useState(''), hit = (fs: string[]) => !k || fs.includes(k), shown = boards.map(b => ({ ...b, widgets: b.widgets.filter(w => hit(w.fields)), controls: b.controls.filter(c => hit(c.fields)) })).filter(b => !k || b.widgets.length || b.controls.length), n = shown.reduce((s, b) => s + b.widgets.length, 0);
  if (err) return <Notice tone="bad">{err}</Notice>;
  if (loading && !boards.length) return <p className="ds-none">正在读取…</p>;
  if (!boards.length) return <Notice>还没有看板用它。<button type="button" className="link" onClick={() => ui.panel({ kind: 'board', dataset: ds.id })}>用它新建看板</button></Notice>;
  return <>
    <div className="ds-bar"><Combo label="看哪个字段的影响" value={k} empty="全部字段" options={[...dimOpts(ds), ...measureOpts(ds)]} onChange={setK} /><span className="sub">{shown.length ? `${k ? `改「${fieldName(ds, k)}」会影响` : '用在'} ${shown.length} 个看板、${n} 个图` : `没有图用到「${fieldName(ds, k)}」，可以放心改`}</span></div>
    {shown.map(b => (
      <section key={b.id} className="ds-card" aria-label={b.title}>
        <div className="ds-ch"><b>{b.title}</b><span className="sub">{b.published ? '已发布' : '只有草稿在用'}</span><button type="button" className="link" onClick={() => { ui.panel(null); void ui.act('open_dashboard', { dashboard: b.id }); }}>打开</button>{e.canEdit && <button type="button" className="link" onClick={() => ui.panel({ kind: 'board', id: b.id })}>换数据集</button>}</div>
        <ul className="ds-uses">{b.widgets.map(w => <li key={w.id}><span>{w.title || e.types[w.type]?.label}</span><small>{w.fields.map(f => (isTime(f) ? TIME_DIMS[f as Grain].label : fieldName(ds, f))).join('、')}</small></li>)}{b.controls.map(c => <li key={`c${c.id}`}><span>查询条件「{c.label}」</span><small>{c.fields.map(f => fieldName(ds, f)).join('、')}</small></li>)}</ul>
      </section>
    ))}
  </>;
}

function JsonBox({ ds, fixed, set }: { ds: Dataset; fixed?: string; set(d: Dataset): void }) {
  const [text, setText] = useState(() => JSON.stringify(ds, null, 2)), [err, setErr] = useState('');
  return <>
    <p className="we-n">完整的数据集定义，AI 改的是同一份。看数方式在单独的页签里改。</p>
    <textarea className="cfg" spellCheck={false} aria-label="数据集 JSON" value={text} onChange={ev => { setText(ev.target.value); try { const x = JSON.parse(ev.target.value) as Dataset; if (!x || typeof x !== 'object' || Array.isArray(x) || !x.dims || !x.measures) throw new Error('应为数据集对象，要有 dims 和 measures'); setErr(''); set({ ...x, id: fixed ?? x.id }); } catch (x) { setErr(`JSON 格式有误：${(x as Error).message}`); } }} />
    {err && <p className="err">{err}</p>}
  </>;
}
