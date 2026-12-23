// 一个人在一个空间里是什么角色、看到什么，以及他眼里的配置库。
// 空间成员拿到草稿和已发布的内容；看报表的人只拿到能打开的已发布看板，数据集也只留这些看板用到的字段；平台管理员不是成员时看不到看板和数据。
// 能不能改由 @anbi/core 的 checkRights 判断（见 space-repo.ts），能不能查由 decide.ts 判断，这里只管看到什么。
import {
  BIError, boardOf, derived, isSingle, parseKey, roleIn, SETTINGS_KEY, spaceForViewer,
  type BIConfig, type ConfigEvent, type ConfigSnapshot, type ConfigStore, type Dashboard, type Dataset, type DocKey, type DocMeta, type MeasureDef, type Published, type Role, type Settings, type ShareLink, type User
} from '@anbi/core';
import type { TrackNote } from './audit';
import { openFields, rangeKey } from './decide';
import type { Repo } from './repo';
import type { Roles } from './roles';
import type { Spaces } from './spaces';

export interface Who { role: Role; /** 是不是平台管理员 */ admin: boolean; /** 能打开哪些看板；空间成员不限，是 null */ boards: ReadonlySet<string> | null }
export interface RightsOptions {
  repo: Repo;
  roles: Roles;
  /** 部署时配的平台管理员，和系统设置里的合在一起算 */
  admin?(user: User): boolean;
}
/** 一个人在一个空间里的身份。同一次请求里只算一次 */
export interface Rights {
  space: string;
  admin(): boolean;
  role(): Role;
  who(): Promise<Who>;
  /** 不是空间成员时抛 403 */
  member(what?: string): void;
  owner(): void;
  needAdmin(what?: string): void;
}

export const isAdmin = (o: Pick<RightsOptions, 'repo' | 'admin'>, user: User) => o.repo.settings().admins.includes(user.id) || !!o.admin?.(user);

export function rightsOf(o: RightsOptions, user: User, space: string): Rights {
  const s = o.repo.in(space), need = (ok: boolean, msg: string) => { if (!ok) throw new BIError(msg, 403); };
  let boards: Promise<Who> | undefined;
  const role = (): Role => { const d = s.doc(); return d ? roleIn(d, user.id) : 'viewer'; }, admin = () => isAdmin(o, user), on = () => need(s.doc()?.on !== false, `${role() === 'viewer' ? '这个空间' : `「${s.doc()?.title}」`}已经停用`);
  return {
    space, admin, role,
    who: () => (boards ??= (async (): Promise<Who> => {
      const x = role();
      if (s.doc()?.on === false) { if (!admin()) on(); return { role: 'viewer', admin: true, boards: new Set() }; }
      return { role: x, admin: admin(), boards: x === 'viewer' ? await o.roles.boards((await s.load()).config, user) : null };
    })()),
    member(what = '做这一步') { on(); need(role() !== 'viewer', `你不是这个空间的成员，不能${what}`); },
    owner() { on(); need(role() === 'owner', '空间超管才能做这一步'); },
    needAdmin(what = '管理平台') { need(admin(), `平台管理员才能${what}`); }
  };
}

// ———————————————— 看到的配置 ————————————————

/** 同一份配置、同样的身份只算一次：很多人开着页面时，一次提交会让每个人都来取一遍 */
const cache = new WeakMap<ConfigSnapshot, Map<string, ConfigSnapshot>>();
/** 这个人看到的配置。返回的对象大家共用，不能改 */
export function viewOf(s: ConfigSnapshot, w: Who): ConfigSnapshot {
  let m = cache.get(s);
  if (!m) cache.set(s, m = new Map());
  const k = `${w.boards ? rangeKey(w.boards) : '*'}|${w.admin}`, hit = m.get(k) ?? { ...(w.boards ? forViewer(s, w.boards, w.admin) : s), admin: w.admin };
  if (!w.admin && hit.config.settings?.admins) { const { admins: _a, ...settings } = hit.config.settings as Partial<Settings>; hit.config = { ...hit.config, settings }; }
  m.set(k, hit);
  return hit;
}
const only = <T>(x: Record<string, T>, f: (k: string) => boolean) => Object.fromEntries(Object.entries(x).filter(([k]) => f(k)));
/** 数据集只留看板里用到的字段：别的查不了，列出来只会让人和 AI 选错。确定一行的维度要留着，说明口径时用 */
function trim(ds: Dataset, used: ReadonlySet<string>): Dataset {
  const keep = new Set([...used, ...(ds.grain ?? [])]), dims = only(ds.dims, k => keep.has(k)), measures = only(ds.measures, k => keep.has(k)) as Record<string, MeasureDef>;
  for (const [k, d] of Object.entries(dims)) if (d.parent && !dims[d.parent]) { const { parent: _p, ...x } = d; dims[k] = x; }
  // 至少留一个能直接查的指标，不然连日期范围都没法配
  if (!Object.values(measures).some(m => !derived(m))) Object.assign(measures, only(ds.measures, k => !derived(ds.measures[k])));
  return { ...ds, dims, measures, ...(ds.detail && { detail: ds.detail.filter(k => keep.has(k)) }) };
}
function forViewer(s: ConfigSnapshot, can: ReadonlySet<string>, admin: boolean): ConfigSnapshot {
  const c = s.config, ok = (id: string) => can.has(id) && Object.hasOwn(c.published, id), fields = openFields(c, new Set([...can].filter(ok)));
  // 跳到看不了的看板的链接去掉
  const board = (d: Published): Dashboard => ({ ...boardOf(d), widgets: d.widgets.map(w => { if (!w.jump || ok(w.jump)) return w; const { jump: _j, ...x } = w; return x; }) });
  const config: BIConfig = {
    menu: c.menu.map(g => ({ ...g, items: g.items.filter(ok) })).filter(g => g.items.length),
    dashboards: Object.fromEntries(Object.entries(c.published).filter(([id]) => ok(id)).map(([id, d]) => [id, board(d)])),
    datasets: Object.fromEntries([...fields].map(([id, f]) => [id, trim(c.datasets[id], f)])),
    published: {},
    ...(c.settings && { settings: c.settings }), // 一个看板都打不开的人可能只是在地址里写了别的空间的 id，名称和说明都不给
    ...(c.space && { space: admin || can.size ? spaceForViewer(c.space) : spaceForViewer({ ...c.space, title: '没有权限', notes: undefined, defaults: undefined }) })
  };
  const meta: Record<DocKey, DocMeta> = {};
  for (const [k, m] of Object.entries(s.meta)) {
    const { kind, id } = parseKey(k);
    if (isSingle(kind) || (kind === 'dataset' && Object.hasOwn(config.datasets, id))) meta[k] = m;
    else if (kind === 'published' && ok(id)) meta[`dashboard:${id}`] = m;
  }
  return { ...s, config, meta };
}

/** 变更通知：看报表的人不需要知道别人改了草稿，只通知发布、目录、数据集和设置的变化。返回 null 表示不用通知 */
export function eventFor(ev: ConfigEvent, w: Who): ConfigEvent | null {
  if (!ev.keys.length || !w.boards) return ev;
  const keys = [...new Set(ev.keys.flatMap(k => {
    const { kind, id } = parseKey(k);
    // 刚下线、换了角色的看板他可能正开着：通知目录变了，页面会重新取
    return kind === 'dashboard' ? [] : kind === 'published' ? [w.boards!.has(id) ? `dashboard:${id}` : 'menu:main'] : [k];
  }))] as DocKey[];
  // 说明里可能写着看不到的看板的名称
  return keys.length ? { ...ev, keys, text: '' } : null;
}

// ———————————————— 某个用户眼里的配置库 ————————————————
// 页面的 /config 接口和 AI 会话都用它，过滤和权限只写这一处。

/** 页面地址 + ?s=<id>。page 不知道时给相对地址 */
const shareUrl = (id: string, page?: string) => (page ? new URL(`?s=${encodeURIComponent(id)}`, page).href : `?s=${encodeURIComponent(id)}`);

/** 会话里分享时用的上下文：页面地址（生成链接）、强制的有效期（服务端问数时由调用方指定）、记下生成过的链接 */
export interface ShareContext { page?: string; shareDays?: number | null; shared?: (ShareLink & { title: string })[] }

interface UserStoreOptions {
  repo: Repo; spaces: Spaces; user: User;
  rights(): Rights;
  /** 只看已发布的内容，和看报表的人一样（服务端问数） */
  readonly?: boolean;
  share?(): ShareContext;
  track?(e: TrackNote): void;
}

export function userStore(o: UserStoreOptions): Required<ConfigStore> {
  const { repo, user } = o, first = o.rights(), space = repo.in(first.space);
  const who = async (): Promise<Who> => { const w = await o.rights().who(); return o.readonly && !w.boards ? { ...w, role: 'viewer', boards: new Set(Object.keys((await space.load()).config.published)) } : w; };
  /** 历史、草稿、回收站只给空间成员看；系统设置的给平台管理员看 */
  const history = (k: DocKey) => { const r = o.rights(); k === SETTINGS_KEY ? r.needAdmin('看系统设置的历史') : r.member('看草稿和历史'); };
  return {
    load: async () => { const w = await who(); return viewOf(await space.load(), w); },
    commit: (changes, meta) => o.spaces.commit(user, o.rights(), changes, meta),
    async history(k, l) { history(k); return space.history(k, l); },
    async version(k, v) { history(k); return space.version(k, v); },
    async deleted(kind) { o.rights().member('看回收站'); return space.deleted(kind); },
    async releases() { o.rights().member('看草稿和历史'); return space.releases(); },
    async createRelease(name, note) { o.rights().owner(); return space.createRelease(user, name, note); },
    subscribe(fn) {
      // 范围要去问管理控制台，按收到的顺序一个个来
      let last = Promise.resolve();
      return space.subscribe(ev => { last = last.then(async () => { const x = eventFor(ev, await who()); if (x) fn(x); }).catch(() => {}); });
    },
    loadPrefs: () => space.getPrefs(user),
    savePrefs: p => space.setPrefs(user, p),
    async createShare(body, days): Promise<ShareLink> {
      // 看报表的人手里的看板就是已发布的
      const c = o.share?.() ?? {}, w = await who(), seen = viewOf(await space.load(), w).config, conf = w.boards ? { ...seen, published: seen.dashboards } : seen, s = await space.createShare(user, body, c.shareDays !== undefined ? c.shareDays : days, conf);
      const link = { id: s.id, url: shareUrl(s.id, c.page), expiresAt: s.expiresAt };
      c.shared?.push({ ...link, title: s.title });
      o.track?.({ type: 'share', board: s.board, widget: s.widget, dataset: s.dataset, text: `${s.title}，${s.expiresAt.slice(0, 10)} 到期` });
      return link;
    },
    track: e => o.track?.(e),
    spaces: o.spaces.of(user, o.rights)
  };
}
