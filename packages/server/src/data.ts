// 查询服务：按数据集白名单校验结构化请求 → 生成 SQL → 在 StarRocks 上执行 → 编码换成名称。
// 数据集定义从配置库读取，所以在界面上或由 AI 新建 / 修改数据集后立即可查，不用重启。
// 用谁的账号查由看板的权限方式决定：默认是打开人自己的账号，行列权限在 StarRocks 里生效；“只按菜单”的看板用公共账号。
import { randomUUID } from 'node:crypto';
import {
  addDays, BIError, blockedReason, checkDataset, checkSql, clone, DEFAULT_SETTINGS, derived, expandMeasures, fail, isActive, iso, isTime, needsDates, NULL_LABEL, TABLE_RE, tablesOf, toColumnsSql, toCountSql, toDatesSql, toDetailSql, toFirstDateSql, toLastDateSql, toPreviewSql, toSql, toTreeSql, toValuesSql,
  validateDetail, validateFilter, validateQuery,
  type AccessRequest, type AccessResult, type BIConfig, type Column, type DataSource, type Dataset, type DateInfo, type QueryRequest, type Row, type ScopeInfo, type Settings, type TableInfo, type TableMeta, type User
} from '@anbi/core';
import { accountOf } from './access';
import { codecOf, type DictSource } from './dict';
import { QueryError } from './query-error';
import type { Repo } from './repo';

/** 执行 SQL 时的上下文 */
export interface QueryCtx {
  /** 这次查询的编号，写进 SQL 注释和审计，出问题时两边能对上 */
  qid: string;
  user: User;
  /** self 用打开人自己的账号；platform 用给 ANBI 的公共账号 */
  as: 'self' | 'platform';
  purpose: 'query' | 'detail' | 'values' | 'dates' | 'preview' | 'meta';
  dataset?: string;
  board?: string;
  widget?: string;
  /** 页面关了、条件变了：等这个结果的人都不要了 */
  signal?: AbortSignal;
}
/** 一次查询的记录，给审计和慢查询排查用 */
export interface QueryRecord extends QueryCtx { sql: string; ms: number; rows: number; error?: string }

/** 表的元数据：来自数据网关（问数 MCP）。没有时退回 SHOW COLUMNS */
export interface MetaSource {
  search?(q: string, user: User): Promise<TableInfo[]>;
  /** 没有登记这张表时返回 null；连不上时抛出 status 503 的错误 */
  table?(name: string, user: User): Promise<TableMeta | null>;
  requestAccess?(r: AccessRequest, user: User): Promise<AccessResult>;
}

export interface DataServiceOptions {
  execute(sql: string, ctx: QueryCtx): Promise<Row[]>;
  meta?: MetaSource;
  dict?: DictSource;
  /** 数据权限说明 */
  scope?(o: { user: User; as: 'self' | 'platform'; dataset: Dataset; tables: string[] }): Promise<ScopeInfo>;
  /** 每执行一条 SQL 调用一次（缓存命中不调用） */
  onQuery?(r: QueryRecord): void;
  /** 返回 SQL 给前端“查看 SQL”，默认开启 */
  exposeSql?: boolean;
  /** 聚合查询的行数上限，默认 5000 */
  maxRows?: number;
  /** 现在生效的系统设置（repo.settings）。每次用时取，管理员改了马上生效 */
  settings?(): Settings;
  /** 同一时刻发来的查询，只有指标不同时合并成一条（毫秒，默认 5，0 不合并） */
  mergeMs?: number;
}
type Conf = Pick<Repo, 'load' | 'subscribe'>;

/** 缓存里最多留多少个格子（行 × 列），超过时先丢最早的 */
const MAX_CELLS = 3_000_000;
interface Hit { at: number; v: Promise<unknown>; ctrl: AbortController; /** 还在等结果的人；有人没带取消信号时不会取消 */ waiting: number; done: boolean; cells: number }
interface Job { q: QueryRequest; ctx: Omit<QueryCtx, 'qid'>; ok(rows: Row[]): void; no(e: unknown): void }
const NUMERIC = /^(tinyint|smallint|int|integer|bigint|largeint|decimal|numeric|double|float)/i;

/** 按用户提供 DataSource：服务端会话（AI 接口）和 HTTP 查询接口都用它 */
export function createDataService(repo: Conf, o: DataServiceOptions) {
  const maxRows = o.maxRows ?? 5000, mergeMs = o.mergeMs ?? 5, cache = new Map<string, Hit>(), batches = new Map<string, Job[]>(), blanks = new Map<string, Set<string>>();
  let conf: Promise<BIConfig> | null = null, cells = 0;
  /** 查询结果留多久（毫秒）。设成不保留时也留 1 秒：一个看板里几张图查的是同一份数 */
  const ttl = () => (o.settings?.() ?? DEFAULT_SETTINGS).cacheMinutes * 60_000 || 1000;
  repo.subscribe(() => { conf = null; });
  const config = () => (conf ??= repo.load().then(s => s.config, e => { conf = null; throw e; }));
  async function dataset(id: unknown): Promise<Dataset> {
    const c = await config();
    if (typeof id !== 'string' || !Object.hasOwn(c.datasets, id)) fail(`没有数据集 ${String(id)}`);
    return c.datasets[id as string];
  }

  // ———————————————— 缓存：同样的查询同时只发一次；所有等的人都走了才取消 ————————————————
  const drop = (key: string) => { const h = cache.get(key); if (h) { cells -= h.cells; cache.delete(key); } };
  function cached<T>(key: string, fn: (signal: AbortSignal) => Promise<T>, max = ttl(), signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(new QueryError('cancelled', '查询已取消'));
    let hit = cache.get(key);
    if (!hit || Date.now() - hit.at >= max || hit.ctrl.signal.aborted) {
      const ctrl = new AbortController(), h: Hit = { at: Date.now(), v: fn(ctrl.signal), ctrl, waiting: 0, done: false, cells: 1 };
      drop(key); cache.set(key, h); cells++;
      h.v.then(v => {
        h.done = true;
        const rows = Array.isArray(v) ? v : (v as { rows?: unknown[] } | null)?.rows, size = rows ? rows.length * Math.max(1, Object.keys((rows[0] as object) ?? {}).length) : 1;
        if (cache.get(key) === h) { cells += size - h.cells; h.cells = size; }
        while (cache.size > 5000 || (cells > MAX_CELLS && cache.size > 1)) drop(cache.keys().next().value!);
      }, () => { h.done = true; if (cache.get(key) === h) drop(key); });
      hit = h;
    }
    const h = hit;
    if (h.done || !signal) { if (!signal) h.waiting = Infinity; return h.v as Promise<T>; }
    h.waiting++;
    return new Promise<T>((ok, no) => {
      const stop = () => { if (--h.waiting <= 0 && !h.done) { h.ctrl.abort(); if (cache.get(key) === h) drop(key); } no(new QueryError('cancelled', '查询已取消')); };
      signal.addEventListener('abort', stop, { once: true });
      (h.v as Promise<T>).then(ok, no).finally(() => signal.removeEventListener('abort', stop));
    });
  }

  // ———————————————— 执行 ————————————————
  /** 表或列找不到时，说清是哪个数据集的哪个字段、找谁 */
  function explain(e: unknown, ds?: Dataset): unknown {
    if (!(e instanceof QueryError) || !ds || (e.kind !== 'no_column' && e.kind !== 'no_table')) return e;
    const who = `请联系${ds.owner ? `数据集负责人 ${ds.owner}` : '建这个数据集的人'}处理`, c = e.at.column;
    if (e.kind === 'no_table') return new QueryError(e.kind, `数据集「${ds.title}」用到的表 ${e.at.table ?? tablesOf(ds).join('、')} 找不到了，可能改名或下线了。${who}`, e.at);
    const use = [...Object.entries(ds.dims), ...Object.entries(ds.measures).filter(([, m]) => !derived(m))].filter(([k, f]) => (f.column ?? k) === c).map(([, f]) => `「${f.label}」`), sys = c === ds.dateField ? '日期列' : c === ds.timeField ? '时间列' : c === ds.rowKey?.field ? '行主键' : '';
    return new QueryError(e.kind, `数据集「${ds.title}」的${use.length ? `字段${use.join('、')}` : sys || '定义'}用到的列 ${c} 在表 ${tablesOf(ds).join('、')} 里找不到了，可能是表结构改了。${who}`, { ...e.at, table: tablesOf(ds)[0] });
  }
  async function run(sql: string, c: Omit<QueryCtx, 'qid'>, ds?: Dataset): Promise<Row[]> {
    const ctx: QueryCtx = { qid: randomUUID().slice(0, 8), ...c, ...(ds && { dataset: ds.id }) }, t = Date.now(), { signal: _s, ...rec } = ctx;
    try {
      const rows = await o.execute(sql, ctx);
      o.onQuery?.({ ...rec, sql, ms: Date.now() - t, rows: rows.length });
      return rows;
    } catch (e) {
      const x = explain(e, ds);
      o.onQuery?.({ ...rec, sql, ms: Date.now() - t, rows: 0, error: (x as Error).message });
      throw x;
    }
  }
  const sqlOut = (sql: string) => (o.exposeSql === false ? {} : { sql });
  /** 数据库驱动可能把 DECIMAL / BIGINT 返回成字符串：指标统一转数字 */
  const numeric = (rows: Row[], measures: string[]) => rows.map(r => { const x = { ...r }; for (const m of measures) if (x[m] != null && typeof x[m] !== 'number') x[m] = Number(x[m]); return x; });
  const life = (ds: Dataset, maxAge?: number) => Math.min(ds.realtime ? Math.min(ttl(), 10_000) : ttl(), maxAge ?? Infinity);
  const who = (c: Pick<QueryCtx, 'as' | 'user'>) => (c.as === 'platform' ? '*' : c.user.id), src0 = (ds: Dataset) => [ds.id, ds.table ?? ds.sql, ds.dateField, ds.timeField];

  /** 补上从数据里才知道的两件事：去重列是不是 BITMAP / HLL；哪些维度里有空字符串 */
  async function tune(ds: Dataset, measures: string[], ctx: Omit<QueryCtx, 'qid'>): Promise<Dataset> {
    const off = blanks.get(ds.id), need = ds.table ? expandMeasures(ds, measures).filter(k => ds.measures[k].agg === 'distinct' && !ds.measures[k].sketch) : [];
    if (!off && !need.length) return ds;
    const x: Dataset = { ...ds, dims: { ...ds.dims }, measures: { ...ds.measures } };
    for (const k of off ?? []) if (x.dims[k]) x.dims[k] = { ...x.dims[k], blank: true };
    if (need.length) {
      const types = await cached(JSON.stringify(['types', ds.table]), async s => Object.fromEntries((await run(toColumnsSql(ds.table!), { ...ctx, purpose: 'meta', signal: s })).map(r => { const c = columnOf(r); return [c.name, c.type.toLowerCase()]; })), 3_600_000, ctx.signal).catch(e => { if (e instanceof QueryError && e.kind === 'cancelled') throw e; return {} as Record<string, string>; });
      for (const k of need) { const t = types[ds.measures[k].column ?? k] ?? '', sketch = /^bitmap/.test(t) ? 'bitmap' as const : /^hll/.test(t) ? 'hll' as const : undefined; if (sketch) x.measures[k] = { ...ds.measures[k], sketch }; }
    }
    return x;
  }
  /** 执行一个汇总查询 */
  async function aggregate(raw: Dataset, q: QueryRequest, ctx: Omit<QueryCtx, 'qid'>): Promise<Row[]> {
    for (let again = false; ; again = true) {
      const ds = await tune(raw, q.measures, ctx);
      // 期末、日均要先知道区间里哪些天有数据
      const dates = needsDates(ds, q) ? await cached(JSON.stringify(['dates', who(ctx), ...src0(ds), q.range]), async s => (await run(toDatesSql(ds, q.range), { ...ctx, purpose: 'dates', signal: s }, raw)).map(r => String(r.d)), life(ds, q.maxAge), ctx.signal) : undefined;
      const rows = await run(toSql(ds, q, dates), ctx, raw), found = q.dims.filter(k => !isTime(k) && !ds.dims[k].blank && rows.some(r => r[k] === ''));
      if (!found.length || again) return rows;
      // 有空字符串：记下来，和 NULL 合并后重新查一次，否则会出现两个“（空）”
      blanks.set(raw.id, new Set([...(blanks.get(raw.id) ?? []), ...found]));
    }
  }
  /** 打开看板时几个指标卡往往只有指标不同：攒几毫秒，合并成一条查 */
  function merged(ds: Dataset, q: QueryRequest, ctx: Omit<QueryCtx, 'qid'>): Promise<Row[]> {
    const { measures: _m, widget: _w, maxAge: _a, ...same } = q;
    if (!mergeMs || q.sort || q.limit !== maxRows) return aggregate(ds, q, ctx);
    const key = JSON.stringify([who(ctx), ds, same]);
    return new Promise((ok, no) => {
      const job: Job = { q, ctx, ok, no }, on = batches.get(key);
      if (on) { on.push(job); return; }
      const jobs = [job];
      batches.set(key, jobs);
      setTimeout(() => { batches.delete(key); void flush(ds, jobs); }, mergeMs);
    });
  }
  async function flush(ds: Dataset, jobs: Job[]) {
    const live = jobs.filter(j => !j.ctx.signal?.aborted || (j.no(new QueryError('cancelled', '查询已取消')), false));
    const alone = (j: Job) => aggregate(ds, j.q, j.ctx).then(j.ok, j.no);
    if (live.length < 2) { live.forEach(alone); return; }
    const all = new AbortController(), stop = () => { if (live.every(j => j.ctx.signal?.aborted)) all.abort(); };
    live.forEach(j => j.ctx.signal?.addEventListener('abort', stop, { once: true }));
    const ages = live.map(j => j.q.maxAge).filter((x): x is number => x != null);
    try {
      const rows = await aggregate(ds, { ...live[0].q, measures: [...new Set(live.flatMap(j => j.q.measures))], ...(ages.length && { maxAge: Math.min(...ages) }) }, { ...live[0].ctx, widget: [...new Set(live.map(j => j.ctx.widget).filter(Boolean))].join(','), signal: all.signal });
      live.forEach(j => j.ok(rows));
    } catch (e) {
      // 合并后出错可能只是其中一个指标的问题：分开再查，别的图照常出数
      if (all.signal.aborted) live.forEach(j => j.no(e)); else await Promise.all(live.map(alone));
    } finally { live.forEach(j => j.ctx.signal?.removeEventListener('abort', stop)); }
  }

  /** signal：发起请求的人不要结果了（页面关了、条件变了） */
  function forUser(user: User, signal?: AbortSignal): Required<DataSource> {
    const account = async (board: string | undefined, ds: Dataset, fields: string[] = []) => accountOf(await config(), board, ds, fields);
    type As = 'self' | 'platform';
    /** 数据截至：日期列的最大值。先只看最近两个月的分区，没有再看全表；最早一天很少变，一天查一次 */
    async function range(ds: Dataset, as: As, maxAge?: number, sig = signal, board?: string): Promise<DateInfo> {
      const ctx = { user, as, purpose: 'dates' as const, board }, id = [as === 'platform' ? '*' : user.id, ...src0(ds)];
      const [first, last] = await Promise.all([
        cached(JSON.stringify(['first', ...id]), async s => (await run(toFirstDateSql(ds), { ...ctx, signal: s }, ds))[0]?.d ?? null, Math.min(86_400_000, ttl() * 288), sig),
        cached(JSON.stringify(['last', ...id]), async s => {
          const read = async (since?: string) => (await run(toLastDateSql(ds, since), { ...ctx, signal: s }, ds))[0];
          const r = await read(addDays(iso(new Date()), ds.timeGrain === 'month' ? -400 : -62));
          return r?.d ? r : read();
        }, life(ds, maxAge), sig)
      ]);
      if (!last?.d) {
        // 一行都查不到：先看是不是数据权限的原因
        const why = (await src.scope(ds.id, board).catch(() => null))?.summary;
        fail(`数据集「${ds.title}」里没有查到数据${why ? `。${why}` : `，或者${as === 'platform' ? '公共账号' : '你'}没有权限看`}`);
      }
      const to = String(last.d), from = first ? String(first) : to;
      return { from: from < to ? from : to, to, ...(last.t && { time: String(last.t) }) };
    }
    /** 下拉取值只扫最近一年的分区；老数据里才有的取值不出现 */
    const recent = async (ds: Dataset, as: As, sig: AbortSignal, board?: string) => { const r = await range(ds, as, undefined, sig, board), y = yearAgo(r.to); return { from: r.from > y ? r.from : y, to: r.to }; };
    const src: Required<DataSource> = {
      async dateRange(id, board) { const ds = await dataset(id); return range(ds, await account(board, ds), undefined, signal, board); },
      async values(id, field, within, board) {
        const ds = await dataset(id), d = ds.dims[field] ?? fail(`数据集「${ds.title}」没有维度 ${field}`), fs = (within ?? []).filter(isActive).map(f => validateFilter(ds, f)), used = [field, ...fs.flatMap(f => [f.field, ...(f.levels ?? [])])];
        const as = await account(board, ds, used);
        return cached(JSON.stringify(['values', as === 'platform' ? '*' : user.id, ...src0(ds), field, d, fs]), async s => {
          const codec = await codecOf(ds, used, o.dict);
          const rows = await run(toValuesSql(ds, field, { range: await recent(ds, as, s, board), filters: codec.filters(fs) }), { user, as, purpose: 'values', board, signal: s }, ds);
          return codec.values(field, rows.map(x => (x.v == null || x.v === '' ? NULL_LABEL : String(x.v))));
        }, ttl(), signal);
      },
      async tree(id, levels, board) {
        const ds = await dataset(id);
        if (!Array.isArray(levels) || !levels.length || levels.some(l => !Object.hasOwn(ds.dims, l))) fail('levels 应为维度数组');
        const as = await account(board, ds, levels);
        return cached(JSON.stringify(['tree', as === 'platform' ? '*' : user.id, ...src0(ds), levels]), async s => {
          const codec = await codecOf(ds, levels, o.dict), orders = levels.map(l => new Map((ds.dims[l].values ?? codec.known(l) ?? []).map((v, i) => [v, i])));
          const rows = codec.rows(await run(toTreeSql(ds, levels, { range: await recent(ds, as, s, board) }), { user, as, purpose: 'values', board, signal: s }, ds), levels), seen = new Set<string>();
          return rows.map(x => levels.map(l => String(x[l]))).filter(p => { const k = p.join('\u0001'); return !seen.has(k) && !!seen.add(k); })
            .sort((a, b) => { for (let i = 0; i < levels.length; i++) { const d = (orders[i].get(a[i]) ?? 1e9) - (orders[i].get(b[i]) ?? 1e9) || a[i].localeCompare(b[i], 'zh'); if (d) return d; } return 0; });
        }, ttl(), signal);
      },
      async query(req, sig = signal) {
        const ds = await dataset(req?.dataset), { maxAge, board, widget, ...q } = validateQuery(ds, req, maxRows), used = [...q.filters, ...(q.having?.filters ?? [])];
        const as = await account(board, ds, [...q.dims, ...q.measures, ...used.flatMap(f => [f.field, ...(f.levels ?? [])]), ...(q.having?.by ?? [])]);
        return cached(JSON.stringify(['query', as === 'platform' ? '*' : user.id, ds, q]), async s => {
          const codec = await codecOf(ds, [...q.dims, ...used.flatMap(f => f.levels ?? [f.field])], o.dict), x: QueryRequest = { ...q, filters: codec.filters(q.filters), ...(maxAge != null && { maxAge }), board }, ctx = { user, as, purpose: 'query' as const, board, widget, signal: s };
          const got = await merged(ds, x, ctx), keep = [...q.dims, ...q.measures], rows = numeric(codec.rows(got.map(r => Object.fromEntries(keep.map(k => [k, r[k]]))), q.dims), q.measures);
          const notes = Object.fromEntries(expandMeasures(ds, q.measures).filter(k => !derived(ds.measures[k])).flatMap(k => { const t = blockedReason(ds, k, q.dims, q.filters, { time: q.time?.[k], range: q.range }); return t ? [[k, t]] : []; }));
          // 到了行数上限：后面的行没有显示，要说一声。只要前几行的（前 N 项）不算
          if (q.limit === maxRows && rows.length >= maxRows) notes._rows = `结果超过 ${maxRows} 行，只显示前 ${maxRows} 行（合计仍是全部数据的合计）。可以加筛选条件，或者减少维度`;
          if (codec.missing.length) notes._dict = `平台字典暂时读不到，${codec.missing.map(k => `“${ds.dims[k].label}”`).join('、')}先显示编码`;
          // 给人看的 SQL 只有自己这几个指标，和实际合并执行的结果一样
          const shown = o.exposeSql === false ? '' : await sqlOf(ds, x, ctx);
          return { rows, ...(shown && { sql: shown }), ...(Object.keys(notes).length && { notes }) };
        }, life(ds, maxAge), sig);
      },
      async detail(req, sig = signal) {
        const ds = await dataset(req?.dataset), q = validateDetail(ds, req), used = [...q.filters, ...(q.having?.filters ?? [])];
        const as = await account(q.board, ds, [...q.dims, ...q.measures, ...used.flatMap(f => [f.field, ...(f.levels ?? [])])]);
        const ctx = { user, as, purpose: 'detail' as const, board: q.board, widget: q.widget, signal: sig }, codec = await codecOf(ds, [...q.dims, ...used.flatMap(f => f.levels ?? [f.field])], o.dict), x = { ...q, filters: codec.filters(q.filters) }, fine = await tune(ds, q.measures, ctx);
        const sql = toDetailSql(fine, x), [rows, count] = await Promise.all([run(sql, ctx, ds), cached(JSON.stringify(['count', who(ctx), ds, x.range, x.filters, x.having]), s => run(toCountSql(ds, x), { ...ctx, signal: s }, ds), life(ds, q.maxAge), sig)]);
        return { rows: numeric(codec.rows(rows, q.dims), q.measures), total: Number(count[0]?.total ?? 0), ...sqlOut(sql) };
      },
      async tables(q) {
        if (!o.meta?.search) fail('没有接数据网关，请直接填写库名.表名');
        return o.meta!.search!(String(q ?? '').slice(0, 200), user);
      },
      async table(name) {
        if (typeof name !== 'string' || !TABLE_RE.test(name)) fail('表名应为 库名.表名');
        // 网关明确说不行（没权限、已废弃）时照实告诉用户；只是连不上时退回表结构
        let off = !o.meta?.table;
        const m = await o.meta?.table?.(name, user).catch(e => { if ((e as BIError).status !== 503) throw e; off = true; return null; });
        if (m) return m;
        const rows = await run(toColumnsSql(name), { user, as: 'self', purpose: 'meta', signal });
        return { name, columns: rows.map(columnOf), notes: [off && o.meta?.table ? '数据网关暂时连不上，下面只有表结构，中文名和口径请稍后再看' : o.meta?.table ? '数据网关里没有登记这张表，下面是表结构；口径请找表的负责人确认' : '没有接数据网关，下面是表结构；口径请找表的负责人确认'] };
      },
      async requestAccess(r) {
        if (!o.meta?.requestAccess) fail('当前环境不能在这里申请权限，请联系数据平台');
        if (typeof r?.table !== 'string' || !TABLE_RE.test(r.table)) fail('请写要申请的表：库名.表名');
        if (typeof r.purpose !== 'string' || !r.purpose.trim() || r.purpose.length > 500) fail('请写申请的用途，1–500 字，审批人据此判断');
        if (!Number.isInteger(r.days) || r.days < 0 || r.days > 3650) fail('有效期应为天数，0 表示长期');
        if (r.values != null && !(Array.isArray(r.values) && r.values.length && r.values.every(v => typeof v === 'string'))) fail('要申请的范围应为取值的数组');
        return o.meta!.requestAccess!({ table: r.table, purpose: r.purpose.trim(), days: r.days, ...(r.dim && { dim: r.dim }), ...(r.values && { values: r.values }) }, user);
      },
      async preview(p, limit = 20) {
        const n = Math.min(100, Math.max(1, Math.floor(limit))), warnings: string[] = [], ds = p.dataset ? checkDataset(clone(p.dataset)) : null, from = { table: ds?.table ?? p.table, sql: ds?.sql ?? p.sql };
        if (!from.table === !from.sql) fail('table、sql、dataset 给其中一个');
        if (from.table && !TABLE_RE.test(from.table)) fail('表名应为 库名.表名');
        const info = from.sql ? checkSql(from.sql) : null, ctx = { user, as: 'self' as const, purpose: 'preview' as const, signal }, meta = from.table ? await src.table(from.table).catch(() => null) : null;
        if (info?.star) warnings.push('SQL 里用了 SELECT *：表加字段后结果会变，请把要用的字段写出来');
        const dateField = ds?.dateField ?? meta?.dateField, probe = { ...from, id: 'preview', title: '预览', dateField, dims: {}, measures: {} } as unknown as Dataset;
        const day = dateField ? await range(probe, 'self').then(r => r.to, () => undefined) : undefined;
        if (!dateField && from.table) warnings.push('没有识别到日期列，预览直接取前几行');
        if (dateField && !day) warnings.push(`日期列 ${dateField} 里没有数据，或者你没有权限看`);
        if (dateField && meta?.partitions?.length && !meta.partitions.includes(dateField)) warnings.push(`日期列 ${dateField} 不是分区列（分区列是 ${meta.partitions.join('、')}），每次查询都会扫描全部数据，会比较慢`);
        const sql = toPreviewSql(from, { dateField, date: day, limit: n }), known = new Map((meta?.columns ?? []).map(c => [c.name, c])), rows = numeric(await run(sql, ctx, ds ?? undefined), [...known.values()].filter(c => NUMERIC.test(c.type)).map(c => c.name));
        const names = rows.length ? Object.keys(rows[0]) : meta?.columns.map(c => c.name) ?? info?.columns ?? [];
        const guess = (k: string): string => { const v = rows.find(r => r[k] != null)?.[k]; return typeof v === 'number' || (typeof v === 'string' && /^-?\d+\.\d+$/.test(v)) ? 'DOUBLE' : typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? 'DATE' : typeof v === 'string' && /^\d{4}-\d\d-\d\d \d\d:/.test(v) ? 'DATETIME' : 'VARCHAR'; };
        const columns: Column[] = names.map(k => known.get(k) ?? { name: k, type: guess(k) });
        // 登记的表粒度和实际对不上时，不能相加的指标会算错
        if (ds?.grain?.length && ds.table && day) {
          const [c] = await run(`SELECT COUNT(*) AS n, COUNT(DISTINCT CONCAT(${ds.grain.map(k => `IFNULL(${ds.dims[k].column ?? k}, '')`).join(", '|', ")})) AS u FROM ${ds.table} WHERE ${ds.dateField} = '${day}'`, ctx).catch(() => []);
          if (c && Number(c.n) > Number(c.u)) warnings.push(`表的粒度登记为“每${ds.timeGrain === 'month' ? '月' : '天'}每个${ds.grain.map(k => ds.dims[k].label).join(' × ')}一行”，但最近一${ds.timeGrain === 'month' ? '期' : '天'}有 ${c.n} 行、只有 ${c.u} 个组合，请核对`);
        }
        return { columns, rows, sql, ...(warnings.length && { warnings }) };
      },
      async scope(id, board) {
        const ds = await dataset(id), as = await account(board, ds);
        if (!o.scope) return { by: as, account: as === 'self' ? '你的账号' : '公共账号', rules: [], error: '当前环境没有接数据权限说明' };
        return cached(JSON.stringify(['scope', as === 'platform' ? '*' : user.id, ds]), () => o.scope!({ user, as, dataset: ds, tables: tablesOf(ds) }), Math.min(ttl(), 60_000), signal);
      }
    };
    /** “查看 SQL”里显示的语句 */
    async function sqlOf(ds: Dataset, x: QueryRequest, ctx: Omit<QueryCtx, 'qid'>): Promise<string> {
      const fine = await tune(ds, x.measures, ctx), dates = needsDates(fine, x) ? await cached(JSON.stringify(['dates', who(ctx), ...src0(ds), x.range]), async s => (await run(toDatesSql(ds, x.range), { ...ctx, purpose: 'dates', signal: s }, ds)).map(r => String(r.d)), Math.max(ttl(), 60_000), ctx.signal) : undefined;
      return toSql(fine, x, dates);
    }
    return src;
  }
  return { forUser, dataset, /** 清掉缓存 */ clear: () => { cache.clear(); cells = 0; }, /** 给监控用 */ stats: () => ({ entries: cache.size, cells }) };
}
const columnOf = (r: Row): Column => ({ name: String(r.Field ?? r.field ?? r.COLUMN_NAME), type: String(r.Type ?? r.type ?? r.DATA_TYPE ?? ''), ...((r.Comment ?? r.comment) && { comment: String(r.Comment ?? r.comment) }) });
const yearAgo = (d: string) => { const x = new Date(`${d}T00:00:00`); x.setFullYear(x.getFullYear() - 1); return iso(x); };
export type DataService = ReturnType<typeof createDataService>;
