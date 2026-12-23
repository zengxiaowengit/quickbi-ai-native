// AI 会话：给外部 AI（MCP 客户端、脚本）和服务端问数用的无界面引擎。每个会话有自己的查看状态（当前看板、条件），
// 配置直接读写配置库，和浏览器里的人共用同一份数据、同一套命令和校验；提交后打开的页面会实时同步。
// 每个会话在一个空间里，switch_space 换空间时引擎跟着重新建。
// 会话存在数据库里：这个副本做完一步就存回去，下一步落到哪个副本都能接着做。同一个会话同时只在一个副本上执行（lock_* 是带期限的占用）。
import {
  BIError, clone, createEngine, Engine, memberOf, type Role,
  type CommandDef, type DocKey, type Patch, type ShareLink, type State, type User, type WidgetType
} from '@anbi/core';
import { randomUUID } from 'node:crypto';
import type { TrackNote } from './audit';
import type { DataService } from './data';
import { isDown, isRace } from './db';
import { carryToken } from './auth-token';
import type { Repo } from './repo';
import { rangeKey } from './decide';
import type { Spaces } from './spaces';
import { every, sleep } from './util';
import { userStore, type Rights, type ShareContext } from './view';

interface SessionOptions {
  repo: Repo;
  data: DataService;
  spaces: Spaces;
  widgetTypes?: Record<string, WidgetType>;
  commands?: Record<string, CommandDef>;
  /** 这个人现在在这个空间里的身份 */
  rights(user: User, space: string): Rights;
  /** 会话里打开看板、分享的记录 */
  onTrack?(user: User, space: string, e: TrackNote): void;
  /** 内部错误（数据库、代码问题）：调用方只收到一句通用的提示，原因从这里出去。返回值写在提示里，便于按编号查日志 */
  onError?(e: unknown): string | void;
  /** 会话空闲多久后作废，默认 2 小时 */
  ttl?: number;
  /** 本机最多留多少个引擎，默认 500；超出的下次用到时从数据库恢复 */
  max?: number;
  /** 占用会话的期限，执行期间自动续；副本突然退出后，别的副本最多等这么久。默认 30 秒 */
  lease?: number;
}
/** 一次调用里的会话。data 由调用方自己用（问数的对话记录），和会话一起存 */
export interface Session extends ShareContext {
  id: string; user: User; engine: Engine; shared: (ShareLink & { title: string })[]; data: unknown;
  /** 执行一条命令。修改类命令等保存进配置库后才返回 */
  run(name: string, args?: Record<string, unknown>, by?: string): Promise<unknown>;
}
interface OpenOptions {
  /** 在哪个空间。不写时接着会话原来的，新会话进他上次用的 */
  space?: string;
  /** 只读会话：不给修改类命令（服务端问数用） */
  readonly?: boolean;
  /** 页面地址（如 https://bi.example.com/），生成分享链接用 */
  page?: string;
  /** 这次调用里分享的有效期，覆盖命令参数（服务端问数时由调用方指定）。undefined 表示不覆盖 */
  shareDays?: number | null;
  /** 会话属于别人时的提示 */
  taken?: string;
  /** 空闲多久后作废，默认同 ttl */
  keep?: number;
}

/** 存进数据库的会话内容 */
interface Saved {
  view?: Pick<State, 'dash' | 'tab' | 'range' | 'ranges' | 'filters' | 'link' | 'widgets' | 'back'>;
  undo?: Patch[]; redo?: Patch[];
  /** 撤销记录涉及的文档当时的版本：恢复时版本变了，说明别人改过，对应的撤销作废 */
  versions?: Record<DocKey, number>;
  data?: unknown;
}
interface Row { user_id: string; space: string | null; body: string; seq: number; lock_id: string | null; lock_until: string | null; expires_at: string }
/** 本机缓存的引擎；seq 是它对应的库里那一版 */
interface Live { user: User; space: string; session: Session; rights: { now: Rights }; sig: string; seq: number; at: number }
const MAX_BODY = 4_000_000, MAX_UNDO = 20, WAIT = 60_000;

export function createSessions(o: SessionOptions) {
  const { db } = o.repo, live = new Map<string, Live>(), queues = new Map<string, Promise<unknown>>(), ttl = o.ttl ?? 7_200_000, max = o.max ?? 500, lease = o.lease ?? 30_000;
  const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
  const drop = (id: string) => { live.get(id)?.session.engine.dispose(); live.delete(id); };
  const stop = every(60_000, async () => {
    for (const [id, l] of live) if (Date.now() - l.at > Math.min(ttl, 600_000) && !queues.has(id)) drop(id);
    await db.run('DELETE FROM anbi_ai_session WHERE expires_at < ?', [iso()]);
  }, o.onError);

  // ———————————————— 引擎和存下来的状态 ————————————————

  /** into 是换空间前的会话，接着用同一个 */
  async function build(id: string, user: User, now: Rights, oo: OpenOptions, saved: Saved, into?: Session): Promise<Live> {
    const w = await now.who(), role: Role = oo.readonly ? 'viewer' : w.role;
    const l = { user: { ...user }, space: now.space, rights: { now }, sig: await signature(now, oo), seq: 0, at: 0 } as Live, s = into ?? ({ id, shared: [], data: saved.data } as unknown as Session), cur = () => l.rights.now;
    s.user = l.user;
    const e = s.engine = await createEngine({
      store: userStore({ repo: o.repo, spaces: o.spaces, user: l.user, rights: cur, readonly: oo.readonly, share: () => s, track: ev => o.onTrack?.(l.user, l.space, ev) }), source: o.data.forUser(l.user, { space: l.space }), user: l.user,
      widgetTypes: o.widgetTypes, commands: o.commands, role, admin: w.admin && !oo.readonly, draft: role !== 'viewer', live: false
    }, saved.view?.dash);
    const v = saved.view;
    if (v && v.dash === e.state.dash) {
      Object.assign(e.state, clone(v));
      // “最近 7 天”这样的区间跟着今天走
      if (e.state.range.preset) e.state.range = e.presetRange(e.state.range.preset);
      for (const [k, r] of Object.entries(e.state.ranges)) if (r.preset) e.state.ranges[k] = e.presetRange(r.preset);
    }
    const same = (p: Patch) => Object.keys(p.docs).every(k => (e.meta[k]?.version ?? 0) === (saved.versions?.[k] ?? 0));
    e.undoStack.push(...(saved.undo ?? []).filter(same));
    e.redoStack.push(...(saved.redo ?? []).filter(same));
    s.run = (name, args = {}, by = 'ai') => exec(s, name, args, by, oo);
    l.session = s;
    return l;
  }
  async function signature(r: Rights, oo: OpenOptions) { const w = await r.who(); return JSON.stringify([!!oo.readonly, r.space, w.role, w.admin, w.boards && rangeKey(w.boards)]); }
  /** 换到另一个空间：引擎重新建，会话还是这一个 */
  async function move(id: string, s: Session, space: string, oo: OpenOptions) {
    const l = live.get(id)!, old = s.engine;
    Object.assign(l, { ...(await build(id, l.user, o.rights(l.user, space), oo, { data: s.data }, s)), seq: l.seq, at: l.at });
    old.dispose();
  }
  function dump(s: Session): string {
    const e = s.engine, { dash, tab, range, ranges, filters, link, widgets, back } = e.state, undo = e.undoStack.slice(-MAX_UNDO), redo = e.redoStack.slice(-MAX_UNDO);
    const keys = new Set([...undo, ...redo].flatMap(p => Object.keys(p.docs))), body: Saved = { view: { dash, tab, range, ranges, filters, link, widgets, back }, undo, redo, versions: Object.fromEntries([...keys].map(k => [k, e.meta[k]?.version ?? 0])), data: s.data };
    let out = JSON.stringify(body);
    // 太大时先不留撤销（还有版本历史可以回退），再不留附加数据
    if (out.length > MAX_BODY) out = JSON.stringify({ view: body.view, data: body.data });
    return out.length > MAX_BODY ? JSON.stringify({ view: body.view }) : out;
  }

  // ———————————————— 占用和归还 ————————————————

  const TAKEN = '这个会话属于其他用户';
  /** 占用会话，返回存下来的内容；别的副本正在用时等它做完 */
  async function acquire(id: string, user: User, lock: string, oo: OpenOptions): Promise<{ body: string; seq: number; space?: string }> {
    for (const until = Date.now() + WAIT; ;) {
      const [r] = await db.all<Row>('SELECT user_id, space, body, seq, lock_id, lock_until, expires_at FROM anbi_ai_session WHERE id = ?', [id]), now = iso();
      if (!r) {
        try { await db.run('INSERT INTO anbi_ai_session (id, user_id, body, seq, lock_id, lock_until, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, user.id, '{}', 1, lock, iso(lease), iso(oo.keep ?? ttl)]); return { body: '{}', seq: 1 }; }
        catch (e) { if (!isRace(e)) throw e; }
      } else {
        const old = r.expires_at < now, held = r.lock_id && r.lock_until! > now;
        if (!old && r.user_id !== user.id) throw new BIError(oo.taken ?? TAKEN, 403);
        // 只在没人占用、内容还是刚才读到的那一版时才占得到
        if (!held && (await db.run('UPDATE anbi_ai_session SET user_id = ?, body = ?, seq = ?, lock_id = ?, lock_until = ?, expires_at = ? WHERE id = ? AND seq = ? AND (lock_id IS NULL OR lock_until <= ?)', [user.id, old ? '{}' : r.body, Number(r.seq) + 1, lock, iso(lease), iso(oo.keep ?? ttl), id, Number(r.seq), now])).changes === 1) return { body: old ? '{}' : r.body, seq: Number(r.seq) + 1, ...(!old && r.space && { space: r.space }) };
      }
      if (Date.now() > until) throw new BIError('这个会话还在处理上一个请求，请稍后再试', 409);
      await sleep(50 + Math.random() * 150);
    }
  }
  const renew = (id: string, lock: string) => every(lease / 3, () => db.run('UPDATE anbi_ai_session SET lock_until = ? WHERE id = ? AND lock_id = ?', [iso(lease), id, lock]), o.onError);

  /** 在会话里做一件事。同一个会话的事排队做，不管落在哪个副本 */
  async function use<T>(id: string, user: User, oo: OpenOptions, fn: (s: Session) => Promise<T>): Promise<T> {
    if (typeof id !== 'string' || !id || id.length > 128) throw new BIError('会话 id 应为 1–128 个字符');
    const job = (queues.get(id) ?? Promise.resolve()).then(async () => {
      const lock = randomUUID();
      // 库连不上时会话只留在本机：还能接着看，不能改
      const got = await acquire(id, user, lock, oo).catch(e => { if (isDown(e)) { o.onError?.(e); return null; } throw e; }), stopRenew = got && renew(id, lock);
      let ok = false, l = live.get(id);
      try {
        if (l && !got && l.user.id !== user.id) throw new BIError(oo.taken ?? TAKEN, 403);
        const space = oo.space ?? got?.space ?? l?.space ?? (await o.spaces.enter(user)), now = o.rights(user, space), sig = await signature(now, oo);
        // 别的副本用过、权限变了：按存下来的内容重新建
        if (!l || (got && l.seq !== got.seq - 1) || l.sig !== sig) {
          let saved: Saved = got ? JSON.parse(got.body) : l ? JSON.parse(dump(l.session)) : {};
          // 指定了别的空间：原来打开的看板、撤销记录都不能用了
          if (got?.space && got.space !== space) saved = { data: saved.data };
          drop(id);
          if (live.size >= max) drop([...live].sort((a, b) => a[1].at - b[1].at).find(([k]) => !queues.has(k))?.[0] ?? '');
          live.set(id, l = await build(id, user, now, oo, saved));
        }
        l.rights.now = now; l.at = Date.now();
        carryToken(user, l.user);
        const s = Object.assign(l.session, { page: oo.page ?? l.session.page, shareDays: oo.shareDays, shared: [] });
        if ((await o.repo.revision()) > s.engine.revision) await s.engine.sync();
        ok = true;
        return await fn(s);
      } finally {
        stopRenew?.();
        if (got) {
          // 执行出错时状态也可能变了一部分，照样存；没建起来、或者中途作废了，就只归还
          const body = ok && l && live.get(id) === l ? dump(l.session) : null;
          const done = await db.run(`UPDATE anbi_ai_session SET ${body ? 'body = ?, space = ?, ' : ''}lock_id = NULL, lock_until = NULL, expires_at = ? WHERE id = ? AND lock_id = ?`, [...(body ? [body, l!.space] : []), iso(oo.keep ?? ttl), id, lock]).catch(e => { o.onError?.(e); return { changes: 0 }; });
          if (done.changes === 1 && body) l!.seq = got.seq; else drop(id);
        }
      }
    });
    const tail = job.then(() => {}, () => {});
    queues.set(id, tail);
    void tail.then(() => { if (queues.get(id) === tail) queues.delete(id); });
    return job.catch(e => { throw explain(e); });
  }

  async function exec(s: Session, name: string, args: Record<string, unknown>, by: string, oo: OpenOptions): Promise<unknown> {
    const { id, engine: e } = s, errors: string[] = [];
    let to = '';
    const off = e.on((t, d) => { if (t === 'error') errors.push(String(d)); if (t === 'space') to = String(d); });
    try {
      if (oo.readonly && name === 'switch_space') throw new BIError('问数时不能换空间，请先在页面上切换');
      const r = await e.run(name, args, by);
      // 换空间后把新空间的说明带给 AI
      if (to) { await move(id, s, to, oo); const notes = s.engine.conf.space?.notes; return { ...(r as object), ...(notes && { notes }) }; }
      if (e.commands[name]?.kind === 'edit') {
        await e.whenSaved();
        // 这里没有人盯着页面等重试：没存进去就算没做，下次从库里的内容重新开始
        if (e.saveState === 'error') { const why = e.saveError; drop(id); throw new BIError(`没有保存，这次修改不生效：${why}`, 503); }
        if (errors.length) throw new BIError(errors.join('；'), 409);
      }
      return r;
    } catch (err) { throw explain(err); } finally { off(); }
  }
  /** 给 AI 的错误只留它看得懂、用得上的；内部错误换成通用提示 */
  function explain(e: unknown): Error {
    if (e instanceof BIError) return e;
    const id = o.onError?.(e);
    return new BIError(`服务出错了，请稍后重试${id ? `（编号 ${id}）` : ''}`, 500);
  }

  return {
    use,
    /** 只执行一条命令 */
    call: (id: string, user: User, name: string, args: Record<string, unknown>, by = 'ai', oo: OpenOptions = {}) => use(id, user, oo, s => s.run(name, args, by)),
    /** 结束会话。只能结束自己的 */
    async end(id: string, user: User) { if ((await db.run('DELETE FROM anbi_ai_session WHERE id = ? AND user_id = ?', [id, user.id])).changes) drop(id); },
    /** 这个人能用的命令：按他在各空间里最高的角色给，换空间后清单不用变。具体能不能做，执行时按当时的空间判断 */
    tools(user: User) {
      const roles = o.repo.spaces().map(([, s]) => (s.on ? memberOf(s, user.id)?.role : undefined)), role: Role = roles.includes('owner') ? 'owner' : roles.includes('builder') ? 'builder' : 'viewer';
      const e = new Engine({ source: o.data.forUser(user, { space: '' }), user, commands: o.commands, widgetTypes: o.widgetTypes, config: { menu: [], dashboards: {}, datasets: {}, published: {} }, role });
      // 是不是平台管理员本来要等读了配置才知道，这里不读
      e.canAdmin = o.rights(user, 'main').admin();
      return e.tools({ headless: true });
    },
    /** 本机留着多少个会话 */
    size: () => live.size,
    /** 停止清理，等手上的做完 */
    async close() { stop(); await Promise.all(queues.values()); for (const id of [...live.keys()]) drop(id); }
  };
}
export type Sessions = ReturnType<typeof createSessions>;
