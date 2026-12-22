import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, GaugeChart, HeatmapChart, LineChart, PieChart, RadarChart, SankeyChart, ScatterChart, TreemapChart } from 'echarts/charts';
import { DataZoomInsideComponent, DataZoomSliderComponent, GraphicComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, RadarComponent, TitleComponent, TooltipComponent, VisualMapComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import type { Anchor } from '../context';
import { deepMerge, sizedText, type Box, type ChartSpec, type Pick } from './base';

echarts.use([
  BarChart, CustomChart, GaugeChart, HeatmapChart, LineChart, PieChart, RadarChart, SankeyChart, ScatterChart, TreemapChart,
  DataZoomInsideComponent, DataZoomSliderComponent, GraphicComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, RadarComponent, TitleComponent, TooltipComponent, VisualMapComponent, LabelLayout, CanvasRenderer
]);

/** 页面上的图表实例，按组件 id 登记，导出图片时使用 */
export const chartInstances = new Map<string, echarts.ECharts>();

interface Zoom { xAxisIndex?: unknown; startValue: number; endValue: number; zoomLock?: boolean }
/** 滚动、缩放过的位置保留下来：改变大小、刷新数据后不跳回开头。停在最后的，仍然停在最后。xn、yn 是横轴、纵轴的类别数 */
export function keepZoom(next: Zoom[], old: Zoom[], xn: number, yn: number): Zoom[] {
  return next.map(z => {
    const cur = old.find(o => (o.xAxisIndex == null) === (z.xAxisIndex == null)), n = z.xAxisIndex == null ? yn : xn;
    if (!cur || !finite(cur.startValue) || !finite(cur.endValue)) return z;
    const size = z.zoomLock ? z.endValue - z.startValue : Math.min(n - 1, cur.endValue - cur.startValue), from = cur.endValue >= n - 1 ? n - 1 - size : Math.max(0, Math.min(cur.startValue, n - 1 - size));
    return { ...z, startValue: from, endValue: from + size };
  });
}
const finite = (v: unknown): v is number => typeof v === 'number' && isFinite(v);
/** 类别轴：竖向柱是横轴，横向柱是纵轴 */
const catOf = (o: Record<string, any>): { key: 'xAxisIndex' | 'yAxisIndex'; data: unknown[] } | null => {
  for (const [k, key] of [['xAxis', 'xAxisIndex'], ['yAxis', 'yAxisIndex']] as const) if (o[k]?.type === 'category') return { key, data: o[k].data };
  return null;
};

/** 上一次动画还没放完就更新时，先让它直接到终点：不做动画的更新不会停下正在放的动画，折线会留下旧的线（ECharts 6.1） */
const settle = (c: echarts.ECharts) => c.getZr().storage.traverse(el => { for (const s of ['enter', 'update']) el.stopAnimation(s, true); });

/**
 * spec.fit：按图表实际尺寸补充配置（滚动条、标签宽度、格子大小等），首次绘制和每次改变大小时调用。
 * 入场动画只在第一次画的时候有；改变大小时只合并 fit 的结果，并且关掉动画，图形不会重新长出来。
 * 键盘：图表可以用 Tab 选中，左右键逐个查看数值，回车等于点击。
 */
export function EChart({ option, spec, onPick, label, regId }: { option: Record<string, any>; spec: ChartSpec; /** 不传表示图形不能点 */ onPick?(hit: NonNullable<Pick>, at: Anchor): void; label: string; regId?: string }) {
  const ref = useRef<HTMLDivElement>(null), inst = useRef<echarts.ECharts | null>(null), now = useRef({ option, spec, onPick }), at = useRef(-1), shown = useRef(''), [say, setSay] = useState('');
  now.current = { option, spec, onPick };
  const box = (): Box | null => { const el = ref.current; return el && el.clientWidth > 0 && el.clientHeight > 0 ? { width: el.clientWidth, height: el.clientHeight } : null; };
  // 按尺寸补充的配置：字号（sizedText）+ 图表自己的 fit。keep 为 true 时保留滚动位置
  const sized = (c: echarts.ECharts, b: Box, keep: boolean): Record<string, any> => {
    const x = now.current.spec.fit?.(b), o = x ? deepMerge(sizedText(b), x) : sizedText(b), all = now.current.option;
    return keep && o.dataZoom?.length ? { ...o, dataZoom: keepZoom(o.dataZoom, (c.getOption() as any)?.dataZoom ?? [], all.xAxis?.data?.length ?? 0, all.yAxis?.data?.length ?? 0) } : o;
  };
  const draw = (c: echarts.ECharts, first = false) => {
    if (!first) settle(c);
    const o = now.current.option, b = box(), cats = catOf(o)?.data.join('\u0001') ?? '';
    c.setOption(b ? deepMerge(o, sized(c, b, !first && cats === shown.current)) : o, true);
    shown.current = cats;
  };
  useEffect(() => {
    const el = ref.current!, c = echarts.init(el);
    let used: unknown = null, size = `${el.clientWidth}x${el.clientHeight}`;
    inst.current = c;
    draw(c, true);
    const fire = (hit: Pick, ev: MouseEvent | undefined) => { if (hit) now.current.onPick?.(hit, ev ? { x: ev.clientX, y: ev.clientY } : el); };
    c.on('click', (p: any) => { const hit = now.current.spec.pickOf(p); if (hit) { used = p.event?.event; fire(hit, p.event?.event); } });
    // 没点中图形、但点在绘图区里：取最近的那个类别，不用正好点中一条细线
    const near = (x: number, y: number) => {
      const k = now.current.spec.pickAt && catOf(now.current.option);
      if (!k || !c.containPixel('grid', [x, y])) return null;
      const [a, b] = c.convertFromPixel('grid', [x, y]) as number[], i = Math.round(k.key === 'xAxisIndex' ? a : b);
      return now.current.spec.pickAt!(Math.max(0, Math.min(k.data.length - 1, i)));
    };
    c.getZr().on('click', (z: any) => { if (z.event !== used) fire(near(z.offsetX, z.offsetY), z.event); used = null; });
    c.getZr().on('mousemove', (z: any) => { if (now.current.onPick && now.current.spec.pickAt && c.containPixel('grid', [z.offsetX, z.offsetY])) c.getZr().setCursorStyle('pointer'); });
    const ro = new ResizeObserver(() => {
      const b = box(), s = b ? `${b.width}x${b.height}` : '';
      // 刚开始监听时会先回调一次，尺寸没变就不用动
      if (!b || s === size) return;
      size = s;
      c.resize({ silent: true });
      settle(c);
      c.setOption({ ...sized(c, b, true), animation: false }, { replaceMerge: ['dataZoom'] });
    });
    ro.observe(el);
    if (regId) chartInstances.set(regId, c);
    return () => { ro.disconnect(); c.dispose(); inst.current = null; if (regId && chartInstances.get(regId) === c) chartInstances.delete(regId); };
  }, [regId]); // eslint-disable-line react-hooks/exhaustive-deps
  const drawn = useRef(false);
  useEffect(() => { if (drawn.current && inst.current) draw(inst.current); drawn.current = true; at.current = -1; }, [option]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 键盘查看第 i 个：显示它的提示框，并念出来 */
  const show = (i: number) => {
    const c = inst.current!, k = spec.pickAt ? catOf(option) : null;
    at.current = i;
    if (!k) { c.dispatchAction({ type: 'downplay', seriesIndex: 0 }); c.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: i }); c.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: i }); }
    else {
      const z = (c.getOption() as any).dataZoom?.[0] as Zoom | undefined, size = z ? z.endValue - z.startValue : 0;
      if (z && (i < z.startValue || i > z.endValue)) { const from = Math.max(0, Math.min(k.data.length - 1 - size, i < z.startValue ? i : i - size)); c.dispatchAction({ type: 'dataZoom', startValue: from, endValue: from + size }); }
      const p = c.convertToPixel({ [k.key]: 0 }, i) as unknown as number, b = box()!;
      c.dispatchAction({ type: 'showTip', ...(k.key === 'xAxisIndex' ? { x: p, y: b.height / 2 } : { x: b.width / 2, y: p }) });
    }
    setSay(spec.nav!.text(i));
  };
  const onKey = (ev: KeyboardEvent) => {
    const n = spec.nav?.n ?? 0, step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key], i = at.current;
    if (!n) return;
    if (step) show(i < 0 ? (step > 0 ? 0 : n - 1) : Math.max(0, Math.min(n - 1, i + step)));
    else if (ev.key === 'Home' || ev.key === 'End') show(ev.key === 'Home' ? 0 : n - 1);
    else if (ev.key === 'Escape' && i >= 0) { at.current = -1; inst.current?.dispatchAction({ type: 'hideTip' }); }
    else if (ev.key === 'Enter' && i >= 0 && onPick) { const hit = spec.pickAt ? spec.pickAt(i) : spec.pickOf({ componentType: 'series', seriesType: option.series?.[0]?.type, seriesIndex: 0, dataIndex: i, data: option.series?.[0]?.data?.[i] }); if (hit) onPick(hit, ref.current!); }
    else return;
    ev.preventDefault();
  };
  const leave = () => { if (at.current < 0) return; at.current = -1; inst.current?.dispatchAction({ type: 'hideTip' }); inst.current?.dispatchAction({ type: 'downplay', seriesIndex: 0 }); setSay(''); };
  return (
    <>
      <div className="plot" ref={ref} role="img" aria-label={label} tabIndex={spec.nav ? 0 : undefined} onKeyDown={onKey} onBlur={leave} />
      <span className="unseen" aria-live="polite">{say}</span>
    </>
  );
}
