// 一个人能做什么、看到什么，以及他眼里的配置库。能编辑的人拿到草稿和已发布的内容；只能看的人只拿到已发布的内容，没发布的看板不出现在目录里。
import {
  BIError, isSingle, parseKey,
  type BIConfig, type ConfigEvent, type ConfigSnapshot, type ConfigStore, type DocKey, type DocMeta, type ShareLink, type TrackEvent, type User
} from '@anbi/core';
import type { IncomingMessage } from 'node:http';
import type { CommitAccess, Repo } from './repo';

interface ViewOptions {
  /** 能不能编辑 */
  edit: boolean;
  /** 能打开哪些看板；不传表示全部 */
  visible?: ReadonlySet<string> | null;
}

const keys = new WeakMap<ReadonlySet<string>, string>();
/** 能看的范围的标识：内容一样就一样 */
export function rangeKey(v: ReadonlySet<string> | null | undefined): string {
  let k = v ? keys.get(v) : '*';
  if (v && k === undefined) keys.set(v, k = [...v].sort().join());
  return k!;
}
/** 同一份配置、同样的范围只算一次：很多人开着页面时，一次提交会让每个人都来取一遍 */
const cache = new WeakMap<ConfigSnapshot, Map<string, ConfigSnapshot>>();

/** 这个人看到的配置。返回的对象大家共用，不能改 */
export function viewOf(s: ConfigSnapshot, o: ViewOptions): ConfigSnapshot {
  if (o.edit && !o.visible) return s;
  let m = cache.get(s);
  if (!m) cache.set(s, m = new Map());
  const k = `${o.edit}|${rangeKey(o.visible)}`, hit = m.get(k) ?? build(s, o);
  m.set(k, hit);
  return hit;
}
function build(s: ConfigSnapshot, o: ViewOptions): ConfigSnapshot {
  const c = s.config, src = o.edit ? c.dashboards : c.published, ok = (id: string) => Object.hasOwn(src, id) && Object.hasOwn(c.dashboards, id) && (!o.visible || o.visible.has(id));
  const keep = <T>(x: Record<string, T>, f: (k: string) => boolean) => Object.fromEntries(Object.entries(x).filter(([k]) => f(k)));
  const dashboards = keep(src, ok), used = new Set(Object.values(dashboards).flatMap(d => [d.dataset, ...d.widgets.flatMap(w => (w.dataset ? [w.dataset] : []))]));
  const config: BIConfig = {
    menu: c.menu.map(g => ({ ...g, items: g.items.filter(ok) })).filter(g => o.edit || g.items.length),
    dashboards,
    datasets: o.edit ? c.datasets : keep(c.datasets, k => used.has(k)),
    published: o.edit ? keep(c.published, ok) : {},
    ...(c.settings && { settings: c.settings })
  };
  const meta: Record<DocKey, DocMeta> = {};
  for (const [k, m] of Object.entries(s.meta)) {
    const { kind, id } = parseKey(k);
    if (isSingle(kind) || (kind === 'dataset' && Object.hasOwn(config.datasets, id))) meta[k] = m;
    else if (kind === 'dashboard' && ok(id)) meta[k] = o.edit ? m : s.meta[`published:${id}`] ?? m;
    else if (kind === 'published' && o.edit && ok(id)) meta[k] = m;
  }
  return { ...s, config, meta, ...(o.visible && { partial: true }) };
}

/** 变更通知：只能看的人不需要知道别人改了草稿，只通知发布、目录和数据集的变化。返回 null 表示不用通知 */
export function eventFor(ev: ConfigEvent, o: ViewOptions): ConfigEvent | null {
  if (!ev.keys.length) return ev;
  const keys = ev.keys.flatMap(k => {
    const { kind, id } = parseKey(k);
    if ((kind === 'dashboard' || kind === 'published') && o.visible && !o.visible.has(id)) return [];
    if (o.edit) return [k];
    return kind === 'published' ? [`dashboard:${id}`] : kind === 'dashboard' ? [] : [k];
  });
  // 说明里可能写着看不到的看板的名称
  return keys.length ? { ...ev, keys, text: keys.length < ev.keys.length ? '' : ev.text } : null;
}

// ———————————————— 权限 ————————————————

/**
 * edit 改看板和数据集；ai 用 AI 接口；publish 发布和下线；export 导出数据；admin 改系统设置、看全部访问记录；
 * shared-account 把看板设成用公共账号查数（能打开的人看到的都是公共账号能看的数），或发布这样的看板
 */
export type Action = 'edit' | 'ai' | 'publish' | 'export' | 'admin' | 'shared-account';
export interface RightsOptions {
  /** 不传表示都可以。返回 undefined 表示没有单独规定：publish、shared-account 沿用 edit，export 允许，其余不允许 */
  authorize?(user: User, action: Action, req?: IncomingMessage): boolean | undefined | Promise<boolean | undefined>;
  /** 能打开哪些看板（来自公司菜单）；null 表示全部。不传表示不按看板控制 */
  visible?(user: User): ReadonlySet<string> | null | Promise<ReadonlySet<string> | null>;
}
export interface Rights {
  can(a: Action): Promise<boolean>;
  /** 没有权限时抛出 403 */
  need(a: Action): Promise<void>;
  view(): Promise<ViewOptions>;
  /** 提交配置时要检查的范围 */
  commit(): Promise<CommitAccess>;
}
const DENY: Record<Action, string> = {
  edit: '当前用户没有修改配置的权限', ai: '当前用户不能使用 AI 接口', publish: '你没有发布权限，请让有权限的人发布', export: '你没有导出权限，需要的话请联系看板负责人',
  admin: '当前用户没有管理权限', 'shared-account': '你没有“用公共账号查数”的权限，请让有权限的人来设置'
};

export function rightsOf(o: RightsOptions, user: User, req?: IncomingMessage): Rights {
  const memo = new Map<string, Promise<unknown>>();
  const once = <T>(k: string, fn: () => Promise<T>): Promise<T> => { let p = memo.get(k) as Promise<T> | undefined; if (!p) memo.set(k, p = fn()); return p; };
  const can = (a: Action): Promise<boolean> => once(a, async () => {
    if (!o.authorize) return true;
    const r = await o.authorize(user, a, req), sub = a === 'publish' || a === 'shared-account';
    return r === undefined ? (sub ? can('edit') : a === 'export') : r && (!sub || (await can('edit')));
  });
  const view = () => once('view', async (): Promise<ViewOptions> => { const [edit, visible] = await Promise.all([can('edit'), o.visible?.(user) ?? null]); return { edit, visible }; });
  return {
    can, view,
    async need(a) { if (!(await can(a))) throw new BIError(DENY[a], 403); },
    async commit() { const [{ visible }, publish, shared, admin] = await Promise.all([view(), can('publish'), can('shared-account'), can('admin')]); return { visible, publish, shared, admin }; }
  };
}
/** 系统之间的只读调用（服务令牌）：能读的接口由令牌限定，这里不再按人收窄 */
export const serviceRights: Rights = { can: async a => a === 'edit' || a === 'admin', need: async () => {}, view: async () => ({ edit: true, visible: null }), commit: async () => ({ visible: new Set(), publish: false, shared: false, admin: false }) };

// ———————————————— 某个用户眼里的配置库 ————————————————
// 页面的 /config 接口和 AI 会话都用它，过滤和权限只写这一处。

/** 页面地址 + ?s=<id>。page 不知道时给相对地址 */
const shareUrl = (id: string, page?: string) => (page ? new URL(`?s=${encodeURIComponent(id)}`, page).href : `?s=${encodeURIComponent(id)}`);

/** 会话里分享时用的上下文：页面地址（生成链接）、强制的有效期（服务端问数时由调用方指定）、记下生成过的链接 */
export interface ShareContext { page?: string; shareDays?: number | null; shared?: (ShareLink & { title: string })[] }

interface UserStoreOptions { repo: Repo; user: User; rights(): Rights; share?(): ShareContext; track?(e: TrackEvent): void }

export function userStore(o: UserStoreOptions): Required<ConfigStore> {
  const { repo, user } = o, view = () => o.rights().view();
  /** 历史、草稿、回收站只给能编辑的人看 */
  const editor = async () => { const r = o.rights(); await r.need('edit'); return (await r.view()).visible; };
  return {
    load: async () => viewOf(await repo.load(), await view()),
    async commit(changes, meta) { const r = o.rights(); await r.need('edit'); return repo.commit(user, changes, meta, await r.commit()); },
    history: async (k, l) => repo.history(k, l, await editor()),
    version: async (k, v) => repo.version(k, v, await editor()),
    deleted: async kind => repo.deleted(kind, { user, visible: await editor() }),
    releases: async () => repo.releases(await editor()),
    async createRelease(name, note) { await editor(); return repo.createRelease(user, name, note); },
    subscribe(fn) {
      // 范围要去问接入方，按收到的顺序一个个来
      let last = Promise.resolve();
      return repo.subscribe(ev => { last = last.then(async () => { const x = eventFor(ev, await view()); if (x) fn(x); }).catch(() => {}); });
    },
    loadPrefs: () => repo.getPrefs(user),
    savePrefs: p => repo.setPrefs(user, p),
    async createShare(body, days): Promise<ShareLink> {
      const c = o.share?.() ?? {}, conf = viewOf(await repo.load(), await view()).config, s = await repo.createShare(user, body, c.shareDays !== undefined ? c.shareDays : days, conf);
      const link = { id: s.id, url: shareUrl(s.id, c.page), expiresAt: s.expiresAt };
      c.shared?.push({ ...link, title: s.title });
      return link;
    },
    track: e => o.track?.(e)
  };
}
