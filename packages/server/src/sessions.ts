// 服务端会话：给外部 AI（MCP 客户端、脚本）用的无界面引擎。每个会话有自己的查看状态（当前看板、条件），
// 配置直接读写配置库，和浏览器里的人共用同一份数据、同一套命令和校验；提交后打开的页面会实时同步。
import { createEngine, type CommandDef, type ConfigStore, type Engine, type Settings, type ShareLink, type User, type WidgetType } from '@anbi/core';
import type { DataService } from './data';
import type { Repo } from './repo';
import { eventFor, viewOf, type ViewOptions } from './view';

/** 页面地址 + ?s=<id>。page 不知道时给相对地址 */
export const shareUrl = (id: string, page?: string) => (page ? new URL(`?s=${encodeURIComponent(id)}`, page).href : `?s=${encodeURIComponent(id)}`);

/** 会话里分享时用的上下文：页面地址（生成链接）、强制的有效期（服务端问数时由调用方指定）、记下生成过的链接 */
export interface ShareContext { page?: string; shareDays?: number | null; shared?: (ShareLink & { title: string })[] }

/** 把配置库包装成某个用户身份的 ConfigStore。view 决定这个人看到草稿还是只看到已发布的内容 */
export function repoStore(repo: Repo, user: User, ctx: () => ShareContext = () => ({}), view: ViewOptions = { edit: true }): ConfigStore {
  return {
    load: async () => viewOf(await repo.load(), view),
    commit: (changes, meta) => repo.commit(user, changes, meta),
    history: (k, l) => repo.history(k, l),
    version: (k, v) => repo.version(k, v),
    deleted: kind => repo.deleted(kind),
    releases: () => repo.releases(),
    createRelease: (name, note) => repo.createRelease(user, name, note),
    subscribe: fn => repo.subscribe(ev => { const x = eventFor(ev, view); if (x) fn(x); }),
    loadPrefs: () => repo.getPrefs(user),
    savePrefs: p => repo.setPrefs(user, p),
    createShare: async (body, days): Promise<ShareLink> => {
      const c = ctx(), s = await repo.createShare(user, body, c.shareDays !== undefined ? c.shareDays : days);
      const link = { id: s.id, url: shareUrl(s.id, c.page), expiresAt: s.expiresAt };
      c.shared?.push({ ...link, title: s.title });
      return link;
    }
  };
}

export interface SessionOptions {
  repo: Repo;
  data: DataService;
  widgetTypes?: Record<string, WidgetType>;
  commands?: Record<string, CommandDef>;
  settings?: Partial<Settings>;
  /** 用户能否修改配置，默认可以 */
  canEdit?(user: User): boolean | Promise<boolean>;
  /** 会话空闲多久后回收，默认 30 分钟 */
  ttl?: number;
  /** 最多同时保留多少个会话，默认 500 */
  max?: number;
}
export interface Session extends ShareContext { id: string; user: User; engine: Engine; last: number; queue: Promise<unknown>; shared: (ShareLink & { title: string })[] }
export interface OpenOptions {
  /** 只读会话：不给修改类命令（服务端问数用） */
  readonly?: boolean;
  /** 页面地址（如 https://bi.example.com/），生成分享链接用；每次调用都可以更新 */
  page?: string;
  /** 这次调用里分享的有效期，覆盖命令参数（服务端问数时由调用方指定）。undefined 表示不覆盖 */
  shareDays?: number | null;
}

export function createSessions(o: SessionOptions) {
  const map = new Map<string, Session>(), ttl = o.ttl ?? 1_800_000, max = o.max ?? 500;
  const timer = setInterval(() => { const t = Date.now(); for (const s of map.values()) if (t - s.last > ttl) end(s.id); }, 60_000);
  timer.unref?.();

  function end(id: string) { const s = map.get(id); if (s) { s.engine.dispose(); map.delete(id); } }
  async function open(id: string, user: User, oo: OpenOptions = {}): Promise<Session> {
    const hit = map.get(id);
    if (hit) {
      if (hit.user.id !== user.id) throw Object.assign(new Error('这个会话属于其他用户'), { status: 403 });
      hit.last = Date.now();
      if (oo.page) hit.page = oo.page;
      hit.shareDays = oo.shareDays;
      return hit;
    }
    if (map.size >= max) end([...map.values()].sort((a, b) => a.last - b.last)[0].id);
    const s = { id, user, last: Date.now(), queue: Promise.resolve(), page: oo.page, shareDays: oo.shareDays, shared: [] } as unknown as Session;
    const canEdit = !oo.readonly && (o.canEdit ? await o.canEdit(user) : true);
    s.engine = await createEngine({
      store: repoStore(o.repo, user, () => s, { edit: canEdit }), source: o.data.forUser(user), user, widgetTypes: o.widgetTypes, commands: o.commands, settings: o.settings,
      canEdit, draft: canEdit
    });
    map.set(id, s);
    return s;
  }

  /** 在会话里执行一条命令。同一个会话的命令排队执行；修改类命令等保存进配置库后才返回 */
  async function call(id: string, user: User, name: string, args: Record<string, unknown>, by = 'ai', oo: OpenOptions = {}): Promise<unknown> {
    const s = await open(id, user, oo);
    const job = s.queue.then(async () => {
      const e = s.engine, kind = e.commands[name]?.kind;
      if ((await o.repo.revision()) > e.revision) await e.sync();
      const errors: string[] = [], off = e.on((t, d) => { if (t === 'error') errors.push(String(d)); });
      try {
        const r = await e.run(name, args, by);
        if (kind === 'edit') {
          await e.whenSaved();
          if (e.saveState === 'error' || errors.length) throw Object.assign(new Error(errors.join('；') || `保存失败：${e.saveError}`), { status: 409 });
        }
        return r;
      } finally { off(); }
    });
    s.queue = job.catch(() => {});
    return job;
  }
  return {
    call, end, open,
    tools: async (user: User) => (await open(`tools:${user.id}`, user)).engine.tools({ headless: true }),
    size: () => map.size,
    close() { clearInterval(timer); for (const id of [...map.keys()]) end(id); }
  };
}
export type Sessions = ReturnType<typeof createSessions>;
