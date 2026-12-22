// 组件编辑器：左边选字段，中间摆放和设置，右边实时预览。
// 预览用草稿直接取数，不写配置；保存时新组件走 add_widget，已有组件只把改动的属性交给 update_widget。
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { clone, defaultHeight, PRESETS, widgetPatch, type Dataset, type WidgetDef } from '@anbi/core';
import { TypeIcon } from '../canvas/TypeIcon';
import { WidgetBody } from '../Card';
import { useEngine, useUI } from '../context';
import { DatasetPanel } from './DatasetPanel';
import { fieldName } from './fields';
import { Modal, Notice, Tabs, useRun } from './kit';
import { matchFields, fieldsIn } from './match';
import { ActForm } from './widget/ActForm';
import { DataForm } from './widget/DataForm';
import { FieldList } from './widget/Fields';
import { ready } from './widget/Filters';
import { addField, autoTitle, fieldKind, fitDataset, PREVIEW, prune, restore, setSlot, slots, slotValue, toType, type SlotKey } from './widget/model';
import { StyleForm } from './widget/StyleForm';
import { TextForm, WebForm } from './widget/TextForm';
import { TypeGallery } from './widget/TypeGallery';

type Tab = 'data' | 'style' | 'act' | 'json';
const start = (ds: Dataset): WidgetDef => prune({ id: PREVIEW, type: 'bar', title: '', w: 6, dims: Object.keys(ds.dims).slice(0, 1), measures: Object.keys(ds.measures).slice(0, 1) });

export function WidgetEditor({ id, onClose }: { id?: string; onClose(): void }) {
  const e = useEngine(), ui = useUI(), orig = id ? e.board().widgets.find(w => w.id === id) : undefined, { run, busy, err } = useRun();
  const [draft, setDraft] = useState<WidgetDef>(() => (orig ? clone(orig) : start(e.dataset()))), [tab, setTab] = useState<Tab>('data'), [gallery, setGallery] = useState(!orig), [dsOpen, setDsOpen] = useState(false), [lost, setLost] = useState('');
  const ds = e.dsOf(draft), t = e.types[draft.type], still = !!t?.still, named = useRef(!!orig), before = useRef<WidgetDef | null>(null);
  // 标题没有自己改过时跟着字段走
  const title = named.current ? draft.title : autoTitle(draft, ds), full = useMemo(() => prune({ ...draft, title, filters: draft.filters?.filter(ready) }), [draft, title]);
  const set = (w: WidgetDef) => { before.current = null; setLost(''); setDraft(w); };

  // 校验草稿：和保存时服务端、AI 用的是同一份规则
  const checked = useMemo(() => { try { return { w: e.checkWidget(clone({ ...full, id: orig?.id ?? PREVIEW })), err: '' }; } catch (x) { return { w: null, err: (x as Error).message.replace(/^组件\s*\S+?(（[^）]*）)?[：:]\s*/, '') }; } }, [full, e, orig]);
  // 预览晚一点再取数，连续修改时不频繁查询
  const [shown, setShown] = useState<WidgetDef | null>(checked.w);
  useEffect(() => { if (!checked.w) return; const tm = setTimeout(() => setShown(checked.w), 350); return () => clearTimeout(tm); }, [checked.w]);
  useEffect(() => () => { delete e.state.widgets[PREVIEW]; }, [e]);

  function changeType(type: string) {
    if (type !== draft.type) {
      // 换图时去掉的设置先留着，马上换回来还在
      const src = before.current ? restore(draft, before.current) : draft, n = toType(src, type, e.types, ds);
      before.current = src; delete e.state.widgets[PREVIEW];
      setLost(''); setDraft(n);
    }
    setGallery(false);
    if (e.types[type].still && (tab === 'act' || tab === 'style')) setTab('data');
  }
  async function changeDataset(to: string) {
    if (to === ds.id) return;
    try { await e.prepare(to); } catch (x) { return ui.toast((x as Error).message); }
    const nd = e.dataset(to), ks = fieldsIn(draft, ds), m = matchFields(ds, nd, ks), miss = ks.filter(k => !m[k].to);
    before.current = null; delete e.state.widgets[PREVIEW];
    setDraft(prune({ ...fitDataset(draft, Object.fromEntries(ks.map(k => [k, m[k].to])), e.types, nd), dataset: to === e.board().dataset ? undefined : to }));
    setLost(miss.length ? `「${nd.title}」里没有${miss.map(k => fieldName(ds, k)).join('、')}，已经去掉。` : '');
  }
  const pick = (k: string) => { const n = addField(draft, t, ds, k); typeof n === 'string' ? ui.toast(n) : set(n); };
  /** 从左边拖到某个位置 */
  const drop = (k: string, zone: string, at: number) => {
    const s = slots(draft.type, t).find(x => x.key === zone); if (!s) return;
    const cur = slotValue(draft, s.key), rest = cur.filter(x => x !== k);
    if (s.max === 1) return set(setSlot(draft, s.key, [k]));
    if (!cur.includes(k) && cur.length >= s.max) return ui.toast(`「${s.label}」最多放 ${s.max} 个，先去掉一个`);
    // 同一个字段不会同时在两个位置
    const other = slots(draft.type, t).find(x => x.key !== s.key && slotValue(draft, x.key).includes(k)), base = other ? setSlot(draft, other.key, slotValue(draft, other.key).filter(x => x !== k)) : draft;
    set(setSlot(base, zone as SlotKey, [...rest.slice(0, at), k, ...rest.slice(at)]));
  };

  async function save() {
    if (!checked.w) return;
    const { id: _id, ...def } = full;
    if (!orig) { if (await run('add_widget', { widget: { ...def, ...(e.tab() && !def.tab && { tab: e.tab() }) } })) onClose(); return; }
    const patch = widgetPatch(orig, def);
    if (!Object.keys(patch).length || (await run('update_widget', { widget: orig.id, patch }))) onClose();
  }
  if (!t) return <Modal title="修改组件" onClose={onClose}><Notice tone="bad">没有注册组件类型 {draft.type}，界面里改不了。</Notice></Modal>;
  const preview = shown && { ...shown, id: PREVIEW, link: undefined, jump: undefined, drill: undefined, href: undefined }, tabs = ([['data', still ? '内容' : '数据'], ['style', '样式'], ['act', '点击操作'], ['json', 'JSON']] as const).filter(([k]) => !still || k !== 'act'), high = defaultHeight(full, e.types);
  return (
    <Modal size="lg" title={orig ? '修改组件' : '添加组件'} onClose={onClose} foot={<>
      <p className="err" role="alert">{err || (checked.err && `还不能${orig ? '保存' : '添加'}：${checked.err}`)}</p>
      <button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn pri" disabled={busy || !checked.w} onClick={save}>{orig ? '保存' : '添加到看板'}</button>
    </>}>
      <div className={`we${still ? ' still' : ''}`}>
        {!still && <aside className="we-l" aria-label="字段"><FieldList w={draft} ds={ds} t={t} onPick={pick} onDrop={drop} onDataset={changeDataset} onEdit={() => setDsOpen(true)} /></aside>}
        <div className="we-m">
          <div className="we-top">
            <button type="button" className="we-cur" aria-expanded={gallery} title="换一种图" onClick={() => setGallery(g => !g)}><TypeIcon type={draft.type} /><span>{t.label}</span></button>
            <input className="inp" aria-label="标题" maxLength={40} placeholder={title || '标题'} value={named.current ? draft.title : title} onChange={ev => { named.current = !!ev.target.value; setDraft({ ...draft, title: ev.target.value }); }} />
          </div>
          {gallery ? <TypeGallery w={draft} ds={ds} onPick={changeType} /> : <>
            <Tabs label="组件设置" items={tabs} cur={tab} onPick={setTab} />
            <div className="we-form" role="tabpanel" key={tab}>
              {lost && <Notice tone="warn">{lost}</Notice>}
              {tab === 'data' && (draft.type === 'text' ? <TextForm w={draft} ds={ds} set={set} onDataset={changeDataset} /> : draft.type === 'web' ? <WebForm w={draft} set={set} /> : <DataForm w={draft} ds={ds} t={t} set={set} />)}
              {tab === 'style' && <StyleForm w={draft} ds={ds} t={t} set={set} height={high} />}
              {tab === 'act' && <ActForm w={draft} ds={ds} t={t} set={set} />}
              {tab === 'json' && <JsonForm draft={full} onChange={d => { named.current = true; set({ ...d, id: draft.id }); }} />}
            </div>
          </>}
        </div>
        <div className="we-r" role="region" aria-label="预览">
          <div className={`card${full.style?.look && full.style.look !== 'card' ? ` ${full.style.look}` : ''}`} style={{ '--w': 12 } as CSSProperties}>
            {draft.type !== 'text' && <div className="ch"><h3>{title || '（没有标题）'}</h3></div>}
            {/* 换了类型就重新开始：旧类型的数据不能拿给新图画 */}
            {still && !draft.text && !draft.url ? <div className="none">在左边写好内容，这里马上能看到</div> : preview ? <WidgetBody key={preview.type} w={preview} /> : <div className="none">{checked.err || '…'}</div>}
          </div>
          {checked.err && shown && !(still && !draft.url) && <Notice tone="warn">{checked.err}，下面还是改之前的样子。</Notice>}
          {!still && shown && <Scope w={shown} />}
        </div>
      </div>
      {dsOpen && <DatasetPanel id={ds.id} onClose={() => setDsOpen(false)} />}
    </Modal>
  );
}

/** 预览下面说明：看的是哪段时间、带了哪些条件、哪些条件对它不起作用 */
function Scope({ w }: { w: WidgetDef }) {
  const e = useEngine(), ds = e.dsOf(w);
  let c; try { c = e.conditions(w); } catch { return null; } // 日期范围还没取到
  const r = w.range, fs = [...c.filters, ...(c.having?.filters ?? [])];
  return (
    <dl className="we-scope">
      <dt>时间</dt><dd>{c.range.from === c.range.to ? c.range.from : `${c.range.from} 至 ${c.range.to}`}<small>{r ? ('preset' in r ? `固定看${PRESETS[r.preset]}` : '固定日期') : '跟着看板的日期条件'}</small></dd>
      <dt>条件</dt><dd>{fs.length ? fs.map(f => fieldName(ds, f.field)).join('、') : '没有'}{c.skipped.length > 0 && <small>对它不起作用：{c.skipped.join('、')}</small>}</dd>
      {fieldKind(ds, w.dims?.[0] ?? '') !== 'time' && w.drill && <><dt>下钻</dt><dd>{w.drill.map(k => fieldName(ds, k)).join(' → ')}</dd></>}
    </dl>
  );
}

function JsonForm({ draft, onChange }: { draft: WidgetDef; onChange(d: WidgetDef): void }) {
  const { id: _id, ...rest } = draft, [text, setText] = useState(() => JSON.stringify(rest, null, 2)), [err, setErr] = useState('');
  return <>
    <p className="we-n">完整的组件配置，AI 改的是同一份。改完右边马上能看到。</p>
    <textarea className="cfg" spellCheck={false} aria-label="组件配置 JSON" value={text} onChange={ev => {
      setText(ev.target.value);
      try {
        const x = JSON.parse(ev.target.value);
        if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('应为 JSON 对象');
        setErr(''); onChange(x);
      } catch (x) { setErr('JSON 格式有误：' + (x as Error).message); }
    }} />
    {err && <p className="err">{err}</p>}
  </>;
}
