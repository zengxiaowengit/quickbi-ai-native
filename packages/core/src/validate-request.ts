// 查询服务端使用：在拼 SQL 之前，按 Dataset 白名单校验前端发来的请求。
import type { Dataset, DetailRequest, QueryRequest } from './types';
import { fail, isDate } from './util';

const TIME = ['day', 'week', 'month'];

export function validateQuery(ds: Dataset, r: QueryRequest, maxLimit = 5000): QueryRequest {
  if (!r || r.dataset !== ds.id) fail('数据集不匹配');
  const dims = Array.isArray(r.dims) ? r.dims : fail('dims 应为数组');
  const ms = Array.isArray(r.measures) && r.measures.length ? r.measures : fail('至少一个指标');
  for (const d of dims) if (!ds.dims[d] && !TIME.includes(d)) fail(`没有维度 ${d}`);
  for (const m of ms) if (!ds.measures[m]) fail(`没有指标 ${m}`);
  if (!isDate(r.range?.from) || !isDate(r.range?.to) || r.range.from > r.range.to) fail('日期区间不正确');
  const filters = (Array.isArray(r.filters) ? r.filters : fail('filters 应为数组')).map(f => {
    if (!ds.dims[f?.field] && !TIME.includes(f?.field)) fail(`没有维度 ${f?.field}`);
    if (!Array.isArray(f.values) || f.values.length > 1000 || f.values.some(v => typeof v !== 'string')) fail('筛选取值应为不超过 1000 个的字符串数组');
    return { field: f.field, values: f.values };
  });
  if (r.sort && (![...dims, ...ms].includes(r.sort.key) || typeof r.sort.desc !== 'boolean')) fail('排序字段不正确');
  const limit = r.limit == null ? maxLimit : Number.isInteger(r.limit) && r.limit > 0 ? Math.min(r.limit, maxLimit) : fail('limit 不正确');
  return { dataset: ds.id, dims, measures: ms, range: { from: r.range.from, to: r.range.to }, filters, sort: r.sort, limit };
}

export function validateDetail(ds: Dataset, r: DetailRequest, maxLimit = 50_000): DetailRequest {
  const q = validateQuery(ds, { ...r, limit: undefined }, maxLimit);
  if (q.measures.some(m => ds.measures[m].ratio)) fail('明细不能查比率指标');
  if (!Number.isInteger(r.offset) || r.offset < 0 || !Number.isInteger(r.limit) || r.limit < 1) fail('分页参数不正确');
  return { ...q, offset: r.offset, limit: Math.min(r.limit, maxLimit) };
}
