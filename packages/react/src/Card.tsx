// 卡片：标题、说明、口径、提示和操作都在头部；内容区按状态显示骨架、图表、空结果或出错原因。
import { useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { filterText, GRAIN_NAME, rangeText, type Engine, type WidgetDef } from '@anbi/core';
import { useNear } from './canvas/lazy';
import { keyHint, useEditing, useEngine, useUI, type MenuEntry } from './context';
import { isBlank, useWidgetData, type Loaded } from './data';
import { Icon } from './icons';
import { showDetail, usePick } from './pick';
import type { Cell } from './widgets/types';
import { Popover } from './Popover';
import { Apply, denied, scopeBrief, useScope } from './scope';
import { renderers } from './widgets/registry';
import { isBare } from './widgets/text';

export { useWidgetData } from './data';

/** 卡片的样式类：文字的几种外观不要卡片；其他组件选“无底色”只去掉底色 */
export const cardClass = (w: WidgetDef) => `card${isBare(w) ? ' bare' : w.style?.look === 'plain' ? ' plain' : ''}`;

function Seg({ items, cur, onPick }: { items: [string | number, string][]; cur: string | number; onPick(v: string | number): void }) {
  return <div className="seg" role="group">{items.map(([v, t]) => <button key={v} aria-pressed={String(v) === String(cur)} onClick={() => onPick(v)}>{t}</button>)}</div>;
}

/** 几个指标单位都一样时，在标题旁写一次 */
function unitOf(e: Engine, w: WidgetDef): string {
  const ds = e.dsOf(w), us = new Set((w.measures ?? []).map(m => (ds.measures[m]?.format === 'percent' ? '' : ds.measures[m]?.unit ?? '')));
  return us.size === 1 ? [...us][0] : '';
}

function CardHeader({ w, data }: { w: WidgetDef; data: Loaded }) {
  const e = useEngine(), ui = useUI(), edit = useEditing(), t = e.types[w.type], ds = e.dsOf(w), x = e.eff(w), st = e.vs(w.id), kind = renderers[w.type]?.kind, still = !!t?.still, [pop, setPop] = useState<{ kind: 'fields' | 'note'; el: HTMLElement } | null>(null);
  const toggle = (kind: 'fields' | 'note') => (ev: MouseEvent<HTMLElement>) => { const el = ev.currentTarget; setPop(p => (p?.el === el ? null : { kind, el })); };
  const close = (r?: boolean) => { if (r) pop?.el.focus(); setPop(null); };
  const cond = still ? null : e.conditions(x), link = e.state.link?.widget === w.id ? e.state.link : null, hidden = new Set(st.hidden ?? []), ms = x.measures ?? [];
  // 说明、口径、这次查询的提示都收在 ⓘ 里；有提示时 ⓘ 旁边多一个点
  const d = data.d, descs = ms.map(m => [e.label(m, ds), ds.measures[m]?.desc] as const).filter(([, v]) => v), note = w.style?.note, tips = [...(d.notes ?? []), ...(d.partial ? [`${d.partial} 还没过完，数还会变，不要和完整的一期直接比`] : [])];
  const vs = [d.compare?.pop && `环比：和 ${d.compare.pop.from} 至 ${d.compare.pop.to} 比`, d.compare?.yoy && `同比：和 ${d.compare.yoy.from} 至 ${d.compare.yoy.to} 比`].filter(Boolean) as string[];
  const view = (mode: string) => () => void ui.act('show_widget', { widget: w.id, mode }), save = (format: string) => () => void ui.act('export_widget', { widget: w.id, format });
  const groups: MenuEntry[][] = [
    still ? [] : [
      ...(ui.ask && !e.state.layout.preview ? [{ label: 'AI 解读', run: () => ui.ask!(`解读「${w.title}」`) }] : []),
      ...(kind === 'chart' || kind === 'list' ? [{ label: '放大', run: view('enlarge') }] : []),
      { label: '查看数据', run: view('data') },
      ...(w.type !== 'detail' ? [{ label: '看明细', run: () => showDetail(e, ui, w, []) }] : []),
      ...(e.canEdit ? [{ label: '查看 SQL', run: view('sql') }] : [])
    ],
    still ? [] : [
      ...(e.store.createShare && !ui.share && !e.state.layout.preview ? [{ label: '分享', run: () => ui.panel({ kind: 'share', widget: w.id }) }] : []),
      ...(e.canExport ? [{ label: '导出 Excel', run: save('xlsx') }, { label: '导出 CSV', run: save('csv') }, ...(kind === 'table' ? [] : [{ label: '导出图片', run: save('png') }])] : [])
    ],
    edit ? [
      { label: '编辑', hint: keyHint('双击'), run: () => ui.panel({ kind: 'widget', id: w.id }) },
      { label: '复制', hint: keyHint('⌘D'), run: () => void ui.act('copy_widget', { widget: w.id }) },
      { label: '删除', hint: keyHint('Delete'), danger: true, run: () => void ui.act('remove_widget', { widget: w.id }) }
    ] : []
  ];
  const items = groups.filter(g => g.length).flatMap((g, i) => (i ? ['-' as const, ...g] : g)), unit = still ? '' : unitOf(e, x), bare = isBare(w), grains = t?.grain && !(w.type === 'heat' && x.series) ? e.grains(ds) : [];
  if (bare && !edit) return null;
  return (
    <div className="ch">
      {!bare && <>
        <h3 title={w.title}>{w.title}</h3>
        {unit && <span className="cd-unit">（{unit}）</span>}
        {(note || descs.length > 0 || tips.length > 0 || vs.length > 0) && <button className={`icon info${d.notes?.length ? ' has' : ''}`} aria-label={`${w.title}：说明${d.notes?.length ? '，有提示' : ''}`} aria-expanded={pop?.kind === 'note'} onClick={toggle('note')}><Icon.info /></button>}
        {w.drill && st.drill.length > 0 && (
          <span className="crumb">
            {[e.label(w.drill[0], ds), ...st.drill.map(f => f.values[0])].map((t, j, a) => j < a.length - 1
              ? <span key={j} style={{ display: 'contents' }}><button onClick={() => ui.act('drill_widget', { widget: w.id, level: j })}>{t}</button><span>/</span></span>
              : <b key={j}>{t}</b>)}
          </span>
        )}
        {w.range && cond && <span className="cd-chip" title="这张图用自己的时间范围，不跟着上面的日期变"><Icon.clock />{rangeText(w.range as never)}</span>}
        {cond?.recent && <span className="cd-chip" title={`只选了${ds.timeGrain === 'month' ? '一个月' : '一天'}，一个点看不出走势，所以画的是 ${rangeText(cond.range)}`}><Icon.clock />{ds.timeGrain === 'month' ? '近 12 个月' : '近 30 天'}</span>}
        {!!cond?.skipped.length && <span className="cd-chip" title={`这张图的数据里没有对应的字段，选的${cond.skipped.join('、')}对它不起作用`}><Icon.info />不受{cond.skipped.join('、')}影响</span>}
        {link && <button className="cd-chip on" title="点开更多操作" onClick={ev => ui.menu(ev.currentTarget, [
          { caption: `${e.label(link.field, ds)}：${link.value}` }, { label: '看明细', run: () => showDetail(e, ui, w, [{ field: link.field, value: link.value }]) },
          ...(ui.ask ? [{ label: '让 AI 分析', run: () => ui.ask!(`分析一下${e.label(link.field, ds)}「${link.value}」`) }] : []), { label: '取消联动', run: () => void ui.act('link_widget', { widget: w.id }) }
        ])}>已选 {link.value}<Icon.down /></button>}
        {data.late && <button className="cd-chip warn" title={`${data.late.title}。${data.late.hint}`} onClick={data.retry}><Icon.warn />没刷新成功，点击重试</button>}
      </>}
      <div className="tools">
        {!bare && w.variants && <Seg items={w.variants.map((v, j) => [j, v.name])} cur={st.variant ?? 0} onPick={v => ui.act('set_widget_view', { widget: w.id, variant: +v })} />}
        {!bare && grains.length > 1 && <button className="cd-sel" aria-haspopup="true" aria-label={`时间粒度：按${GRAIN_NAME[e.grainOf(x)]}`} onClick={ev => ui.menu(ev.currentTarget, grains.map(g => ({ label: `按${GRAIN_NAME[g]}`, checked: g === e.grainOf(x), run: () => void ui.act('set_widget_view', { widget: w.id, grain: g }) })))}>按{GRAIN_NAME[e.grainOf(x)]}<Icon.down /></button>}
        {!bare && (w.type === 'cross' || w.type === 'detail') && ms.length > 1 && <button className="cd-sel" aria-haspopup="true" aria-expanded={pop?.kind === 'fields'} onClick={toggle('fields')}>指标 {ms.filter(m => !hidden.has(m)).length}/{ms.length}<Icon.down /></button>}
        {edit && bare && <button className="icon" aria-label={`编辑「${w.title}」`} title="编辑" onClick={() => ui.panel({ kind: 'widget', id: w.id })}><Icon.edit /></button>}
        {items.length > 0 && <button className="icon more" aria-haspopup="true" aria-label={`${w.title}：更多操作`} title="更多操作" onClick={ev => ui.menu(ev.currentTarget, items)}><Icon.more /></button>}
      </div>
      {pop?.kind === 'note' && (
        <Popover anchor={pop.el} label="组件说明" onClose={close}>
          <div className="notes">
            {note && <p>{note}</p>}
            {tips.length > 0 && <ul>{tips.map(n => <li key={n}>{n}</li>)}</ul>}
            {descs.length > 0 && <dl>{descs.map(([l, v]) => <div key={l}><dt>{l}</dt><dd>{v}</dd></div>)}</dl>}
            {vs.map(v => <p key={v} className="sub">{v}</p>)}
          </div>
        </Popover>
      )}
      {pop?.kind === 'fields' && (
        <Popover anchor={pop.el} label="显示的指标" onClose={close}>
          <div className="cap">显示的指标</div>
          {ms.map(m => (
            <label key={m} className="opt">
              <input type="checkbox" checked={!hidden.has(m)} onChange={ev => {
                const next = ev.target.checked ? [...hidden].filter(k => k !== m) : [...hidden, m];
                if (next.length >= ms.length) return ui.toast('至少保留一个指标');
                ui.act('set_widget_view', { widget: w.id, hidden: next });
              }} />{e.label(m, ds)}
            </label>
          ))}
        </Popover>
      )}
    </div>
  );
}

/** 第一次加载时的骨架：大致是图表的样子，数据来得快就看不到它 */
function Skeleton({ kind }: { kind?: string }) {
  const n = kind === 'tiles' ? 4 : kind === 'table' || kind === 'list' ? 7 : 9;
  return <div className={`sk ${kind ?? 'chart'}`} role="status" aria-label="加载中">{Array.from({ length: n }, (_, i) => <i key={i} style={{ '--i': i } as CSSProperties} />)}</div>;
}

/** 这份数据一点都看不到时，不管是报错还是 0 行都这样说；去哪申请在标题下面已经写了 */
const Locked = ({ why }: { why: string }) => <div className="cd-state"><Icon.lock /><b>没有数据权限</b><p>{why}</p></div>;

/** 取数失败 */
function Failed({ w, data: { err, busy, retry } }: { w: WidgetDef; data: Loaded }) {
  const e = useEngine(), id = e.dsOf(w).id, no = denied(useScope()).filter(s => s.dataset === id);
  if (no.length) return <Locked why={scopeBrief(no).text} />;
  return <div className="cd-state" role="alert"><Icon.warn /><b>{err!.title}</b><p>{err!.hint}</p><span className="cd-acts">{err!.retry && <button className="btn" disabled={busy} onClick={retry}>{busy ? '正在重试…' : '重试'}</button>}{err!.deny && <Apply dataset={id} />}</span></div>;
}

/** 没有数据：说清楚是条件的问题，还是数据范围的问题，给下一步 */
function NoData({ w }: { w: WidgetDef }) {
  const e = useEngine(), ui = useUI(), c = e.conditions(w), ds = e.dsOf(w), mine = (useScope() ?? []).filter(s => s.dataset === ds.id && !s.error), b = scopeBrief(mine);
  if (b.level === 'none') return <Locked why={b.text} />;
  const picked = c.filters.length ? filterText(e, c.filters, ds) : '', changed = !!e.state.link || e.state.filters.some(f => f.values.length || f.paths?.length || f.min != null || f.max != null), part = b.level === 'part' && mine[0].by === 'self';
  return (
    <div className="cd-state">
      <b>当前条件下没有数据</b>
      <p>{c.range.from} 至 {c.range.to}{picked && `，${picked}`}{part && <><br />你能看的范围是{b.text}，选的条件可能不在里面。</>}</p>
      <span className="cd-acts">
        {changed && <button className="btn" onClick={() => void ui.act('reset_query')}>恢复默认条件</button>}
        {part && <Apply dataset={ds.id} />}
      </span>
    </div>
  );
}

function Body({ w, data, inDialog, away }: { w: WidgetDef; data: Loaded; inDialog?: boolean; away?: boolean }) {
  const e = useEngine(), ui = useUI(), pick = usePick(w), { d, def, loaded, busy, old, err } = data, r = renderers[def.type], still = !!e.types[def.type]?.still, sel = e.state.link?.widget === w.id ? e.state.link.value : null;
  const fixed = !inDialog && (r?.kind === 'chart' || r?.kind === 'list'), more = { ...(!still && { detail: (where: Cell[], measure?: string) => showDetail(e, ui, w, where, measure) }) };
  let inner;
  if (!r) inner = <div className="cd-state"><b>还不能显示这种组件</b><p>没有注册 {def.type} 的画法。</p></div>;
  else if (!loaded) inner = <Skeleton kind={r.kind} />;
  else if (err) inner = <Failed w={w} data={data} />;
  // 滚出去很久的图表先收起，滚回来再画
  else if (away && r.kind === 'chart') inner = null;
  else if (isBlank(e, def, d)) inner = <NoData w={w} />;
  else inner = <r.component e={e} w={def} d={d} sel={sel} clickable={!still} pick={pick} C={ui.colors} f={e.formatter(def)} inDialog={inDialog} {...more} />;
  return <div className={`body${fixed ? ' fix' : ''}${old ? ' busy' : ''}${r?.kind === 'list' ? ' list' : ''}`} style={fixed ? ({ '--h': `${w.h || 300}px` } as CSSProperties) : undefined} aria-busy={busy}>{busy && loaded && !old && <span className="cd-bar" />}{inner}</div>;
}

/** 只有内容、没有卡片头：放大、编辑器预览用 */
export function WidgetBody({ w, inDialog }: { w: WidgetDef; inDialog?: boolean }) {
  const e = useEngine();
  return <Body w={w} data={useWidgetData(e, w)} inDialog={inDialog} />;
}

export function WidgetCard({ w }: { w: WidgetDef }) {
  const e = useEngine(), ref = useRef<HTMLElement>(null), near = useNear(ref), data = useWidgetData(e, w, near === 'yes'), src = e.state.link?.widget === w.id;
  return (
    <section ref={ref} className={cardClass(w) + (src ? ' src' : '')} id={`anbi-w-${w.id}`} aria-label={w.title}>
      <CardHeader w={w} data={data} />
      <Body w={w} data={data} away={near === 'left'} />
    </section>
  );
}
