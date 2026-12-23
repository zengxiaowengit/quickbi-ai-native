// 数据网关（问数 MCP）客户端：找表、读表说明、申请权限。所有产品共用这一份元数据和口径，ANBI 不另外维护。
// 协议是 MCP Streamable HTTP：先 initialize 拿到会话，再用 tools/call 调工具；响应可能是 JSON，也可能是 SSE。
import { randomUUID } from 'node:crypto';
import { BIError, type AccessRequest, type AccessResult, type Column, type TableInfo, type TableMeta, type User } from '@anbi/core';
import type { MetaSource } from './data';
import { createKeeper, type LocalCopy } from './keep';

export interface GatewayOptions {
  /** 网关的 MCP 地址，如 https://gateway.example.com/mcp */
  url: string;
  /**
   * 调网关用的令牌。as 为 user 时返回当前用户的令牌：网关按他的权限标出能不能查，还能替他提交权限申请；
   * as 为 service 时返回 ANBI 自己的令牌：只读说明，不标权限、不能申请
   */
  token(user: User): string | undefined | Promise<string | undefined>;
  as?: 'user' | 'service';
  /** 网关上登记的调用方名称，默认 anbi */
  agentId?: string;
  /** 单次请求的超时毫秒，默认 15 秒 */
  timeout?: number;
  /** 说明缓存多久（毫秒），默认 10 分钟 */
  ttl?: number;
  /** 上次读到的说明存在本地，网关断了、服务又刚重启时用 */
  copy?: LocalCopy;
  fetch?: typeof fetch;
  onError?(e: unknown): void;
}

/** down：网关连不上或自己出错了，可以用上次的结果；否则是业务错误，原样告诉用户 */
class GatewayError extends BIError {
  override name = 'GatewayError';
  constructor(message: string, readonly down: boolean, status = down ? 503 : 400) { super(message, status); }
}
const OFFLINE = '数据网关暂时连不上，请稍后再试';
const PROTOCOL = '2025-06-18';

/** 从 SSE 里取出某个请求的回应。网关可能先推进度通知，跳过它们 */
async function fromEvents(res: Response, id: string): Promise<any> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buf += (value ?? '').replace(/\r\n/g, '\n');
      for (let i = buf.indexOf('\n\n'); i >= 0 || (done && buf.trim()); i = buf.indexOf('\n\n')) {
        const part = i >= 0 ? buf.slice(0, i) : buf, data = part.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
        buf = i >= 0 ? buf.slice(i + 2) : '';
        if (data) { let m: any; try { m = JSON.parse(data); } catch { continue; } if (m.id === id) return m; }
      }
      if (done) throw new GatewayError(OFFLINE, true);
    }
  } finally { void reader.cancel().catch(() => {}); }
}

function client(o: GatewayOptions) {
  const f = o.fetch ?? fetch, sessions = new Map<string, Promise<string>>();
  const headers = (token: string | undefined, sid?: string) => ({
    'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-agent-id': o.agentId ?? 'anbi', 'mcp-protocol-version': PROTOCOL,
    ...(token && { authorization: `Bearer ${token}` }), ...(sid && { 'mcp-session-id': sid })
  });
  async function post(token: string | undefined, sid: string | undefined, method: string, params: unknown, id?: string): Promise<{ msg: any; sid: string }> {
    const signal = AbortSignal.timeout(o.timeout ?? 15_000);
    let res: Response, msg: any = null;
    try {
      res = await f(o.url, { method: 'POST', headers: headers(token, sid), body: JSON.stringify({ jsonrpc: '2.0', ...(id && { id }), method, ...(params !== undefined && { params }) }), signal });
      if (res.ok && id) msg = /event-stream/.test(res.headers.get('content-type') ?? '') ? await fromEvents(res, id) : await res.json();
    } catch (e) { throw e instanceof GatewayError ? e : new GatewayError(OFFLINE, true); }
    if (res.status === 401) throw new GatewayError('数据网关不认当前的登录状态，请重新登录', false, 401);
    if (res.status === 403) throw new GatewayError('数据网关不允许 ANBI 访问，请联系数据平台', false, 403);
    if (res.status === 404 && sid) throw Object.assign(new GatewayError(OFFLINE, true), { expired: true });
    if (!res.ok) throw new GatewayError(OFFLINE, true);
    if (msg?.error) throw new GatewayError(`数据网关返回错误：${msg.error.message}`, msg.error.code === -32603);
    return { msg, sid: res.headers.get('mcp-session-id') ?? sid ?? '' };
  }
  /** 每个令牌一个会话 */
  function session(token: string | undefined): Promise<string> {
    const k = token ?? '';
    let p = sessions.get(k);
    if (!p) {
      p = (async () => {
        const { sid } = await post(token, undefined, 'initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'anbi', version: '1' } }, randomUUID());
        await post(token, sid, 'notifications/initialized', undefined);
        return sid;
      })();
      sessions.set(k, p);
      p.catch(() => sessions.delete(k));
      if (sessions.size > 500) sessions.delete(sessions.keys().next().value!);
    }
    return p;
  }
  /** 调一个工具。只读的断了会重试；提交类的不重试，免得提交两次 */
  return async function call<T>(user: User, tool: string, args: Record<string, unknown>, write = false): Promise<T> {
    const token = await o.token(user);
    for (let i = 0; ; i++) {
      try {
        const sid = await session(token), { msg } = await post(token, sid || undefined, 'tools/call', { name: tool, arguments: args }, randomUUID()), r = msg?.result;
        const text = (r?.content ?? []).map((c: any) => c.text ?? '').join('\n');
        if (r?.isError) throw new GatewayError(text || '数据网关没有说明原因', false);
        const out = r?.structuredContent ?? JSON.parse(text);
        return (out?.result && Object.keys(out).length === 1 ? out.result : out) as T;
      } catch (e) {
        const expired = (e as { expired?: boolean }).expired;
        if (expired) sessions.delete(token ?? '');
        if (e instanceof SyntaxError) throw new GatewayError('数据网关返回的内容读不懂', true);
        if (!(e instanceof GatewayError) || !e.down || i >= 2 || (write && !expired)) throw e;
        await new Promise(r => setTimeout(r, 150 * 3 ** i));
      }
    }
  };
}

const RANK = { authoritative: 0, normal: 1, deprecated: 2 } as const;
/** 内表去掉 default_catalog 前缀，和大家平时写的一样 */
const short = (t: string) => t.replace(/^default_catalog\./, '');
const statusOf = (s?: string): TableInfo['status'] => (s === 'authoritative' ? 'authoritative' : s === 'deprecated' ? 'deprecated' : 'normal');
const strings = (x: unknown): string[] => (Array.isArray(x) ? x.map(String).filter(Boolean) : typeof x === 'string' && x ? [x] : []);
const onText = (x: unknown): string => (typeof x === 'string' ? x : Array.isArray(x) ? x.map(p => (Array.isArray(p) ? p.join(' = ') : onText(p))).join(' AND ') : x && typeof x === 'object' ? Object.values(x).join(' = ') : '');
/** 去掉值为空的项 */
const tidy = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length))) as T;

interface GatewayMeta extends Required<Pick<MetaSource, 'search' | 'table'>> { requestAccess?(r: AccessRequest, user: User): Promise<AccessResult> }

export function createGatewayMeta(o: GatewayOptions): GatewayMeta {
  const call = client(o), mine = o.as !== 'service', keep = createKeeper({ ttl: o.ttl ?? 600_000, copy: o.copy, down: e => e instanceof GatewayError && e.down, onError: o.onError });
  const read = async <T,>(user: User, tool: string, args: Record<string, unknown>) => {
    const r = await keep.get<T>(JSON.stringify([mine ? user.id : '*', tool, args]), () => call<T>(user, tool, args));
    return { v: r.v, ...(r.stale && { asOf: new Date(r.at).toISOString() }) };
  };
  const info = (x: any, asOf?: string): TableInfo => tidy({
    name: short(x.table), title: x.title !== x.table ? x.title : undefined, desc: x.description, status: statusOf(x.governance_status), access: mine ? x.access !== 'requestable' : undefined, owner: x.owner, dept: x.dept, level: x.level, grain: x.grain, asOf
  });
  const byRank = (a: TableInfo, b: TableInfo) => RANK[a.status ?? 'normal'] - RANK[b.status ?? 'normal'];

  return {
    /** 按业务名称找；不写时列出全部。权威表在前，不建议用的在后 */
    async search(q, user) {
      const words = [...new Set(q.split(/[\s,，、;；/]+/).map(w => w.slice(0, 30)).filter(Boolean))].slice(0, 5);
      if (!words.length) {
        const { v, asOf } = await read<{ tables: any[] }>(user, 'list_assets', { limit: 200, offset: 0 });
        return v.tables.map(t => info(t, asOf)).sort(byRank);
      }
      const { v, asOf } = await read<{ results: any[] }>(user, 'search_assets', { keywords: words, limit: 50 }), out = new Map<string, TableInfo>(), hits = new Map<string, string[]>();
      // 命中的可能是表、字段或指标，都归到表上；同一张表只列一次
      for (const x of v.results) for (const t of x.table ? [x.table] : strings(x.tables)) {
        const k = short(t), old = out.get(k), now = info({ ...x, table: t, ...(x.type !== 'table' && { title: undefined, description: undefined, grain: undefined }) }, asOf);
        out.set(k, x.type === 'table' ? { ...old, ...now } : { ...now, ...old });
        if (x.type !== 'table' && x.title) hits.set(k, [...(hits.get(k) ?? []), x.title]);
      }
      return [...out.values()].map(t => ({ ...t, ...(hits.has(t.name) && { matched: [...new Set(hits.get(t.name))].slice(0, 6) }) })).sort(byRank);
    },

    async table(name, user) {
      const got = await read<any>(user, 'get_table_detail', { table: name }).catch(e => { if (e instanceof GatewayError && /还没有表|not_found/.test(e.message)) return null; throw e; });
      if (!got) return null;
      const { v: d, asOf } = got, notes: string[] = [];
      if (asOf) notes.push(`数据网关暂时连不上，这是 ${asOf.slice(0, 16).replace('T', ' ')}（UTC）读到的说明`);
      if (d.governance_status === 'deprecated') notes.push(`这张表不建议再用${d.replaced_by ? `，请改用 ${short(d.replaced_by)}` : ''}`);
      else if (d.warning) notes.push(d.warning);
      if (d.access === 'requestable' && mine) notes.push('你还不能查这张表，可以先申请权限');
      for (const n of d.notes ?? []) if (n.content) notes.push(`${n.column ? `${n.column}：` : ''}${n.content}${n.confirmed === false ? '（还没有经过负责人确认）' : ''}`);
      const columns: Column[] = (d.columns ?? []).map((c: any) => tidy({
        name: c.name, type: c.type ?? '', label: c.display_name, comment: c.meaning, unit: c.unit, synonyms: strings(c.synonyms), masked: /^L[34]$/.test(c.level ?? '') || undefined,
        values: (c.enum_values ?? []).map((x: any) => (typeof x === 'object' ? tidy({ value: String(x.value), label: x.label }) : { value: String(x) }))
      }));
      // 登记的口径只有编号，参考 SQL 要逐个取；取不到不影响看表
      const metrics = await Promise.all(strings(d.metrics).slice(0, 20).map(id => read<any>(user, 'get_metric', { metric_id: id }).then(({ v }) => tidy({ name: v.name ?? id, unit: v.unit, desc: [v.definition, v.consensus === 'disputed' && '口径有分歧，用之前先确认'].filter(Boolean).join('；'), // 参考 SQL 里的日期占位符换成 reconcile 认的写法
        sql: v.reference_sql?.replace(/'?\{start_date\}'?/g, ':from').replace(/'?\{end_date\}'?/g, ':to') }), () => null)));
      const isDate = (n?: string) => columns.find(c => c.name === n)?.type, time = d.time_column as string | undefined, t = isDate(time) ?? '';
      const part = strings(d.partition_columns), day = columns.find(c => part.includes(c.name) && /^date$/i.test(c.type))?.name;
      return tidy({
        ...info({ ...d, title: d.display_name }, asOf), partitions: part, freshness: d.freshness,
        dateField: /^date$/i.test(t) ? time : day, timeField: /^datetime|^timestamp/i.test(t) ? time : undefined,
        columns, metrics: metrics.filter(x => x != null), notes,
        joins: (d.joins ?? []).map((j: any) => tidy({ table: short(short(j.from) === short(d.table) ? j.to : j.from), on: [onText(j.on), j.extra_condition].filter(Boolean).join(' AND '), desc: j.description }))
      }) as TableMeta;
    },

    // 服务令牌不知道是谁在申请，不提供
    ...(mine && {
      async requestAccess(r: AccessRequest, user: User): Promise<AccessResult> {
        const x = await call<any>(user, 'request_access', tidy({ kind: r.values?.length ? 'row_scope' : 'table', table: r.table, purpose: r.purpose, duration_days: r.days, dim: r.dim, dim_values: r.values }), true);
        const ok = x.status === 'not_needed';
        return tidy({ status: ok ? 'not_needed' : 'pending', message: x.message ?? (ok ? '你已经有这个权限了' : `已提交${x.approver_label ? `，由${x.approver_label}审批` : ''}`), id: x.request_id, approver: x.approver_label, url: x.admin_url }) as AccessResult;
      }
    })
  };
}
