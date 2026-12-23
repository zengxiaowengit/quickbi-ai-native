// 空间相关的事：能进哪些空间、发布和它前面的检查、看数方式的影响、空间里的表、权限检查、访问记录。
// 页面、AI 命令都通过 ConfigStore.spaces 调到这里。
import {
  addDays, BIError, boardOf, fail, guardSql, iso, memberOf, needsDates, ownersText, plainTable, ROLE_NAMES, roleIn, tablesFor, tablesOf, toSql, usedSets, validateQuery,
  type AccessCheck, type AccessLog, type CheckNote, type CommitMeta, type CommitResult, type Dashboard, type Dataset, type DocChange, type Person, type Published, type PublishCheck, type SpaceAccount, type SpaceDoc, type SpaceInfo, type SpaceService, type SpaceTable, type User, type UserRole
} from '@anbi/core';
import type { Audit } from './audit';
import type { DataService } from './data';
import type { Repo } from './repo';
import type { RoleBoard } from './roles';
import type { RuleBook } from './rules';
import type { Space } from './space-repo';
import type { Rights } from './view';

interface SpacesOptions {
  repo: Repo; data: DataService; audit?: Audit;
  /** 服务器上配好的空间账号，新建空间时选 */
  accounts?: SpaceAccount[];
}
const NO_RULES = '还没有接 SR 的权限表', DAYS = 30;

export function createSpaces(o: SpacesOptions) {
  const { repo, data } = o, { roles } = data, labels = (b: RuleBook, t: string) => { const r = b.tables.get(t); return Array.isArray(r) ? [...new Set(r.map(x => b.dims[x.dim].label))] : []; };
  const rulesOf = (tables: string[]): Promise<RuleBook> => { if (!data.rules) throw new BIError(NO_RULES, 503); return data.rules.rules(tables).catch(() => { throw new BIError('暂时读不到 SR 的权限表，请过几分钟再试', 503); }); };
  /** 每张表最近一次读到的过滤方式。只给空间的表列表看，可以很旧；查数和发布检查不用它，那边最多用 5 分钟以前的 */
  const lately = new Map<string, { filter: SpaceTable['filter']; at: string }>();
  /** 把这些表的过滤方式读进 lately。读不到时用上一次的，返回那是什么时候的；有一张从来没读到过就报错，不能说成没有登记 */
  async function readFilters(tables: string[]): Promise<string | undefined> {
    if (!tables.length || !data.rules) return;
    try {
      const book = await rulesOf(tables), at = new Date().toISOString();
      for (const t of tables) { const r = book.tables.get(t); lately.set(t, { at, filter: r === 'open' ? 'open' : r ? r.map(x => ({ by: x.dim, label: book.dims[x.dim].label })) : 'none' }); }
    } catch (e) {
      if (tables.some(t => !lately.has(t))) throw e;
      return tables.map(t => lately.get(t)!.at).sort()[0];
    }
  }
  /** 部门空间只列本部门的角色，和没有写部门的 */
  const rolesFor = async (s: SpaceDoc): Promise<UserRole[]> => (await roles.list()).filter(r => s.kind === 'unified' || !r.dept || r.dept.includes(s.title) || s.title.includes(r.dept));

  /** 能不能进这个空间；看报表的人要有能打开的看板 */
  async function roleOf(user: User, id: string, s: SpaceDoc): Promise<SpaceInfo['role']> {
    if (memberOf(s, user.id)) return roleIn(s, user.id);
    return s.on && (await roles.boards((await repo.in(id).load()).config, user)).size ? 'viewer' : undefined;
  }

  /** 发布前检查。errors 拦住发布 */
  async function publishCheck(user: User, space: Space, id: string, d: Dashboard, to: string[]): Promise<PublishCheck> {
    const { config: c, meta } = await space.load(), s = c.space!, errors: CheckNote[] = [], warnings: CheckNote[] = [], sets = usedSets(d).map(k => c.datasets[k]).filter(x => !!x), all = [...new Set(sets.flatMap(tablesOf))], owner = ownersText(s);
    const known = to.length ? await rolesFor(s) : [], bad = roles.on ? to.filter(r => !known.some(x => x.id === r)) : [];
    if (bad.length) errors.push({ text: `不能选用户角色 ${bad.join('、')}`, how: s.kind === 'dept' ? '它不在管理控制台里，或者不是这个部门的。' : '它不在管理控制台里。' });
    const [read, metas] = await Promise.all([rulesOf(all).then(b => ({ book: b, off: '' }), e => ({ book: undefined, off: (e as Error).message })), data.tableInfo(all, user)]), { book, off } = read, wide: Dataset[] = [];
    for (const ds of sets) {
      const ts = tablesOf(ds), each = ds.view !== 'same', dims = [...new Set(book ? ts.flatMap(t => labels(book, t)) : [])];
      if (each && off) errors.push({ text: `${off}，“${ds.title}”是“各看各的”，查不出数`, how: '请联系平台管理员。' });
      if (each && book) for (const t of ts) if (!book.tables.has(t)) errors.push({ text: `${metas.get(t)?.title ?? t}没有登记要不要按行过滤，“${ds.title}”查不出数`, how: '请数仓登记过滤字段，或者写明不用过滤。登记好以后再发布。' });
      if (each && dims.length > 1) warnings.push({ text: `“${ds.title}”同时按${dims.join('和')}过滤`, how: `${dims.join('、')}都有权限的人才看得到数，只有一样的人看到 0 行。` });
      if (!each && !roles.on) errors.push({ text: `“${ds.title}”是“大家看一样的”，但还没有接管理控制台，登录的人都能打开`, how: `先接管理控制台，或者请${owner}改成“各看各的”。` });
      if (!each && dims.length) { wide.push(ds); warnings.push({ text: `“${ds.title}”是“大家看一样的”，但它的表登记了要按${dims.join('、')}过滤`, how: `能打开的人都会看到全部${dims.join('、')}。${ds.viewBy ? `${ds.viewBy} ${ds.viewAt} 设的。` : ''}` }); }
    }
    if (metas.size) for (const t of all) if (metas.has(t) && !metas.get(t)!.owner) warnings.push({ text: `${metas.get(t)!.title ?? t}没有登记负责人`, how: '数字有疑问时没有人可以问。' });
    if (!to.length && roles.on) warnings.push({ text: '没有选用户角色', how: '发布以后也没有人能看到。' });
    if (meta[`dashboard:${id}`]?.actor === 'ai') warnings.push({ text: 'AI 改过，发布前请看一遍', how: '电脑和手机预览里各看一遍。' });
    const people = await roles.count(to);
    return { errors, warnings, ...(people != null && { people }), ...(wide.length && { confirm: `我知道：选中的${people != null ? ` ${people} 人` : '角色里的人'}会看到“${wide.map(x => x.title).join('”“')}”的全部数据` }) };
  }

  /**
   * 提交配置。发布前先检查，再把看板登记到管理控制台，登记成功才算发布；没提交成就把登记改回去。
   * 下线马上生效，控制台那边随后去掉，没去掉的每天对账时补上
   */
  async function commit(user: User, r: Rights, changes: DocChange[], meta: Partial<CommitMeta>): Promise<CommitResult> {
    const space = repo.in(r.space), who = { admin: r.admin() }, list = Array.isArray(changes) ? changes : [], pubs = list.filter(c => c?.kind === 'published'), up = pubs.filter(c => c.body), { config: c } = await space.load();
    if (!roles.on && list.some(x => x?.kind === 'dataset' && (x.body as Dataset | null)?.view === 'same' && c.datasets[x.id]?.view !== 'same')) throw new BIError('还没有接管理控制台，登录的人都能打开已发布的看板，先不能设成“大家看一样的”', 422);
    if (!pubs.length) return space.commit(user, changes, meta, who);
    // 先按正式提交检查一遍，都通过了再动控制台
    await space.commit(user, changes, meta, { ...who, dry: true });
    for (const x of up) {
      const d = x.body as Published, { errors } = await publishCheck(user, space, x.id, boardOf(d), d.roles ?? []);
      if (errors.length) throw new BIError(`「${d.title}」不能发布：${errors.map(e => `${e.text}。${e.how}`).join('')}`, 422);
    }
    const entry = (id: string, d: Published): RoleBoard => ({ space: space.id, id, title: d.title, roles: d.roles ?? [] }), saved: string[] = [];
    try {
      for (const x of up) { saved.push(x.id); await roles.save(entry(x.id, x.body as Published)); }
      const done = await space.commit(user, changes, meta, who);
      for (const x of pubs) if (!x.body) roles.remove(space.id, x.id);
      return done;
    } catch (e) {
      for (const id of saved) { const old = c.published[id]; if (old) await roles.save(entry(id, old)).catch(() => {}); else roles.remove(space.id, id); }
      throw e;
    }
  }

  /** 权限检查里显示的 SQL：看板上第一个用这个数据集的组件，最近 30 天 */
  function sample(d: Dashboard, ds: Dataset): string {
    const to = iso(new Date()), w = d.widgets.find(w => (w.dataset ?? d.dataset) === ds.id && w.measures?.length), base = { dataset: ds.id, range: { from: addDays(to, 1 - DAYS), to }, filters: [], limit: 1000 };
    for (const q of [w && { ...base, dims: w.dims ?? [], measures: w.measures! }, { ...base, dims: [], measures: Object.keys(ds.measures).slice(0, 1) }]) if (q) try {
      const { maxAge: _a, board: _b, widget: _w, mine: _m, ...x } = validateQuery(ds, q, base.limit);
      return toSql(ds, x, needsDates(ds, x) ? [to] : undefined);
    } catch { /* 这个组件的写法特别，换简单的 */ }
    return ds.sql ?? `SELECT * FROM ${ds.table}`;
  }

  return {
    commit, roleOf,
    /** 没有指定空间时进哪个：上次用的，再是第一个能进的 */
    async enter(user: User): Promise<string> {
      const all = repo.spaces().filter(([, s]) => s.on), last = await repo.lastSpace(user).catch(() => undefined);
      const order = [...all.filter(([id]) => id === last), ...all.filter(([id, s]) => id !== last && memberOf(s, user.id)), ...all.filter(([id, s]) => id !== last && !memberOf(s, user.id))];
      for (const [id, s] of order) if (await roleOf(user, id, s).catch(() => undefined)) return id;
      return all[0]?.[0] ?? 'main';
    },

    /** 某个人能用的空间操作 */
    of(user: User, rights: () => Rights): SpaceService {
      const at = () => repo.in(rights().space), conf = async () => (await at().load()).config;
      const info = async (id: string, s: SpaceDoc, admin: boolean): Promise<SpaceInfo> => {
        const role = await roleOf(user, id, s).catch(() => undefined), base = { id, title: s.title, kind: s.kind, ...(s.desc && { desc: s.desc }), on: s.on, ...(role && { role }) };
        if (!admin) return base;
        const c = (await repo.in(id).load()).config;
        return { ...base, account: s.account, source: o.accounts?.find(a => a.name === s.account)?.source, owners: s.members.filter(m => m.role === 'owner').map(m => ({ user: m.user, name: m.name })), members: s.members.length, boards: Object.keys(c.dashboards).length, published: Object.keys(c.published).length };
      };
      return {
        async list() {
          const admin = rights().admin(), all = await Promise.all(repo.spaces().map(([id, s]) => info(id, s, admin)));
          return admin ? all : all.filter(s => s.role);
        },
        async accounts() { rights().needAdmin('看空间账号'); return o.accounts ?? []; },
        async save(id, patch, create) {
          rights().needAdmin('管理全部空间');
          const old = repo.spaces().find(([k]) => k === id)?.[1];
          if (patch.account && patch.account !== old?.account) {
            if (o.accounts && !o.accounts.some(a => a.name === patch.account)) fail(`没有空间账号 ${patch.account}。可用：${o.accounts.map(a => a.name).join('、')}`);
            await data.ping(patch.account, user).catch(() => { throw new BIError('空间账号连不上，请联系平台管理员', 422); });
          }
          await repo.saveSpace(user, id, patch, create);
          const s = repo.in(id).doc()!;
          return info(id, s, true);
        },
        async tables(of) {
          rights().member();
          const s = (await conf()).space!, can = tablesFor(s, user.id)!, mine = s.tables.filter(t => can.has(plainTable(t.name))), names = mine.map(t => plainTable(t.name));
          const [old, metas, ok] = await Promise.all([readFilters(names), data.tableInfo(names, user), of ? data.usable(names, { id: of, name: of }).catch(() => null) : null]);
          const asOf = [old, ...[...metas.values()].map(m => m.asOf)].filter(x => !!x).sort()[0];
          return {
            tables: mine.map((t, i): SpaceTable => {
              const m = metas.get(names[i]), usable = ok?.get(names[i]);
              return {
                name: names[i], at: t.at, ...(m?.title && { title: m.title }), ...(m?.dept && { dept: m.dept }), ...(m?.owner && { owner: m.owner }), ...(m?.level && { level: m.level }),
                filter: lately.get(names[i])?.filter ?? 'none', ...(m && { sensitive: m.columns.filter(c => c.masked).length }), ...(usable != null && { usable })
              };
            }), ...(asOf && { asOf })
          };
        },
        async roles() { rights().member(); return rolesFor((await conf()).space!); },
        async people(q) { const r = rights(); if (!r.admin()) r.member(); return q.trim() ? roles.people(q.trim()) : []; },
        async publishCheck(board, to) {
          rights().member();
          const d = (await conf()).dashboards[board] ?? fail(`没有看板 ${board}`);
          return publishCheck(user, at(), board, d, to);
        },
        async viewImpact(dataset) {
          rights().member();
          const c = await conf(), ds = Object.hasOwn(c.datasets, dataset) ? c.datasets[dataset] : fail(`没有数据集 ${dataset}`), ts = tablesOf(ds), book = await rulesOf(ts), used = Object.entries(c.published).filter(([, d]) => usedSets(d).includes(dataset)), to = [...new Set(used.flatMap(([, d]) => d.roles ?? []))], people = await roles.count(to);
          return {
            filtered: ts.filter(t => labels(book, t).length).map(t => ({ table: t, labels: labels(book, t) })), unregistered: ts.filter(t => !book.tables.has(t)),
            boards: await Promise.all(used.map(async ([id, d]) => ({ id, title: d.title, roles: await roles.names(d.roles ?? []) }))), ...(people != null && { people })
          };
        },
        async accessCheck(who, board, dataset): Promise<AccessCheck> {
          rights().owner();
          const c = await conf(), s = c.space!, m = memberOf(s, who), found: Person | undefined = (roles.on ? await roles.people(who).catch(e => { if (m) return []; throw e; }) : []).find(p => p.user === who), person: Person = found ?? (m || !roles.on ? { user: who, name: m?.name ?? who } : fail(`找不到工号 ${who}，请先按姓名找`));
          const d = c.published[board] ?? c.dashboards[board] ?? fail(`没有看板 ${board}`), id = dataset ?? d.dataset, u: User = { id: who, name: person.name }, r = await data.decide({ user: u, space: at().id, board, dataset: id, explain: true }), metas = await data.tableInfo([...new Set(r.rules.map(x => x.table))], user);
          const can = r.role === 'viewer' ? await roles.boards(c, u).catch(() => new Set<string>()) : new Set(Object.keys(c.published)), his = r.role === 'viewer' ? new Set(await roles.of(u).catch(() => [])) : null;
          const text = r.ok && r.dataset ? sample(d, r.dataset) : undefined, out = text && r.guards ? guardSql(text, r.guards) : null;
          o.audit?.track(user, at().id, { type: 'check', board, dataset: id, text: `看的是${person.name}（${who}）` });
          return {
            person, board, dataset: id, result: !r.ok ? 'no' : r.zero ? 'zero' : 'yes', steps: r.steps, said: r.said, ...(r.ok && { account: r.account ?? '本人的 SR 账号' }), ...(text && { sql: out?.sql ?? text, marks: out?.marks ?? [] }), rules: r.rules.map(x => { const title = metas.get(x.table)?.title; return { ...x, ...(title && { title }) }; }),
            boards: await Promise.all([...can].map(async k => ({ id: k, title: c.published[k].title, roles: his ? await roles.names((c.published[k].roles ?? []).filter(x => his.has(x))) : [ROLE_NAMES[r.role]] })))
          };
        },
        async log(q) {
          if (!o.audit) return fail('没有开启访问记录');
          const r = rights(), all = !!q.all, limit = Math.min(Math.max(1, Math.floor(Number(q.limit ?? 50)) || 50), 200);
          if (all) r.needAdmin('看全部空间的访问记录'); else if (!r.admin()) r.member('看访问记录');
          const { config: c, meta } = await at().load(), mine = !r.admin() && r.role() === 'builder' ? { user: user.id, boards: Object.keys(c.dashboards).filter(id => meta[`dashboard:${id}`]?.creator?.id === user.id) } : undefined;
          const rows = await o.audit.list({ ...(!all && { space: r.space }), user: q.user, board: q.board, kind: q.action, before: q.before, limit: limit + 1, ...(mine && { only: mine }) });
          // 平台管理员看不到各空间的看板，标题只给空间里的人
          const inside = !all && r.role() !== 'viewer', opt = <K extends string, V>(k: K, v: V | null) => (v == null ? {} : { [k]: v });
          return {
            more: rows.length > limit,
            items: rows.slice(0, limit).map(e => ({
              id: e.id, at: e.at, user: e.user, name: e.name, action: e.purpose === 'export' ? 'export' : e.kind, ...opt('space', e.space && (repo.spaces().find(([k]) => k === e.space)?.[1].title ?? e.space)), ...opt('board', e.board), ...(inside && e.board && opt('title', c.dashboards[e.board]?.title ?? null)), ...opt('widget', e.widget),
              ...opt('dataset', e.dataset && ((inside && c.datasets[e.dataset]?.title) || e.dataset)), ...opt('account', e.runAs), ...opt('scope', e.scope), ...opt('ms', e.ms), ...opt('rows', e.rows), ...(e.cached && { cached: true }), ...opt('error', e.error)
            }) as AccessLog)
          };
        }
      };
    }
  };
}
export type Spaces = ReturnType<typeof createSpaces>;
