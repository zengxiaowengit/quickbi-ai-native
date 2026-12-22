import { useEffect, useState, type CSSProperties, type MouseEvent } from 'react';
import { CALC_NAME, type CalcFn, type Engine, type WidgetData, type WidgetDef, type WidgetStyle } from '@anbi/core';
import { useEngine, useUI, type Anchor, type MenuEntry } from './context';
import { Icon } from './icons';
import { Menu, Popover } from './Popover';
import { DEFAULT_LABELS } from './widgets/charts';
import { renderers } from './widgets/registry';

const EMPTY: WidgetData = { cols: [], rows: [], sql: '' };

/** 按 requestKey 取数：条件不变不重查，旧请求的结果会被丢弃 */
export function useWidgetData(e: Engine, w: WidgetDef) {
  const key = e.requestKey(w), [s, setS] = useState<{ key: string; d: WidgetData; busy: boolean }>({ key: '', d: EMPTY, busy: true });
  useEffect(() => {
    let live = true;
    const ctrl = new AbortController();
    setS(x => ({ ...x, busy: true }));
    e.widgetData(w, ctrl.signal).then(
      d => { if (live) setS({ key, d, busy: false }); },
      err => { if (live) setS({ key, d: { ...EMPTY, error: err.message }, busy: false }); }
    );
    // 条件变了或者离开这个看板：旧查询不用再跑
    return () => { live = false; ctrl.abort(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...s, loaded: s.key !== '' };
}

/** 点击图形：只有一种操作就直接执行，有多种就弹菜单让人选 */
export function usePick(w: WidgetDef) {
  const e = useEngine(), ui = useUI();
  return (field: string, value: string, at: Anchor) => {
    const x = e.eff(w), st = e.vs(w.id), acts: { label: string; run(): void }[] = [], link = e.state.link;
    if (w.link) acts.push(link?.widget === w.id && link.value === value
      ? { label: '取消联动', run: () => ui.act('link_widget', { widget: w.id }) }
      : { label: '联动其他图表', run: () => ui.act('link_widget', { widget: w.id, value, field }) });
    if (x.drill && st.drill.length < x.drill.length - 1 && field === x.drill[st.drill.length])
      acts.push({ label: `下钻到${e.label(x.drill[st.drill.length + 1])}`, run: () => ui.act('drill_widget', { widget: w.id, value }) });
    const target = w.jump ? e.conf.dashboards[w.jump] : undefined;
    if (target) {
      const tds = e.dataset(target.dataset), fs = new Map([...(w.filters ?? []), ...(link && link.widget !== w.id ? link.filters : []), ...st.drill, { field, values: [value] }].map(f => [f.field, f]));
      acts.push({ label: `跳转到「${target.title}」`, run: () => ui.act('open_dashboard', { dashboard: w.jump, filters: [...fs.values()].filter(f => tds.dims[f.field]) }) });
    }
    if (!acts.length) return;
    if (acts.length === 1) return acts[0].run();
    ui.menu(at, [{ caption: `${e.label(field)}：${value}` }, ...acts]);
  };
}

function Seg({ items, cur, onPick }: { items: [string | number, string][]; cur: string | number; onPick(v: string | number): void }) {
  return <div className="seg" role="group">{items.map(([v, t]) => <button key={v} aria-pressed={String(v) === String(cur)} onClick={() => onPick(v)}>{t}</button>)}</div>;
}

/** 显示设置：常用样式和单指标的快速计算。改动都走 update_widget，可撤销；其余项在“修改配置”里改或交给 AI */
function StylePanel({ w }: { w: WidgetDef }) {
  const e = useEngine(), ui = useUI(), t = e.types[w.type], ok = new Set(t?.styles ?? []), st: WidgetStyle = w.style ?? {}, ms = e.eff(w).measures ?? [];
  // 只传改动的那一项，undefined 表示去掉这项设置（回到默认）
  const set = (patch: Partial<WidgetStyle>) => ui.act('update_widget', { widget: w.id, patch: { style: Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v ?? null])) } });
  const defLabels = DEFAULT_LABELS.has(w.type), labels = st.labels ?? defLabels;
  const has = (fn: CalcFn) => (w.calc ?? []).some(c => c.fn === fn && !c.m);
  const calc = (fn: CalcFn, on: boolean) => {
    const next = [...(w.calc ?? []).filter(c => !(c.fn === fn && !c.m)), ...(on ? [{ fn }] : [])];
    ui.act('update_widget', { widget: w.id, patch: { calc: next.length ? next : null } });
  };
  const fns = ms.length === 1 ? (t?.calc ?? []).filter(fn => !((fn === 'share' || fn === 'cum') && e.dataset().measures[ms[0]]?.ratio)) : [];
  const ref = st.ref?.value === 'avg' ? 'avg' : st.ref ? 'fixed' : '';
  return (
    <div className="stp">
      <div className="cap">显示设置</div>
      {ok.has('labels') && <label className="opt"><input type="checkbox" checked={labels} onChange={ev => set({ labels: ev.target.checked === defLabels ? undefined : ev.target.checked })} />数据标签</label>}
      {ok.has('smooth') && <label className="opt"><input type="checkbox" checked={!!st.smooth} onChange={ev => set({ smooth: ev.target.checked || undefined })} />平滑曲线</label>}
      {ok.has('spread') && <label className="opt" title="不勾选时条目从顶部依次排列"><input type="checkbox" checked={!!st.spread} onChange={ev => set({ spread: ev.target.checked || undefined })} />条目铺满高度</label>}
      {ok.has('scroll') && <label className="opt" title="不勾选时全部类别挤在一屏"><input type="checkbox" checked={st.scroll !== false} onChange={ev => set({ scroll: ev.target.checked ? undefined : false })} />类别多时滚动</label>}
      {ok.has('legend') && <div className="kv"><span>图例</span><Seg items={[['top', '顶部'], ['bottom', '底部'], ['none', '隐藏']]} cur={st.legend ?? 'top'} onPick={v => set({ legend: v === 'top' ? undefined : (v as WidgetStyle['legend']) })} /></div>}
      {ok.has('ref') && (
        <div className="kv"><span>辅助线</span>
          <Seg items={[['', '无'], ['avg', '平均值'], ...(ref === 'fixed' ? [['fixed', '固定值'] as [string, string]] : [])]} cur={ref} onPick={v => v !== 'fixed' && set({ ref: v === 'avg' ? { value: 'avg' } : undefined })} />
        </div>
      )}
      {fns.length > 0 && <><div className="cap">快速计算</div>{fns.map(fn => <label key={fn} className="opt"><input type="checkbox" checked={has(fn)} onChange={ev => calc(fn, ev.target.checked)} />{CALC_NAME[fn](e.label(ms[0]))}</label>)}</>}
      {!ok.size && !fns.length && <p className="hint">这个组件没有可切换的显示项。</p>}
      <p className="hint">数值格式、提示信息、多指标的快速计算：在“编辑组件”里改，或告诉 AI 助手。</p>
    </div>
  );
}

function CardHeader({ w }: { w: WidgetDef }) {
  const e = useEngine(), ui = useUI(), x = e.eff(w), st = e.vs(w.id), [pop, setPop] = useState<{ kind: 'more' | 'fields' | 'style' | 'note'; el: HTMLElement } | null>(null);
  const sel = e.state.link?.widget === w.id ? e.state.link.value : null, kind = renderers[w.type]?.kind;
  const toggle = (kind: 'more' | 'fields' | 'note') => (ev: MouseEvent<HTMLElement>) => { const el = ev.currentTarget; setPop(p => (p?.el === el ? null : { kind, el })); };
  // 组件说明 + 指标口径
  const descs = (x.measures ?? []).map(m => [e.label(m), e.dataset().measures[m]?.desc] as const).filter(([, d]) => d), note = w.style?.note;
  const ws = e.board().widgets, i = ws.findIndex(y => y.id === w.id), edit = e.canEdit && e.state.layout.edit;
  const view = (mode: string) => () => ui.act('show_widget', { widget: w.id, mode });
  const items: MenuEntry[] = [
    ...(ui.ask ? [{ label: 'AI 解读', run: () => ui.ask!(`解读「${w.title}」`) }, '-' as const] : []),
    { label: '查看数据', run: view('data') }, { label: '查看 SQL', run: view('sql') },
    ...(kind === 'chart' || kind === 'list' ? [{ label: '放大', run: view('enlarge') }] : []),
    '-',
    ...(e.store.createShare && !ui.share ? [{ label: '分享', run: () => ui.panel({ kind: 'share', widget: w.id }) }] : []),
    { label: '导出 CSV', run: () => ui.act('export_widget', { widget: w.id, format: 'csv' }) },
    ...(kind === 'chart' ? [{ label: '导出图片', run: () => ui.act('export_widget', { widget: w.id, format: 'png' }) }] : []),
    // 编辑模式下才出现修改类操作（都是可撤销的命令）
    ...(edit ? [
      '-' as const,
      { label: '编辑组件', run: () => ui.panel({ kind: 'widget', id: w.id }) },
      { label: '显示设置', run: () => pop && setPop({ kind: 'style', el: pop.el }) },
      { label: '复制', run: () => ui.act('copy_widget', { widget: w.id }) },
      ...(i > 0 ? [{ label: '前移', run: () => ui.act('move_widget', { widget: w.id, index: i - 1 }) }] : []),
      ...(i < ws.length - 1 ? [{ label: '后移', run: () => ui.act('move_widget', { widget: w.id, index: i + 1 }) }] : []),
      { label: '移除', run: () => ui.act('remove_widget', { widget: w.id }) }
    ] : [])
  ];
  const hidden = new Set(st.hidden ?? []), ms = x.measures ?? [];
  return (
    <div className="ch">
      <h3>{w.title}</h3>
      {(note || descs.length > 0) && <button className="icon info" aria-label={`${w.title}：说明`} aria-expanded={pop?.kind === 'note'} onClick={toggle('note')}><Icon.info /></button>}
      {w.drill && st.drill.length > 0 && (
        <span className="crumb">
          {[e.label(w.drill[0]), ...st.drill.map(f => f.values[0])].map((t, j, a) => j < a.length - 1
            ? <span key={j} style={{ display: 'contents' }}><button onClick={() => ui.act('drill_widget', { widget: w.id, level: j })}>{t}</button><span>/</span></span>
            : <b key={j}>{t}</b>)}
        </span>
      )}
      {sel && <span className="sub">已选 {sel}</span>}
      <div className="tools">
        {w.variants && <Seg items={w.variants.map((v, j) => [j, v.name])} cur={st.variant ?? 0} onPick={v => ui.act('set_widget_view', { widget: w.id, variant: +v })} />}
        {e.types[w.type]?.grain && <Seg items={[['day', '日'], ['week', '周'], ['month', '月']]} cur={e.grainOf(w)} onPick={g => ui.act('set_widget_view', { widget: w.id, grain: g })} />}
        {(w.type === 'cross' || w.type === 'detail') && (
          <button className="link" aria-haspopup="true" aria-expanded={pop?.kind === 'fields'} onClick={toggle('fields')}>已选指标 {ms.filter(m => !hidden.has(m)).length}/{ms.length}</button>
        )}
        {edit && <button className="icon" aria-label={`编辑组件「${w.title}」`} title="编辑组件" onClick={() => ui.panel({ kind: 'widget', id: w.id })}><Icon.edit /></button>}
        <button className="icon" aria-haspopup="true" aria-expanded={pop?.kind === 'more'} aria-label={`${w.title}：更多操作`} onClick={toggle('more')}><Icon.more /></button>
      </div>
      {pop?.kind === 'more' && <Menu anchor={pop.el} items={items} onClose={r => { if (r) pop.el.focus(); setPop(null); }} />}
      {pop?.kind === 'style' && <Popover anchor={pop.el} label="显示设置" onClose={r => { if (r) pop.el.focus(); setPop(null); }}><StylePanel w={w} /></Popover>}
      {pop?.kind === 'note' && (
        <Popover anchor={pop.el} label="组件说明" onClose={r => { if (r) pop.el.focus(); setPop(null); }}>
          <div className="notes">
            {note && <p>{note}</p>}
            {descs.length > 0 && <dl>{descs.map(([l, d]) => <div key={l}><dt>{l}</dt><dd>{d}</dd></div>)}</dl>}
          </div>
        </Popover>
      )}
      {pop?.kind === 'fields' && (
        <Popover anchor={pop.el} label="显示的指标" onClose={r => { if (r) pop.el.focus(); setPop(null); }}>
          <div className="cap">显示的指标</div>
          {ms.map(m => (
            <label key={m} className="opt">
              <input type="checkbox" checked={!hidden.has(m)} onChange={ev => {
                const next = ev.target.checked ? [...hidden].filter(k => k !== m) : [...hidden, m];
                if (next.length >= ms.length) return ui.toast('至少保留一个指标');
                ui.act('set_widget_view', { widget: w.id, hidden: next });
              }} />{e.label(m)}
            </label>
          ))}
        </Popover>
      )}
    </div>
  );
}

export function WidgetBody({ w, inDialog }: { w: WidgetDef; inDialog?: boolean }) {
  const e = useEngine(), ui = useUI(), pick = usePick(w), x = e.eff(w), { d, busy, loaded } = useWidgetData(e, w);
  const r = renderers[w.type], sel = e.state.link?.widget === w.id ? e.state.link.value : null;
  const fixed = !inDialog && (r?.kind === 'chart' || r?.kind === 'list');
  const style = fixed ? ({ '--h': `${w.h || 300}px` } as CSSProperties) : undefined, cls = `body${fixed ? ' fix' : ''}${busy ? ' busy' : ''}${r?.kind === 'list' ? ' list' : ''}`;
  let inner;
  if (!r) inner = <div className="none">没有注册组件类型 {w.type} 的渲染</div>;
  else if (!loaded) inner = <div className="none">加载中…</div>;
  else if (d.error || !d.rows.length) inner = <div className="none">{d.error || '当前条件下没有数据'}</div>;
  else inner = <r.component e={e} w={x} d={d} sel={sel} clickable={!!(w.link || w.drill || (w.jump && Object.hasOwn(e.conf.dashboards, w.jump)))} pick={pick} C={ui.colors} f={e.formatter(x)} inDialog={inDialog} />;
  return <div className={cls} style={style} aria-busy={busy}>{inner}</div>;
}

export function WidgetCard({ w }: { w: WidgetDef }) {
  const e = useEngine(), src = e.state.link?.widget === w.id;
  return (
    <section className={`card${src ? ' src' : ''}`} id={`anbi-w-${w.id}`} style={{ '--w': w.w } as CSSProperties} aria-label={w.title}>
      <CardHeader w={w} />
      <WidgetBody w={w} />
    </section>
  );
}
