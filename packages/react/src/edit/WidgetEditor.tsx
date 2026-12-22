// 组件编辑器：左边表单（数据 / 样式 / 交互 / JSON），右边实时预览。
// 预览用草稿定义直接取数，不写配置；保存时新组件走 add_widget，已有组件只把改动的属性交给 update_widget。
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { CALC_NAME, clone, isTime, seriesDims, widgetPatch, type CalcFn, type Filter, type NumFormat, type WidgetDef, type WidgetStyle } from '@anbi/core';
import { WidgetBody } from '../Card';
import { useEngine } from '../context';
import { Icon } from '../icons';
import { DEFAULT_LABELS } from '../widgets/charts';
import { renderers } from '../widgets/registry';
import { DatasetPanel } from './DatasetPanel';
import { Check, Field, Group, Modal, Picker, Seg, Select, useRun } from './kit';

const PREVIEW = '__preview';
const DROP_EMPTY = ['tips', 'calc', 'filters', 'drill', 'variants', 'dims'] as const;
const CALC_SHORT: Record<CalcFn, string> = { share: '占比', cum: '累计', rank: '排名', yoy: '同比', pop: '环比', ytd: '年累计', mtd: '月累计', roll: '近几期' };
const WIDTHS = [[3, '1/4'], [4, '1/3'], [6, '1/2'], [8, '2/3'], [12, '整行']] as const;

/** 去掉空值，免得校验报“不支持的属性”或空数组 */
function prune(w: WidgetDef): WidgetDef {
  const x: Record<string, unknown> = { ...w };
  for (const k of Object.keys(x)) if (x[k] === undefined || x[k] === null || x[k] === '') delete x[k];
  for (const k of DROP_EMPTY) if (Array.isArray(x[k]) && !(x[k] as unknown[]).length) delete x[k];
  if (x.style && !Object.keys(x.style as object).length) delete x.style;
  return x as unknown as WidgetDef;
}

export function WidgetEditor({ id, onClose }: { id?: string; onClose(): void }) {
  const e = useEngine(), ds = e.dataset(), orig = id ? e.board().widgets.find(w => w.id === id) : undefined;
  const ms = Object.keys(ds.measures), dimsAll = e.dims(ds);
  const [draft, setDraft] = useState<WidgetDef>(() => orig ? clone(orig) : prune({ id: PREVIEW, type: 'bar', title: '新组件', w: 6, h: 300, dims: [Object.keys(ds.dims)[0]], measures: [ms[0]] }));
  const [tab, setTab] = useState<'data' | 'style' | 'act' | 'json'>('data'), [dsOpen, setDsOpen] = useState(false);
  const { run, busy, err } = useRun();
  const t = e.types[draft.type], kind = renderers[draft.type]?.kind;
  const set = (patch: Partial<WidgetDef>) => setDraft(d => prune({ ...d, ...patch } as WidgetDef));
  const setStyle = (patch: Partial<WidgetStyle>) => setDraft(d => { const s: Record<string, unknown> = { ...d.style, ...patch }; for (const k of Object.keys(s)) if (s[k] == null) delete s[k]; return prune({ ...d, style: s as WidgetStyle }); });

  // 校验草稿：和保存时服务端、AI 用的是同一份规则
  const checked = useMemo(() => {
    try { return { w: e.checkWidget(clone({ ...draft, id: orig?.id ?? PREVIEW })), err: '' }; }
    catch (x) { return { w: null, err: (x as Error).message }; }
  }, [draft, e, orig]);
  // 预览晚一点再取数，连续修改时不频繁查询
  const [shown, setShown] = useState<WidgetDef | null>(checked.w);
  useEffect(() => { if (!checked.w) return; const tm = setTimeout(() => setShown(checked.w), 350); return () => clearTimeout(tm); }, [checked.w]);
  useEffect(() => () => { delete e.state.widgets[PREVIEW]; }, [e]);
  const preview = shown && { ...shown, id: PREVIEW, link: undefined, jump: undefined, drill: undefined };

  /** 换类型：尽量保留能用的设置，去掉新类型不支持的 */
  function changeType(type: string) {
    const nt = e.types[type];
    setDraft(d => {
      const x: WidgetDef = { ...d, type };
      const [, dmax] = nt.dims ?? [0, 0], [mmin, mmax] = nt.measures;
      x.dims = dmax ? (d.dims ?? []).filter(k => nt.time || !isTime(k)).slice(0, dmax) : undefined;
      if (nt.dims && !x.dims!.length) x.dims = [Object.keys(ds.dims)[0]];
      x.measures = (d.measures ?? []).slice(0, mmax);
      for (const m of ms) if (x.measures.length < mmin && !x.measures.includes(m) && !(type === 'detail' && ds.measures[m].ratio)) x.measures.push(m);
      if (nt.series) x.series = d.series && seriesDims(ds).includes(d.series) ? d.series : seriesDims(ds).find(s => !x.dims?.includes(s));
      else delete x.series;
      if (type !== 'cross') { delete x.cols; delete x.bar; }
      if (!nt.tips) delete x.tips; else x.tips = d.tips?.filter(m => !x.measures!.includes(m));
      if (!nt.top) { delete x.top; if (type !== 'rank') delete x.other; }
      x.calc = d.calc?.filter(c => nt.calc?.includes(c.fn));
      if (type !== 'bar' && type !== 'stack') delete x.horizontal;
      if (type !== 'stack') delete x.percent;
      if (type !== 'goal') delete x.growth;
      if (x.drill && (nt.dims?.[1] !== 1 || x.drill[0] !== x.dims?.[0])) delete x.drill;
      if (d.style) {
        const ok = new Set<string>(['note', 'formats', ...(nt.styles ?? [])]);
        x.style = Object.fromEntries(Object.entries(d.style).filter(([k]) => ok.has(k))) as WidgetStyle;
      }
      const k = renderers[type]?.kind;
      if ((k === 'chart' || k === 'list') && !x.h) x.h = 300;
      if (type === 'kpi' || type === 'detail' || type === 'cross') x.w = 12;
      return prune(x);
    });
  }

  async function save() {
    if (!checked.w) return;
    const { id: _id, ...def } = draft;
    if (!orig) {
      if (await run('add_widget', { widget: def })) onClose();
      return;
    }
    const patch = widgetPatch(orig, def);
    if (!Object.keys(patch).length) return onClose();
    if (await run('update_widget', { widget: orig.id, patch })) onClose();
  }

  const dimOpts = Object.entries(dimsAll).filter(([k]) => t?.time || !isTime(k)).map(([k, d]) => [k, d.label] as const);
  const mOpts = ms.filter(m => !(draft.type === 'detail' && ds.measures[m].ratio)).map(m => [m, ds.measures[m].label] as const);
  const sOpts = seriesDims(ds).map(k => [k, ds.dims[k].label] as const);
  const range = (r: readonly [number, number]) => (r[0] === r[1] ? `${r[0]} 个` : `${r[0]}–${r[1]} 个`);
  const tabs = [['data', '数据'], ['style', '样式'], ['act', '交互'], ['json', 'JSON']] as const;

  return (
    <Modal size="lg" title={orig ? `编辑组件 · ${orig.title}` : '添加组件'} onClose={onClose}
      sub={<Seg<typeof tab> label="编辑内容" items={tabs} cur={tab} onPick={setTab} />}
      foot={<>
        <p className="err" role="alert">{err || checked.err}</p>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn pri" disabled={!checked.w || busy} onClick={save}>{orig ? '保存' : '添加到看板'}</button>
      </>}>
      <div className="editor">
        <div className="form">
          {tab === 'data' && <>
            <p className="dsnote"><Icon.data />字段来自数据集「{ds.title}」<button type="button" className="link" onClick={() => setDsOpen(true)}>没有想要的字段？去修改数据集</button></p>
            <Field label="类型">
              <Select label="组件类型" value={draft.type} options={Object.entries(e.types).map(([k, x]) => [k, x.label] as const)} onChange={v => v && changeType(v)} />
            </Field>
            <Field label="标题"><input className="inp" value={draft.title} maxLength={40} onChange={ev => set({ title: ev.target.value })} /></Field>
            {t?.dims && <Group label={`维度（${range(t.dims)}）`}><Picker label="维度" value={draft.dims ?? []} options={dimOpts} max={t.dims[1]} onChange={v => set({ dims: v, drill: undefined })} /></Group>}
            <Group label={`指标（${range(t?.measures ?? [1, 1])}）`} hint={draft.type === 'detail' ? '明细表不能用比率指标' : undefined}>
              <Picker label="指标" value={draft.measures ?? []} options={mOpts} max={t?.measures[1]} onChange={v => set({ measures: v, tips: draft.tips?.filter(m => !v.includes(m)) })} />
            </Group>
            {t?.series && <Field label="系列维度"><Select label="系列维度" value={draft.series ?? ''} options={sOpts.filter(([k]) => !draft.dims?.includes(k))} onChange={v => set({ series: v || undefined })} empty="请选择" /></Field>}
            {draft.type === 'cross' && <>
              <Field label="列维度" hint="把这个维度的取值展开成列（透视）"><Select label="列维度" value={draft.cols ?? ''} options={sOpts.filter(([k]) => !draft.dims?.includes(k))} onChange={v => set({ cols: v || undefined })} empty="不展开" /></Field>
              <Field label="数据条"><Select label="数据条" value={draft.bar ?? ''} options={(draft.measures ?? []).map(m => [m, ds.measures[m].label] as const)} onChange={v => set({ bar: v || undefined })} empty="不显示" /></Field>
            </>}
            {t?.tips && <Group label="提示信息" hint="鼠标悬停时额外显示的指标，最多 5 个，和图表一起查询">
              <Picker label="提示指标" value={draft.tips ?? []} options={mOpts.filter(([m]) => !draft.measures?.includes(m))} max={5} onChange={v => set({ tips: v })} />
            </Group>}
            {t?.top && <Field label="只显示前 N 项" hint="3–20，留空显示全部">
              <input className="inp" type="number" min={3} max={20} value={draft.top ?? ''} onChange={ev => set({ top: ev.target.value ? Math.round(+ev.target.value) : undefined, ...(!ev.target.value && { other: undefined }) })} />
            </Field>}
            {(draft.type === 'rank' || (t?.top && draft.top)) && <Check label="其余合并为“其他”" checked={!!draft.other} onChange={v => set({ other: v || undefined })} />}
            {(draft.type === 'bar' || draft.type === 'stack') && <Check label="横向" checked={!!draft.horizontal} onChange={v => set({ horizontal: v || undefined })} />}
            {draft.type === 'stack' && <Check label="显示为 100% 占比" checked={!!draft.percent} onChange={v => set({ percent: v || undefined })} />}
            {draft.type === 'goal' && <Field label="目标系数" hint="目标 = 去年同期 × 系数，默认 1.1"><input className="inp" type="number" step="0.05" min={0.1} max={9.9} value={draft.growth ?? ''} onChange={ev => set({ growth: ev.target.value ? +ev.target.value : undefined })} /></Field>}
            {!!t?.calc?.length && <Group label="快速计算" hint={draft.type === 'trend' ? '趋势图只支持累计' : '作用于全部指标；占比、累计跳过比率指标'}>
              <div className="cks">{t.calc.map(fn => (
                <Check key={fn} label={(draft.measures?.length === 1 ? CALC_NAME[fn](ds.measures[draft.measures[0]]?.label ?? '') : CALC_SHORT[fn])} checked={!!draft.calc?.some(c => c.fn === fn && !c.m)}
                  onChange={on => set({ calc: [...(draft.calc ?? []).filter(c => !(c.fn === fn && !c.m)), ...(on ? [{ fn }] : [])] })} />
              ))}</div>
            </Group>}
            <FiltersEditor value={draft.filters ?? []} onChange={v => set({ filters: v })} />
          </>}

          {tab === 'style' && <StyleForm draft={draft} kind={kind} setStyle={setStyle} set={set} />}

          {tab === 'act' && <>
            <Check label="点击后联动本看板其他组件" checked={!!draft.link} onChange={v => set({ link: v || undefined })} />
            {t?.dims?.[1] === 1 && draft.dims?.[0] && !isTime(draft.dims[0]) && draft.type !== 'heat' && draft.type !== 'goal' && (
              <Group label="下钻" hint={`点击后逐级查看，第一级是「${e.label(draft.dims[0], ds)}」`}>
                <Picker label="下钻层级" value={(draft.drill ?? []).slice(1)} options={Object.entries(ds.dims).filter(([k]) => k !== draft.dims![0]).map(([k, d]) => [k, d.label] as const)}
                  onChange={v => set({ drill: v.length ? [draft.dims![0], ...v] : undefined })} />
              </Group>
            )}
            <Field label="点击后跳转到看板" hint="跳转时带上点击的取值作为筛选条件">
              <Select label="跳转看板" value={draft.jump ?? ''} options={Object.entries(e.conf.dashboards).filter(([k]) => k !== e.state.dash).map(([k, d]) => [k, d.title] as const)} onChange={v => set({ jump: v || undefined })} empty="不跳转" />
            </Field>
          </>}

          {tab === 'json' && <JsonForm draft={draft} onChange={d => setDraft({ ...d, id: draft.id })} />}
        </div>
        <div className="preview" aria-label="预览">
          <div className="cap">预览 · 按当前看板条件取数</div>
          <div className="card" style={{ '--w': 12 } as CSSProperties}>
            <div className="ch"><h3>{draft.title || '（无标题）'}</h3></div>
            {preview ? <WidgetBody w={preview} /> : <div className="none">{checked.err || '…'}</div>}
          </div>
          <p className="sub">宽度 {draft.w}/12{draft.h ? ` · 高度 ${draft.h}px` : ''}。预览里不响应联动、下钻和跳转。</p>
        </div>
      </div>
      {dsOpen && <DatasetPanel id={ds.id} onClose={() => setDsOpen(false)} />}
    </Modal>
  );
}

function StyleForm({ draft, kind, set, setStyle }: { draft: WidgetDef; kind?: string; set(p: Partial<WidgetDef>): void; setStyle(p: Partial<WidgetStyle>): void }) {
  const e = useEngine(), ds = e.dataset(), t = e.types[draft.type], ok = new Set(t?.styles ?? []), st = draft.style ?? {};
  const defLabels = DEFAULT_LABELS.has(draft.type), ref = st.ref?.value === 'avg' ? 'avg' : st.ref ? 'fixed' : 'none';
  const fms = [...(draft.measures ?? []), ...(draft.tips ?? [])].filter(m => ds.measures[m] && ds.measures[m].format !== 'percent');
  const setFmt = (m: string, p: Partial<NumFormat>) => {
    const cur: Record<string, unknown> = { ...st.formats?.[m], ...p };
    for (const k of Object.keys(cur)) if (cur[k] == null) delete cur[k];
    const all: Record<string, NumFormat> = { ...st.formats };
    if (Object.keys(cur).length) all[m] = cur as NumFormat; else delete all[m];
    setStyle({ formats: Object.keys(all).length ? all : undefined });
  };
  return <>
    <Group label="宽度（12 栅格）"><Seg label="宽度" items={WIDTHS} cur={draft.w as (typeof WIDTHS)[number][0]} onPick={w => set({ w })} /></Group>
    {(kind === 'chart' || kind === 'list') && <Field label="高度（px）" hint="160–800"><input className="inp" type="number" min={160} max={800} step={10} value={draft.h ?? 300} onChange={ev => set({ h: +ev.target.value || undefined })} /></Field>}
    <Field label="组件说明" hint="标题旁的 ⓘ 里显示；指标口径会自动列出" wide><textarea className="inp" rows={2} maxLength={300} value={st.note ?? ''} onChange={ev => setStyle({ note: ev.target.value || undefined })} /></Field>
    {ok.has('labels') && <Check label="数据标签" checked={st.labels ?? defLabels} onChange={v => setStyle({ labels: v === defLabels ? undefined : v })} />}
    {ok.has('smooth') && <Check label="平滑曲线" checked={!!st.smooth} onChange={v => setStyle({ smooth: v || undefined })} />}
    {ok.has('spread') && <Check label="条目铺满高度（不勾选时从顶部排列）" checked={!!st.spread} onChange={v => setStyle({ spread: v || undefined })} />}
    {ok.has('scroll') && <Check label="类别多时出现滚动条（不勾选时全部挤在一屏）" checked={st.scroll !== false} onChange={v => setStyle({ scroll: v ? undefined : false })} />}
    {ok.has('legend') && <Group label="图例"><Seg label="图例" items={[['top', '顶部'], ['bottom', '底部'], ['none', '隐藏']] as const} cur={st.legend ?? 'top'} onPick={v => setStyle({ legend: v === 'top' ? undefined : v })} /></Group>}
    {ok.has('ref') && <Group label="辅助线">
      <Seg label="辅助线" items={[['none', '无'], ['avg', '平均值'], ['fixed', '固定值']] as const} cur={ref} onPick={v => setStyle({ ref: v === 'none' ? undefined : v === 'avg' ? { value: 'avg', ...(st.ref?.label && { label: st.ref.label }) } : { value: typeof st.ref?.value === 'number' ? st.ref.value : 0, ...(st.ref?.label && { label: st.ref.label }) } })} />
      {ref === 'fixed' && <input className="inp" type="number" aria-label="辅助线数值" value={st.ref?.value as number} onChange={ev => setStyle({ ref: { ...st.ref, value: +ev.target.value } })} />}
      {ref !== 'none' && <input className="inp" placeholder="标签，如“目标”" aria-label="辅助线标签" maxLength={12} value={st.ref?.label ?? ''} onChange={ev => setStyle({ ref: { value: st.ref!.value, ...(ev.target.value && { label: ev.target.value }) } })} />}
    </Group>}
    {fms.length > 0 && <Group label="数值格式" hint="百分比指标按百分比显示，不在这里设置">
      <div className="fmts">{fms.map(m => (
        <div key={m} className="fmt">
          <span>{ds.measures[m].label}</span>
          <Select label={`${ds.measures[m].label}小数位`} value={st.formats?.[m]?.decimals != null ? String(st.formats[m].decimals) as '0' : ''} options={['0', '1', '2', '3', '4'].map(x => [x, `${x} 位小数`] as const)} empty="默认小数" onChange={v => setFmt(m, { decimals: v === '' ? undefined : +v })} />
          <Select label={`${ds.measures[m].label}单位`} value={st.formats?.[m]?.scale ?? ''} options={[['none', '不换算'], ['万', '万'], ['亿', '亿']] as const} empty="自动万/亿" onChange={v => setFmt(m, { scale: v || undefined })} />
        </div>
      ))}</div>
    </Group>}
    <p className="sub">固定颜色、条件格式、页签在 JSON 里编辑，或告诉 AI 助手。</p>
  </>;
}

/** 组件筛选：只作用于本组件，和看板条件同时生效 */
function FiltersEditor({ value, onChange }: { value: Filter[]; onChange(v: Filter[]): void }) {
  const e = useEngine(), ds = e.dataset(), used = new Set(value.map(f => f.field)), free = Object.keys(ds.dims).filter(k => !used.has(k));
  const upd = (i: number, f: Filter | null) => onChange(value.flatMap((x, j) => (j === i ? (f ? [f] : []) : [x])));
  return (
    <Group label="组件筛选" hint="只作用于本组件，和看板上的查询条件同时生效">
      {value.map((f, i) => <FilterRow key={f.field} f={f} onChange={x => upd(i, x)} />)}
      {free.length > 0 && value.length < 10 && <select className="inp add" aria-label="添加筛选" value="" onChange={ev => { if (ev.target.value) onChange([...value, { field: ev.target.value, values: [] }]); }}>
        <option value="">+ 添加筛选</option>
        {free.map(k => <option key={k} value={k}>{ds.dims[k].label}</option>)}
      </select>}
    </Group>
  );
}
function FilterRow({ f, onChange }: { f: Filter; onChange(f: Filter | null): void }) {
  const e = useEngine(), [vals, setVals] = useState<string[] | null>(null);
  useEffect(() => { let live = true; e.values(f.field).then(v => { if (live) setVals(v); }, () => { if (live) setVals([]); }); return () => { live = false; }; }, [e, f.field]);
  return (
    <div className="frow">
      <b>{e.label(f.field)}</b>
      {vals ? <Picker label="取值" value={f.values} options={vals.map(v => [v, v] as const)} onChange={v => onChange({ ...f, values: v })} /> : <span className="sub">读取取值…</span>}
      <button type="button" className="link" onClick={() => onChange(null)}>删除</button>
    </div>
  );
}

function JsonForm({ draft, onChange }: { draft: WidgetDef; onChange(d: WidgetDef): void }) {
  const { id: _id, ...rest } = draft, [text, setText] = useState(() => JSON.stringify(rest, null, 2)), [err, setErr] = useState('');
  return <>
    <p className="note">完整的组件配置。AI 修改组件用的是同一份结构，字段说明见 describe_data 的 widgetTypes。</p>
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
