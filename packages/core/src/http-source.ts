// 生产用的取数适配器：把结构化请求发给查询服务。前端从不发送 SQL。
// 查询服务契约（全部 POST JSON，返回 JSON；错误时返回 { message }，HTTP 状态码非 2xx）：
//   下面的 via 是 { board?, mine? }：来自哪个看板；空间超管预览时按自己的权限看
//   /date-range  { dataset, …via }               → { from, to, time? }
//   /values      { dataset, field, within?, …via }  → { values: string[] }
//   /tree        { dataset, levels, …via }       → { nodes: string[][] }
//   /query       QueryRequest                    → { rows, sql?, notes? }
//   /detail      DetailRequest                   → { rows, total, sql? }
//   /scope       { dataset, …via }               → ScopeInfo（当前用户能看的范围）
//   /tables      { q }                           → { tables: TableInfo[] }（建数据集：找表）
//   /table       { name }                        → TableMeta（表详情）
//   /preview     { table? | sql? | dataset?, limit } → Preview（保存前看前几行）
//   /access      AccessRequest                   → AccessResult（申请数据权限）
// 浏览器断开连接（页面关了、条件变了）时，查询服务要停掉这次查询。
// 查询服务按登录的人判断能不能看、用哪个账号、加什么条件；字段按 Dataset 校验后用 toSql() 生成 SQL。账号和条件不由页面传。
import { httpClient, type HttpOptions } from './http';
import type { AccessResult, DataSource, DateInfo, DetailResult, Preview, QueryResult, ScopeInfo, TableInfo, TableMeta } from './types';

type HttpSourceOptions = HttpOptions;

export function createHttpSource(o: HttpSourceOptions): DataSource {
  const h = httpClient(o), post = <T>(path: string, body: unknown, signal?: AbortSignal) => h.call<T>('POST', path, body, undefined, signal);
  return {
    dateRange: (dataset, via) => post<DateInfo>('/date-range', { dataset, ...via }),
    values: async (dataset, field, within, via) => (await post<{ values: string[] }>('/values', { dataset, field, within, ...via })).values,
    tree: async (dataset, levels, via) => (await post<{ nodes: string[][] }>('/tree', { dataset, levels, ...via })).nodes,
    query: (req, signal) => post<QueryResult>('/query', req, signal),
    detail: (req, signal) => post<DetailResult>('/detail', req, signal),
    scope: (dataset, via) => post<ScopeInfo>('/scope', { dataset, ...via }),
    tables: async q => (await post<{ tables: TableInfo[] }>('/tables', { q })).tables,
    table: name => post<TableMeta>('/table', { name }),
    preview: (o, limit) => post<Preview>('/preview', { ...o, limit }),
    requestAccess: r => post<AccessResult>('/access', r)
  };
}
