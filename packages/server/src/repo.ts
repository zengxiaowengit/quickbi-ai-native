// 配置库（数据库版）。表结构见 schema.ts。
// 空间：每个空间一套目录、看板、数据集、历史、回收站、快照，in(空间) 取用。系统设置、修订号全平台一份。
// 这里是各空间共用的部分，一个空间的读写在 space-repo.ts。
// 并发：提交时逐个比对 base 版本，UPDATE ... WHERE version = base，任何一个不一致整个事务回滚并返回冲突。
//       只有目录冲突、而且两边改的不是同一处时，自动合并后提交（见 menu-merge.ts）。
// 多副本：修订号是主键，两个副本同时提交时后到的那个重新校验再提交。每个副本定时看一次最新修订号，把别的副本的提交推给自己的订阅者。
// 数据库连不上：用内存里最近一次的配置继续展示，写操作提示稍后再试。
// 校验：提交前把改动套到当前完整配置上，用 @anbi/core 的同一份规则校验内容和权限，不信任客户端。
import {
  BIError, builtinWidgets, ConflictError, docKey, fail, plainTable, resolveSettings, SETTINGS_KEY, SPACE_ID, SPACE_KEY, TABLE_RE, tableImpact, tablesOf,
  type Actor, type BIConfig, type ConfigEvent, type DocKey, type DocKind, type Settings, type Share, type SpaceDoc, type SpacePatch, type User, type WidgetType
} from '@anbi/core';
import { isDown, isRace, txRetry, type SqlDb, type SqlExec } from './db';
import { schemaSql } from './schema';
import { DOWN, MAIN, openSpace, revisionOf, SYSTEM, type Hub, type Space } from './space-repo';
import { upgrade } from './upgrade';
import { every, within } from './util';

export interface RepoOptions {
  /** 校验用的组件类型，要和前端注册的一致（自定义组件类型也要传） */
  types?: Record<string, WidgetType>;
  now?: () => Date;
  /** 单次提交的文档数上限 */
  maxChanges?: number;
  /** 多久看一次别的副本有没有新提交（毫秒），默认 2000；0 表示只有一个副本，不用看 */
  poll?: number;
  /** 启动时自动建表、升级，默认是。应用账号没有建表权限时设为 false，由 DBA 先执行 schemaSql() 的内容 */
  migrate?: boolean;
  /** 统一空间第一次启动时的设置，已经有了就不用。不给时没有超管，由平台管理员指定 */
  space?: Partial<SpaceDoc>;
  onError?(e: unknown): void;
}

const FIRST: SpaceDoc = { title: '统一空间', kind: 'unified', account: 'main', on: true, members: [{ user: SYSTEM.id, name: SYSTEM.name, role: 'owner' }], tables: [] };
export const OFF = '打不开这个看板：它所在的空间已经停用';

export async function createRepo(db: SqlDb, o: RepoOptions = {}) {
  const types = { ...builtinWidgets, ...o.types }, now = () => (o.now?.() ?? new Date()).toISOString(), maxChanges = o.maxChanges ?? 200;
  if (o.migrate !== false) {
    await upgrade(db);
    await db.exec(schemaSql(db.dialect));
  }

  // ———————————————— 各空间共用：系统设置、有哪些空间、别的副本的提交 ————————————————

  /** 现在生效的系统设置：留在内存里随时能取，自己或别的副本改了马上换 */
  let settings = resolveSettings();
  const spaces = new Map<string, SpaceDoc>();
  async function readShared() {
    for (const r of await db.all<{ space: string; kind: DocKind; body: string }>("SELECT space, kind, body FROM anbi_doc WHERE kind IN ('settings', 'space') AND body IS NOT NULL")) {
      if (r.kind === 'settings') settings = resolveSettings(JSON.parse(r.body)); else spaces.set(r.space, JSON.parse(r.body));
    }
  }
  /** 已经通知过的最新修订号；每个空间最后一次变是哪个修订号。没变过的空间不用重新读 */
  let known = await revisionOf(db), common = known, checking: Promise<void> | null = null, down = 0;
  const last = new Map<string, number>(), subs = new Map<string, Set<(e: ConfigEvent) => void>>(), all = new Set<(e: ConfigEvent) => void>();
  await readShared();
  const shared = (keys: DocKey[]) => keys.includes(SETTINGS_KEY), needOf = (space: string) => Math.max(common, last.get(space) ?? 0);
  function emit(space: string, e: ConfigEvent) {
    known = e.revision;
    if (shared(e.keys)) common = e.revision; else last.set(space, e.revision);
    for (const f of [...all, ...[...subs].flatMap(([k, fs]) => (k === space || shared(e.keys) ? [...fs] : []))]) try { f(e); } catch (err) { o.onError?.(err); /* 订阅方自己的错误不影响提交 */ }
  }
  /** 看一次最新修订号，把还没通知过的提交按顺序通知出去。同时来的请求合并成一次；库连不上时用手里的配置，过 2 秒再试 */
  async function refresh(): Promise<void> {
    if (!checking && down && Date.now() - down < 2000) return;
    await (checking ??= within((async () => {
      if ((await revisionOf(db)) <= known) return;
      const rows = await db.all<{ revision: number; space: string; user_name: string; actor: Actor; text: string; docs: string }>('SELECT revision, space, user_name, actor, text, docs FROM anbi_commit WHERE revision > ? ORDER BY revision', [known]), keys = rows.map(r => JSON.parse(r.docs) as DocKey[]);
      if (keys.some(ks => ks.includes(SETTINGS_KEY) || ks.includes(SPACE_KEY))) await readShared();
      rows.forEach((r, i) => { if (Number(r.revision) > known) emit(r.space, { revision: Number(r.revision), keys: keys[i], by: r.user_name, actor: r.actor, text: r.text }); });
    })(), 5000, '配置库没有响应').then(() => { down = 0; }, e => { if (!down) o.onError?.(e); down = Date.now(); }).finally(() => { checking = null; }));
  }
  /** 写库：和别的副本撞上时重做；连不上时说人话 */
  const write = <T>(fn: (x: SqlExec) => Promise<T>): Promise<T> => txRetry(db, fn).catch(e => { if (isDown(e)) { o.onError?.(e); throw new BIError(DOWN, 503); } throw e; });
  const stop = o.poll === 0 ? () => {} : every(o.poll ?? 2000, refresh, o.onError);

  /** 改一行偏好：只动给了的几项 */
  async function putPref(x: SqlExec, space: string, user: User, patch: object) {
    const [r] = await x.all<{ body: string }>('SELECT body FROM anbi_pref WHERE space = ? AND user_id = ?', [space, user.id]), body = JSON.stringify({ ...(r && JSON.parse(r.body)), ...patch });
    if (r?.body === body || (!r && body === '{}')) return;
    if (r) await x.run('UPDATE anbi_pref SET body = ?, at = ? WHERE space = ? AND user_id = ?', [body, now(), space, user.id]);
    else await x.run('INSERT INTO anbi_pref (space, user_id, body, at) VALUES (?, ?, ?, ?)', [space, user.id, body, now()]);
  }
  /** 统一空间的初始设置：数据集已经在用的表都算推过来了 */
  function firstSpace(c: BIConfig): SpaceDoc {
    const s = { ...FIRST, ...o.space }, day = now().slice(0, 10), has = new Set(s.tables.map(t => plainTable(t.name)));
    return { ...s, tables: [...s.tables, ...[...new Set(Object.values(c.datasets).flatMap(tablesOf))].filter(t => !has.has(t)).sort().map(name => ({ name, at: day }))] };
  }
  const hub: Hub = {
    db, types, maxChanges, now, docs: spaces, settings: () => settings, firstSpace, write, refresh, putPref, need: needOf,
    isDown: () => down > 0, setDown: () => { down = Date.now(); },
    async committed(space, changes, e) {
      for (const c of changes) { if (c.kind === 'settings') settings = resolveSettings(c.body as Partial<Settings> | null); if (c.kind === 'space') spaces.set(space, c.body as SpaceDoc); }
      if (e.revision === known + 1) emit(space, e);
      // 中间还有别的副本的提交：从库里按顺序读出来一起通知
      else for (let i = 0; known < e.revision && i < 3; i++) await refresh();
    },
    subscribe(space, fn) { const s = subs.get(space) ?? new Set(); subs.set(space, s.add(fn)); return () => { s.delete(fn); }; }
  };
  const opened = new Map<string, Space>(), get = (id: string): Space => { let s = opened.get(id); if (!s) opened.set(id, s = openSpace(hub, id)); return s; }, main = get(MAIN);

  /** 早先的库不分草稿和发布，改完就对所有人生效：第一次用新版本启动时，把现有看板都发布一次，看的人看到的不变 */
  async function publishExisting() {
    if ((await db.all('SELECT v FROM anbi_state WHERE k = ?', ['published'])).length) return;
    const s = await main.load(), todo = Object.entries(s.config.dashboards).filter(([id]) => !s.meta[docKey('published', id)]);
    // 多个实例同时启动时只有一个能写进去，另一个的冲突可以忽略
    try {
      for (let i = 0; i < todo.length; i += maxChanges) await main.commit(SYSTEM, todo.slice(i, i + maxChanges).map(([id, body]) => ({ kind: 'published', id, body, base: 0 })), { by: 'system', command: 'upgrade', text: '升级：发布现有看板' });
    } catch (e) { if (!(e instanceof ConflictError)) throw e; }
    await db.run('INSERT INTO anbi_state (k, v) VALUES (?, ?)', ['published', now()]).catch(e => { if (!isRace(e)) throw e; });
  }
  await publishExisting();
  // 有内容、还没有空间设置：从旧版本升上来的
  const has = await main.load();
  if (!has.config.space && has.revision) await main.commit(SYSTEM, [{ kind: 'space', id: 'main', body: firstSpace(has.config), base: 0 }], { by: 'system', command: 'upgrade', text: '升级：现有内容归统一空间' }).catch(e => { if (!(e instanceof ConflictError)) throw e; });

  /** 名称不重复，统一空间只有一个 */
  function checkUnique(id: string, s: SpaceDoc) {
    for (const [k, x] of spaces) if (k !== id) {
      if (x.title === s.title) throw new BIError('已经有同名的空间', 409);
      if (x.kind === 'unified' && s.kind === 'unified') throw new BIError(`统一空间全平台只有一个，已经有「${x.title}」`, 409);
    }
  }

  return {
    ...main,
    /** 某个空间的配置库。没有这个空间时抛 404 */
    in(id: string): Space { if (id !== MAIN && !spaces.has(id)) throw new BIError(`没有空间 ${id}`, 404); return get(id); },
    /** 全部空间，统一空间在最前 */
    spaces: () => [...spaces].sort(([a, x], [b, y]) => Number(y.kind === 'unified') - Number(x.kind === 'unified') || a.localeCompare(b)),
    /** 新建或修改空间。能不能做由调用方判断 */
    async saveSpace(user: User, id: string, p: SpacePatch, create = false) {
      await refresh();
      const owners = p.owners?.map(x => ({ user: x.user, name: x.name, role: 'owner' as const }));
      if (create) {
        if (typeof id !== 'string' || !SPACE_ID.test(id)) fail('空间 id 只能用小写字母开头的字母、数字、短横线，最长 32 位');
        if (spaces.has(id)) throw new BIError(`空间 id ${id} 已经被占用`, 409);
        if (!owners?.length) fail('至少指定一个空间超管');
        const s: SpaceDoc = { title: p.title ?? '', kind: p.kind ?? 'dept', ...(p.desc && { desc: p.desc }), account: p.account ?? '', on: p.on ?? true, members: owners, tables: [] };
        checkUnique(id, s);
        return get(id).commit(user, [{ kind: 'space', id: 'main', body: s, base: 0 }, { kind: 'menu', id: 'main', body: [{ id: 'g1', title: '看板', items: [] }], base: 0 }], { command: 'create_space', text: `新建空间：${s.title}，超管 ${owners.map(m => m.name).join('、')}` });
      }
      const { config, meta } = await this.in(id).load(), old = config.space ?? fail(`没有空间 ${id}`), { owners: _o, ...rest } = p;
      const s: SpaceDoc = { ...old, ...rest, ...(owners && { members: [...owners, ...old.members.filter(m => m.role !== 'owner' && !owners.some(x => x.user === m.user))] }) };
      if (!s.desc) delete s.desc;
      checkUnique(id, s);
      const was = (x: SpaceDoc) => x.members.filter(m => m.role === 'owner').map(m => m.name).join('、');
      const text = [s.title !== old.title && `名称：${old.title} → ${s.title}`, s.account !== old.account && `空间账号：${old.account} → ${s.account}`, s.on !== old.on && (s.on ? '启用' : '停用'), was(s) !== was(old) && `超管：${was(old)} → ${was(s)}`, s.desc !== old.desc && '改了说明'].filter(Boolean).join('；');
      if (!text) return null;
      return get(id).commit(user, [{ kind: 'space', id: 'main', body: s, base: meta[SPACE_KEY].version }], { command: 'update_space', text: `${old.title}：${text}` }, { admin: true });
    },
    /** 数据平台推表。重复推不报错；移出时返回受影响的已发布看板 */
    async pushTables(user: User, id: string, p: { add?: string[]; remove?: string[]; note?: string }) {
      const names = (v: unknown, k: string) => { if (v == null) return []; if (!Array.isArray(v) || v.length > 1000 || v.some(t => typeof t !== 'string' || !TABLE_RE.test(t) || !t.includes('.'))) fail(`${k} 应为表名数组，每个写成 库名.表名，最多 1000 张`); return [...new Set((v as string[]).map(plainTable))]; };
      if (!spaces.has(id)) throw new BIError(`没有空间 ${id}。现有：${[...spaces].map(([k, s]) => `${k}（${s.title}）`).join('、')}`, 404);
      const add = names(p.add, 'add'), remove = names(p.remove, 'remove');
      if (!add.length && !remove.length) fail('add 和 remove 至少写一张表');
      for (let i = 0; ; i++) {
        const { config, meta } = await get(id).load(), s = config.space!, has = new Set(s.tables.map(t => plainTable(t.name))), fresh = add.filter(t => !has.has(t)), gone = remove.filter(t => has.has(t)), out = new Set(gone);
        const r = { added: fresh, existing: add.filter(t => has.has(t)), removed: gone, unknown: remove.filter(t => !has.has(t)), boards: [...new Map(gone.flatMap(t => tableImpact(config, t).boards).map(([k, d]) => [k, d.title]))].map(([k, title]) => ({ id: k, title })) };
        if (!fresh.length && !gone.length) return r;
        const body: SpaceDoc = { ...s, tables: [...s.tables.filter(t => !out.has(plainTable(t.name))), ...fresh.map(name => ({ name, at: now().slice(0, 10) }))], members: s.members.map(m => (m.tables ? { ...m, tables: m.tables.filter(t => !out.has(plainTable(t))) } : m)) };
        const text = [fresh.length && `推来 ${fresh.length} 张表：${fresh.slice(0, 5).join('、')}${fresh.length > 5 ? ' 等' : ''}`, gone.length && `移出 ${gone.length} 张表：${gone.slice(0, 5).join('、')}${gone.length > 5 ? ' 等' : ''}`].filter(Boolean).join('；') + (p.note ? `（${String(p.note).slice(0, 100)}）` : '');
        try { await get(id).commit(user, [{ kind: 'space', id: 'main', body, base: meta[SPACE_KEY].version }], { by: 'system', command: 'push_tables', text }); return r; }
        // 超管同时在改成员：读最新的再来
        catch (e) { if (!(e instanceof ConflictError) || i >= 4) throw e; }
      }
    },
    /** 上次用的空间 */
    async lastSpace(user: User): Promise<string | undefined> { const [r] = await db.all<{ body: string }>("SELECT body FROM anbi_pref WHERE space = '' AND user_id = ?", [user.id]); return r && (JSON.parse(r.body) as { space?: string }).space; },
    setLastSpace: (user: User, space: string) => write(x => putPref(x, '', user, { space })),
    /** 读分享，编号全平台唯一；不存在返回 null，过期抛出 410 */
    async getShare(id: string): Promise<(Share & { space: string }) | null> {
      const [r] = await db.all<{ space: string; body: string; user_name: string; at: string; expires_at: string }>('SELECT space, body, user_name, at, expires_at FROM anbi_share WHERE id = ?', [id]);
      if (!r) return null;
      if (r.expires_at <= now()) throw new BIError('分享链接已过期，请联系分享人重新分享', 410);
      return { ...JSON.parse(r.body), id, space: r.space, by: r.user_name, at: r.at, expiresAt: r.expires_at };
    },
    /** 所有空间的变更 */
    watch(fn: (e: ConfigEvent) => void) { all.add(fn); return () => { all.delete(fn); }; },
    /** 看一次有没有别的副本的新提交 */
    refresh,
    /** 健康检查用：读一次库；手里有没有能继续用的配置 */
    async ping() { await db.all('SELECT v FROM anbi_state LIMIT 1'); },
    status: () => ({ revision: known, down: down > 0 }),
    /** 停止定时检查并关闭数据库 */
    async close() { stop(); await checking; await db.close(); }
  };
}
export type Repo = Awaited<ReturnType<typeof createRepo>>;
/** 看不到的看板一律这样回答，不透露标题，也不说它存不存在 */
export const NO_BOARD = '打不开这个看板：你没有它的权限，或者它已经被删除。需要看的话请联系管理员开通';
