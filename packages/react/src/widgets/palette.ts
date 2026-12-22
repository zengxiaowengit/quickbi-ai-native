/**
 * 看板级配色：组件上没有固定颜色（style.colors）时，同一个看板里同一个指标、同一个维度取值在所有图表里颜色相同。
 *
 * - 指标：按在看板上第一次用颜色画出来的顺序（组件顺序，组件内按指标顺序，含页签）分配主题分类色。
 *   指标卡、散点、热力图、明细不占颜色；拆了系列的图按系列取值上色，也不占。
 * - 维度取值：数据集声明了取值的按声明顺序；没声明的按在这个看板上第一次画出来的顺序记下来，之后筛选、切换都不变。
 * - 一个图表里两个系列分到同一种颜色时（看板上的指标或取值超过 8 个），后一个顺延到这个图表还没用的颜色。
 * - 组件固定的颜色优先，只影响这个组件。
 * 颜色只是主题色的序号，深色、浅色主题各自取值；画细线用 C.t（浅色主题里琥珀、天蓝加深过），其余用 C.s。
 */
import type { Engine, WidgetDef } from '@anbi/core';
import type { Colors } from '../theme';

const SLOTS = 8;
/** 组件里用指标上色的部分：柱、线、排行榜和目标完成率的条、仪表盘的弧、交叉表的数据条 */
function coloredMeasures(w: WidgetDef): string[] {
  if (w.type === 'cross') return [w.bar ?? w.measures?.[0]].filter((m): m is string => !!m);
  if (!['bar', 'trend', 'area', 'combo', 'rank', 'goal', 'gauge'].includes(w.type) || w.series) return [];
  return [...(w.measures ?? []), ...(w.variants ?? []).flatMap(v => v.measures ?? [])];
}
const measureOrder = new WeakMap<object, string[]>();
const valueOrder = new WeakMap<Engine, Map<string, unknown[]>>();

function measureSlot(e: Engine, m: string): number {
  const b = e.board();
  let o = measureOrder.get(b);
  if (!o) measureOrder.set(b, (o = [...new Set(b.widgets.flatMap(coloredMeasures))]));
  const i = o.indexOf(m);
  // 还没放进看板的组件（编辑器预览）：排在看板已有指标之后
  return i >= 0 ? i : o.length;
}

function valueSlot(e: Engine, ds: string, field: string, v: unknown): number {
  let all = valueOrder.get(e);
  if (!all) valueOrder.set(e, (all = new Map()));
  const key = `${e.state.dash}\u0001${ds}\u0001${field}`;
  let o = all.get(key);
  if (!o) all.set(key, (o = [...(e.dataset(ds).dims[field]?.values ?? [])]));
  let i = o.indexOf(String(v));
  if (i < 0) { i = o.length; o.push(String(v)); }
  return i;
}

/** 一个图表里的各系列：固定颜色先占位，其余按看板序号取色，撞色时顺延 */
function resolve(w: WidgetDef | undefined, keys: unknown[], slot: (k: unknown) => number): number[] {
  const pins = keys.map(k => w?.style?.colors?.[String(k)]), used = new Set(pins.filter((p): p is number => !!p).map(p => p - 1));
  return keys.map((k, j) => {
    if (pins[j]) return pins[j]! - 1;
    let i = slot(k) % SLOTS;
    for (let n = 0; n < SLOTS && used.has(i); n++) i = (i + 1) % SLOTS;
    used.add(i);
    return i;
  });
}

/** 图表里各指标系列的颜色。line 为 true 时用细线版 */
export const measureColors = (e: Engine, C: Colors, w: WidgetDef | undefined, ms: string[], line = false) => resolve(w, ms, m => measureSlot(e, String(m))).map(i => (line ? C.t : C.s)[i]);
/** 图表里按某个维度取值分系列（堆积、面积、环图）时各取值的颜色 */
export const valueColors = (e: Engine, C: Colors, w: WidgetDef | undefined, field: string, vs: unknown[], line = false) => { const ds = e.dsOf(w).id; return resolve(w, vs, v => valueSlot(e, ds, field, v)).map(i => (line ? C.t : C.s)[i]); };
/** HTML 组件（排行榜、目标完成率、交叉表数据条）用的指标颜色：CSS 变量，跟着主题变 */
export const measureVar = (e: Engine, w: WidgetDef, m: string) => `var(--s${resolve(w, [m], x => measureSlot(e, String(x)))[0] + 1})`;
