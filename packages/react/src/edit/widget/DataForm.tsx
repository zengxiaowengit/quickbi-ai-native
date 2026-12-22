// 数据页：字段位置、排序和条数、时间、条件、快速计算、目标、组件里的切换。只显示这种图用得上的。
import { GRAIN_NAME, isTime, PRESETS, spanDays, type Calc, type CalcFn, type Dataset, type Grain, type PresetKey, type Range, type WidgetDef, type WidgetType } from '@anbi/core';
import { useState } from 'react';
import { useEngine } from '../../context';
import { DatePanel } from '../../controls/DatePanel';
import { Popover } from '../../Popover';
import { fieldName, measureOpts } from '../fields';
import { Combo, Line, Notice, NumBox, Picker, Section, Seg, Select, Switch, TextBox } from '../kit';
import { SlotBox } from './Fields';
import { Filters } from './Filters';
import { CALC_DESC, calcOff, measureOk, prune, slots } from './model';

type Set = (w: WidgetDef) => void;
export function DataForm({ w, ds, t, set }: { w: WidgetDef; ds: Dataset; t: WidgetType; set: Set }) {
  const e = useEngine(), all = slots(w.type, t), main = all.filter(s => s.key !== 'tips'), tips = all.find(s => s.key === 'tips'), p = (x: Partial<WidgetDef>) => set(prune({ ...w, ...x })), ms = w.measures ?? [], sortable = [...ms, ...(w.dims ?? [])];
  const canSort = !['kpi', 'gauge', 'trend', 'area', 'sankey', 'scatter', 'heat', 'funnel', 'waterfall', 'radar'].includes(w.type) && sortable.length > 0, limit = w.type === 'rank' ? 10 : w.type === 'goal' ? 8 : undefined;
  return <>
    <Section title="字段">{main.map(s => <SlotBox key={s.key} s={s} w={w} ds={ds} set={set} />)}</Section>
    {(w.type === 'goal' || w.type === 'gauge') && <Section title="目标">
      <Line label="目标从哪来" hint="目标在表里时，选那个目标指标。没有目标时，用去年同期乘一个系数当目标。"><Combo label="目标指标" value={w.target ?? ''} empty={w.type === 'gauge' && ds.measures[ms[0]]?.format === 'percent' ? '不设目标，按 0–100% 显示' : '用去年同期推算'} options={measureOpts(ds).filter(o => !ms.includes(o.value))} onChange={v => p({ target: v || undefined, growth: v ? undefined : w.growth })} /></Line>
      {!w.target && !(w.type === 'gauge' && ds.measures[ms[0]]?.format === 'percent') && <Line label="去年同期 ×"><NumBox label="去年同期的倍数" placeholder="1.1" min={0.1} max={9.9} value={w.growth} onChange={growth => p({ growth })} /></Line>}
    </Section>}
    {(canSort || t.top) && <Section title="排序和条数" open={!!(w.sort || w.top)} brief={brief(w, ds, limit)}>
      {canSort && <Line label="排序" hint="不选时：时间和有固定顺序的维度按顺序，其他按第一个指标从大到小。"><Select label="按哪个字段排序" value={w.sort?.key ?? ''} empty="自动" options={sortable.map(k => [k, isTime(k) ? `按${GRAIN_NAME[k]}` : fieldName(ds, k)] as const)} onChange={k => p({ sort: k ? { key: k, desc: w.sort?.desc ?? ms.includes(k) } : undefined })} />{w.sort && <Seg label="顺序" items={[['d', '降序'], ['a', '升序']] as const} cur={w.sort.desc ? 'd' : 'a'} onPick={v => p({ sort: { ...w.sort!, desc: v === 'd' } })} />}</Line>}
      {t.top && <Line label="只看前几项"><NumBox int min={1} max={100} label="只看前几项" placeholder={limit ? `默认 ${limit}` : '全部'} value={w.top} suffix="项" onChange={top => p({ top, ...(!top && w.type !== 'rank' && { other: undefined }) })} /></Line>}
      {t.top && (w.top || w.type === 'rank') && w.type !== 'goal' && <Switch label="剩下的合成“其他”" checked={!!w.other} onChange={v => p({ other: v || undefined })} />}
    </Section>}
    <Section title="时间" open={!!(w.range || w.grain || w.lastYear != null)} brief={rangeText(w)}>
      <RangeForm w={w} ds={ds} onChange={range => p({ range })} />
      {t.grain && <Line label="时间粒度" hint="自动：45 天以内按日，半年以内按周，再长按月。看的人也能在图上切换。"><Select label="时间粒度" value={w.grain ?? ''} empty="自动" options={e.grains(ds).map(g => [g, `按${GRAIN_NAME[g]}`] as const)} onChange={g => p({ grain: (g || undefined) as Grain | undefined })} /></Line>}
      {w.type === 'trend' && ms.length === 1 && !w.series && <Switch label="叠加去年同期" checked={w.lastYear !== false} onChange={v => p({ lastYear: v ? undefined : false })} />}
    </Section>
    <Section title="只看一部分数据" open={!!w.filters?.length} brief={w.filters?.length ? `${w.filters.length} 个条件` : '和看板的条件一起生效'}><Filters value={w.filters ?? []} ds={ds} onChange={filters => p({ filters })} /></Section>
    {!!t.calc?.length && <Section title="快速计算" open={!!w.calc?.length} brief={w.calc?.map(c => CALC_DESC[c.fn][0]).join('、')}><CalcForm w={w} ds={ds} fns={t.calc} onChange={calc => p({ calc })} /></Section>}
    {tips && <Section title="鼠标提示" open={!!w.tips?.length} brief={w.tips?.map(m => fieldName(ds, m)).join('、')}><SlotBox s={tips} w={w} ds={ds} set={set} /></Section>}
    {!t.still && <Section title="在组件里切换" open={!!w.variants?.length} brief={w.variants?.map(v => v.name).join('、')}><Variants w={w} ds={ds} t={t} set={set} /></Section>}
  </>;
}
const brief = (w: WidgetDef, ds: Dataset, limit?: number) => [w.sort && `按${fieldName(ds, w.sort.key)}${w.sort.desc ? '降序' : '升序'}`, w.top ? `前 ${w.top} 项` : limit && `前 ${limit} 项`].filter(Boolean).join('，') || '自动排序，全部显示';
const rangeText = (w: WidgetDef) => (w.range ? ('preset' in w.range ? `固定看${PRESETS[w.range.preset]}` : `固定看 ${w.range.from} 至 ${w.range.to}`) : '跟着看板的日期条件');

/** 时间范围：跟着看板，或者自己固定一段 */
function RangeForm({ w, ds, onChange }: { w: WidgetDef; ds: Dataset; onChange(r: WidgetDef['range']): void }) {
  const e = useEngine(), [el, setEl] = useState<HTMLElement | null>(null), r = w.range, mode = !r ? 'board' : 'preset' in r ? 'preset' : 'fixed', cur = r && 'from' in r ? { from: r.from, to: r.to } : e.presetRange('month', ds.id);
  return <>
    <Line label="看哪段时间" hint="选“固定”后不再跟着看板的日期条件，适合“近 12 个月走势”这种一直要看的图。"><Seg label="看哪段时间" items={[['board', '跟着看板'], ['preset', '固定一段'], ['fixed', '指定日期']] as const} cur={mode} onPick={v => onChange(v === 'board' ? undefined : v === 'preset' ? { preset: 'last12m' } : { from: cur.from, to: cur.to })} /></Line>
    {r && 'preset' in r && <Line label="固定看"><Select label="固定看" value={r.preset} options={Object.entries(PRESETS) as [PresetKey, string][]} onChange={v => v && onChange({ preset: v })} /></Line>}
    {r && 'from' in r && <Line label="日期"><button type="button" className="inp k-combo" aria-haspopup="dialog" aria-expanded={!!el} onClick={ev => { const t = ev.currentTarget; setEl(x => (x ? null : t)); }}><span>{r.from} 至 {r.to}（{spanDays(r as Range)} 天）</span></button></Line>}
    {el && <Popover anchor={el} onClose={() => setEl(null)} label="选择日期"><div className="qpop"><DatePanel value={cur} info={e.dataRange(ds.id)} preset={k => e.presetRange(k, ds.id)} onChange={x => onChange({ from: x.from, to: x.to })} onDone={() => setEl(null)} /></div></Popover>}
  </>;
}

function CalcForm({ w, ds, fns, onChange }: { w: WidgetDef; ds: Dataset; fns: CalcFn[]; onChange(c: Calc[]): void }) {
  const calc = w.calc ?? [], ms = w.measures ?? [];
  return <div className="we-calc">{fns.map(fn => {
    const mine = calc.filter(c => c.fn === fn), on = mine.length > 0, off = calcOff(w, ds, fn), which = mine.some(c => !c.m) ? '' : mine[0]?.m ?? '', n = mine[0]?.n;
    const put = (m: string, k?: number) => onChange([...calc.filter(c => c.fn !== fn), { fn, ...(m && { m }), ...(fn === 'roll' && k && { n: k }) }]);
    return (
      <div key={fn} className={off ? 'off' : undefined}>
        <label className="ck" title={off || CALC_DESC[fn][1]}><input type="checkbox" checked={on} disabled={!!off && !on} onChange={ev => (ev.target.checked ? put('', fn === 'roll' ? 3 : undefined) : onChange(calc.filter(c => c.fn !== fn)))} /><b>{CALC_DESC[fn][0]}</b><small>{off || CALC_DESC[fn][1]}</small></label>
        {on && (ms.length > 1 || fn === 'roll') && <div>
          {ms.length > 1 && <Select label={`${CALC_DESC[fn][0]}用在哪个指标`} value={which} empty="全部指标" options={ms.map(m => [m, fieldName(ds, m)] as const)} onChange={m => put(m, n)} />}
          {fn === 'roll' && <NumBox int min={2} max={60} label="近几期" value={n ?? 3} suffix="期" onChange={k => put(which, k ?? 3)} />}
        </div>}
      </div>
    );
  })}</div>;
}

/** 一个组件里放几个切换项，标题右边点着看不同的指标或维度 */
function Variants({ w, ds, t, set }: { w: WidgetDef; ds: Dataset; t: WidgetType; set: Set }) {
  const vs = w.variants ?? [], put = (v: typeof vs) => set(prune({ ...w, variants: v })), mo = Object.keys(ds.measures).filter(m => measureOk(w.type, ds, m)).map(m => [m, ds.measures[m].label] as const), dO = Object.keys(ds.dims).map(k => [k, ds.dims[k].label] as const);
  return <>
    <p className="we-n">标题右边出现几个切换项，点一下换成另外的指标或维度，不用放好几张差不多的图。没写的沿用上面的字段。</p>
    {vs.map((v, i) => (
      <div key={i} className="we-var">
        <div><TextBox label="切换项名称" max={12} placeholder="名称" value={v.name} onChange={name => put(vs.map((x, j) => (j === i ? { ...x, name } : x)))} /><button type="button" className="we-cx" aria-label={`去掉切换项 ${v.name}`} onClick={() => put(vs.filter((_, j) => j !== i))}>×</button></div>
        <Picker label="指标" max={t.measures[1]} value={v.measures ?? []} options={mo} onChange={x => put(vs.map((y, j) => (j === i ? { name: y.name, ...(y.dims && { dims: y.dims }), ...(x.length && { measures: x }) } : y)))} />
        {t.dims && !w.drill && <Picker label="维度" max={t.dims[1]} value={v.dims ?? []} options={dO} onChange={x => put(vs.map((y, j) => (j === i ? { name: y.name, ...(x.length && { dims: x }), ...(y.measures && { measures: y.measures }) } : y)))} />}
      </div>
    ))}
    {vs.length < 8 && <button type="button" className="link" onClick={() => put(vs.length ? [...vs, { name: `切换 ${vs.length + 1}` }] : (w.measures ?? []).slice(0, 1).map(m => ({ name: ds.measures[m].label.slice(0, 12), measures: [m] })).concat([{ name: '切换 2', measures: (w.measures ?? []).slice(0, 1) }]))}>+ 添加切换项</button>}
    {vs.length === 1 && <Notice>只有一个切换项时不用切换，至少放两个。</Notice>}
  </>;
}
