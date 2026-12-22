// 选图：按用途分组，小图示加名称；每种都标出现在的字段合不合适。
import { useMemo, type CSSProperties } from 'react';
import type { Dataset, WidgetDef } from '@anbi/core';
import { TypeIcon } from '../../canvas/TypeIcon';
import { useEngine } from '../../context';
import { fitType, type Fit } from './model';

const ORDER = ['指标', '趋势', '比较', '构成', '关系', '表格', '内容'];
const MARK: Record<Fit['state'], string> = { ok: '合适', fill: '自动补字段', drop: '会去掉字段', no: '不能用' };

export function TypeGallery({ w, ds, onPick }: { w: WidgetDef; ds: Dataset; onPick(type: string): void }) {
  const e = useEngine(), fits = useMemo(() => Object.fromEntries(Object.keys(e.types).map(k => [k, fitType(w, k, e.types, ds)])), [e.types, w, ds]);
  const groups = [...new Set([...ORDER, ...Object.values(e.types).map(t => t.group ?? '其他')])].map(g => [g, Object.entries(e.types).filter(([, t]) => (t.group ?? '其他') === g)] as const).filter(([, ts]) => ts.length);
  return (
    <div className="we-types" role="radiogroup" aria-label="图的类型">
      {groups.map(([g, ts]) => (
        <div key={g} className="we-tg" style={{ '--n': Math.min(4, ts.length) } as CSSProperties}><b>{g}</b><div>
          {ts.map(([k, t]) => {
            const f = fits[k];
            return <button key={k} type="button" role="radio" aria-checked={w.type === k} disabled={f.state === 'no'} className={`we-type ${f.state}`} title={`${t.label}：${f.text}${t.hint ? `\n${t.hint}` : ''}`} onClick={() => onPick(k)}><TypeIcon type={k} /><span>{t.label}</span>{w.type !== k && f.state !== 'ok' && <small>{MARK[f.state]}</small>}</button>;
          })}
        </div></div>
      ))}
      <p className="we-n">换类型时，能用的字段和设置都会留着；虚线框的会先补上或去掉几个字段，换回来还在。</p>
    </div>
  );
}
