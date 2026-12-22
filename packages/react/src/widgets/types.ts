import type { ComponentType } from 'react';
import type { Engine, Fmt, WidgetData, WidgetDef } from '@anbi/core';
import type { Anchor } from '../context';
import type { Colors } from '../theme';
import type { ChartInput, ChartSpec } from './charts';

/** 点中的维度取值。时间写数据里的原值，如 { field: 'month', value: '2026-06' } */
export interface Cell { field: string; value: string }
/**
 * 点中的一个图形。field、value 是联动、下钻用的那一个取值；
 * where 是这个数字的全部维度取值（如 区域=华东 且 渠道=线上），measure 是它的指标，看明细时用
 */
export interface Hit extends Cell { where: Cell[]; measure?: string }

export interface RenderProps {
  e: Engine;
  /** 已套用页签的组件定义 */
  w: WidgetDef;
  d: WidgetData;
  /** 本组件作为联动源时选中的值 */
  sel: string | null;
  /** 组件配置了联动 / 下钻 / 跳转，图形可以点 */
  clickable: boolean;
  /** 点击了某个维度取值。hit 是点中的图形的全部信息，菜单里的“看明细”用 */
  pick(field: string, value: string, at: Anchor, hit?: Hit): void;
  /** 看一个数的明细。有它时，表格里的数字、指标卡的数值可以点；where 是这个数的维度取值，合计为空数组 */
  detail?(where: Cell[], measure: string | undefined, at: Anchor): void;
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
