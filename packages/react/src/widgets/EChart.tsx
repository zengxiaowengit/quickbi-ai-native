import { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, HeatmapChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { DataZoomSliderComponent, GraphicComponent, GridComponent, LegendComponent, MarkLineComponent, TitleComponent, TooltipComponent, VisualMapComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import { deepMerge, sizedText, type Box } from './charts';

echarts.use([BarChart, HeatmapChart, LineChart, PieChart, ScatterChart, DataZoomSliderComponent, GraphicComponent, GridComponent, LegendComponent, MarkLineComponent, TitleComponent, TooltipComponent, VisualMapComponent, LabelLayout, CanvasRenderer]);

/** 页面上的图表实例，按组件 id 登记，导出图片时使用 */
export const chartInstances = new Map<string, echarts.ECharts>();

/**
 * fit：按图表实际尺寸补充配置（滚动条、标签宽度、格子大小等），首次绘制和每次改变大小时调用。
 * 改变大小时只合并 fit 的结果，不重绘整张图，不会重放动画
 */
export function EChart({ option, fit, onClick, label, regId }: { option: Record<string, any>; fit?(box: Box): Record<string, any>; onClick?(p: any): void; label: string; regId?: string }) {
  const ref = useRef<HTMLDivElement>(null), inst = useRef<echarts.ECharts | null>(null), click = useRef(onClick), opt = useRef(option), fitRef = useRef(fit);
  click.current = onClick;
  opt.current = option;
  fitRef.current = fit;
  const box = (): Box | null => { const el = ref.current; return el && el.clientWidth > 0 && el.clientHeight > 0 ? { width: el.clientWidth, height: el.clientHeight } : null; };
  // 按尺寸补充的配置：字号（sizedText）+ 图表自己的 fit
  const sized = (b: Box) => { const x = fitRef.current?.(b); return x ? deepMerge(sizedText(b), x) : sizedText(b); };
  const full = () => { const b = box(); return b ? deepMerge(opt.current, sized(b)) : opt.current; };
  useEffect(() => {
    const el = ref.current!, c = echarts.init(el);
    inst.current = c;
    c.setOption(full(), true);
    c.on('click', p => click.current?.(p));
    let last = '';
    const ro = new ResizeObserver(() => {
      c.resize();
      const b = box(), x = b && sized(b);
      // fit 结果里的函数（如按尺寸摆放标签）随尺寸变化，比较时用尺寸代替
      const s = x ? JSON.stringify(x, (_, v) => (typeof v === 'function' ? `${b!.width}x${b!.height}` : v)) : '';
      if (x && s !== last) c.setOption(x, { replaceMerge: ['dataZoom'] });
      last = s;
    });
    ro.observe(el);
    if (regId) chartInstances.set(regId, c);
    return () => { ro.disconnect(); c.dispose(); inst.current = null; if (regId && chartInstances.get(regId) === c) chartInstances.delete(regId); };
  }, [regId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { inst.current?.setOption(full(), true); }, [option]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="plot" ref={ref} role="img" aria-label={label} />;
}
