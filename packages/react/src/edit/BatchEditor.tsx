// 批量修改选中的图：换数据集、统一样式和大小、加同样的条件。没动的保持原样，一次提交，可以一起撤销。
import { useMemo, useState } from 'react';
import { PRESETS, type Filter, type PresetKey, type WidgetDef } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { FieldMap, mapOf, startMap, type FieldMapping } from './FieldMap';
import { Combo, Line, Modal, Notice, NumBox, Section, Seg, Select, useRun } from './kit';
import { widgetFields } from './match';
import { batchItems, type BatchChange } from './widget/batch';
import { Filters, ready } from './widget/Filters';

const KEEP = ['', '不改'] as const, YN = [KEEP, ['on', '开'], ['off', '关']] as const;
const SWITCHES = [['labels', '显示数值'], ['smooth', '线条平滑'], ['marks', '标出最大和最小'], ['zoom', '下方加范围条']] as const;

export function BatchEditor({ ids, onClose }: { ids: string[]; onClose(): void }) {
  const e = useEngine(), ui = useUI(), { run, busy, err } = useRun(), main = e.board().dataset, ws = e.board().widgets.filter(w => ids.includes(w.id));
  const used = [...new Set(ws.filter(w => w.type !== 'web' && (w.type !== 'text' || /\{\{/.test(w.text ?? ''))).map(w => w.dataset ?? main))], [from, setFrom] = useState(used[0] ?? main), [to, setTo] = useState(''), [map, setMap] = useState<FieldMapping>({});
  const [style, setStyle] = useState<BatchChange['style']>({}), [size, setSize] = useState<{ w?: number; h?: number }>({}), [mode, setMode] = useState<BatchChange['filters']['mode']>('keep'), [list, setList] = useState<Filter[]>([]), [range, setRange] = useState<BatchChange['range']>();
  const fds = e.dataset(from), after = to && used.length === 1 ? e.dataset(to) : fds, any = (k: string) => ws.some(w => (e.types[w.type]?.styles as string[] | undefined)?.includes(k)), draw = ws.filter(w => !e.types[w.type]?.still);
  const { items, bad } = useMemo(() => {
    const items = batchItems(ws, { ...(to && { swap: { from, to: e.dataset(to), map: mapOf(map) } }), style, ...size, filters: { mode, list: list.filter(ready) }, range }, e.types, main);
    // 提前用保存时的规则查一遍，哪个图不行、为什么，直接写出来
    const bad = items.flatMap(({ widget, patch }) => { const w = ws.find(x => x.id === widget)!, n = { ...w, ...patch, style: { ...w.style, ...(patch.style as object) } } as unknown as Record<string, unknown>; for (const o of [n, n.style as Record<string, unknown>]) for (const k of Object.keys(o)) if (o[k] === null) delete o[k]; try { e.checkWidget(JSON.parse(JSON.stringify(n)) as WidgetDef); return []; } catch (x) { return [(x as Error).message]; } });
    return { items, bad };
  }, [to, from, map, style, size, mode, list, range, e.board()]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickTo = async (id: string, src = from) => {
    if (!id) { setTo(''); setMap({}); return; }
    try { await e.prepare(id); } catch (x) { return ui.toast((x as Error).message); }
    const f = e.dataset(src); setTo(id); setList([]);
    setMap(startMap(f, e.dataset(id), [...new Set(ws.filter(w => (w.dataset ?? main) === src).flatMap(w => widgetFields(w, f)))]));
  };
  const flag = (k: keyof BatchChange['style']) => (style[k] == null ? '' : style[k] ? 'on' : 'off'), put = (k: keyof BatchChange['style'], v: unknown) => setStyle(s => { const { [k]: _k, ...rest } = s; return v === undefined ? rest : { ...rest, [k]: v }; });
  return (
    <Modal title={`一起修改 ${ws.length} 个组件`} onClose={onClose} foot={<>
      <p className="err" role="alert">{err || bad[0]}</p>
      {!err && !bad.length && <span className="sub">{items.length ? `会改 ${items.length} 个，可以一步撤销` : '还没有改动'}</span>}
      <button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn pri" disabled={busy || !items.length || !!bad.length} onClick={async () => { if (await run('update_widgets', { items })) onClose(); }}>保存</button>
    </>}>
      <Section title="大小和外观">
        <Line label="宽度"><Seg label="宽度" items={[[0, '不改'], [3, '1/4'], [4, '1/3'], [6, '一半'], [8, '2/3'], [12, '整行']] as const} cur={size.w ?? 0} onPick={v => setSize(s => ({ ...s, w: v || undefined }))} /></Line>
        <Line label="高度"><NumBox int min={48} max={2000} label="高度" placeholder="不改" suffix="px" value={size.h} onChange={h => setSize(s => ({ ...s, h: h && Math.round(h / 8) * 8 }))} /></Line>
        <Line label="外观"><Seg label="外观" items={[KEEP, ['card', '卡片'], ['plain', '无底色']] as const} cur={(style.look as '') ?? ''} onPick={v => put('look', v || undefined)} /></Line>
        {any('legend') && <Line label="图例"><Seg label="图例" items={[KEEP, ['top', '上面'], ['bottom', '下面'], ['none', '不显示']] as const} cur={(style.legend as '') ?? ''} onPick={v => put('legend', v || undefined)} /></Line>}
        {SWITCHES.filter(([k]) => any(k)).map(([k, t]) => <Line key={k} label={t}><Seg label={t} items={YN} cur={flag(k)} onPick={v => put(k, v === '' ? undefined : v === 'on')} /></Line>)}
        <p className="we-n">只改支持的图，别的图不受影响。</p>
      </Section>
      {draw.length > 0 && <Section title="条件和时间" open={mode !== 'keep'}>
        <Line label="时间范围"><Seg label="时间范围" items={[KEEP, ['board', '跟着看板'], ['preset', '固定一段']] as const} cur={range === undefined ? '' : range ? 'preset' : 'board'} onPick={v => setRange(v === '' ? undefined : v === 'board' ? null : { preset: 'last12m' })} />{range && <Select label="固定看" value={range.preset} options={Object.entries(PRESETS) as [PresetKey, string][]} onChange={v => v && setRange({ preset: v })} />}</Line>
        {used.length > 1 ? <Notice>选中的图用了 {used.length} 个数据集，字段不一样，不能一起加条件。</Notice> : <>
          <Line label="组件条件"><Seg label="组件条件" items={[['keep', '不改'], ['add', '加上这些'], ['replace', '换成这些']] as const} cur={mode} onPick={v => setMode(v)} /></Line>
          {mode !== 'keep' && <Filters value={list} ds={after} onChange={setList} />}
          {mode === 'replace' && !list.length && <p className="we-n">不加条件直接保存，就是清空这些图自己的条件。</p>}
        </>}
      </Section>}
      {used.length > 0 && Object.keys(e.conf.datasets).length > 1 && <Section title="换数据集" open={!!to}>
        {used.length > 1 && <Line label="把用到"><Select label="原来的数据集" value={from} options={used.map(d => [d, e.dataset(d).title] as const)} onChange={v => { if (v) { setFrom(v); void pickTo(to === v ? '' : to, v); } }} /></Line>}
        <Line label={used.length > 1 ? '换成' : `「${fds.title}」换成`}><Combo label="新数据集" value={to} empty="不换" options={Object.values(e.conf.datasets).filter(d => d.id !== from).map(d => ({ value: d.id, label: d.title, hint: d.desc }))} onChange={v => void pickTo(v)} /></Line>
        {to && <FieldMap drop from={fds} to={e.dataset(to)} value={map} onChange={setMap} />}
      </Section>}
    </Modal>
  );
}
