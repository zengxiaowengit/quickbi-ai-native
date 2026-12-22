// 数据集面板的计算：改字段用途和编号、公式里的中文名和编号互换、试算、哪些图在用。都是纯函数，单独测试。
import { derived, exprRefs, fillDerived, parseExpr, refsOf, type Column, type Dataset, type DimDef, type Lineage, type MeasureDef, type Row } from '@anbi/core';

export type Role = 'dim' | 'measure' | '';
export interface FieldRow { key: string; role: Role; column: string; type?: string; info?: Column }
const NUM = /int|decimal|numeric|double|float|real/i;
export const keyOf = (column: string) => column.replace(/\W/g, '_').replace(/^(\d)/, 'f$1').slice(0, 32);
const cut = (s: string, n = 20) => s.slice(0, n);

/** 界面上的一行行字段：数据集里的在前，表里还没用到的列在后。比率和公式不是列，在“计算指标”里 */
export function fieldRows(ds: Dataset, cols: Column[]): FieldRow[] {
  const by = new Map(cols.map(c => [c.name.toLowerCase(), c])), row = (key: string, role: Role, column: string): FieldRow => { const info = by.get(column.toLowerCase()); return { key, role, column, info, type: info?.type }; };
  const used = [...Object.entries(ds.dims).map(([k, d]) => row(k, 'dim', d.column ?? k)), ...Object.entries(ds.measures).filter(([, m]) => !derived(m)).map(([k, m]) => row(k, 'measure', m.column ?? k))];
  const has = new Set([...used.map(r => r.column.toLowerCase()), ds.dateField.toLowerCase(), ds.timeField?.toLowerCase()]);
  return [...used, ...cols.filter(c => !has.has(c.name.toLowerCase())).map(c => row(keyOf(c.name), '', c.name))];
}

/** 改用途：维度、指标、不用。名称、说明带过去；指标默认求和，编码这类文字列默认计数 */
export function setRole(ds: Dataset, r: FieldRow, role: Role): Dataset {
  const old = r.role === 'dim' ? ds.dims[r.key] : ds.measures[r.key], label = old?.label ?? cut(r.info?.label ?? (r.info?.comment?.split(/[（(：:，,；;。\s]/)[0] || r.column)), desc = old?.desc ?? (r.info?.comment && r.info.comment !== label ? r.info.comment.slice(0, 200) : undefined);
  const x = drop(ds, r.key, r.role); if (!role) return x;
  let key = r.key; while (Object.hasOwn(x.dims, key) || Object.hasOwn(x.measures, key)) key += '_2';
  const base = { label, ...(key !== r.column && { column: r.column }), ...(desc && { desc }) }, values = r.info?.values?.map(v => v.label ?? v.value);
  if (role === 'dim') return { ...x, dims: { ...x.dims, [key]: { ...base, ...(r.type && NUM.test(r.type) && !values && { type: 'number' as const }), ...(r.info?.dict ? { dict: r.info.dict } : values?.length && { values, ...(r.info!.values!.some(v => v.label && v.label !== v.value) && { codes: Object.fromEntries(r.info!.values!.map(v => [v.value, v.label ?? v.value])) }) }) } } };
  return { ...x, measures: { ...x.measures, [key]: { ...base, ...(r.type && !NUM.test(r.type) && { agg: 'distinct' as const }), ...(r.info?.unit && { unit: r.info.unit.slice(0, 10) }), ...(r.info?.nature && { nature: r.info.nature }), ...(r.info?.additive === false && { additive: false }) } } };
}
/** 去掉一个字段，顺带清掉引用它的上级、粒度、明细列。用到它的公式留着，由校验说明 */
export function drop(ds: Dataset, key: string, role: Role): Dataset {
  if (!role) return ds;
  const { [key]: _d, ...dims } = ds.dims, { [key]: _m, ...measures } = ds.measures, list = (xs?: string[]) => { const n = xs?.filter(k => k !== key); return n?.length ? n : undefined; };
  const kept = Object.fromEntries(Object.entries(dims).map(([k, d]) => [k, d.parent === key && role === 'dim' ? { ...d, parent: undefined } : d]));
  return clean({ ...ds, dims: role === 'dim' ? kept : ds.dims, measures: role === 'measure' ? measures : ds.measures, grain: role === 'dim' ? list(ds.grain) : ds.grain, detail: list(ds.detail) });
}
/** 改字段编号，数据集里引用它的地方一起改 */
export function renameKey(ds: Dataset, from: string, to: string): Dataset {
  const re = (k: string) => (k === from ? to : k), list = (xs?: string[]) => xs?.map(re), move = <T extends DimDef | MeasureDef>(o: Record<string, T>, f: (v: T) => T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [re(k), f(k === from && !v.column && !derived(v as MeasureDef) ? { ...v, column: from } : k === from && v.column === to ? { ...v, column: undefined } : v)]));
  return clean({
    ...ds, grain: list(ds.grain), detail: list(ds.detail), dims: move(ds.dims, d => (d.parent ? { ...d, parent: re(d.parent) } : d)),
    measures: move(ds.measures, m => (m.ratio ? { ...m, ratio: [re(m.ratio[0]), re(m.ratio[1])] } : m.expr ? { ...m, expr: m.expr.replace(/[A-Za-z_]\w*/g, re) } : m))
  });
}
export const clean = (ds: Dataset): Dataset => JSON.parse(JSON.stringify(ds));
export const patchDim = (ds: Dataset, k: string, p: Partial<DimDef>): Dataset => clean({ ...ds, dims: { ...ds.dims, [k]: { ...ds.dims[k], ...p } } });
export const patchMeasure = (ds: Dataset, k: string, p: Partial<MeasureDef>): Dataset => clean({ ...ds, measures: { ...ds.measures, [k]: { ...ds.measures[k], ...p } } });

/** 两个版本的数据集差在哪，历史里显示 */
export function datasetDiff(a: Dataset, b: Dataset): string {
  const all = (d: Dataset): Record<string, DimDef | MeasureDef> => ({ ...d.dims, ...d.measures }), x = all(a), y = all(b), same = (p: unknown, q: unknown) => JSON.stringify(p) === JSON.stringify(q), names = (ks: string[], o: Record<string, { label: string }>) => ks.map(k => o[k].label).join('、');
  const add = Object.keys(y).filter(k => !x[k]), gone = Object.keys(x).filter(k => !y[k]), mod = Object.keys(y).filter(k => x[k] && !same(x[k], y[k])), { dims: _a, measures: _b, ...p } = a, { dims: _c, measures: _d, ...q } = b;
  return [add.length && `加了 ${names(add, y)}`, gone.length && `去掉了 ${names(gone, x)}`, mod.length && `改了 ${names(mod, y)}`, !same(p, q) && '改了来源或说明'].filter(Boolean).join('；');
}

// ———————————————————— 公式 ————————————————————

const single = (ds: Dataset, label: string) => Object.values(ds.measures).filter(m => m.label === label).length === 1;
/** 公式里的编号换成 [名称]，给人看 */
export const exprToText = (expr: string, ds: Dataset) => expr.replace(/[A-Za-z_]\w*/g, k => `[${ds.measures[k] && single(ds, ds.measures[k].label) ? ds.measures[k].label : k}]`);
/** 人写的公式换回编号。返回 [公式, 错误] */
export function textToExpr(text: string, ds: Dataset, self?: string): [string, string] {
  let miss = '';
  const expr = text.replace(/\[([^\]]*)\]/g, (_, n: string) => { const k = Object.hasOwn(ds.measures, n) ? n : Object.keys(ds.measures).find(x => ds.measures[x].label === n); if (!k) miss = `没有叫「${n}」的指标`; return k ?? '_'; }).replace(/×/g, '*').replace(/÷/g, '/').replace(/（/g, '(').replace(/）/g, ')').trim();
  if (miss) return [expr, miss];
  if (!expr) return ['', '点下面的指标开始写公式'];
  try {
    const refs = exprRefs(parseExpr(expr)), bad = refs.find(k => !Object.hasOwn(ds.measures, k)); if (!refs.length) return [expr, '至少要用到一个指标']; if (bad) return [expr, `没有叫「${bad}」的指标`];
    // 顺着引用往下找，不能绕回自己
    const loops = (k: string, seen: string[]): boolean => k === self || (!seen.includes(k) && !!ds.measures[k] && refsOf(ds.measures[k]).some(x => loops(x, [...seen, k])));
    if (self && refs.some(k => loops(k, []))) return [expr, '公式绕了一圈又用到自己'];
    return [expr, ''];
  } catch (e) { return [expr, (e as Error).message]; }
}
/** 用预览的几行试算一个指标，写公式时马上看到量级对不对 */
export function tryMeasure(ds: Dataset, k: string, rows: Row[]): number | null {
  const o: Row = {}, num = (r: Row, c: string) => (r[c] == null || r[c] === '' ? null : Number(r[c]));
  for (const [key, m] of Object.entries(ds.measures)) if (!derived(m)) {
    const c = m.column ?? key, raw = rows.map(r => r[c]).filter(v => v != null), v = rows.map(r => num(r, c)).filter((x): x is number => x != null && isFinite(x)), sum = v.reduce((a, b) => a + b, 0);
    o[key] = m.agg === 'count' ? raw.length : m.agg === 'distinct' ? new Set(raw).size : !v.length ? null : m.agg === 'max' ? Math.max(...v) : m.agg === 'min' ? Math.min(...v) : m.agg === 'avg' ? sum / v.length : sum;
  }
  fillDerived(ds, o);
  return (o[k] as number | null | undefined) ?? null;
}

// ———————————————————— 用在哪里 ————————————————————

export type BoardUse = Lineage['tables'][number]['datasets'][number]['boards'][number];
/** 一个 SQL 数据集会用到几张表，每张表下都列一遍看板，这里合成一份 */
export function boardsOf(l: Lineage | undefined): BoardUse[] {
  const out = new Map<string, BoardUse>();
  for (const b of l?.tables.flatMap(t => t.datasets).flatMap(d => d.boards) ?? []) {
    const old = out.get(b.id), more = <T extends { id: string; fields: string[] }>(a: T[], c: T[]) => { const m = new Map(a.map(x => [x.id, x])); for (const x of c) m.set(x.id, { ...x, fields: [...new Set([...(m.get(x.id)?.fields ?? []), ...x.fields])] }); return [...m.values()]; };
    out.set(b.id, old ? { ...b, widgets: more(old.widgets, b.widgets), controls: more(old.controls, b.controls) } : b);
  }
  return [...out.values()];
}
/** 字段被哪些图、哪些条件用到（用到公式指标的，也算用到公式里的每个指标） */
export const usesOf = (boards: BoardUse[], key: string): { board: string; title: string; name: string }[] =>
  boards.flatMap(b => [...b.widgets.filter(w => w.fields.includes(key)).map(w => w.title), ...b.controls.filter(c => c.fields.includes(key)).map(c => `查询条件「${c.label}」`)].map(name => ({ board: b.id, title: b.title, name })));
