// 页面上的图表：不引入 ECharts 本身，看板外框和指标卡不用等它下载。
import type { ECharts } from 'echarts/core';
import { finite } from './base';

/** 页面上的图表实例，按组件 id 登记，导出图片时使用 */
export const chartInstances = new Map<string, ECharts>();

export interface Zoom { xAxisIndex?: unknown; startValue: number; endValue: number; zoomLock?: boolean }
/** 滚动、缩放过的位置保留下来：改变大小、刷新数据后不跳回开头。停在最后的，仍然停在最后。xn、yn 是横轴、纵轴的类别数 */
export function keepZoom(next: Zoom[], old: Zoom[], xn: number, yn: number): Zoom[] {
  return next.map(z => {
    const cur = old.find(o => (o.xAxisIndex == null) === (z.xAxisIndex == null)), n = z.xAxisIndex == null ? yn : xn;
    if (!cur || !finite(cur.startValue) || !finite(cur.endValue)) return z;
    const size = z.zoomLock ? z.endValue - z.startValue : Math.min(n - 1, cur.endValue - cur.startValue), from = cur.endValue >= n - 1 ? n - 1 - size : Math.max(0, Math.min(cur.startValue, n - 1 - size));
    return { ...z, startValue: from, endValue: from + size };
  });
}
