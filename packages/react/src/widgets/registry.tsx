// 渲染注册表：组件类型 → React 组件。接入方可用 registerRenderer 新增或替换。
import { Suspense, useMemo } from 'react';
import { hasData } from '@anbi/core';
import { baseOption, charts, deepMerge, sizedText, type Box, type ChartInput, type ChartSpec } from './charts';
import { Notes } from './bits';
import { Kpi } from './kpi';
import { Goal, Rank } from './lists';
import { Cross, Detail } from './tables';
import { later } from '../load';
import type { Colors } from '../theme';
import type { RenderProps, RendererDef } from './types';
import { Text } from './text';
import { Web } from './web';

// ECharts 占下载量的一半：马上开始取，但不挡着外框和指标卡先显示
const part = import('./EChart'), EChart = later(() => part.then(m => m.EChart), () => <div className="none">图表没有加载出来，请刷新页面</div>);
part.catch(() => {});

/** 图表的完整配置：公共样式 + 图表配置，给了尺寸时再合并按尺寸计算的部分。测试和导出用它得到和页面上一样的配置 */
export function chartOption(spec: ChartSpec, C: Colors, box?: Box) {
  const o = deepMerge(baseOption(C), spec.option), { animationDuration, animationDurationUpdate } = o;
  // 环图、矩形树图自带 0.5–1.5 秒的动画，统一成公共样式里的时长
  o.series = o.series?.map((s: object) => ({ animationDuration, animationDurationUpdate, ...s }));
  if (!box) return o;
  const x = spec.fit?.(box);
  return deepMerge(o, x ? deepMerge(sizedText(box), x) : sizedText(box));
}

/** 把一个 ECharts 配置生成函数包装成渲染组件 */
export function chartRenderer(build: (x: ChartInput) => ChartSpec): RendererDef {
  function Chart(p: RenderProps) {
    const wKey = JSON.stringify(p.w), link = p.e.state.link;
    // 选中的不是图上的主维度（如在桑基图里点了第二层）时，不把其他图形变淡
    const sel = p.sel && link && link.field === (p.d.level ?? p.w.dims?.[0] ?? p.d.grain) ? p.sel : null;
    const spec = useMemo(() => build({ e: p.e, w: p.w, d: p.d, sel, C: p.C, f: p.f }), [p.d, p.C, sel, wKey]); // eslint-disable-line react-hooks/exhaustive-deps
    // 图形不能点时，鼠标移上去不变成手形
    const option = useMemo(() => { const o = chartOption(spec, p.C); return p.clickable || !o.series ? o : { ...o, series: o.series.map((s: object) => ({ ...s, cursor: 'default' })) }; }, [spec, p.C, p.clickable]);
    // 指标不能出数时，原因比“没有数据”有用
    if (spec.empty || (p.d.notes?.length && !hasData(p.d))) return <div className="none">{p.d.notes?.length ? p.d.notes.join('；') : spec.empty}</div>;
    const chart = (
      <Suspense fallback={<div className="plot" />}><EChart
        option={option} spec={spec} regId={p.inDialog ? 'dlg' : p.w.id} label={`${p.w.title}。${spec.nav ? '按左右方向键逐个查看，' : ''}在“更多”菜单里可以查看数据`}
        onPick={p.clickable ? (hit, at) => p.pick(hit.field, hit.value, at, hit) : undefined}
      /></Suspense>
    );
    return p.d.notes?.length ? <div className="noted"><div>{chart}</div><Notes d={p.d} /></div> : chart;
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
