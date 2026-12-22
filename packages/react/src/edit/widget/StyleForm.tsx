// 样式页：只显示这种图支持的设置，都只影响显示，不影响取数。
import type { CSSProperties } from 'react';
import { calcList, CALC_NAME, type Dataset, type Rule, type WidgetDef, type WidgetStyle, type WidgetType } from '@anbi/core';
import { DEFAULT_LABELS } from '../../widgets/charts';
import { fieldName } from '../fields';
import { Line, NumBox, Section, Seg, Select, Switch, TextBox } from '../kit';
import { useValues } from './Fields';
import { prune, withStyle } from './model';

type Set = (w: WidgetDef) => void;
const WIDTHS = [[3, '1/4'], [4, '1/3'], [6, '一半'], [8, '2/3'], [12, '整行']] as const, LOOKS = [['card', '卡片'], ['plain', '无底色'], ['banner', '通栏标题'], ['note', '提示条']] as const;
const TONES = [['good', '好（绿）'], ['warn', '注意（橙）'], ['bad', '差（红）']] as const, OPS = [['>', '大于'], ['>=', '大于等于'], ['<', '小于'], ['<=', '小于等于']] as const;

export function StyleForm({ w, ds, t, set, height }: { w: WidgetDef; ds: Dataset; t: WidgetType; set: Set; /** 这种图的默认高度 */ height: number }) {
  const ok = new Set<string>(t.styles ?? []), st = w.style ?? {}, p = (x: Partial<WidgetDef>) => set(prune({ ...w, ...x })), s = (x: Partial<Record<keyof WidgetStyle, unknown>>) => set(withStyle(w, x)), defLabels = DEFAULT_LABELS.has(w.type), ms = w.measures ?? [], pc = ds.measures[ms[0]]?.format === 'percent', k = pc ? 100 : 1, unit = pc ? '%' : undefined;
  const ref = st.ref?.value === 'avg' ? 'avg' : st.ref ? 'fixed' : 'none', ax = st.axis ?? {}, setAx = (side: 'left' | 'right', key: 'min' | 'max', v?: number) => { const cur = side === 'right' ? { ...ax.right } : { min: ax.min, max: ax.max }; cur[key] = v; const clean = (o: { min?: number; max?: number }) => Object.fromEntries(Object.entries(o).filter(([, x]) => x != null)), l = side === 'left' ? clean(cur) : clean({ min: ax.min, max: ax.max }), r = side === 'right' ? clean(cur) : clean(ax.right ?? {}); s({ axis: { ...l, ...(Object.keys(r).length && { right: r }) } }); };
  const rightPc = w.type === 'combo' && ms.some(m => (w.right ?? []).includes(m) ? ds.measures[m]?.format === 'percent' : !w.right && ds.measures[m]?.format === 'percent' && !pc), rk = rightPc ? 100 : 1;
  const sw = (key: 'labels' | 'smooth' | 'spread' | 'zoom' | 'marks', label: string, hint?: string, def = false) => ok.has(key) && <Switch label={label} hint={hint} checked={(st[key] as boolean | undefined) ?? def} onChange={v => s({ [key]: v === def ? undefined : v })} />;
  return <>
    <Section title="大小和外观">
      <Line label="宽度"><Seg label="宽度" items={WIDTHS} cur={w.w as 3} onPick={v => p({ w: v, ...(w.x != null && w.x + v > 12 && { x: 12 - v }) })} /></Line>
      <Line label="高度" hint="在看板上拖组件的边也能改大小"><NumBox int min={48} max={2000} label="高度" placeholder={`默认 ${height}`} suffix="px" value={w.h} onChange={h => p({ h: h && Math.round(h / 8) * 8 })} /></Line>
      <Line label="外观"><Seg label="外观" items={w.type === 'text' ? LOOKS : LOOKS.slice(0, 2)} cur={st.look ?? 'card'} onPick={v => s({ look: v === 'card' ? undefined : v })} /></Line>
    </Section>
    {!t.still && <>
      {(ok.size > 0 || w.type === 'cross' || w.type === 'detail') && <Section title="显示">
        {sw('labels', '显示数值', '在图上直接写出数字', defLabels)}
        {ok.has('legend') && <Line label="图例"><Seg label="图例位置" items={[['top', '上面'], ['bottom', '下面'], ['none', '不显示']] as const} cur={st.legend ?? 'top'} onPick={v => s({ legend: v === 'top' ? undefined : v })} /></Line>}
        {sw('smooth', '线条平滑')}
        {['bar', 'stack'].includes(w.type) && <Switch label="横着画" hint="名称长、类别多时横着更好读" checked={!!w.horizontal} onChange={v => p({ horizontal: v || undefined })} />}
        {['stack', 'area'].includes(w.type) && (w.type === 'stack' || w.series) && <Switch label="按 100% 显示占比" checked={!!w.percent} onChange={v => p({ percent: v || undefined })} />}
        {w.type === 'pie' && <Switch label="画成玫瑰图" hint="用半径表示大小，差距更明显" checked={!!w.rose} onChange={v => p({ rose: v || undefined })} />}
        {sw('marks', '标出最大和最小')}
        {sw('zoom', '下方加范围条', '时间点或类别很多时，拖动范围条看一部分')}
        {ok.has('scroll') && <Switch label="放不下时滚动" hint="关掉后全部类别挤在一屏" checked={st.scroll !== false} onChange={v => s({ scroll: v ? undefined : false })} />}
        {sw('spread', '条目铺满高度', '关掉时从顶部依次排列，下面留白')}
        {w.type === 'cross' && <>
          {(w.dims?.length ?? 0) > 1 && <Switch label="每一层显示小计" checked={!!w.subtotal} onChange={v => p({ subtotal: v || undefined })} />}
          {(w.dims?.length ?? 0) > 1 && <Line label="默认收起" hint="打开时先显示前几层，点行首的箭头展开"><Select label="默认收起到第几层" value={w.collapse ? String(w.collapse) : ''} empty="全部展开" options={w.dims!.slice(0, -1).map((d, i) => [String(i + 1), `只显示到「${fieldName(ds, d)}」`] as const)} onChange={v => p({ collapse: v ? +v : undefined })} /></Line>}
        </>}
        {['cross', 'detail'].includes(w.type) && <Line label="固定前几列" hint="左右滚动时，前几列一直看得到"><Select label="固定前几列" value={w.freeze != null ? String(w.freeze) : ''} empty={w.type === 'cross' ? '行名（默认）' : '不固定（默认）'} options={[['0', '不固定'], ...[1, 2, 3, 4, 5, 6].map(n => [String(n), `前 ${n} 列`] as const)] as [string, string][]} onChange={v => p({ freeze: v === '' ? undefined : +v })} /></Line>}
      </Section>}
      {(ok.has('ref') || ok.has('axis')) && <Section title="坐标轴和辅助线" open={!!(st.ref || st.axis)} brief={ref === 'none' ? undefined : ref === 'avg' ? '平均线' : `辅助线 ${(st.ref!.value as number) * k}${unit ?? ''}`}>
        {ok.has('ref') && <Line label="辅助线"><Seg label="辅助线" items={[['none', '没有'], ['avg', '平均值'], ['fixed', '固定值']] as const} cur={ref} onPick={v => s({ ref: v === 'none' ? undefined : { value: v === 'avg' ? 'avg' : typeof st.ref?.value === 'number' ? st.ref.value : 0, ...(st.ref?.label && { label: st.ref.label }) } })} /></Line>}
        {ref === 'fixed' && <Line label="画在"><NumBox label="辅助线数值" suffix={unit} value={+((st.ref!.value as number) * k).toFixed(6)} onChange={v => s({ ref: { ...st.ref, value: (v ?? 0) / k } })} /></Line>}
        {ref !== 'none' && <Line label="线的名称"><TextBox lazy label="辅助线名称" placeholder={ref === 'avg' ? '平均' : '如：目标'} max={20} value={st.ref?.label ?? ''} onChange={v => s({ ref: { value: st.ref!.value, ...(v.trim() && { label: v.trim() }) } })} /></Line>}
        {ok.has('axis') && <Line label={w.type === 'combo' ? '左轴范围' : '数值轴范围'} hint="不填就按数据自动定"><span className="we-rg"><NumBox label="数值轴最小" placeholder="自动" suffix={unit} value={ax.min == null ? undefined : ax.min * k} onChange={v => setAx('left', 'min', v == null ? undefined : v / k)} />–<NumBox label="数值轴最大" placeholder="自动" suffix={unit} value={ax.max == null ? undefined : ax.max * k} onChange={v => setAx('left', 'max', v == null ? undefined : v / k)} /></span></Line>}
        {ok.has('axis') && w.type === 'combo' && <Line label="右轴范围"><span className="we-rg"><NumBox label="右轴最小" placeholder="自动" suffix={rightPc ? '%' : undefined} value={ax.right?.min == null ? undefined : ax.right.min * rk} onChange={v => setAx('right', 'min', v == null ? undefined : v / rk)} />–<NumBox label="右轴最大" placeholder="自动" suffix={rightPc ? '%' : undefined} value={ax.right?.max == null ? undefined : ax.right.max * rk} onChange={v => setAx('right', 'max', v == null ? undefined : v / rk)} /></span></Line>}
      </Section>}
      {ok.has('colors') && <Section title="固定颜色" open={!!st.colors} brief={st.colors ? `${Object.keys(st.colors).length} 项` : '自动'}><Colors w={w} ds={ds} value={st.colors ?? {}} onChange={c => s({ colors: c })} /></Section>}
      {ok.has('rules') && ms.length > 0 && <Section title="按数值变色" open={!!st.rules?.length} brief={st.rules?.length ? `${st.rules.length} 条` : undefined}><Rules w={w} ds={ds} value={st.rules ?? []} onChange={r => s({ rules: r })} /></Section>}
    </>}
    <Section title="说明" open={!!st.note} brief={st.note ?? '标题旁边的 ⓘ'}><TextBox area={3} label="组件说明" max={200} placeholder="写给看的人：这张图看什么、有什么要注意的。指标口径会自动列出，不用写。" value={st.note ?? ''} onChange={v => s({ note: v || undefined })} /></Section>
    {!t.still && <p className="we-n">显示名、小数位、数量单位：在“数据”页点开那个字段设置。</p>}
  </>;
}

/** 给指标或维度取值指定颜色。没指定的按看板统一分配，同一个东西在所有图里颜色一样 */
function Colors({ w, ds, value, onChange }: { w: WidgetDef; ds: Dataset; value: Record<string, number>; onChange(v: Record<string, number>): void }) {
  const byValue = w.series ?? (['pie', 'treemap', 'funnel', 'sankey', 'radar', 'scatter'].includes(w.type) ? w.dims?.[0] : undefined), vals = useValues(ds, byValue), items = byValue ? [...new Set([...vals, ...Object.keys(value).filter(k => !ds.measures[k])])] : w.measures ?? [];
  return <>
    <p className="we-n">没指定的自动分配，同一个{byValue ? '取值' : '指标'}在看板的所有图里颜色一样。</p>
    <div className="we-colors">{items.map(k => (
      <div key={k}><span title={k}>{byValue ? k : fieldName(ds, k)}</span><div role="radiogroup" aria-label={`${byValue ? k : fieldName(ds, k)}的颜色`}>
        {[1, 2, 3, 4, 5, 6, 7, 8].map(n => <button key={n} type="button" role="radio" aria-checked={value[k] === n} aria-label={`颜色 ${n}`} title={value[k] === n ? '再点一下改回自动' : `颜色 ${n}`} style={{ '--c': `var(--s${n})` } as CSSProperties} onClick={() => { const { [k]: cur, ...rest } = value; onChange(cur === n ? rest : { ...rest, [k]: n }); }} />)}
      </div></div>
    ))}</div>
  </>;
}

function Rules({ w, ds, value, onChange }: { w: WidgetDef; ds: Dataset; value: Rule[]; onChange(v: Rule[]): void }) {
  const refs = [...(w.measures ?? []).map(m => [m, fieldName(ds, m)] as const), ...calcList(w, ds).filter(c => c.fn !== 'rank').map(c => [`${c.m}:${c.fn}`, CALC_NAME[c.fn](fieldName(ds, c.m))] as const)];
  const upd = (i: number, p: Partial<Rule>) => onChange(value.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return <>
    {value.map((r, i) => {
      const [m, fn] = r.m.split(':'), pc = fn ? ['share', 'yoy', 'pop'].includes(fn) : ds.measures[m]?.format === 'percent', k = pc ? 100 : 1;
      return (
        <div key={i} className="we-rule">
          <Select label="哪个数" value={r.m} options={refs} onChange={v => v && upd(i, { m: v })} />
          <Select label="比较" value={r.op} options={OPS} onChange={v => v && upd(i, { op: v })} />
          <NumBox label="数值" suffix={pc ? '%' : ds.measures[m]?.unit} value={+(r.value * k).toFixed(6)} onChange={v => upd(i, { value: (v ?? 0) / k })} />
          <Select label="显示成" value={r.tone} options={TONES} onChange={v => v && upd(i, { tone: v })} />
          <button type="button" className="we-cx" aria-label="去掉这条" onClick={() => onChange(value.filter((_, j) => j !== i))}>×</button>
        </div>
      );
    })}
    {value.length < 10 && <button type="button" className="link" onClick={() => onChange([...value, { m: refs[0][0], op: '<', value: 0, tone: 'bad' }])}>+ 添加一条</button>}
    <p className="we-n">从上往下，第一条符合的生效。除了变色还会加图标，不只靠颜色区分。</p>
  </>;
}
