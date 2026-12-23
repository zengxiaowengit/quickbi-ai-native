// 用户角色：看报表的人能打开哪些看板。角色和谁在里面在管理控制台配，发布时选给哪些角色；ANBI 只在看板的发布记录里存角色编号。
// 查：一个人有哪些角色缓存 1 分钟；控制台连不上时用 5 分钟内的上一份，再久就提示稍后再试，不放行。
// 存：发布时先存到控制台，存成功才算发布。下线马上生效，不等控制台；每天对一次账，补上没存成的。
import { BIError, type BIConfig, type Person, type User, type UserRole } from '@anbi/core';
import { createRecent } from './keep';
import type { Repo } from './repo';
import { appHeaders, every } from './util';

/** 登记到控制台的一个看板 */
export interface RoleBoard { space: string; id: string; title: string; roles: string[] }
/** 管理控制台 */
export interface RoleSource {
  list(): Promise<UserRole[]>;
  /** 这个人有哪些用户角色（编号） */
  of(user: User): Promise<string[]>;
  /** 几个角色一共多少人，一个人有几个角色只算一次 */
  count(roles: string[]): Promise<number>;
  /** 按姓名、工号找人 */
  people(q: string): Promise<Person[]>;
  /** 登记或更新看板发布给哪些角色。会重复调用，按空间和 id 覆盖 */
  save(b: RoleBoard): Promise<void>;
  remove(space: string, id: string): Promise<void>;
  /** 现在登记了哪些看板，对账用 */
  boards(): Promise<Pick<RoleBoard, 'space' | 'id'>[]>;
}
interface RolesOptions {
  /** 一份结果直接用多久，默认 1 分钟；连不上时最多用多久以前的，默认 5 分钟 */
  ttl?: number; stale?: number;
  onError?(e: unknown): void;
}
const LOST = '管理控制台暂时连不上';

export function createRoles(repo: Repo, source: RoleSource | undefined, o: RolesOptions = {}) {
  const recent = createRecent(o), kept = <T>(key: string, load: () => Promise<T>, lost: string): Promise<T> => recent.get(key, load).catch(() => { throw new BIError(`${LOST}，${lost}，请稍后再试`, 503); });
  const need = (): RoleSource => { if (!source) throw new BIError('还没有接管理控制台，没有用户角色可以选', 400); return source; };
  const ask = <T>(p: Promise<T>, lost: string): Promise<T> => p.catch(e => { o.onError?.(e); throw new BIError(`${LOST}，${lost}`, 503); });

  const self = {
    /** 接了管理控制台没有。没接时登录的人都能看到全部已发布的看板 */
    on: !!source,
    list: (): Promise<UserRole[]> => (source ? kept('list', () => source.list(), '读不到用户角色') : Promise.resolve([])),
    of: (u: User): Promise<string[]> => (source ? kept(`of:${u.id}`, () => source.of(u), '不能确认你能看哪些看板') : Promise.resolve([])),
    /** 人数读不到时返回 undefined，不挡住操作 */
    async count(roles: string[]): Promise<number | undefined> { return source && roles.length ? source.count(roles).catch(e => { o.onError?.(e); return undefined; }) : roles.length ? undefined : 0; },
    people: (q: string) => ask(need().people(q), '不能找人，已有的成员不受影响'),
    /** 不是空间成员的人能打开哪些看板：发布了，并且选给了他的某个角色 */
    async boards(c: BIConfig, u: User): Promise<ReadonlySet<string>> {
      const all = Object.entries(c.published);
      if (!source) return new Set(all.map(([id]) => id));
      if (!all.some(([, d]) => d.roles?.length)) return new Set();
      const mine = new Set(await self.of(u));
      return new Set(all.filter(([, d]) => d.roles?.some(r => mine.has(r))).map(([id]) => id));
    },
    /** 角色编号换成名字；控制台里删掉了的写明 */
    async names(ids: string[]): Promise<string[]> { const all = await self.list().catch(() => null); return ids.map(id => (all ? all.find(r => r.id === id)?.name ?? '已删除的角色' : id)); },
    save: (b: RoleBoard) => (source ? ask(source.save(b), '看板没有发布') : Promise.resolve()),
    remove(space: string, id: string) { source?.remove(space, id).catch(e => o.onError?.(e)); },
    /** 对一次账：控制台里和 ANBI 的发布记录不一样的，改成一样 */
    async reconcile() {
      if (!source) return;
      const want = new Map<string, RoleBoard>(), has = await source.boards();
      for (const [space, s] of repo.spaces()) if (s.on) for (const [id, d] of Object.entries((await repo.in(space).load()).config.published)) want.set(`${space}/${id}`, { space, id, title: d.title, roles: d.roles ?? [] });
      for (const b of has) if (!want.has(`${b.space}/${b.id}`)) await source.remove(b.space, b.id);
      for (const b of want.values()) await source.save(b);
    },
    async ping() { await source?.list(); },
    clear: recent.clear,
    close() { stop(); }
  };
  const stop = source ? every(86_400_000, self.reconcile, o.onError) : () => {};
  return self;
}
export type Roles = ReturnType<typeof createRoles>;

/** 演示和测试用的管理控制台：放在内存里。members 是每个角色里有哪些人 */
export function memoryRoles(roles: (Omit<UserRole, 'people'> & { members: string[] })[], people: Person[] = []): RoleSource & { saved: Map<string, RoleBoard> } {
  const saved = new Map<string, RoleBoard>(), union = (ids: string[]) => new Set(roles.filter(r => ids.includes(r.id)).flatMap(r => r.members)).size;
  return {
    saved,
    async list() { return roles.map(({ members, ...r }) => ({ ...r, people: members.length })); },
    async of(u) { return roles.filter(r => r.members.includes(u.id)).map(r => r.id); },
    async count(ids) { return union(ids); },
    async people(q) { return people.filter(p => p.user === q || p.name.includes(q) || p.user.includes(q)).slice(0, 20); },
    async save(b) { saved.set(`${b.space}/${b.id}`, b); },
    async remove(space, id) { saved.delete(`${space}/${id}`); },
    async boards() { return [...saved.values()]; }
  };
}

/**
 * 管理控制台的 HTTP 接口。接口两边还没有定稿（DQ-004），下面是按对接方案先写的，都待确认，定稿后只改这个函数：
 * - GET /roles → { roles: [{ id, name, dept, people }] }；GET /users/<工号>/roles → { roles: [编号] }；GET /roles/count?ids= → { people }
 * - GET /users?q= → { users: [{ user, name, dept }] }
 * - POST /boards 登记，参数同 RoleBoard；POST /boards/remove { space, id }；GET /boards → { boards: [{ space, id }] }
 * - 签名和平台字典用同一种，见 appHeaders
 */
export function httpRoles(o: { url: string; appCode: string; secret: string; fetch?: typeof fetch }): RoleSource {
  const base = o.url.replace(/\/+$/, ''), get = o.fetch ?? fetch, q = encodeURIComponent;
  async function call(method: 'GET' | 'POST', path: string, data?: object): Promise<any> {
    const body = data ? JSON.stringify(data) : '', url = new URL(base + path);
    const res = await get(url, { method, redirect: 'error', signal: AbortSignal.timeout(5000), headers: { accept: 'application/json', ...appHeaders(o, method, url.pathname + url.search, body), ...(data && { 'content-type': 'application/json' }) }, ...(data && { body }) });
    if (!res.ok) throw new Error(`管理控制台返回 ${res.status}`);
    return method === 'GET' ? res.json() : null;
  }
  // 返回的不是约定的样子时按出错处理：宁可看不到，不能当成全部都能看
  const rows = (r: any, k: string, ok: (x: any) => boolean): any[] => { if (!Array.isArray(r?.[k]) || !r[k].every(ok)) throw new Error(`管理控制台返回的格式不对：应有数组 ${k}`); return r[k]; };
  const text = (x: unknown) => typeof x === 'string' && !!x;
  return {
    list: async () => rows(await call('GET', '/roles'), 'roles', x => text(x?.id) && text(x?.name)),
    of: async u => rows(await call('GET', `/users/${q(u.id)}/roles`), 'roles', text),
    async count(ids) { const n = (await call('GET', `/roles/count?ids=${ids.map(q).join(',')}`))?.people; if (typeof n !== 'number') throw new Error('管理控制台返回的格式不对：应有 people'); return n; },
    people: async x => rows(await call('GET', `/users?q=${q(x)}`), 'users', p => text(p?.user) && text(p?.name)),
    save: b => call('POST', '/boards', b),
    remove: (space, id) => call('POST', '/boards/remove', { space, id }),
    boards: async () => rows(await call('GET', '/boards'), 'boards', b => text(b?.space) && text(b?.id))
  };
}
