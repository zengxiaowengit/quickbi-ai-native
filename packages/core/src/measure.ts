// 指标的计算规则：怎么合并多行、怎么合并多天、能不能相加、由哪些指标算出来。
// SQL 生成、前端的小计和“其他”、校验都用这一份，保证各处算法一致。
import { evalExpr, exprRefs, parseExpr, type Expr } from './formula';
import type { Dataset, Filter, MeasureDef, Row, TimeAgg } from './types';

export const NATURE_NAME = { flow: '发生额', stock: '时点值', rate: '比率、价格' } as const;
export const TIME_AGG_NAME: Record<TimeAgg, string> = { sum: '合计', avg: '日均', end: '期末', begin: '期初', max: '最大', min: '最小', days: '天数' };
export const AGG_NAME = { sum: '求和', count: '计数', distinct: '去重计数', max: '最大', min: '最小', avg: '平均' } as const;

/** 由其他指标算出来的指标（比率、公式）的表达式；普通指标返回 null */
export function derived(m: MeasureDef | undefined): Expr | null {
  if (m?.ratio) return { op: '/', a: { ref: m.ratio[0] }, b: { ref: m.ratio[1] } };
  return m?.expr ? parseExpr(m.expr) : null;
}
/** 指标直接引用的其他指标 */
export const refsOf = (m: MeasureDef | undefined): string[] => { const e = derived(m); return e ? [...new Set(exprRefs(e))] : []; };
/** 指标用到的全部基础指标（递归展开公式），包含自己需要一起查的中间指标 */
export function expandMeasures(ds: Dataset, ks: string[]): string[] {
  const out = new Set<string>();
  const walk = (k: string, depth: number) => { if (depth < 8) refsOf(ds.measures[k]).forEach(x => walk(x, depth + 1)); out.add(k); };
  ks.forEach(k => walk(k, 0));
  return [...out];
}

/** 多天怎么合并 */
export const timeAggOf = (m: MeasureDef | undefined, over?: TimeAgg): TimeAgg => over ?? m?.time ?? (m?.nature === 'stock' || m?.nature === 'rate' ? 'end' : 'sum');
/** 已经查出来的多行能不能直接相加（同一段时间、不同类别） */
export function additive(m: MeasureDef | undefined): boolean {
  if (!m || derived(m)) return false;
  return m.additive ?? (m.nature !== 'rate' && (m.agg == null || m.agg === 'sum' || m.agg === 'count'));
}
/** 不同时间的数能不能相加：只有按合计合并的可加指标 */
export const additiveOverTime = (m: MeasureDef | undefined, over?: TimeAgg) => additive(m) && timeAggOf(m, over) === 'sum';

/** 表里已经算好、不能再加总的指标：查询把多行合成一行时返回原因，能出数时返回 null */
export function blockedReason(ds: Dataset, k: string, dims: string[], filters: Filter[]): string | null {
  const m = ds.measures[k];
  if (!m || derived(m) || m.agg === 'count' || m.agg === 'distinct' || m.agg === 'max' || m.agg === 'min' || m.agg === 'avg' || additive(m)) return null;
  const kind = m.nature === 'rate' ? '是比率或价格' : '是在表里算好的';
  if (!ds.grain) return `${m.label}${kind}，不能相加；数据集没有登记表的粒度，无法判断能不能出数`;
  const one = (f: string) => dims.includes(f) || filters.some(x => (x.op ?? 'in') === 'in' && x.field === f && x.values.length === 1);
  const lost = ds.grain.filter(f => !one(f));
  if (!lost.length) return null;
  return `${m.label}${kind}（按${ds.grain.map(f => ds.dims[f]?.label ?? f).join('、')}），不能把多个${lost.map(f => ds.dims[f]?.label ?? f).join('、')}加在一起，所以这里不出数`;
}

/** 合并多行（同一段时间、不同类别）：能加的相加，比率和公式重新计算，不能加的为空 */
export function sumRows(ds: Dataset, rows: Row[]): Row {
  const o: Row = {};
  const ks = Object.keys(ds.measures).filter(k => rows.some(r => k in r));
  for (const k of ks) if (!derived(ds.measures[k])) {
    if (rows.length === 1) o[k] = rows[0][k];
    else if (!additive(ds.measures[k])) o[k] = null;
    else o[k] = rows.every(r => r[k] == null) ? null : rows.reduce((s, r) => s + (r[k] ?? 0), 0);
  }
  fillDerived(ds, o);
  return o;
}
/** 用已有的基础指标补算比率和公式指标 */
export function fillDerived(ds: Dataset, row: Row) {
  const calc = (k: string, depth = 0): number | null | undefined => {
    const e = derived(ds.measures[k]);
    if (!e || depth > 8) return row[k];
    if (exprRefs(e).some(x => calc(x, depth + 1) === undefined)) return undefined;
    return evalExpr(e, x => calc(x, depth + 1));
  };
  for (const k of Object.keys(ds.measures)) if (derived(ds.measures[k])) { const v = calc(k); if (v !== undefined) row[k] = v; }
}
