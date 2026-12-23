// 查询服务：判断权限 → 按数据集白名单校验结构化请求 → 生成 SQL → 按范围加条件 → 在 StarRocks 上执行 → 编码换成名称。
// 页面的查询接口和 AI 会话都走这里。能不能看、用哪个账号、加什么条件由 decide.ts 一处决定，这里照着执行，不另外判断。
// 数据集定义从配置库读取，所以在界面上或由 AI 新建 / 修改数据集后立即可查，不用重启。
import { randomUUID } from 'node:crypto';
import {
  addDays, BIError, blockedReason, checkDataset, checkSql, clone, DEFAULT_SETTINGS, derived, expandMeasures, fail, guardSql, isActive, iso, isTime, needsDates, NULL_LABEL, plainTable, TABLE_RE, tablesFor, tablesOf, toColumnsSql, toCountSql, toDatesSql, toDetailSql, toFirstDateSql, toLastDateSql, toPreviewSql, toSql, toTreeSql, toValuesSql,
  validateDetail, validateFilter, validateQuery, widgetFields,
  type AccessRequest, type AccessResult, type Column, type DataSource, type Dataset, type DateInfo, type DetailRequest, type QueryRequest, type Row, type ScopeInfo, type Settings, type TableInfo, type TableMeta, type User, type Via
} from '@anbi/core';
import { cancelled, createCache } from './cache';
import { createDecide, must, type Decision } from './decide';
import { codecOf, type DictSource } from './dict';
import { QueryError } from './query-error';
import type { Repo } from './repo';
import { createRoles, type Roles } from './roles';
import type { RuleSource } from './rules';
import { callInfo, withCall, within } from './util';

/** 执行 SQL 时的上下文 */
export interface QueryCtx {
  /** 这次查询的编号，写进 SQL 注释和审计，出问题时两边能对上 */
  qid: string;
  user: User;
  space: string;
  /** self 用本人的 SR 账号；space、rules 用空间账号，rules 的 SQL 里已经按本人的权限加了条件 */
  as: ScopeInfo['by'];
  /** 空间账号的名字 */
  account?: string;
  /** 范围编号：条件一样的人一样 */
  scope?: string;
  /** count 明细的总行数；dates 取日期；meta 读表结构 */
  purpose: 'query' | 'detail' | 'count' | 'values' | 'dates' | 'preview' | 'meta';
  dataset?: string;
  board?: string;
  widget?: string;
  /** 页面关了、条件变了：等这个结果的人都不要了 */
  signal?: AbortSignal;
}
/** 一次查询的记录，给访问记录和慢查询排查用 */
export interface QueryRecord extends QueryCtx { sql: string; ms: number; rows: number; error?: string; decided: Decision }
/** 没有真的查库的取数：用了缓存，或者被拦下来了。还没判断完就出错的没有 decided */
export interface AccessNote { user: User; space: string; purpose: 'query' | 'detail'; board?: string; widget?: string; dataset?: string; decided?: Decision; rows: number; ms: number; error?: string }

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
  /** 用户角色：看报表的人能打开哪些看板。不给时能打开全部已发布的 */
  roles?: Roles;
  /** SR 的权限表：每张表怎么过滤、每个人能看哪些。不给时“各看各的”查不出数 */
  rules?: RuleSource;
  /** 每执行一条 SQL 调用一次 */
  onQuery?(r: QueryRecord): void;
  /** 用了缓存或被拦下来时调用 */
  onAccess?(n: AccessNote): void;
  /** 返回 SQL 给前端“查看 SQL”，默认开启 */
  exposeSql?: boolean;
  /** 聚合查询的行数上限，默认 5000 */
  maxRows?: number;
  /** 现在生效的系统设置（repo.settings）。每次用时取，管理员改了马上生效 */
  settings?(): Settings;
  /** 同一时刻发来的查询，只有指标不同时合并成一条（毫秒，默认 5，0 不合并） */
  mergeMs?: number;
}
/** 一次取数：账号、条件都定了。key 是缓存里“谁”的那部分，看到的一样就一样 */
interface Go extends Omit<QueryCtx, 'qid'> { key: string; decided: Decision }
interface Job { q: QueryRequest; go: Go; ok(rows: Row[]): void; no(e: unknown): void }
/** 一次取的明细超过这么多行，就算导出 */
const BROWSE_ROWS = 200;
const NUMERIC = /^(tinyint|smallint|int|integer|bigint|largeint|decimal|numeric|double|float)/i;

/** 按用户提供 DataSource：服务端会话（AI 接口）和 HTTP 查询接口都用它 */
export function createDataService(repo: Repo, o: DataServiceOptions) {
  const maxRows = o.maxRows ?? 5000, mergeMs = o.mergeMs ?? 5, batches = new Map<string, Job[]>(), blanks = new Map<string, Set<string>>(), roles = o.roles ?? createRoles(repo, undefined), decide = createDecide({ repo, roles, rules: o.rules });
  /** 查询结果留多久（毫秒）。设成不保留时也留 1 秒：一个看板里几张图查的是同一份数 */
  const ttl = () => (o.settings?.() ?? DEFAULT_SETTINGS).cacheMinutes * 60_000 || 1000, cache = createCache(ttl), cached = cache.get;

  // ———————————————— 执行 ————————————————
  /** 表或列找不到时，说清是哪个数据集的哪个字段、找谁 */
  function explain(e: unknown, ds?: Dataset): unknown {
    if (!(e instanceof QueryError) || !ds || (e.kind !== 'no_column' && e.kind !== 'no_table')) return e;
    const who = `请联系${ds.owner ? `数据集负责人 ${ds.owner}` : '建这个数据集的人'}处理`, c = e.at.column;
    if (e.kind === 'no_table') return new QueryError(e.kind, `数据集「${ds.title}」用到的表 ${e.at.table ?? tablesOf(ds).join('、')} 找不到了，可能改名或下线了。${who}`, e.at);
    const use = [...Object.entries(ds.dims), ...Object.entries(ds.measures).filter(([, m]) => !derived(m))].filter(([k, f]) => (f.column ?? k) === c).map(([, f]) => `「${f.label}」`), sys = c === ds.dateField ? '日期列' : c === ds.timeField ? '时间列' : c === ds.rowKey?.field ? '行主键' : '';
    return new QueryError(e.kind, `数据集「${ds.title}」的${use.length ? `字段${use.join('、')}` : sys || '定义'}用到的列 ${c} 在表 ${tablesOf(ds).join('、')} 里找不到了，可能是表结构改了。${who}`, { ...e.at, table: tablesOf(ds)[0] });
  }
  /** 用空间账号查时，发出去的每一条都按范围改写；写法认不全就不发。读表结构的不用 */
  const guarded = (sql: string, g: Go) => (g.decided.guards && g.purpose !== 'meta' ? guardSql(sql, g.decided.guards).sql : sql);
  async function run(plain: string, g: Go, ds?: Dataset): Promise<Row[]> {
    const { key: _k, signal, ...rec } = { qid: randomUUID().slice(0, 8), ...g, ...(ds && { dataset: ds.id }) }, { decided: _d, ...ctx } = rec, t = Date.now(), call = callInfo(), sql = guarded(plain, g);
    if (call) call.sqls++;
    try {
      const rows = await o.execute(sql, { ...ctx, signal });
      o.onQuery?.({ ...rec, signal, sql, ms: Date.now() - t, rows: rows.length });
      return rows;
    } catch (e) {
      const x = explain(e, ds);
      o.onQuery?.({ ...rec, signal, sql, ms: Date.now() - t, rows: 0, error: (x as Error).message });
      throw x;
    }
  }
  const sqlOut = (sql: string) => (o.exposeSql === false ? {} : { sql });
  /** 数据库驱动可能把 DECIMAL / BIGINT 返回成字符串：指标统一转数字 */
  const numeric = (rows: Row[], measures: string[]) => rows.map(r => { const x = { ...r }; for (const m of measures) if (x[m] != null && typeof x[m] !== 'number') x[m] = Number(x[m]); return x; });
  const life = (ds: Dataset, maxAge?: number) => Math.min(ds.realtime ? Math.min(ttl(), 10_000) : ttl(), maxAge ?? Infinity);
  const src0 = (ds: Dataset) => [ds.id, ds.table ?? ds.sql, ds.dateField, ds.timeField];

  /** 补上从数据里才知道的两件事：去重列是不是 BITMAP / HLL；哪些维度里有空字符串 */
  async function tune(ds: Dataset, measures: string[], g: Go): Promise<Dataset> {
    const off = blanks.get(`${g.space} ${ds.id}`), need = ds.table ? expandMeasures(ds, measures).filter(k => ds.measures[k].agg === 'distinct' && !ds.measures[k].sketch) : [];
    if (!off && !need.length) return ds;
    const x: Dataset = { ...ds, dims: { ...ds.dims }, measures: { ...ds.measures } };
    for (const k of off ?? []) if (x.dims[k]) x.dims[k] = { ...x.dims[k], blank: true };
    if (need.length) {
      const types = await cached(JSON.stringify(['types', ds.table]), async s => Object.fromEntries((await run(toColumnsSql(ds.table!), { ...g, purpose: 'meta', signal: s })).map(r => { const c = columnOf(r); return [c.name, c.type.toLowerCase()]; })), 3_600_000, g.signal).catch(e => { if (e instanceof QueryError && e.kind === 'cancelled') throw e; return {} as Record<string, string>; });
      for (const k of need) { const t = types[ds.measures[k].column ?? k] ?? '', sketch = /^bitmap/.test(t) ? 'bitmap' as const : /^hll/.test(t) ? 'hll' as const : undefined; if (sketch) x.measures[k] = { ...ds.measures[k], sketch }; }
    }
    return x;
  }
  /** 执行一个汇总查询 */
  async function aggregate(raw: Dataset, q: QueryRequest, g: Go): Promise<Row[]> {
    for (let again = false; ; again = true) {
      const ds = await tune(raw, q.measures, g);
      // 期末、日均要先知道区间里哪些天有数据
      const dates = needsDates(ds, q) ? await cached(JSON.stringify(['dates', g.key, ...src0(ds), q.range]), async s => (await run(toDatesSql(ds, q.range), { ...g, purpose: 'dates', signal: s }, raw)).map(r => String(r.d)), life(ds, q.maxAge), g.signal) : undefined;
      const rows = await run(toSql(ds, q, dates), g, raw), found = q.dims.filter(k => !isTime(k) && !ds.dims[k].blank && rows.some(r => r[k] === ''));
      if (!found.length || again) return rows;
      // 有空字符串：记下来，和 NULL 合并后重新查一次，否则会出现两个“（空）”
      blanks.set(`${g.space} ${raw.id}`, new Set([...(blanks.get(`${g.space} ${raw.id}`) ?? []), ...found]));
    }
  }
  /** 打开看板时几个指标卡往往只有指标不同：攒几毫秒，合并成一条查 */
  function merged(ds: Dataset, q: QueryRequest, g: Go): Promise<Row[]> {
    const { measures: _m, widget: _w, maxAge: _a, ...same } = q;
    if (!mergeMs || q.sort || q.limit !== maxRows) return aggregate(ds, q, g);
    const key = JSON.stringify([g.key, ds, same]);
    return new Promise((ok, no) => {
      const job: Job = { q, go: g, ok, no }, on = batches.get(key);
      if (on) { on.push(job); return; }
      const jobs = [job];
      batches.set(key, jobs);
      setTimeout(() => { batches.delete(key); void flush(ds, jobs); }, mergeMs);
    });
  }
  async function flush(ds: Dataset, jobs: Job[]) {
    const live = jobs.filter(j => !j.go.signal?.aborted || (j.no(cancelled()), false));
    const alone = (j: Job) => aggregate(ds, j.q, j.go).then(j.ok, j.no);
    if (live.length < 2) { live.forEach(alone); return; }
    const all = new AbortController(), stop = () => { if (live.every(j => j.go.signal?.aborted)) all.abort(); };
    live.forEach(j => j.go.signal?.addEventListener('abort', stop, { once: true }));
    const ages = live.map(j => j.q.maxAge).filter((x): x is number => x != null);
    try {
      const rows = await aggregate(ds, { ...live[0].q, measures: [...new Set(live.flatMap(j => j.q.measures))], ...(ages.length && { maxAge: Math.min(...ages) }) }, { ...live[0].go, widget: [...new Set(live.map(j => j.go.widget).filter(Boolean))].join(','), signal: all.signal });
      live.forEach(j => j.ok(rows));
    } catch (e) {
      // 合并后出错可能只是其中一个指标的问题：分开再查，别的图照常出数
      if (all.signal.aborted) live.forEach(j => j.no(e)); else await Promise.all(live.map(alone));
    } finally { live.forEach(j => j.go.signal?.removeEventListener('abort', stop)); }
  }

  /** at.space 哪个空间；at.signal 发起请求的人不要结果了（页面关了、条件变了） */
  function forUser(user: User, at: { space: string; signal?: AbortSignal }): Required<DataSource> {
    const { space, signal } = at;
    /** 按七步判断一遍，定下账号和条件；不能看就在这里报错 */
    async function go(purpose: QueryCtx['purpose'], dataset: string | Dataset, via: (Via & { widget?: string }) | undefined, fields: string[] = [], sig = signal): Promise<{ g: Go; ds: Dataset }> {
      // 只有建数据集时的看表、预览能给定义，别处都按 id 取存着的那一份：定义里写着看数方式和字段，不能由请求的人说了算
      if (typeof dataset !== 'string' && purpose !== 'meta' && purpose !== 'preview') fail('dataset 应为数据集 id');
      const d = await decide({ user, space, dataset, fields, board: via?.board, mine: via?.mine }), call = callInfo();
      if (call) call.decided = d;
      const { dataset: ds } = must(d);
      return { ds, g: { user, space, as: d.as, ...(d.account && { account: d.account }), ...(d.scope && { scope: d.scope }), purpose, board: via?.board ?? d.board, widget: via?.widget, signal: sig, key: `${space} ${d.key}`, decided: d } };
    }
    /** 记一笔没有真的查库的：用了缓存，或者被拦下来 */
    const noted = <T extends { rows: unknown[] }>(purpose: AccessNote['purpose'], q: { dataset: string; board?: string; widget?: string }, exporting: boolean, fn: () => Promise<T>): Promise<T> => withCall({ exporting }, async () => {
      const t = Date.now(), note = (rows: number, error?: string) => { const c = callInfo()!; if (!c.sqls) o.onAccess?.({ user, space, purpose, board: q?.board ?? c.decided?.board, widget: q?.widget, dataset: q?.dataset, decided: c.decided, rows, ms: Date.now() - t, error }); };
      try { const r = await fn(); note(r.rows.length); return r; } catch (e) { note(0, (e as Error).message); throw e; }
    });
    const conf = async () => (await repo.in(space).load()).config;
    /** 空间的成员能用哪些表。不是成员的不能找表、看表 */
    async function mine(): Promise<Set<string>> {
      const s = (await conf()).space;
      if (!s?.members.some(m => m.user === user.id)) throw new BIError('空间的成员才能找表、建数据集', 403);
      return tablesFor(s, user.id)!;
    }
    /** “大家看一样的”默认不给看的人看明细和导出，空间超管按看板打开；看板上放着的明细表照常能看 */
    async function rowsAllowed({ role, view, board, dataset }: Decision, q: DetailRequest) {
      if (role !== 'viewer' || view !== 'same' || !board) return;
      const b = (await conf()).published[board], w = b?.widgets.find(w => w.id === q.widget && w.type === 'detail');
      if (b?.detail || (w && q.limit <= BROWSE_ROWS && [...q.dims, ...q.measures].every(k => widgetFields(w, dataset!).includes(k)))) return;
      throw new BIError(`「${dataset!.title}」是“大家看一样的”，这个看板没有打开明细和导出。需要的话请联系空间超管`, 403);
    }
    /** 数据截至：日期列的最大值。先只看最近两个月的分区，没有再看全表；最早一天很少变，一天查一次 */
    async function range(ds: Dataset, go: Go, maxAge?: number, sig = signal): Promise<DateInfo> {
      const g: Go = { ...go, purpose: 'dates' }, id = [g.key, ...src0(ds)];
      const [first, last] = await Promise.all([
        cached(JSON.stringify(['first', ...id]), async s => (await run(toFirstDateSql(ds), { ...g, signal: s }, ds))[0]?.d ?? null, Math.min(86_400_000, ttl() * 288), sig),
        cached(JSON.stringify(['last', ...id]), async s => {
          const read = async (since?: string) => (await run(toLastDateSql(ds, since), { ...g, signal: s }, ds))[0];
          const r = await read(addDays(iso(new Date()), ds.timeGrain === 'month' ? -400 : -62));
          return r?.d ? r : read();
        }, life(ds, maxAge), sig)
      ]);
      // 一行都查不到：先说是不是数据权限的原因
      if (!last?.d) fail(g.decided.zero ? g.decided.said : `数据集「${ds.title}」里没有查到数据${g.as === 'space' ? '' : `。${g.decided.said}`}`);
      const to = String(last.d), from = first ? String(first) : to;
      return { from: from < to ? from : to, to, ...(last.t && { time: String(last.t) }) };
    }
    /** 下拉取值只扫最近一年的分区；老数据里才有的取值不出现 */
    const recent = async (ds: Dataset, g: Go, sig: AbortSignal) => { const r = await range(ds, g, undefined, sig), y = yearAgo(r.to); return { from: r.from > y ? r.from : y, to: r.to }; };
    /** 筛选用到的字段 */
    const usedIn = (fs: { field: string; levels?: string[] }[]) => fs.flatMap(f => [f.field, ...(f.levels ?? [])]);
    const src: Required<DataSource> = {
      async dateRange(id, via) { const { ds, g } = await go('dates', id, via); return range(ds, g); },
      async values(id, field, within, via) {
        const { ds: known } = await go('values', id, via), d = Object.hasOwn(known.dims, field) ? known.dims[field] : fail(`数据集「${known.title}」没有维度 ${field}`), fs = (within ?? []).filter(isActive).map(f => validateFilter(known, f)), used = [field, ...usedIn(fs)];
        const { ds, g } = await go('values', id, via, used);
        return cached(JSON.stringify(['values', g.key, ...src0(ds), field, d, fs]), async s => {
          const codec = await codecOf(ds, used, o.dict);
          const rows = await run(toValuesSql(ds, field, { range: await recent(ds, g, s), filters: codec.filters(fs) }), { ...g, signal: s }, ds);
          return codec.values(field, rows.map(x => (x.v == null || x.v === '' ? NULL_LABEL : String(x.v))));
        }, ttl(), signal);
      },
      async tree(id, levels, via) {
        if (!Array.isArray(levels) || !levels.length || levels.some(l => typeof l !== 'string')) fail('levels 应为维度数组');
        const { ds, g } = await go('values', id, via, levels);
        if (levels.some(l => !Object.hasOwn(ds.dims, l))) fail('levels 应为维度数组');
        return cached(JSON.stringify(['tree', g.key, ...src0(ds), levels]), async s => {
          const codec = await codecOf(ds, levels, o.dict), orders = levels.map(l => new Map((ds.dims[l].values ?? codec.known(l) ?? []).map((v, i) => [v, i])));
          const rows = codec.rows(await run(toTreeSql(ds, levels, { range: await recent(ds, g, s) }), { ...g, signal: s }, ds), levels), seen = new Set<string>();
          return rows.map(x => levels.map(l => String(x[l]))).filter(p => { const k = p.join('\u0001'); return !seen.has(k) && !!seen.add(k); })
            .sort((a, b) => { for (let i = 0; i < levels.length; i++) { const d = (orders[i].get(a[i]) ?? 1e9) - (orders[i].get(b[i]) ?? 1e9) || a[i].localeCompare(b[i], 'zh'); if (d) return d; } return 0; });
        }, ttl(), signal);
      },
      query: (req, sig = signal) => noted('query', req, false, async () => {
        const { ds: known } = await go('query', req?.dataset, req), { maxAge, board, widget, mine, ...q } = validateQuery(known, req, maxRows), used = [...q.filters, ...(q.having?.filters ?? [])];
        const { ds, g } = await go('query', known.id, { board, widget, mine }, [...q.dims, ...q.measures, ...usedIn(used), ...(q.having?.by ?? [])], sig);
        return cached(JSON.stringify(['query', g.key, ds, q]), async s => {
          const codec = await codecOf(ds, [...q.dims, ...used.flatMap(f => f.levels ?? [f.field])], o.dict), x: QueryRequest = { ...q, filters: codec.filters(q.filters), ...(maxAge != null && { maxAge }) }, ctx: Go = { ...g, signal: s };
          const got = await merged(ds, x, ctx), keep = [...q.dims, ...q.measures], rows = numeric(codec.rows(got.map(r => Object.fromEntries(keep.map(k => [k, r[k]]))), q.dims), q.measures);
          const notes = Object.fromEntries(expandMeasures(ds, q.measures).filter(k => !derived(ds.measures[k])).flatMap(k => { const t = blockedReason(ds, k, q.dims, q.filters, { time: q.time?.[k], range: q.range }); return t ? [[k, t]] : []; }));
          // 到了行数上限：后面的行没有显示，要说一声。只要前几行的（前 N 项）不算
          if (q.limit === maxRows && rows.length >= maxRows) notes._rows = `结果超过 ${maxRows} 行，只显示前 ${maxRows} 行（合计仍是全部数据的合计）。可以加筛选条件，或者减少维度`;
          if (codec.missing.length) notes._dict = `平台字典暂时读不到，${codec.missing.map(k => `“${ds.dims[k].label}”`).join('、')}先显示编码`;
          // 给人看的 SQL 只有自己这几个指标，和实际合并执行的结果一样
          const shown = o.exposeSql === false ? '' : await sqlOf(ds, x, ctx);
          return { rows, ...(shown && { sql: shown }), ...(Object.keys(notes).length && { notes }) };
        }, life(ds, maxAge), sig);
      }),
      detail: (req, sig = signal) => noted('detail', req, Number(req?.limit) > BROWSE_ROWS, async () => {
        const { ds: known } = await go('detail', req?.dataset, req), all = validateDetail(known, req), used = [...all.filters, ...(all.having?.filters ?? [])], max = (o.settings?.() ?? DEFAULT_SETTINGS).exportLimit;
        const { ds, g } = await go('detail', known.id, all, [...all.dims, ...all.measures, ...usedIn(used)], sig);
        await rowsAllowed(g.decided, all);
        if (all.offset >= max) throw new BIError(`明细最多看、最多导出前 ${max} 行，请先缩小条件`, 403);
        const q = { ...all, limit: Math.min(all.limit, max - all.offset) }, codec = await codecOf(ds, [...q.dims, ...used.flatMap(f => f.levels ?? [f.field])], o.dict), x = { ...q, filters: codec.filters(q.filters) }, fine = await tune(ds, q.measures, g);
        const sql = toDetailSql(fine, x), [rows, count] = await Promise.all([run(sql, g, ds), cached(JSON.stringify(['count', g.key, ds, x.range, x.filters, x.having]), s => run(toCountSql(ds, x), { ...g, purpose: 'count', signal: s }, ds), life(ds, q.maxAge), sig)]);
        return { rows: numeric(codec.rows(rows, q.dims), q.measures), total: Number(count[0]?.total ?? 0), ...sqlOut(guarded(sql, g)) };
      }),
      // 只列他能用来搭报表的表。数据网关按业务名称找；没有接、连不上时按表名找
      async tables(q) {
        const can = await mine(), text = String(q ?? '').slice(0, 200), words = text.toLowerCase().split(/[\s,，、;；/]+/).filter(Boolean);
        const found = o.meta?.search ? (await o.meta.search(text, user).catch(e => { if ((e as BIError).status !== 503) throw e; return [] as TableInfo[]; })).filter(t => can.has(plainTable(t.name))) : [], has = new Set(found.map(t => plainTable(t.name)));
        return [...found, ...[...can].filter(t => !has.has(t) && words.every(w => t.toLowerCase().includes(w))).map(name => ({ name }))];
      },
      async table(name) {
        if (typeof name !== 'string' || !TABLE_RE.test(name)) fail('表名应为 库名.表名');
        await mine();
        const { g } = await go('meta', probe({ table: name }), undefined);
        // 网关明确说不行（没权限、已废弃）时照实告诉用户；只是连不上时退回表结构
        let off = !o.meta?.table;
        const m = await o.meta?.table?.(name, user).catch(e => { if ((e as BIError).status !== 503) throw e; off = true; return null; });
        if (m) return m;
        const rows = await run(toColumnsSql(name), g);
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
        await mine();
        const info = from.sql ? checkSql(from.sql) : null, { g } = await go('preview', probe(from), undefined), meta = from.table ? await src.table(from.table).catch(() => null) : null;
        if (info?.star) warnings.push('SQL 里用了 SELECT *：表加字段后结果会变，请把要用的字段写出来');
        const dateField = ds?.dateField ?? meta?.dateField;
        const day = dateField ? await range({ ...probe(from), dateField }, g).then(r => r.to, () => undefined) : undefined;
        if (!dateField && from.table) warnings.push('没有识别到日期列，预览直接取前几行');
        if (dateField && !day) warnings.push(`日期列 ${dateField} 里没有数据，或者你没有权限看`);
        if (dateField && meta?.partitions?.length && !meta.partitions.includes(dateField)) warnings.push(`日期列 ${dateField} 不是分区列（分区列是 ${meta.partitions.join('、')}），每次查询都会扫描全部数据，会比较慢`);
        const sql = toPreviewSql(from, { dateField, date: day, limit: n }), known = new Map((meta?.columns ?? []).map(c => [c.name, c])), rows = numeric(await run(sql, g, ds ?? undefined), [...known.values()].filter(c => NUMERIC.test(c.type)).map(c => c.name));
        const names = rows.length ? Object.keys(rows[0]) : meta?.columns.map(c => c.name) ?? info?.columns ?? [];
        const guess = (k: string): string => { const v = rows.find(r => r[k] != null)?.[k]; return typeof v === 'number' || (typeof v === 'string' && /^-?\d+\.\d+$/.test(v)) ? 'DOUBLE' : typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? 'DATE' : typeof v === 'string' && /^\d{4}-\d\d-\d\d \d\d:/.test(v) ? 'DATETIME' : 'VARCHAR'; };
        const columns: Column[] = names.map(k => known.get(k) ?? { name: k, type: guess(k) });
        // 登记的表粒度和实际对不上时，不能相加的指标会算错
        if (ds?.grain?.length && ds.table && day) {
          const [c] = await run(`SELECT COUNT(*) AS n, COUNT(DISTINCT CONCAT(${ds.grain.map(k => `IFNULL(${ds.dims[k].column ?? k}, '')`).join(", '|', ")})) AS u FROM ${ds.table} WHERE ${ds.dateField} = '${day}'`, g).catch(() => []);
          if (c && Number(c.n) > Number(c.u)) warnings.push(`表的粒度登记为“每${ds.timeGrain === 'month' ? '月' : '天'}每个${ds.grain.map(k => ds.dims[k].label).join(' × ')}一行”，但最近一${ds.timeGrain === 'month' ? '期' : '天'}有 ${c.n} 行、只有 ${c.u} 个组合，请核对`);
        }
        return { columns, rows, sql, ...(warnings.length && { warnings }) };
      },
      // 只说明，不查数。能打开、但暂时不出数的，原因写在 error 里
      async scope(id, via) {
        const d = await decide({ user, space, dataset: id, board: via?.board, mine: via?.mine }), ds = d.dataset;
        if (!ds || (!d.ok && d.status! < 420)) { must(d); return fail(d.why!); }
        const metas = await tableInfo(tablesOf(ds), user), title = (t: string) => metas.get(t)?.title, applyUrl = o.settings?.().applyUrl;
        return {
          by: d.as, account: d.as === 'self' ? '你的 SR 账号' : '空间账号', view: d.view, rules: d.rules.map(r => ({ ...r, ...(title(r.table) && { title: title(r.table) }) })), tables: tablesOf(ds).map(name => ({ name, ...(title(name) && { title: title(name) }), ...(metas.get(name)?.owner && { owner: metas.get(name)!.owner }) })),
          ...(d.zero && { zero: true }), masked: maskedOf(ds, metas), ...(d.ok ? { summary: d.said } : { error: d.why }), ...(applyUrl && d.as !== 'space' && { applyUrl })
        };
      }
    };
    /** “查看 SQL”里显示的语句 */
    async function sqlOf(ds: Dataset, x: QueryRequest, g: Go): Promise<string> {
      const fine = await tune(ds, x.measures, g), dates = needsDates(fine, x) ? await cached(JSON.stringify(['dates', g.key, ...src0(ds), x.range]), async s => (await run(toDatesSql(ds, x.range), { ...g, purpose: 'dates', signal: s }, ds)).map(r => String(r.d)), Math.max(ttl(), 60_000), g.signal) : undefined;
      return guarded(toSql(fine, x, dates), g);
    }
    return src;
  }
  /** 表的说明：名称、负责人、敏感字段。网关慢或者连不上时没有，不耽误别的 */
  async function tableInfo(tables: string[], user: User): Promise<Map<string, TableMeta>> {
    const got = await Promise.all(tables.map(async t => { const load = o.meta?.table?.(t, user); return [t, load ? await within(load, 3000, '数据网关没有响应').catch(() => null) : null] as const; }));
    return new Map(got.filter((x): x is [string, TableMeta] => !!x[1]));
  }
  return {
    forUser, decide, roles, rules: o.rules, tableInfo,
    /** 空间账号能不能用 */
    ping: (account: string, user: User) => o.execute('SELECT 1', { qid: randomUUID().slice(0, 8), user, space: '', as: 'space', account, purpose: 'meta' }),
    /** 这个人自己的 SR 账号能查哪些表。先一起试，不行再一张张试；说不准的不在返回里 */
    async usable(tables: string[], user: User): Promise<Map<string, boolean>> {
      const can = (ts: string[]) => o.execute(ts.map(t => `SELECT x FROM (SELECT 1 AS x FROM ${t} LIMIT 0) a`).join(' UNION ALL '), { qid: randomUUID().slice(0, 8), user, space: '', as: 'self', purpose: 'meta' }).then(() => true, e => { if (e instanceof QueryError && ['no_account', 'no_access', 'no_table'].includes(e.kind)) return false; throw e; });
      if (!tables.length) return new Map();
      return cached(JSON.stringify(['usable', user.id, tables]), async () => {
        if (await can(tables)) return new Map(tables.map(t => [t, true]));
        const out = new Map<string, boolean>();
        for (const t of tables) await can([t]).then(x => { out.set(t, x); }, () => {});
        return out;
      }, 60_000);
    },
    /** 清掉缓存 */
    clear: () => { cache.clear(); o.rules?.clear(); roles.clear(); },
    /** 给监控用 */
    stats: cache.stats
  };
}
/** 还没有保存的数据集：只用来判断能不能看、看日期范围 */
const probe = (from: { table?: string; sql?: string }) => ({ ...(from.sql ? { sql: from.sql } : { table: from.table }), id: 'preview', title: '预览', dateField: '', dims: {}, measures: {} }) as Dataset;
/** 被打码的字段：网关上登记为敏感的列 */
function maskedOf(ds: Dataset, metas: Map<string, TableMeta>): string[] {
  const from = ds.sql ? checkSql(ds.sql).from : null, secret = new Set([...metas].flatMap(([t, m]) => m.columns.filter(c => c.masked).map(c => `${t}.${c.name}`)));
  return secret.size ? [...Object.entries(ds.dims), ...Object.entries(ds.measures)].filter(([k, f]) => { const c = f.column ?? k, s = from ? from[c] : { table: ds.table!, column: c }; return s && secret.has(`${plainTable(s.table)}.${s.column}`); }).map(([, f]) => f.label) : [];
}
const columnOf = (r: Row): Column => ({ name: String(r.Field ?? r.field ?? r.COLUMN_NAME), type: String(r.Type ?? r.type ?? r.DATA_TYPE ?? ''), ...((r.Comment ?? r.comment) && { comment: String(r.Comment ?? r.comment) }) });
const yearAgo = (d: string) => { const x = new Date(`${d}T00:00:00`); x.setFullYear(x.getFullYear() - 1); return iso(x); };
export type DataService = ReturnType<typeof createDataService>;
