// 计算指标：比率（分子 ÷ 分母）和公式。都是先把用到的指标加总再计算，所以任何维度、合计都对。
import { useEffect, useRef, useState } from 'react';
import { derived, type Dataset, type MeasureDef, type Row } from '@anbi/core';
import { measureOpts } from '../fields';
import { Combo, Line, Notice, NumBox, Seg, TextBox } from '../kit';
import { drop, exprToText, patchMeasure, textToExpr, tryMeasure, usesOf, type BoardUse } from './model';

type Set = (ds: Dataset) => void;
export function CalcList({ ds, set, rows, boards }: { ds: Dataset; set: Set; /** 预览的几行，用来试算；还没有时为空 */ rows?: Row[]; boards: BoardUse[] }) {
  const list = Object.entries(ds.measures).filter(([, m]) => derived(m)), base = Object.keys(ds.measures);
  const add = (m: Partial<MeasureDef>, name: string) => { let i = 1; while (Object.hasOwn(ds.measures, `calc${i}`) || Object.hasOwn(ds.dims, `calc${i}`)) i++; set({ ...ds, measures: { ...ds.measures, [`calc${i}`]: { label: `${name}${i}`, ...m } } }); };
  if (!base.length) return <Notice>先在“字段”里选出指标，才能用它们计算。</Notice>;
  return (
    <div className="ds-calc">
      <p className="we-n">比率不要直接用表里算好的：表里的比率不能跨部门、跨天合并。用分子 ÷ 分母，系统会先各自加总再相除，合计也是对的。</p>
      {list.map(([k, m]) => <Item key={k} k={k} m={m} ds={ds} set={set} rows={rows} used={usesOf(boards, k).length} />)}
      <div className="ds-add">
        <button type="button" className="btn" disabled={base.length < 2} onClick={() => add({ ratio: [base[0], base[1]], format: 'percent' }, '比率')}>+ 比率（分子 ÷ 分母）</button>
        <button type="button" className="btn" onClick={() => add({ expr: base[0] }, '公式')}>+ 公式</button>
      </div>
    </div>
  );
}
function Item({ k, m, ds, set, rows, used }: { k: string; m: MeasureDef; ds: Dataset; set: Set; rows?: Row[]; used: number }) {
  const p = (x: Partial<MeasureDef>) => set(patchMeasure(ds, k, x)), others = measureOpts(ds).filter(o => o.value !== k), v = rows?.length ? tryMeasure(ds, k, rows) : null, pc = m.format === 'percent';
  // 很小的数（如万分之几的费率）按现在的小数位会显示成 0：试算多给几位，并提示调多少
  const n = v == null ? 0 : v * (pc ? 100 : 1), dec = m.decimals ?? 2, need = n && !Number(n.toFixed(dec)) ? Math.min(6, Math.ceil(-Math.log10(Math.abs(n))) + 1) : 0;
  return (
    <section className="ds-card" aria-label={m.label}>
      <div className="ds-ch">
        <TextBox lazy label="指标名称" max={20} value={m.label} onChange={x => x.trim() && p({ label: x.trim() })} />
        <span className="k-mono sub">{k}</span>
        {rows?.length ? <span className="ds-try" title="只用预览的这几行算，看看量级对不对">试算 <b>{v == null ? '—' : pc ? `${n.toFixed(need || dec)}%` : n.toLocaleString('zh-CN', { maximumFractionDigits: need || dec })}</b></span> : null}
        {need > 0 && <button type="button" className="link" title="现在的小数位会把它显示成 0" onClick={() => p({ decimals: need })}>改成 {need} 位小数</button>}
        <button type="button" className="link" disabled={used > 0} title={used ? `有 ${used} 处在用，先从图里去掉` : undefined} onClick={() => set(drop(ds, k, 'measure'))}>{used ? `${used} 处在用` : '删除'}</button>
      </div>
      {m.ratio ? <div className="ds-ratio"><Combo label="分子" value={m.ratio[0]} options={others} onChange={x => p({ ratio: [x, m.ratio![1]] })} /><b>÷</b><Combo label="分母" value={m.ratio[1]} options={others} onChange={x => p({ ratio: [m.ratio![0], x] })} /></div> : <Formula k={k} m={m} ds={ds} onChange={expr => p({ expr })} />}
      <div className="ds-cf">
        <Line label="格式"><Seg label="格式" items={[['number', '数值'], ['percent', '百分比']] as const} cur={m.format ?? 'number'} onPick={x => p({ format: x === 'percent' ? x : undefined, ...(x === 'percent' && { unit: undefined }) })} /></Line>
        {!pc && <Line label="单位"><TextBox lazy label="单位" max={10} value={m.unit ?? ''} onChange={x => p({ unit: x.trim() || undefined })} /></Line>}
        <Line label="小数位"><NumBox int min={0} max={6} label="小数位" placeholder="自动" value={m.decimals} onChange={x => p({ decimals: x })} /></Line>
        <TextBox lazy label="口径" max={200} placeholder="口径说明" value={m.desc ?? ''} onChange={x => p({ desc: x.trim() || undefined })} />
      </div>
    </section>
  );
}
function Formula({ k, m, ds, onChange }: { k: string; m: MeasureDef; ds: Dataset; onChange(expr: string): void }) {
  const box = useRef<HTMLTextAreaElement>(null), [text, setText] = useState(() => exprToText(m.expr!, ds)), [expr, err] = textToExpr(text, ds, k), last = useRef(m.expr);
  // 别处改了公式（JSON、改了指标名称）时跟着更新；自己正在写时不动
  useEffect(() => { if (m.expr !== last.current) { last.current = m.expr; setText(exprToText(m.expr!, ds)); } }, [m.expr, ds]);
  const write = (t: string) => { setText(t); const [x, bad] = textToExpr(t, ds, k); if (!bad && x !== m.expr) { last.current = x; onChange(x); } };
  const put = (s: string) => { const el = box.current!, a = el.selectionStart, b = el.selectionEnd; write(text.slice(0, a) + s + text.slice(b)); requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + s.length, a + s.length); }); };
  return (
    <div className="ds-formula">
      <textarea ref={box} className="inp" rows={2} spellCheck={false} aria-label={`${m.label} 的公式`} aria-invalid={!!err} placeholder="([利润] - [成本]) ÷ [金额]" value={text} onChange={ev => write(ev.target.value)} />
      <div className="we-ins" role="toolbar" aria-label="插入">
        {['+', '-', '×', '÷', '(', ')'].map(s => <button key={s} type="button" onMouseDown={ev => ev.preventDefault()} onClick={() => put(s === '(' || s === ')' ? s : ` ${s} `)}>{s}</button>)}
        <Combo label="插入指标" placeholder="+ 插入指标" options={measureOpts(ds).filter(o => o.value !== k)} onChange={x => put(exprToText(x, ds))} />
      </div>
      {err && <p className="err">{err}{expr !== m.expr && '，先按改之前的公式算'}</p>}
    </div>
  );
}
