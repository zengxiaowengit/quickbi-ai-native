// 看板权限走公司菜单：谁能看哪个看板在管理控制台里配，这里只查结果、把看板登记成菜单。
// 查：按人缓存 5 分钟；菜单服务连不上时最多沿用 30 分钟内的结果，再久就提示稍后再试，不放行。
// 登记：看板新建、改名、移动、发布、删除后在后台登记，失败了过一会儿再试，不影响保存。进度记在 anbi_menu_item，几个副本分着做。
//       登记好之前，新看板只有创建的人看得到。
import { createHmac } from 'node:crypto';
import { BIError, docKey, type User } from '@anbi/core';
import { isRace } from './db';
import type { Repo } from './repo';
import { clip, every, sha256 } from './util';

/** 登记成菜单的一个看板 */
export interface MenuBoard { id: string; title: string; folder: { id: string; title: string }; /** 创建人 */ owner: string; published: boolean }
export interface MenuSource {
  /** 这个人能看哪些看板；null 表示全部 */
  visible(user: User): Promise<Iterable<string> | null>;
  /** 登记或更新。同一个看板会重复调用，要按 id 覆盖 */
  register(b: MenuBoard): Promise<void>;
  remove(id: string): Promise<void>;
  /** 菜单里现在登记了哪些看板，每天对一次账用；不提供就不对 */
  list?(): Promise<string[]>;
}
export interface MenuAccessOptions {
  /** 不按菜单过滤的人（如平台管理员） */
  all?(user: User): boolean;
  /** 结果留多久，默认 5 分钟；连不上时最多用多久以前的，默认 30 分钟 */
  ttl?: number;
  stale?: number;
  /** 多久看一次有没有要登记的，默认 5 秒 */
  poll?: number;
  onError?(e: unknown): void;
}
interface Item { board: string; owner: string; sig: string; state: string; tries: number; next_at: string; done_at: string | null }
const GONE = 'gone', LEASE = 60_000;

export function createMenuAccess(repo: Repo, source: MenuSource, o: MenuAccessOptions = {}) {
  const { db } = repo, ttl = o.ttl ?? 300_000, stale = o.stale ?? 1_800_000, iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
  const cache = new Map<string, { at: number; tried: number; set: ReadonlySet<string> | null; loading?: Promise<void> }>();
  /** 还没登记好的看板，以及刚登记好、菜单结果里可能还没有的 */
  let items = new Map<string, Item>(), seen = -1, working: Promise<void> | null = null, tracking: Promise<void> | null = null;

  const reload = async () => { items = new Map((await db.all<Item>('SELECT board, owner, sig, state, tries, next_at, done_at FROM anbi_menu_item')).map(r => [r.board, r])); };
  /** 比对配置和登记进度，把有变化的记成待登记 */
  async function track(): Promise<void> {
    // 正在比对的可能是上一版配置：比到最新为止，刚建好看板的人马上就能看到它
    for (let i = 0; i < 3 && seen !== repo.status().revision; i++) await (tracking ??= (async () => {
      const { config: c, revision } = await repo.load();
      const folder = new Map(c.menu.flatMap(g => g.items.map(id => [id, g] as const))), todo: [string, string][] = [];
      await reload();
      for (const [id, d] of Object.entries(c.dashboards)) {
        const g = folder.get(id), sig = sha256(JSON.stringify([d.title, g?.id, g?.title, !!c.published[id]]));
        if (items.get(id)?.sig !== sig) todo.push([id, sig]);
      }
      for (const [id, x] of items) if (!Object.hasOwn(c.dashboards, id) && x.sig !== GONE) todo.push([id, GONE]);
      if (todo.length) {
        const owners = new Map((await db.all<{ id: string; user_id: string }>("SELECT id, user_id FROM anbi_doc_version WHERE kind = 'dashboard' AND version = 1")).map(r => [r.id, r.user_id]));
        for (const [id, sig] of todo) {
          // 别的副本先记了就不用再记
          if (!items.has(id)) await db.run('INSERT INTO anbi_menu_item (board, owner, sig, state, tries, next_at) VALUES (?, ?, ?, ?, 0, ?)', [id, owners.get(id) ?? '', sig, 'todo', iso()]).catch(e => { if (!isRace(e)) throw e; });
          else await db.run("UPDATE anbi_menu_item SET sig = ?, state = 'todo', tries = 0, next_at = ? WHERE board = ? AND sig = ?", [sig, iso(), id, items.get(id)!.sig]);
        }
        await reload();
      }
      seen = revision;
    })().finally(() => { tracking = null; }));
  }
  /** 登记到点的看板。先把下次时间推后一分钟再做：几个副本不会重复登记，做到一半退出了别的副本能接着做 */
  function work(): Promise<void> {
    return (working ??= (async () => {
      await track();
      for (const x of await db.all<Item>("SELECT board, owner, sig, state, tries, next_at, done_at FROM anbi_menu_item WHERE state = 'todo' AND next_at <= ? ORDER BY next_at LIMIT 20", [iso()])) {
        if ((await db.run("UPDATE anbi_menu_item SET next_at = ?, tries = ? WHERE board = ? AND sig = ? AND next_at = ? AND state = 'todo'", [iso(LEASE), Number(x.tries) + 1, x.board, x.sig, x.next_at])).changes !== 1) continue;
        try {
          const { config: c } = await repo.load(), d = c.dashboards[x.board], g = c.menu.find(g => g.items.includes(x.board));
          if (x.sig === GONE) { await source.remove(x.board); await db.run('DELETE FROM anbi_menu_item WHERE board = ? AND sig = ?', [x.board, GONE]); continue; }
          if (d && g) await source.register({ id: x.board, title: d.title, folder: { id: g.id, title: g.title }, owner: x.owner, published: !!c.published[x.board] });
          await db.run("UPDATE anbi_menu_item SET state = 'done', done_at = ?, error = NULL WHERE board = ? AND sig = ?", [iso(), x.board, x.sig]);
          cache.delete(x.owner);
        } catch (e) {
          await db.run('UPDATE anbi_menu_item SET next_at = ?, error = ? WHERE board = ? AND sig = ?', [iso(Math.min(5000 * 2 ** Number(x.tries), 600_000)), clip((e as Error).message, 500), x.board, x.sig]);
          if (!Number(x.tries)) o.onError?.(new Error(`看板 ${x.board} 登记到菜单失败，稍后重试：${(e as Error).message}`, { cause: e }));
        }
      }
      await reload();
    })().finally(() => { working = null; }));
  }
  /** 每天对一次账：BI 有、菜单里没有的重新登记；菜单里有、BI 已经删掉的去掉 */
  async function reconcile() {
    if (!source.list) return;
    await track();
    const there = new Set(await source.list()), { config: c } = await repo.load(), lost = [...items.values()].filter(x => x.state === 'done' && !there.has(x.board)).map(x => x.board), extra = [...there].filter(id => !Object.hasOwn(c.dashboards, id) && !items.has(id));
    if (!lost.length && !extra.length) return;
    o.onError?.(new Error(`菜单和看板对不上：${lost.length} 个看板菜单里没有，重新登记；${extra.length} 个菜单对应的看板已经删除，从菜单里去掉`));
    for (const id of lost) await db.run("UPDATE anbi_menu_item SET state = 'todo', tries = 0, next_at = ? WHERE board = ?", [iso(), id]);
    for (const id of extra) await source.remove(id);
  }
  const quiet = (p: Promise<unknown>) => { p.catch(e => o.onError?.(e)); };
  const off = repo.subscribe(e => { if (e.keys.some(k => k === docKey('menu', 'main') || /^(dashboard|published):/.test(k))) quiet(work()); }), stops = [every(o.poll ?? 5000, work, o.onError), every(86_400_000, reconcile, o.onError)];

  /** 菜单里查到的范围 */
  async function granted(user: User): Promise<ReadonlySet<string> | null> {
    let c = cache.get(user.id);
    if (!c) cache.set(user.id, c = { at: 0, tried: 0, set: null });
    if (cache.size > 10_000) cache.delete(cache.keys().next().value!);
    const hit = c, now = Date.now();
    if (hit.at && now - hit.at < ttl) return hit.set;
    // 刚失败过的几秒内不再去连，直接用旧的
    if (now - hit.tried > 3000 || hit.loading) {
      hit.tried = now;
      await (hit.loading ??= source.visible(user).then(v => { hit.set = v && new Set(v); hit.at = Date.now(); }, e => { o.onError?.(e); }).finally(() => { hit.loading = undefined; }));
    }
    if (hit.at && Date.now() - hit.at < stale) return hit.set;
    throw new BIError('菜单服务暂时连不上，不能确认你能看哪些看板，请稍后再试', 503);
  }
  return {
    /** 给 createApi 的 visible */
    async visible(user: User): Promise<ReadonlySet<string> | null> {
      if (o.all?.(user)) return null;
      const set = await granted(user);
      if (!set) return null;
      await track();
      // 自己建的看板，登记好并且过了一个缓存周期之前先看得到
      const mine = [...items.values()].filter(x => x.owner === user.id && x.sig !== GONE && !set.has(x.board) && (!x.done_at || Date.parse(x.done_at) > Date.now() - ttl)).map(x => x.board);
      return mine.length ? new Set([...set, ...mine]) : set;
    },
    /** 马上登记一轮、对一次账 */
    work, reconcile,
    /** 健康检查用：连一次菜单服务 */
    async ping() { await source.visible({ id: 'healthcheck', name: '健康检查' }); },
    pending: () => [...items.values()].filter(x => x.state === 'todo').length,
    async close() { off(); stops.forEach(f => f()); await Promise.allSettled([working, tracking]); }
  };
}
export type MenuAccess = ReturnType<typeof createMenuAccess>;

/** 演示和测试用的菜单：放在内存里。grants 是每个人能看的看板，'*' 表示全部；登记后自动授权给创建人 */
export function memoryMenu(grants: Record<string, string[] | '*'>, fallback: string[] | '*' = '*'): MenuSource & { boards: Map<string, MenuBoard> } {
  const boards = new Map<string, MenuBoard>();
  return {
    boards,
    async visible(u) { const g = Object.hasOwn(grants, u.id) ? grants[u.id] : fallback; return g === '*' ? null : [...g]; },
    async register(b) { boards.set(b.id, b); const g = grants[b.owner]; if (Array.isArray(g) && !g.includes(b.id)) g.push(b.id); },
    async remove(id) { boards.delete(id); },
    async list() { return [...boards.keys()]; }
  };
}

/**
 * 管理控制台的 HTTP 接口。接口两边还没有定稿，下面是按对接方案先写的，都待确认，定稿后只改这个函数：
 * - 地址（待确认）：GET /menus?user=<账号> → { menus: [编码] }，"*" 表示全部；POST /menus 登记，参数同 MenuBoard；POST /menus/remove { id }；GET /menus/all → { menus: [编码] }
 * - 菜单编码（待确认）：看板 id 前加 anbi:，免得和别的系统重复
 * - 签名（待确认）：沿用 字典平台 的应用签名，X-App-Code、X-Timestamp（毫秒）、X-Signature = HMAC-SHA256(密钥, 应用\n时间\n方法\n带参数的路径\n请求体) 的十六进制
 */
export function httpMenu(o: { url: string; appCode: string; secret: string; prefix?: string; timeout?: number; fetch?: typeof fetch }): MenuSource {
  const base = o.url.replace(/\/+$/, ''), prefix = o.prefix ?? 'anbi:', get = o.fetch ?? fetch;
  async function call<T>(method: 'GET' | 'POST', path: string, data?: object): Promise<T> {
    const body = data ? JSON.stringify(data) : '', time = String(Date.now()), url = new URL(base + path);
    const sign = createHmac('sha256', o.secret).update([o.appCode, time, method, url.pathname + url.search, body].join('\n')).digest('hex');
    const res = await get(url, { method, redirect: 'error', signal: AbortSignal.timeout(o.timeout ?? 5000), headers: { accept: 'application/json', 'x-app-code': o.appCode, 'x-timestamp': time, 'x-signature': sign, ...(data && { 'content-type': 'application/json' }) }, ...(data && { body }) });
    if (!res.ok) throw new Error(`菜单服务返回 ${res.status}`);
    return (await res.json()) as T;
  }
  // 返回的不是约定的样子时按出错处理：宁可看不到，不能当成全部都能看
  const ids = (r: { menus?: unknown }) => { if (!Array.isArray(r?.menus) || r.menus.some(x => typeof x !== 'string')) throw new Error('菜单服务返回的格式不对：应为 { menus: [编码] }'); return r.menus as string[]; };
  const mine = (xs: string[]) => xs.filter(x => x.startsWith(prefix)).map(x => x.slice(prefix.length));
  return {
    async visible(u) { const xs = ids(await call('GET', `/menus?user=${encodeURIComponent(u.id)}`)); return xs.includes('*') ? null : mine(xs); },
    async register(b) { await call('POST', '/menus', { ...b, id: prefix + b.id }); },
    async remove(id) { await call('POST', '/menus/remove', { id: prefix + id }); },
    async list() { return mine(ids(await call('GET', '/menus/all'))); }
  };
}
