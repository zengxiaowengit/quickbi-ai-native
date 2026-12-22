// 组件说明（describe_widget）：每种组件要几个维度和指标、能用哪些属性和样式、一个照着就能用的例子。
// 从组件注册表和组件的参数结构生成：接入方注册了新组件、内核加了新属性，说明自动跟着变，不用另外维护一份。
import type { Schema } from '../schema';
import { sampleWidget } from '../templates';
import type { Dataset } from '../types';
import type { WidgetType } from '../widgets';
import { WIDGET } from './shared';

const is = (...ks: string[]) => (type: string) => ks.includes(type);
/** 只有部分组件能用的属性。没列在这里的（h、link、filters……）查数据的组件都能用 */
const ONLY: Record<string, (type: string, t: WidgetType) => boolean> = {
  dims: (_, t) => !!t.dims, series: (_, t) => !!(t.series || t.split), cols: is('cross'), bar: is('cross'), subtotal: is('cross'), collapse: is('cross'), freeze: is('cross', 'detail'),
  drill: is('bar', 'combo', 'stack', 'pie', 'rank', 'scatter'), top: (_, t) => !!t.top, other: is('bar', 'combo', 'stack', 'rank'), target: is('goal', 'gauge'), growth: is('goal', 'gauge'), lastYear: is('trend'), lines: is('combo'), right: is('combo'),
  percent: is('stack', 'area'), horizontal: is('bar', 'stack'), rose: is('pie'), grain: (_, t) => !!t.grain, tips: (_, t) => !!t.tips, calc: (_, t) => !!t.calc?.length, text: is('text'), url: is('web')
};
/** 每种组件都一样的属性，只在说明的开头写一次 */
const COMMON = ['id', 'title', 'dataset', 'tab', 'w', 'h', 'x', 'y', 'filters', 'range', 'time', 'link', 'jump', 'href', 'sort', 'variants'];
const COMMON_STYLE = ['note', 'names', 'formats', 'look'];
const props = WIDGET.properties!, styles = props.style.properties!, text = (s: Schema) => s.description ?? '';
const span = ([a, b]: [number, number]) => (a === b ? `${a}` : `${a}–${b}`);

const needs = (t: WidgetType) => (t.still ? '不查数据' : [t.dims ? `${span(t.dims)} 个维度` : '', `${span(t.measures)} 个指标`, t.series ? '必须有 series' : t.split ? '可以有 series（此时 1 个指标）' : '', t.time ? '维度可以是时间' : t.grain ? '自动按时间看，时间不用写进 dims' : ''].filter(Boolean).join('，'));
/** 全部类型各一行，用来选图 */
export const widgetList = (types: Record<string, WidgetType>) => Object.fromEntries(Object.entries(types).map(([k, t]) => [k, `${t.label}：${needs(t)}。${t.hint ?? ''}`]));
/** 所有组件通用的属性 */
export const widgetCommon = () => ({ ...Object.fromEntries(COMMON.map(k => [k, text(props[k])])), style: Object.fromEntries(COMMON_STYLE.map(k => [k, text(styles[k])])) });
/** 一种组件的完整说明。example 按给的数据集填好字段；字段不够画这种图时说明原因 */
export function widgetDoc(type: string, t: WidgetType, ds: Dataset | null) {
  const own = Object.keys(props).filter(k => ONLY[k]?.(type, t) && k !== 'dims' && k !== 'calc'), ex = ds && sampleWidget(type, ds);
  return {
    label: t.label, needs: needs(t), ...(t.hint && { hint: t.hint }),
    ...(own.length && { props: Object.fromEntries(own.map(k => [k, text(props[k])])) }),
    ...(t.styles?.length && { style: Object.fromEntries(t.styles.map(k => [k, text(styles[k])])) }),
    ...(t.calc?.length && { calc: `[{ fn, m?, n? }]，fn 可用 ${t.calc.join('、')}；m 省略为全部指标` }),
    ...(ex ? { example: ex } : ds ? { example: null, why: `数据集「${ds.title}」的字段不够画这种图` } : {})
  };
}
