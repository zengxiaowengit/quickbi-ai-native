// 生产用的取数适配器：把结构化请求发给查询服务。前端从不发送 SQL。
// 查询服务契约（全部 POST JSON，返回 JSON；错误时返回 { message }，HTTP 状态码非 2xx）：
//   /date-range  { dataset, board? }             → { from, to, time? }
//   /values      { dataset, field, within?, board? } → { values: string[] }
//   /tree        { dataset, levels, board? }     → { nodes: string[][] }
//   /query       QueryRequest                    → { rows, sql?, notes? }
//   /detail      DetailRequest                   → { rows, total, sql? }
//   /scope       { dataset, board? }             → ScopeInfo（当前用户的数据权限说明）
//   /tables      { q }                           → { tables: TableInfo[] }（建数据集：找表）
//   /table       { name }                        → TableMeta（表详情）
//   /preview     { table? | sql? | dataset?, limit } → Preview（保存前看前几行）
//   /access      AccessRequest                   → AccessResult（申请数据权限）
// 浏览器断开连接（页面关了、条件变了）时，查询服务要停掉这次查询。
// 查询服务用当前登录用户的身份连接 StarRocks（行列权限由 SR 控制），按 Dataset 白名单校验字段后用 toSql() 生成 SQL。
import { httpClient, type HttpOptions } from './http';
import type { AccessResult, DataSource, DateInfo, DetailResult, Preview, QueryResult, ScopeInfo, TableInfo, TableMeta } from './types';

export type HttpSourceOptions = HttpOptions;

export function createHttpSource(o: HttpSourceOptions): DataSource {
  const h = httpClient(o), post = <T>(path: string, body: unknown, signal?: AbortSignal) => h.call<T>('POST', path, body, undefined, signal);
  return {
    dateRange: (dataset, board) => post<DateInfo>('/date-range', { dataset, board }),
    values: async (dataset, field, within, board) => (await post<{ values: string[] }>('/values', { dataset, field, within, board })).values,
    tree: async (dataset, levels, board) => (await post<{ nodes: string[][] }>('/tree', { dataset, levels, board })).nodes,
    query: (req, signal) => post<QueryResult>('/query', req, signal),
    detail: (req, signal) => post<DetailResult>('/detail', req, signal),
    scope: (dataset, board) => post<ScopeInfo>('/scope', { dataset, board }),
    tables: async q => (await post<{ tables: TableInfo[] }>('/tables', { q })).tables,
    table: name => post<TableMeta>('/table', { name }),
    preview: (o, limit) => post<Preview>('/preview', { ...o, limit }),
    requestAccess: r => post<AccessResult>('/access', r)
  };
}
