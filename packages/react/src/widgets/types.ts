import type { ComponentType } from 'react';
import type { Engine, Fmt, WidgetData, WidgetDef } from '@anbi/core';
import type { Anchor } from '../context';
import type { Colors } from '../theme';
import type { ChartInput, ChartSpec } from './charts';

export interface RenderProps {
  e: Engine;
  /** 已套用页签的组件定义 */
  w: WidgetDef;
  d: WidgetData;
  /** 本组件作为联动源时选中的值 */
  sel: string | null;
  /** 组件配置了联动 / 下钻 / 跳转，图形可以点 */
  clickable: boolean;
  /** 点击了某个维度取值 */
  pick(field: string, value: string, at: Anchor): void;
  C: Colors;
  /** 套用了组件数值格式的格式化函数 */
  f: Fmt;
  inDialog?: boolean;
}

/** chart：画布图表（可导出图片、放大）；list：固定高度的列表；table：表格；tiles：指标卡 */
export interface RendererDef {
  component: ComponentType<RenderProps>;
  kind: 'chart' | 'list' | 'table' | 'tiles';
  /** ECharts 图表的配置生成函数：打印和导出图片时按纸张大小重新画，不截屏幕上的图 */
  build?(x: ChartInput): ChartSpec;
}
