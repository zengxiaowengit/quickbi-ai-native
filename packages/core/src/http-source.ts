// 生产用的取数适配器：把结构化请求发给查询服务。前端从不发送 SQL。
// 查询服务契约（全部 POST JSON，返回 JSON；错误时返回 { message }，HTTP 状态码非 2xx）：
//   /date-range  { dataset }                     → { from, to }
//   /values      { dataset, field }              → { values: string[] }
//   /query       QueryRequest                    → { rows, sql? }
//   /detail      DetailRequest                   → { rows, total, sql? }
//   /columns     { table }                       → { columns: Column[] }（可选，建数据集时列出物理字段）
// 查询服务用当前登录用户的身份连接 StarRocks（行列权限由 SR 控制），按 Dataset 白名单校验字段后用 toSql() 生成 SQL。
import { httpClient, type HttpOptions } from './http';
import type { Column, DataSource, DetailRequest, DetailResult, QueryRequest, QueryResult } from './types';

export type HttpSourceOptions = HttpOptions;

export function createHttpSource(o: HttpSourceOptions): DataSource {
  const h = httpClient(o), post = <T>(path: string, body: unknown) => h.call<T>('POST', path, body);
  return {
    dateRange: dataset => post('/date-range', { dataset }),
    values: async (dataset, field) => (await post<{ values: string[] }>('/values', { dataset, field })).values,
    query: (req: QueryRequest) => post<QueryResult>('/query', req),
    detail: (req: DetailRequest) => post<DetailResult>('/detail', req),
    columns: async table => (await post<{ columns: Column[] }>('/columns', { table })).columns
  };
}
