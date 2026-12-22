// 给运维看的：运行指标（Prometheus 文本格式）和健康检查。
import type { QueryRecord } from './data';
import type { AccessNote } from './guard';
import { callInfo, within } from './util';

// ———————————————— 指标 ————————————————
// 请求数、耗时、查询排队、缓存命中、错误数。只用很少的几种标签，值的个数有限。

type Labels = Record<string, string | number>;
const esc = (v: string | number) => String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
const keyOf = (l: Labels) => { const xs = Object.entries(l); return xs.length ? `{${xs.map(([k, v]) => `${k}="${esc(v)}"`).join(',')}}` : ''; };
const BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

export function createMetrics() {
  const out: (() => string)[] = [], head = (name: string, type: string, help: string) => `# HELP ${name} ${help}\n# TYPE ${name} ${type}\n`;
  function counter(name: string, help: string) {
    const m = new Map<string, number>();
    out.push(() => head(name, 'counter', help) + [...m].map(([k, v]) => `${name}${k} ${v}\n`).join(''));
    return (l: Labels = {}, n = 1) => { const k = keyOf(l); m.set(k, (m.get(k) ?? 0) + n); };
  }
  function histogram(name: string, help: string) {
    const m = new Map<string, { l: Labels; at: number[]; sum: number; n: number }>();
    out.push(() => head(name, 'histogram', help) + [...m].map(([k, h]) => BUCKETS.map((b, i) => `${name}_bucket${keyOf({ ...h.l, le: b })} ${h.at[i]}\n`).join('') + `${name}_bucket${keyOf({ ...h.l, le: '+Inf' })} ${h.n}\n${name}_sum${k} ${h.sum}\n${name}_count${k} ${h.n}\n`).join(''));
    return (l: Labels, v: number) => { const k = keyOf(l); let h = m.get(k); if (!h) m.set(k, h = { l, at: BUCKETS.map(() => 0), sum: 0, n: 0 }); BUCKETS.forEach((b, i) => { if (v <= b) h!.at[i]++; }); h.sum += v; h.n++; };
  }
  /** 当前值：输出时现取。取不到就不输出这一项 */
  function gauge(name: string, help: string, read: () => number | undefined) {
    out.push(() => { const v = read(); return v == null ? '' : `${head(name, 'gauge', help)}${name} ${v}\n`; });
  }
  const requests = counter('anbi_http_requests_total', '接口请求数'), seconds = histogram('anbi_http_request_seconds', '接口耗时（秒）'), errors = counter('anbi_errors_total', '服务内部错误数');
  const queries = counter('anbi_queries_total', '执行的 SQL 数'), querySeconds = histogram('anbi_query_seconds', 'SQL 耗时（秒）'), hits = counter('anbi_query_cache_hits_total', '直接用缓存的查询数'), limited = counter('anbi_rate_limited_total', '被限流的请求数');
  const started = Date.now();
  gauge('anbi_uptime_seconds', '启动了多久', () => Math.round((Date.now() - started) / 1000));
  gauge('anbi_memory_bytes', '进程占用的内存', () => process.memoryUsage().rss);
  return {
    request(route: string, method: string, status: number, ms: number) { requests({ route, method, status }); if (status !== 101) seconds({ route }, ms / 1000); },
    error: () => errors(), limited: () => limited(), gauge,
    /** 接到 createDataService 的 onQuery */
    onQuery(r: QueryRecord) {
      const c = callInfo();
      if (c) c.sqls++;
      queries({ purpose: r.purpose, account: r.as, ok: r.error ? 0 : 1 });
      querySeconds({ purpose: r.purpose }, r.ms / 1000);
    },
    onAccess(a: AccessNote) { if (!a.error) hits({ purpose: a.purpose }); },
    text: () => out.map(f => f()).join('')
  };
}
export type Metrics = ReturnType<typeof createMetrics>;

// ———————————————— 健康检查 ————————————————
// /health 只说明进程活着；/ready 逐项检查依赖，决定要不要给这个副本分流量。
// 已经在正常服务的副本，某个依赖断了仍然能看配置和缓存里的数据：只算降级，不摘流量 —— 否则一个依赖断了，全部副本一起下线，什么都看不了。

export interface Check {
  id: string;
  /** 显示的名称，如“配置库” */
  title: string;
  /**
   * 不通时怎么算。start（默认）：启动后还没连通过算不可用，连通过以后再断算降级；always：任何时候不通都算不可用；optional：只算降级
   */
  need?: 'start' | 'always' | 'optional';
  /** 不通时还剩什么能用，给值班的人看 */
  effect?: string;
  run(): Promise<unknown>;
}
export interface CheckResult { id: string; title: string; ok: boolean; ms: number; status: 'ok' | 'degraded' | 'down'; message?: string; effect?: string }
export interface ReadyReport { status: 'ok' | 'degraded' | 'down' | 'stopping'; checks: CheckResult[] }
export interface HealthOptions {
  checks: Check[];
  /** 一项最多等多久，默认 3 秒 */
  timeout?: number;
  /** 结果留多久，默认 5 秒：探针很频繁时不会一直去连 */
  ttl?: number;
  /** 任何一项不通都算不可用 */
  strict?: boolean;
  /** 具体原因只写日志，不出现在接口里（里面有内部地址） */
  onError?(e: unknown): void;
}

export function createHealth(o: HealthOptions) {
  const seen = new Set<string>(), bad = new Set<string>();
  let last: { at: number; v: Promise<ReadyReport> } | null = null, stopping = false;
  async function one(c: Check): Promise<CheckResult> {
    const at = Date.now(), need = o.strict ? 'always' : c.need ?? 'start';
    try {
      await within(Promise.resolve().then(c.run), o.timeout ?? 3000, 'timeout');
      seen.add(c.id); bad.delete(c.id);
      return { id: c.id, title: c.title, ok: true, ms: Date.now() - at, status: 'ok' };
    } catch (e) {
      // 一直不通时只在第一次写日志
      if (!bad.has(c.id)) { bad.add(c.id); o.onError?.(new Error(`${c.title}检查没有通过：${(e as Error)?.message}`, { cause: e })); }
      const down = need === 'always' || (need === 'start' && !seen.has(c.id));
      return { id: c.id, title: c.title, ok: false, ms: Date.now() - at, status: down ? 'down' : 'degraded', message: (e as Error)?.message === 'timeout' ? '没有响应' : '连不上', ...(c.effect && { effect: down ? '启动以来还没有连通过，先不接请求' : c.effect }) };
    }
  }
  return {
    async ready(): Promise<ReadyReport> {
      if (stopping) return { status: 'stopping', checks: [] };
      if (!last || Date.now() - last.at >= (o.ttl ?? 5000)) last = { at: Date.now(), v: Promise.all(o.checks.map(one)).then(checks => ({ status: checks.some(c => c.status === 'down') ? 'down' : checks.some(c => !c.ok) ? 'degraded' : 'ok', checks })) };
      return last.v;
    },
    /** 准备退出：之后 /ready 一律返回不可用，负载均衡不再分新请求过来 */
    stopping() { stopping = true; }
  };
}
export type Health = ReturnType<typeof createHealth>;
