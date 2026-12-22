// 图表类型 → ECharts 配置生成函数。每个函数输入组件数据和主题色，输出配置、点击取值、按尺寸调整的部分。
import type { ChartInput, ChartSpec } from './base';
import { area, bar, combo, stack, trend, waterfall } from './cartesian';
import { funnel, gauge, heat, pie, radar, sankey, scatter, treemap } from './shapes';

export * from './base';
export const charts: Record<string, (x: ChartInput) => ChartSpec> = { trend, area, bar, stack, combo, waterfall, pie, treemap, funnel, gauge, scatter, heat, radar, sankey };
