// 查询服务端使用：在拼 SQL 之前，按 Dataset 白名单校验前端发来的请求。
import { derived, TIME_AGG_NAME } from './measure';
import type { Dataset, DetailRequest, Filter, QueryRequest } from './types';
import { fail, isDate } from './util';
import { dimsOf } from './validate';

const num = (v: unknown) => v == null || (typeof v === 'number' && isFinite(v));
const strs = (v: unknown, max = 1000): v is string[] => Array.isArray(v) && v.length <= max && v.every(x => typeof x === 'string');

/** 校验并规整一个筛选条件。measures 为 true 时允许按指标筛选 */
export function validateFilter(ds: Dataset, f: Filter, measures = false): Filter {
  const dims = dimsOf(ds), op = f?.op ?? 'in';
  if (op === 'tree') {
    if (!Array.isArray(f.levels) || !f.levels.length || f.levels.some(l => !Object.hasOwn(ds.dims, l))) fail('树形筛选的 levels 应为维度数组');
    if (!Array.isArray(f.paths) || f.paths.length > 1000 || f.paths.some(p => !strs(p) || !p.length || p.length > f.levels!.length)) fail('树形筛选的 paths 应为不超过 1000 个节点路径');
    return { field: f.levels[0], values: [], op, levels: f.levels, paths: f.paths };
  }
  const isM = Object.hasOwn(ds.measures, f?.field ?? '');
  if (!(isM && measures) && !Object.hasOwn(dims, f?.field ?? '')) fail(`没有维度 ${f?.field}`);
  if (op === 'range') {
    if (!num(f.min) || !num(f.max)) fail('数值范围的 min、max 应为数字');
    return { field: f.field, values: [], op, ...(f.min != null && { min: f.min }), ...(f.max != null && { max: f.max }) };
  }
  if (isM) fail(`${ds.measures[f.field].label}是指标，只能按数值范围筛选`);
  if (!['in', 'not', 'contains'].includes(op)) fail(`筛选方式 ${op} 不支持`);
  if (!strs(f.values)) fail('筛选取值应为不超过 1000 个的字符串数组');
  return { field: f.field, values: f.values, ...(op !== 'in' && { op }) };
}

export function validateQuery(ds: Dataset, r: QueryRequest, maxLimit = 5000): QueryRequest {
  if (!r || r.dataset !== ds.id) fail('数据集不匹配');
  const known = dimsOf(ds), dims = Array.isArray(r.dims) ? r.dims : fail('dims 应为数组');
  const ms = Array.isArray(r.measures) && r.measures.length ? r.measures : fail('至少一个指标');
  for (const d of dims) if (!Object.hasOwn(known, d)) fail(`没有维度 ${d}`);
  for (const m of ms) if (!Object.hasOwn(ds.measures, m)) fail(`没有指标 ${m}`);
  if (!isDate(r.range?.from) || !isDate(r.range?.to) || r.range.from > r.range.to) fail('日期区间不正确');
  const filters = (Array.isArray(r.filters) ? r.filters : fail('filters 应为数组')).map(f => validateFilter(ds, f));
  let having: QueryRequest['having'];
  if (r.having?.filters?.length) {
    const by = r.having.by;
    if (!Array.isArray(by) || !by.length || by.some(d => !Object.hasOwn(known, d))) fail('having.by 应为维度数组');
    having = { by, filters: r.having.filters.map(f => (Object.hasOwn(ds.measures, f?.field ?? '') ? validateFilter(ds, f, true) : fail(`没有指标 ${f?.field}`))) };
  }
  const time: NonNullable<QueryRequest['time']> = {};
  for (const [k, v] of Object.entries(r.time ?? {})) {
    if (!Object.hasOwn(ds.measures, k)) fail(`没有指标 ${k}`);
    if (!Object.hasOwn(TIME_AGG_NAME, v)) fail(`多天的合并方式只能是 ${Object.keys(TIME_AGG_NAME).join('、')}`);
    time[k] = v;
  }
  if (r.until != null && !(ds.timeField && /^\d\d:\d\d$/.test(r.until))) fail('until 只用于有时间列的数据集，应为 HH:MM');
  if (r.sort && (![...dims, ...ms].includes(r.sort.key) || typeof r.sort.desc !== 'boolean')) fail('排序字段不正确');
  const limit = r.limit == null ? maxLimit : Number.isInteger(r.limit) && r.limit > 0 ? Math.min(r.limit, maxLimit) : fail('limit 不正确');
  return {
    dataset: ds.id, dims, measures: ms, range: { from: r.range.from, to: r.range.to }, filters, sort: r.sort, limit,
    ...(having && { having }), ...(r.until && { until: r.until }), ...(Object.keys(time).length && { time }), ...(typeof r.board === 'string' && { board: r.board }), ...(r.mine === true && { mine: true as const }), ...(typeof r.widget === 'string' && { widget: r.widget }), ...(typeof r.maxAge === 'number' && r.maxAge >= 0 && { maxAge: r.maxAge })
  };
}

export function validateDetail(ds: Dataset, r: DetailRequest, maxLimit = 50_000): DetailRequest {
  const q = validateQuery(ds, { ...r, limit: undefined, measures: r.measures?.length ? r.measures : [Object.keys(ds.measures)[0]] }, maxLimit);
  if (r.measures?.some(m => derived(ds.measures[m]))) fail('明细不能查比率和公式指标');
  if (!Number.isInteger(r.offset) || r.offset < 0 || !Number.isInteger(r.limit) || r.limit < 1) fail('分页参数不正确');
  return { ...q, measures: r.measures ?? [], offset: r.offset, limit: Math.min(r.limit, maxLimit) };
}
