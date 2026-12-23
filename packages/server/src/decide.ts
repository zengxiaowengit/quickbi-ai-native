// 查数时的权限判断：能不能看、用哪个账号、加什么条件。功能说明里的“七步”按顺序走，哪一步没通过就停。
// 真的查数和“权限检查”调的是同一段，所以检查的结论就是实际的结论。
// 分不清的时候一律不查：读不到权限、表没有登记、SQL 认不全，都不当成“没有限制”。
import {
  BIError, boardControls, controlFields, expandMeasures, guardSql, isTime, lackOf, lackText, list, MAX_GUARD_VALUES, ownersText, plainTable, readsOf, ROLE_NAMES, roleIn, SHARE_PREFIX, usedSets, widgetFields,
  type AccessStep, type BIConfig, type Dashboard, type Dataset, type Role, type RowCond, type ScopeInfo, type ScopeRule, type TableGuard, type User
} from '@anbi/core';
import { NO_BOARD, OFF, type Repo } from './repo';
import type { Roles } from './roles';
import type { RuleSource } from './rules';
import { sha256 } from './util';

export interface Ask {
  user: User; space: string;
  /** 请求里写的看板。问数结果页、没有写的，找一个他能打开、又用到这个数据集的 */
  board?: string;
  /** 空间超管要按自己的权限看。别人写了不算 */
  mine?: boolean;
  /** 数据集 id；空间的人预览没保存的数据集时给定义 */
  dataset: string | Dataset;
  /** 用到的字段。看报表的人只能查看板里用到的 */
  fields?: string[];
  /** 权限检查：写明每一步的依据。平时查数不用 */
  explain?: boolean;
}
export interface Decision {
  ok: boolean; steps: AccessStep[];
  role: Role;
  /** 没通过：给他看的话和状态码 */
  why?: string; status?: number;
  /** self 本人的 SR 账号；space 空间账号，不加条件；rules 空间账号，按他的权限加条件 */
  as: ScopeInfo['by'];
  /** 空间账号的名字；用本人账号时没有 */
  account?: string;
  view: 'each' | 'same';
  dataset?: Dataset; board?: string;
  /** 每张表的条件，发给 SR 的每一条 SQL 都按它改写。用本人账号时没有，由 SR 过滤 */
  guards: Record<string, TableGuard> | null;
  /** 缓存用：范围一样的人一样 */
  key: string;
  /** 加了条件时的范围编号，写进记录和 SQL 注释 */
  scope?: string;
  rules: ScopeRule[];
  /** 有一种过滤字段一个值都没有 */
  zero?: boolean;
  /** 一句话说明看到的是什么范围 */
  said: string;
}

/** 看板里某个数据集用到的全部字段 */
export function fieldsOf(d: Dashboard, conf: BIConfig, dsId: string): Set<string> {
  const ds = conf.datasets[dsId], out = new Set<string>(), add = (ks: Iterable<string | undefined>) => { for (const k of ks) if (k) out.add(k); };
  for (const w of d.widgets) {
    if ((w.dataset ?? d.dataset) !== dsId) continue;
    add(widgetFields(w, ds));
    // 点数字看明细会显示数据集的明细字段
    if (!w.href) add(ds.detail ?? []);
  }
  for (const c of boardControls(d, ['date'], conf.datasets[d.dataset])) add(controlFields(c, d, ds));
  // 联动可以带来同一个看板里其他组件的维度，字段名对得上的也会用到
  for (const w of d.widgets) if (w.link) add([...(w.dims ?? []), w.series, w.cols, ...(w.drill ?? [])].filter(k => k && ds.dims[k]));
  // 比率和公式要用的基础指标一起查
  add(expandMeasures(ds, [...out].filter(k => Object.hasOwn(ds.measures, k))));
  return out;
}
const names = new WeakMap<ReadonlySet<string>, string>();
/** 能打开的看板的标识：内容一样就一样 */
export function rangeKey(v: ReadonlySet<string>): string { let k = names.get(v); if (k === undefined) names.set(v, k = [...v].sort().join()); return k; }
const usable = new WeakMap<BIConfig, Map<string, Map<string, Set<string>>>>();
/** 看报表的人能查哪些数据集的哪些字段：他能打开的看板里用到的。同一份配置、同样的看板只算一次 */
export function openFields(conf: BIConfig, boards: ReadonlySet<string>): Map<string, Set<string>> {
  const k = rangeKey(boards);
  let m = usable.get(conf), out = m?.get(k);
  if (!m) usable.set(conf, m = new Map());
  if (!out) {
    m.set(k, out = new Map());
    for (const id of boards) for (const ds of usedSets(conf.published[id])) if (Object.hasOwn(conf.datasets, ds)) { const s = out.get(ds) ?? new Set(); fieldsOf(conf.published[id], conf, ds).forEach(f => s.add(f)); out.set(ds, s); }
  }
  return out;
}

/** 范围编号：条件一样就一样，和是谁无关 */
const scopeKey = (g: Record<string, TableGuard>) => sha256(JSON.stringify(Object.entries(g).sort(([a], [b]) => (a < b ? -1 : 1)).map(([t, x]) => [t, x === 'open' ? x : x.map(c => [c.col, [...c.values].sort(), c.via ?? null])]))).slice(0, 12);
/** 数据集不存在、没有用到，说法一样：不让人猜出有哪些数据集 */
const NO_DATA = '你能打开的看板都没有用到这个数据集，不能查询它';
const BAD_SQL = '这个数据集的写法不能用，请联系建它的人';
/** 数据集从哪里取数，写成一条 SQL，用来提前看能不能加条件 */
const source = (ds: Dataset) => ds.sql ?? `SELECT * FROM ${ds.table}`;

export function createDecide(o: { repo: Repo; roles: Roles; rules?: RuleSource }) {
  return async function decide({ user, space, board, mine, dataset, fields = [], explain }: Ask): Promise<Decision> {
    const conf = (await o.repo.in(space).load()).config, s = conf.space, role: Role = s ? roleIn(s, user.id) : 'viewer', steps: AccessStep[] = [], owner = ownersText(s);
    const out: Decision = { ok: false, steps, role, as: 'space', view: 'each', guards: null, key: '', rules: [], said: '' };
    const pass = (key: AccessStep['key'], title: string, text: string, more?: string[]) => { steps.push({ key, title, ok: true, text, ...(more?.length && { more }) }); };
    const stop = (key: AccessStep['key'], title: string, text: string, why: string, status: number, more?: string[]): Decision => { steps.push({ key, title, ok: false, text, ...(more?.length && { more }) }); return { ...out, why, status, said: why }; };
    pass('who', '身份', `${user.name}，工号 ${user.id}。后面都按这个工号判断。`);

    // —— 2 看板权限 ——
    if (!s?.on) return stop('board', '看板权限', `「${s?.title ?? space}」已经停用。`, OFF, 403);
    const named = typeof board === 'string' && board && !board.startsWith(SHARE_PREFIX) ? board : undefined;
    let open: ReadonlySet<string> = new Set();
    if (role === 'viewer') {
      try { open = await o.roles.boards(conf, user); } catch (e) { return stop('board', '看板权限', '管理控制台读不到，不能确认他有哪些用户角色。', (e as Error).message, 503); }
      if (named && !open.has(named)) {
        const p = conf.published[named], his = explain ? (await o.roles.names(await o.roles.of(user).catch(() => []))).join('、') : '', to = explain && p ? (await o.roles.names(p.roles ?? [])).join('、') : '';
        return stop('board', '看板权限', p ? `看板选给了${to || '（没有选角色）'}。${user.name}的用户角色：${his || '没有'}。` : '看板没有发布，或者已经删除。', NO_BOARD, 404);
      }
      if (explain && named) {
        const mineRoles = new Set(await o.roles.of(user)), via = (conf.published[named].roles ?? []).filter(r => mineRoles.has(r));
        pass('board', '看板权限', via.length ? `能打开。看板选给了用户角色“${(await o.roles.names(via)).join('”“')}”，${user.name}在里面。` : '能打开。还没有接管理控制台，登录的人都能看已发布的看板。');
      } else pass('board', '看板权限', '能打开。');
    } else pass('board', '看板权限', `能打开。${user.name}是「${s.title}」的${ROLE_NAMES[role]}。`);

    // —— 3 数据集和表 ——
    // 没保存的数据集只有空间的人能用。看报表的人传来的定义不认，不然看数方式、字段都由他说了算
    const ds = typeof dataset === 'string' ? (Object.hasOwn(conf.datasets, dataset) ? conf.datasets[dataset] : null) : role === 'viewer' ? null : dataset, name = typeof dataset === 'string' ? dataset : '', T3 = '数据集和表';
    if (!ds) return role === 'viewer' ? stop('data', T3, `没有数据集 ${name}。`, NO_DATA, 403) : stop('data', T3, `没有数据集 ${name}。`, `没有数据集 ${name}`, 404);
    out.dataset = ds; out.view = ds.view ?? 'each';
    if (role === 'viewer') {
      const can = openFields(conf, open).get(ds.id), at = named && usedSets(conf.published[named]).includes(ds.id) ? named : [...open].find(id => usedSets(conf.published[id]).includes(ds.id));
      if (!can || !at || (explain && at !== named)) return stop('data', T3, `数据集“${ds.title}”不在这个看板里。`, NO_DATA, 403);
      out.board = at;
      const bad = fields.filter(k => !isTime(k) && !can.has(k));
      if (bad.length) return stop('data', T3, `字段 ${bad.join('、')} 不在看板里。`, `你能打开的看板里没有用到字段 ${bad.join('、')}，不能查询。能用的：${list([...can])}`, 403);
    } else out.board = named;
    let tables: string[];
    try { tables = readsOf(ds); } catch (e) { return stop('data', T3, `${(e as Error).message}。`, role === 'viewer' ? BAD_SQL : (e as Error).message, 422); }
    const here = new Set(s.tables.map(t => plainTable(t.name))), gone = tables.filter(t => !here.has(t)), lack = typeof dataset === 'string' ? [] : lackOf(s, user.id, ds);
    if (gone.length) return stop('data', T3, `表 ${gone.join('、')} 不在「${s.title}」里。`, typeof dataset === 'string' ? `用到的表 ${gone.join('、')} 已经不在「${s.title}」里了，请联系${owner}` : lackText(s, gone), 422);
    if (role !== 'viewer' && lack.length) return stop('data', T3, `表 ${lack.join('、')} 没有分给${user.name}。`, lackText(s, lack), 403);
    pass('data', T3, `数据集“${ds.title}”用到的 ${tables.length} 张表都在「${s.title}」里。`, tables);

    // —— 4 查数账号 ——
    const T4 = '查数账号', done = (text: string) => pass('run', '查数和记录', `敏感字段由 SR 打码。${text}记下谁看的、用哪个账号、当时能看的范围。`);
    if (role === 'builder') {
      Object.assign(out, { as: 'self', key: `@${user.id}`, said: '预览用你自己的 SR 账号，能看多少由 SR 决定' });
      pass('account', T4, '预览用本人的 SR 账号，能看多少由 SR 决定，ANBI 不改 SQL。');
      done('');
      return { ...out, ok: true };
    }
    out.account = s.account;
    const free = Object.fromEntries(tables.map(t => [t, 'open' as TableGuard])), T6 = '过滤条件';
    const badSql = (e: unknown, big = false) => { const m = (e as Error).message; return stop('guard', T6, `${m}。`, big ? `你能看的范围太大，这张表要换一种过滤方式，请联系${owner}` : role === 'viewer' ? BAD_SQL : m, 422); };
    if (out.view === 'same' || (role === 'owner' && !mine)) {
      const same = out.view === 'same' && (role === 'viewer' || mine);
      try { guardSql(source(ds), free); } catch (e) { return badSql(e); }
      pass('account', T4, `空间账号 ${s.account}，不加条件。${same ? `数据集选的是“大家看一样的”${ds.viewBy ? `（${ds.viewBy} ${ds.viewAt} 设的）` : ''}，能打开看板的人看到的都一样。` : '空间超管搭报表时默认看全部。'}`);
      done('所有人共用一份缓存。');
      return { ...out, ok: true, guards: free, key: '*', said: same ? '能打开这个看板的人，看到的都一样' : '正在用空间账号看全部数据' };
    }
    out.as = 'rules';
    pass('account', T4, `空间账号 ${s.account}，并按${user.name}的权限加条件。${role === 'owner' ? '切换成了“按我的权限”。' : '数据集选的是“各看各的”。'}`);

    // —— 5 行权限 ——
    const T5 = '行权限', LATER = '暂时读不到你的权限，所以先不出数。请过几分钟再试';
    if (!o.rules) return stop('scope', T5, '还没有接 SR 的权限表。按“不知道能看多少”处理，不查。', LATER, 503);
    let book, grants;
    try { [book, grants] = await Promise.all([o.rules.rules(tables), o.rules.grants(user)]); } catch { return stop('scope', T5, '读不到 SR 的权限表，手里的上一份也过了 5 分钟。按“不知道能看多少”处理，不查。', LATER, 503); }
    const off = tables.filter(t => !book.tables.has(t)), now = Date.now(), guards: Record<string, TableGuard> = {}, more: string[] = [];
    if (off.length) return stop('scope', T5, `${off.join('、')} 没有登记要不要按行过滤。分不清是不用，还是忘了，所以不查。`, `${off.join('、')} 还没有登记过滤方式，请联系${owner}`, 422);
    for (const t of tables) {
      const rs = book.tables.get(t)!;
      if (rs === 'open') { guards[t] = 'open'; more.push(`${t} 登记为不用过滤`); continue; }
      const conds: RowCond[] = [];
      for (const r of rs) {
        const { label, names } = book.dims[r.dim], got = grants.filter(g => g.dim === r.dim), on = got.filter(g => !g.ends || g.ends > now), all = on.some(g => g.value === '*'), show = (g: (typeof got)[number]) => ({ value: g.value, label: names[g.value] ?? g.value, ...(g.source && { source: g.source }), ...(g.until && { until: g.until }) });
        const values = [...new Map(on.map(g => [g.value, show(g)])).values()], expired = got.filter(g => !on.includes(g) && !values.some(v => v.value === g.value)).map(show);
        out.rules.push({ table: t, dim: r.dim, label, values: all ? 'all' : values, ...(expired.length && { expired }) });
        if (!all) conds.push({ col: r.col, values: values.map(v => v.value), ...(r.via && { via: r.via }) });
        more.push(`${t} 按${label}过滤：${all ? '全部' : list(values.map(v => v.label), 10) || '没有任何值'}${expired.length ? `（${expired.map(v => `${v.label} ${v.until} 已到期，不算`).join('、')}）` : ''}`);
      }
      guards[t] = conds.length ? conds : 'open';
    }
    pass('scope', T5, '规则和能看的值都来自 SR 的权限表，最多用 5 分钟，到期时间更早的按到期时间。', more);

    // —— 6 过滤条件 ——
    const big = Object.values(guards).some(g => g !== 'open' && g.some(c => c.values.length > MAX_GUARD_VALUES));
    let marks = 0;
    try { marks = guardSql(source(ds), guards).marks.length; } catch (e) { return badSql(e, big); }
    const key = Object.values(guards).every(g => g === 'open') ? undefined : scopeKey(guards);
    pass('guard', T6, marks ? `SQL 里有 ${marks} 处表要过滤，都加上了。加完再认一遍表，没有漏的才发出去。` : '能看全部，不用加条件。');
    done(key ? `结果按范围编号 ${key} 缓存，范围一样的人共用。` : '能看全部的人共用一份缓存。');
    const by = [...new Map(out.rules.map(r => [r.dim, r])).values()], none = by.filter(r => r.values !== 'all' && !r.values.length);
    const said = none.length ? `你还没有“${none.map(r => r.label).join('”“')}”的数据权限，所以这里没有数据` : by.every(r => r.values === 'all') ? '你能看全部数据' : by.map(r => `按${r.label}过滤，你能看：${r.values === 'all' ? '全部' : list(r.values.map(v => (v.until ? `${v.label}（${v.until} 到期）` : v.label)), 10)}`).join('；');
    return { ...out, ok: true, guards, key: key ?? '*', scope: key, said, ...(none.length && { zero: true }) };
  };
}
export type Decide = ReturnType<typeof createDecide>;
/** 没通过就抛错，通过了原样返回 */
export function must(d: Decision): Decision & { dataset: Dataset } {
  if (!d.ok) throw new BIError(d.why!, d.status);
  return d as Decision & { dataset: Dataset };
}
