// 渲染注册表：组件类型 → React 组件。接入方可用 registerRenderer 新增或替换。
import { useMemo } from 'react';
import { baseOption, charts, deepMerge, sizedText, type Box, type ChartSpec } from './charts';
import { EChart } from './EChart';
import { Cross, Detail, Goal, Kpi, Rank } from './html';
import type { Colors } from '../theme';
import type { RenderProps, RendererDef } from './types';
import { Text } from './text';
import { Web } from './web';

const merge = (a: Record<string, any>, b: Record<string, any>) => {
  const o = { ...a };
  for (const k in b) o[k] = a[k] && typeof a[k] === 'object' && !Array.isArray(a[k]) && b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) ? { ...a[k], ...b[k] } : b[k];
  return o;
};

/** 图表的完整配置：公共样式 + 图表配置，给了尺寸时再合并按尺寸计算的部分。测试和导出用它得到和页面上一样的配置 */
export function chartOption(spec: ChartSpec, C: Colors, box?: Box) {
  const o = merge(baseOption(C), spec.option);
  if (!box) return o;
  const x = spec.fit?.(box);
  return deepMerge(o, x ? deepMerge(sizedText(box), x) : sizedText(box));
}

/** 把一个 ECharts 配置生成函数包装成渲染组件 */
export function chartRenderer(build: (x: Parameters<(typeof charts)['bar']>[0]) => ChartSpec): RendererDef {
  function Chart(p: RenderProps) {
    const wKey = JSON.stringify(p.w);
    const spec = useMemo(() => build({ e: p.e, w: p.w, d: p.d, sel: p.sel, C: p.C, f: p.f }), [p.d, p.C, p.sel, wKey]); // eslint-disable-line react-hooks/exhaustive-deps
    const option = useMemo(() => chartOption(spec, p.C), [spec, p.C]);
    const onClick = (x: any) => {
      const hit = spec.pickOf(x), ev = x.event?.event as MouseEvent | undefined;
      if (hit && p.clickable) p.pick(hit.field, hit.value, ev ? { x: ev.clientX, y: ev.clientY } : { x: innerWidth / 2, y: innerHeight / 2 });
    };
    if (spec.empty) return <div className="none">{spec.empty}</div>;
    return <EChart option={option} fit={spec.fit} onClick={onClick} label={`${p.w.title}。可在“更多”菜单里查看数据`} regId={p.inDialog ? 'dlg' : p.w.id} />;
  }
  return { component: Chart, kind: 'chart', build };
}

export const renderers: Record<string, RendererDef> = {
  ...Object.fromEntries(Object.entries(charts).map(([k, b]) => [k, chartRenderer(b)])),
  kpi: { component: Kpi, kind: 'tiles' },
  rank: { component: Rank, kind: 'list' },
  goal: { component: Goal, kind: 'list' },
  cross: { component: Cross, kind: 'table' },
  detail: { component: Detail, kind: 'table' },
  text: { component: Text, kind: 'tiles' },
  web: { component: Web, kind: 'list' }
};

export function registerRenderer(type: string, def: RendererDef) { renderers[type] = def; }
