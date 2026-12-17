// 服务端会话：给外部 AI（MCP 客户端、脚本）用的无界面引擎。每个会话有自己的查看状态（当前看板、条件），
// 配置直接读写配置库，和浏览器里的人共用同一份数据、同一套命令和校验；提交后打开的页面会实时同步。
import { createEngine, type CommandDef, type ConfigStore, type Engine, type Settings, type ShareLink, type User, type WidgetType } from '@dc-bi/core';
import type { DataService } from './data';
import type { Repo } from './repo';

/** 页面地址 + ?s=<id>。page 不知道时给相对地址 */
export const shareUrl = (id: string, page?: string) => (page ? new URL(`?s=${encodeURIComponent(id)}`, page).href : `?s=${encodeURIComponent(id)}`);

/** 把配置库包装成某个用户身份的 ConfigStore。page() 返回页面地址，用来生成分享链接 */
export function repoStore(repo: Repo, user: User, page?: () => string | undefined): ConfigStore {
  return {
    load: () => repo.load(),
    commit: (changes, meta) => repo.commit(user, changes, meta),
    history: (k, l) => repo.history(k, l),
    version: (k, v) => repo.version(k, v),
    deleted: kind => repo.deleted(kind),
    releases: () => repo.releases(),
    createRelease: (name, note) => repo.createRelease(user, name, note),
    subscribe: fn => repo.subscribe(fn),
    loadPrefs: () => repo.getPrefs(user),
    savePrefs: p => repo.setPrefs(user, p),
    createShare: async (body, days): Promise<ShareLink> => { const s = await repo.createShare(user, body, days); return { id: s.id, url: shareUrl(s.id, page?.()), expiresAt: s.expiresAt }; }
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
interface Session { id: string; user: User; engine: Engine; last: number; queue: Promise<unknown>; page?: string }
export interface OpenOptions {
  /** 只读会话：不给修改类命令（服务端问数用） */
  readonly?: boolean;
  /** 页面地址（如 https://bi.example.com/），生成分享链接用；每次调用都可以更新 */
  page?: string;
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
      return hit;
    }
    if (map.size >= max) end([...map.values()].sort((a, b) => a.last - b.last)[0].id);
    const s = { id, user, last: Date.now(), queue: Promise.resolve(), page: oo.page } as Session;
    s.engine = await createEngine({
      store: repoStore(o.repo, user, () => s.page), source: o.data.forUser(user), user, widgetTypes: o.widgetTypes, commands: o.commands, settings: o.settings,
      canEdit: !oo.readonly && (o.canEdit ? await o.canEdit(user) : true)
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
