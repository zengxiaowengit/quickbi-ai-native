// 一个空间的配置库：目录、看板、数据集、空间设置，和它们的历史、回收站、快照、收藏、分享。几个空间共用的部分在 repo.ts。
import {
  BIError, checkConfig, checkRights, checkShare, ConflictError, docKey, docsOf, docTitle, fail, fromDocs, isSingle, MENU_KEY, parseKey, putDoc, roleIn, shareDaysOf, THEME_MODES,
  type Actor, type BIConfig, type CommitMeta, type CommitResult, type ConfigEvent, type ConfigSnapshot, type DeletedDoc, type DocChange,
  type DocKey, type DocKind, type DocMeta, type MenuGroup, type Prefs, type Release, type Settings, type Share, type SpaceDoc, type User, type VersionInfo, type WidgetType
} from '@anbi/core';
import { randomBytes } from 'node:crypto';
import { isDown, type SqlDb, type SqlExec, type SqlValue } from './db';
import { mergeMenu } from './menu-merge';

/** 几个空间共用的东西，由 createRepo 提供 */
export interface Hub {
  db: SqlDb; types: Record<string, WidgetType>; maxChanges: number;
  now(): string;
  /** 每个空间现在的设置 */
  docs: Map<string, SpaceDoc>;
  settings(): Settings;
  firstSpace(c: BIConfig): SpaceDoc;
  write<T>(fn: (x: SqlExec) => Promise<T>): Promise<T>;
  /** 看一次有没有别的副本的新提交 */
  refresh(): Promise<void>;
  /** 这个空间最近一次变是哪个修订号 */
  need(space: string): number;
  isDown(): boolean; setDown(): void;
  /** 提交成功：更新共用的部分，通知订阅的人 */
  committed(space: string, changes: DocChange[], e: ConfigEvent): Promise<void>;
  subscribe(space: string, fn: (e: ConfigEvent) => void): () => void;
  putPref(x: SqlExec, space: string, user: User, patch: object): Promise<void>;
}
interface AuditEntry { revision: number; at: string; user: string; actor: Actor; command: string; text: string; docs: DocKey[] }
type DocRow = { kind: DocKind; id: string; version: number; body: string | null; user_id: string; user_name: string; actor: Actor; at: string; owner_id: string | null; owner_name: string | null };

/** 统一空间的 id */
export const MAIN = 'main';
export const SYSTEM: User = { id: 'system', name: '系统' }, DOWN = '配置库暂时连不上，现在只能看、不能修改，请稍后再试';
const VER_COLS = 'space, kind, id, version, body, user_id, user_name, actor, at', DOC_COLS = `${VER_COLS}, owner_id, owner_name`;
const metaOf = (r: DocRow): DocMeta => ({ version: Number(r.version), by: r.user_name, actor: r.actor, at: r.at, ...(r.owner_id && { creator: { id: r.owner_id, name: r.owner_name ?? r.owner_id } }) });
export const revisionOf = async (x: SqlExec) => Number((await x.all<{ r: number | null }>('SELECT MAX(revision) AS r FROM anbi_commit'))[0]?.r ?? 0);

export function openSpace(h: Hub, space: string) {
  const { db, types, maxChanges, now } = h;
  /** 系统设置全平台一份，放在统一空间名下 */
  const at = (kind: DocKind) => (kind === 'settings' ? MAIN : space);
  let snap: ConfigSnapshot | null = null, loading: Promise<ConfigSnapshot> | null = null;

  async function snapshot(x: SqlExec): Promise<ConfigSnapshot> {
    // 先读修订号再读内容：中间有人提交时，内容比修订号新，下次会再读一遍；反过来就会一直用着旧内容
    const revision = await revisionOf(x), rows = await x.all<DocRow>(`SELECT ${DOC_COLS} FROM anbi_doc WHERE body IS NOT NULL AND (space = ? OR (space = ? AND kind = 'settings'))`, [space, MAIN]);
    return {
      config: fromDocs(rows.map(r => [docKey(r.kind, r.id), JSON.parse(r.body!)])),
      meta: Object.fromEntries(rows.map(r => [docKey(r.kind, r.id), metaOf(r)])),
      revision, space
    };
  }
  /** 当前配置。内容按修订号缓存，返回的对象大家共用，不能改 */
  async function load(): Promise<ConfigSnapshot> {
    await h.refresh();
    for (;;) {
      if (snap && (snap.revision >= h.need(space) || h.isDown())) return snap;
      try {
        const s = await (loading ??= snapshot(db).finally(() => { loading = null; }));
        if (!snap || s.revision > snap.revision) snap = s;
      } catch (e) {
        if (!snap || !isDown(e)) throw isDown(e) ? new BIError(DOWN, 503) : e;
        h.setDown();
      }
    }
  }

  /** who 是提交的人在平台上的身份；不传是系统自己的提交，不检查权限。dry 只检查，不写 */
  async function commit(user: User, changes: DocChange[], meta: Partial<CommitMeta> = {}, who?: { admin: boolean; dry?: boolean }): Promise<CommitResult> {
    if (!Array.isArray(changes) || !changes.length) fail('没有要提交的改动');
    if (changes.length > maxChanges) fail(`一次最多提交 ${maxChanges} 个文档`);
    const keys = changes.map(c => {
      if (!c || typeof c !== 'object' || !Number.isInteger(c.base) || c.base < 0) fail('改动格式不正确：需要 { kind, id, body, base }');
      if (isSingle(c.kind) && c.id !== 'main') fail('目录和设置的 id 固定为 main');
      if (typeof c.id !== 'string' || c.id.length > 64) fail('文档 id 不正确');
      return docKey(parseKey(docKey(c.kind, c.id)).kind, c.id);
    });
    if (new Set(keys).size < keys.length) fail('同一个文档在一次提交里出现了多次');
    const text = String(meta?.text ?? '').slice(0, 500) || '修改配置', command = String(meta?.command ?? '').slice(0, 200) || 'edit';
    const actor: Actor = meta?.by === 'ai' ? 'ai' : String(meta?.by ?? 'user').slice(0, 16);
    const r = await h.write(async x => {
      const cur = new Map<DocKey, DocRow>(), before = (await snapshot(x)).config, role = before.space ? roleIn(before.space, user.id) : 'viewer';
      if (who && !who.admin) {
        if (before.space?.on === false) throw new BIError(`「${before.space.title}」已经停用，不能修改`, 403);
        if (role === 'viewer') throw new BIError('你不是这个空间的成员，不能改这里的内容', 403);
      }
      for (const c of changes) for (const kind of c.kind === 'published' ? ['published', 'dashboard'] as const : [c.kind]) {
        const [row] = await x.all<DocRow>(`SELECT ${DOC_COLS} FROM anbi_doc WHERE space = ? AND kind = ? AND id = ?`, [at(kind), kind, c.id]);
        if (row) cur.set(docKey(kind, c.id), row);
      }
      const { list, merged } = await mergeMenuChange(x, changes, cur);
      const bad = list.filter(c => Number(cur.get(docKey(c.kind, c.id))?.version ?? 0) !== c.base);
      if (bad.length) {
        const docs = bad.flatMap(c => { const row = cur.get(docKey(c.kind, c.id)); return row ? [{ key: docKey(c.kind, c.id), ...metaOf(row) }] : []; });
        throw new ConflictError(bad.map(c => {
          const k = docKey(c.kind, c.id), row = cur.get(k);
          return row ? `${docTitle(k, row.body && JSON.parse(row.body))}已被 ${row.user_name} 修改（版本 ${row.version}）` : `${k} 已不存在`;
        }).join('；') + '，请载入最新内容后再改', docs);
      }
      for (const c of list) if (c.body == null && !cur.get(docKey(c.kind, c.id))?.body) fail(`${docKey(c.kind, c.id)} 不存在，不能删除`);
      // 套用改动后整体校验：先看能不能做，再看内容对不对
      const next: BIConfig = { ...before, dashboards: { ...before.dashboards }, datasets: { ...before.datasets }, published: { ...before.published } };
      for (const c of list) putDoc(next, docKey(c.kind, c.id), c.body);
      if (who) checkRights({ before, after: next, keys, user, role, admin: who.admin, creator: k => { const y = cur.get(k); return y ? metaOf(y).creator : undefined; } });
      try { checkConfig(next, types); } catch (e) { throw new BIError((e as Error).message, 422); }
      if (who?.dry) return { meta: {}, revision: 0 };
      const rev = (await revisionOf(x)) + 1, time = now(), out: Record<DocKey, DocMeta> = {};
      for (const c of list) {
        const k = docKey(c.kind, c.id), v = c.base + 1, body = c.body == null ? null : JSON.stringify(c.body), old = cur.get(k), me = [v, body, user.id, user.name, actor, time];
        if (old) {
          const u = await x.run('UPDATE anbi_doc SET version = ?, body = ?, user_id = ?, user_name = ?, actor = ?, at = ? WHERE space = ? AND kind = ? AND id = ? AND version = ?', [...me, at(c.kind), c.kind, c.id, c.base]);
          if (u.changes !== 1) throw new ConflictError(`${k} 刚被别人修改，请载入最新内容后再改`);
        } else await x.run(`INSERT INTO anbi_doc (${DOC_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [at(c.kind), c.kind, c.id, ...me, user.id, user.name]);
        await x.run(`INSERT INTO anbi_doc_version (${VER_COLS}, text, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [at(c.kind), c.kind, c.id, ...me, text, rev]);
        out[k] = metaOf({ ...(old ?? { owner_id: user.id, owner_name: user.name }), version: v, user_name: user.name, actor, at: time } as DocRow);
      }
      await x.run('INSERT INTO anbi_commit (revision, space, at, user_id, user_name, actor, command, text, docs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [rev, space, time, user.id, user.name, actor, command, text, JSON.stringify(keys)]);
      return { meta: out, revision: rev, ...(merged && { merged }) };
    });
    if (!who?.dry) await h.committed(space, changes, { revision: r.revision, keys, by: user.name, actor, text });
    return r;
  }
  /** 别人先改过目录时，改的不是同一处就合起来 */
  async function mergeMenuChange(x: SqlExec, changes: DocChange[], cur: Map<DocKey, DocRow>): Promise<{ list: DocChange[]; merged: boolean }> {
    const c = changes.find(c => c.kind === 'menu'), row = cur.get(MENU_KEY), same = { list: changes, merged: false };
    if (!c || !row?.body || Number(row.version) === c.base || !Array.isArray(c.body) || !c.body.every(g => Array.isArray(g?.items))) return same;
    const [old] = await x.all<{ body: string | null }>('SELECT body FROM anbi_doc_version WHERE space = ? AND kind = ? AND id = ? AND version = ?', [space, 'menu', 'main', c.base]);
    const body = old?.body ? mergeMenu(JSON.parse(old.body), JSON.parse(row.body), c.body as MenuGroup[]) : null;
    return body ? { list: changes.map(d => (d === c ? { ...c, body, base: Number(row.version) } : d)), merged: true } : same;
  }

  return {
    id: space, db, types, load, commit,
    /** 最近一次影响到这个空间的修订号；库连不上时是手里这一份的 */
    revision: async () => { await h.refresh(); return h.need(space); },
    /** 现在的空间设置。留在内存里，随时能取 */
    doc: (): SpaceDoc | undefined => h.docs.get(space),
    settings: h.settings,
    async history(key: DocKey, limit = 50): Promise<VersionInfo[]> {
      const { kind, id } = parseKey(key);
      const rows = await db.all<DocRow & { text: string; del: number }>('SELECT version, user_name, actor, at, text, CASE WHEN body IS NULL THEN 1 ELSE 0 END AS del FROM anbi_doc_version WHERE space = ? AND kind = ? AND id = ? ORDER BY version DESC LIMIT ?', [at(kind), kind, id, Math.min(Math.max(1, Math.floor(limit) || 50), 200)]);
      return rows.map(r => ({ ...metaOf(r), text: r.text, deleted: !!Number(r.del) }));
    },
    async version(key: DocKey, version: number): Promise<unknown | null> {
      const { kind, id } = parseKey(key);
      const [r] = await db.all<{ body: string | null }>('SELECT body FROM anbi_doc_version WHERE space = ? AND kind = ? AND id = ? AND version = ?', [at(kind), kind, id, version]);
      if (!r) fail(`${docTitle(key, null)}没有版本 ${version}`);
      return r.body == null ? null : JSON.parse(r.body);
    },
    /** 回收站 */
    async deleted(kind: DocKind): Promise<DeletedDoc[]> {
      const rows = await db.all<DocRow>(`SELECT ${DOC_COLS} FROM anbi_doc WHERE space = ? AND kind = ? AND body IS NULL ORDER BY at DESC`, [space, kind]), out: DeletedDoc[] = [];
      for (const r of rows) {
        const [p] = await db.all<{ body: string }>('SELECT body FROM anbi_doc_version WHERE space = ? AND kind = ? AND id = ? AND body IS NOT NULL ORDER BY version DESC LIMIT 1', [space, kind, r.id]);
        out.push({ kind, id: r.id, title: (p && JSON.parse(p.body).title) ?? r.id, version: Number(r.version), by: r.user_name, at: r.at });
      }
      return out;
    },
    async releases(): Promise<Release[]> {
      const rows = await db.all<{ id: number; name: string; note: string; user_name: string; at: string; docs: string }>('SELECT id, name, note, user_name, at, docs FROM anbi_release WHERE space = ? ORDER BY id DESC LIMIT 200', [space]);
      return rows.map(r => ({ id: Number(r.id), name: r.name, note: r.note, by: r.user_name, at: r.at, docs: JSON.parse(r.docs) }));
    },
    async createRelease(user: User, name: string, note = ''): Promise<Release> {
      if (typeof name !== 'string' || !name.trim() || name.length > 40) fail('快照需要 1–40 字的名称');
      if (typeof note !== 'string' || note.length > 500) fail('发布说明最多 500 字');
      return h.write(async x => {
        const docs = Object.fromEntries((await x.all<DocRow>("SELECT kind, id, version FROM anbi_doc WHERE space = ? AND kind NOT IN ('settings', 'space')", [space])).map(r => [docKey(r.kind, r.id), Number(r.version)]));
        const id = Number((await x.all<{ m: number | null }>('SELECT MAX(id) AS m FROM anbi_release WHERE space = ?', [space]))[0]?.m ?? 0) + 1, time = now();
        await x.run('INSERT INTO anbi_release (space, id, name, note, user_id, user_name, at, docs) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [space, id, name.trim(), note, user.id, user.name, time, JSON.stringify(docs)]);
        return { id, name: name.trim(), note, by: user.name, at: time, docs };
      });
    },
    async audit(limit = 50, before?: number): Promise<AuditEntry[]> {
      const ps: SqlValue[] = [space, ...(before ? [before] : []), Math.min(Math.max(1, Math.floor(limit) || 50), 500)];
      const rows = await db.all<{ revision: number; at: string; user_name: string; actor: Actor; command: string; text: string; docs: string }>(
        `SELECT revision, at, user_name, actor, command, text, docs FROM anbi_commit WHERE space = ?${before ? ' AND revision < ?' : ''} ORDER BY revision DESC LIMIT ?`, ps);
      return rows.map(r => ({ revision: Number(r.revision), at: r.at, user: r.user_name, actor: r.actor, command: r.command, text: r.text, docs: JSON.parse(r.docs) }));
    },
    /** 收藏按空间记，主题不分空间 */
    async getPrefs(user: User): Promise<Prefs | null> {
      const rows = await db.all<{ space: string; body: string }>("SELECT space, body FROM anbi_pref WHERE user_id = ? AND space IN (?, '')", [user.id, space]), of = (k: string): Partial<Prefs> => { const r = rows.find(r => r.space === k); return r ? JSON.parse(r.body) : {}; };
      const { favorites } = of(space), { theme } = of('');
      return favorites || theme ? { favorites: favorites ?? [], ...(theme && { theme }) } : null;
    },
    async setPrefs(user: User, p: Prefs) {
      if (!p || !Array.isArray(p.favorites) || p.favorites.length > 200 || p.favorites.some(x => typeof x !== 'string')) fail('偏好格式不正确');
      if (p.theme != null && !THEME_MODES.includes(p.theme)) fail(`主题只能是 ${THEME_MODES.join('、')}`);
      await h.write(async x => {
        await h.putPref(x, space, user, { favorites: p.favorites });
        await h.putPref(x, '', user, { theme: p.theme });
      });
    },
    /** 保存分享：按 conf（分享人看到的配置，不传为完整配置）校验内容，id 随机生成（链接不可猜） */
    async createShare(user: User, input: unknown, days: number | null, conf?: BIConfig): Promise<Share> {
      const n = shareDaysOf(h.settings(), days);
      if (!Number.isInteger(n) || n < 1) fail('有效天数应为 1 以上的整数');
      const body = checkShare(input, conf ?? (await load()).config, types), time = now(), s: Share = { ...body, id: randomBytes(12).toString('base64url'), by: user.name, at: time, expiresAt: new Date(Date.parse(time) + n * 86_400_000).toISOString() };
      await h.write(x => x.run('INSERT INTO anbi_share (id, space, body, user_id, user_name, at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [s.id, space, JSON.stringify(body), user.id, user.name, time, s.expiresAt]));
      return s;
    },
    /** 空间是空的时候写入初始内容（首次部署、演示）。没有单独给出发布内容时，看板全部直接发布 */
    async seed(config: BIConfig, text = '初始化', user = SYSTEM) {
      if ((await db.all('SELECT kind FROM anbi_doc WHERE space = ? LIMIT 1', [space])).length) return false;
      const c = { ...config, space: config.space ?? h.firstSpace(config), ...(!Object.keys(config.published ?? {}).length && { published: config.dashboards }) };
      try { await commit(user, [...docsOf(c)].map(([k, body]) => ({ ...parseKey(k), body, base: 0 })), { by: 'system', command: 'seed', text }); }
      // 几个副本同时首次启动：别的副本先写了
      catch (e) { if (e instanceof ConflictError) return false; throw e; }
      return true;
    },
    subscribe: (fn: (e: ConfigEvent) => void) => h.subscribe(space, fn)
  };
}
/** 一个空间的配置库 */
export type Space = ReturnType<typeof openSpace>;
