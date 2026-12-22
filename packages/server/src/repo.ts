// 配置库（数据库版）。表结构：
//   anbi_doc          每个文档的当前版本（body 为 NULL 表示已删除，进回收站）
//   anbi_doc_version  每个文档的全部历史版本
//   anbi_commit       每次提交一行：全局修订号、谁（人 / AI）、哪条命令、说明、涉及的文档 —— 也是操作审计
//   anbi_release      发布标签：某一时刻所有文档的版本号
//   anbi_pref         个人偏好（收藏）
//   anbi_share        分享链接：内容（定义和条件，不含数据）、谁分享的、过期时间
//   anbi_state        库自身的状态，如“已经区分草稿和发布”
// 并发：提交时逐个比对 base 版本，UPDATE ... WHERE version = base，任何一个不一致整个事务回滚并返回冲突。
// 校验：提交前把改动套到当前完整配置上，用 @anbi/core 的同一份规则校验，不信任客户端。
import {
  BIError, builtinWidgets, checkConfig, checkShare, ConflictError, docKey, docsOf, docTitle, fail, fromDocs, parseKey, putDoc, THEME_MODES,
  type Actor, type BIConfig, type CommitMeta, type CommitResult, type ConfigEvent, type ConfigSnapshot, type DeletedDoc, type DocChange,
  type DocKey, type DocKind, type DocMeta, type Prefs, type Release, type Share, type User, type VersionInfo, type WidgetType
} from '@anbi/core';
import { randomBytes } from 'node:crypto';
import type { SqlDb, SqlExec } from './db';

const DDL: Record<SqlDb['dialect'], string> = {
  sqlite: `
CREATE TABLE IF NOT EXISTS anbi_doc (
  kind VARCHAR(16) NOT NULL, id VARCHAR(64) NOT NULL, version INTEGER NOT NULL, body TEXT,
  user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL, actor VARCHAR(16) NOT NULL, at VARCHAR(32) NOT NULL,
  PRIMARY KEY (kind, id));
CREATE TABLE IF NOT EXISTS anbi_doc_version (
  kind VARCHAR(16) NOT NULL, id VARCHAR(64) NOT NULL, version INTEGER NOT NULL, body TEXT,
  user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL, actor VARCHAR(16) NOT NULL, at VARCHAR(32) NOT NULL,
  text VARCHAR(500) NOT NULL, revision INTEGER NOT NULL,
  PRIMARY KEY (kind, id, version));
CREATE TABLE IF NOT EXISTS anbi_commit (
  revision INTEGER NOT NULL PRIMARY KEY, at VARCHAR(32) NOT NULL, user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL,
  actor VARCHAR(16) NOT NULL, command VARCHAR(200) NOT NULL, text VARCHAR(500) NOT NULL, docs TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS anbi_release (
  id INTEGER NOT NULL PRIMARY KEY, name VARCHAR(40) NOT NULL, note VARCHAR(500) NOT NULL,
  user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL, at VARCHAR(32) NOT NULL, docs TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS anbi_pref (user_id VARCHAR(64) NOT NULL PRIMARY KEY, body TEXT NOT NULL, at VARCHAR(32) NOT NULL);
CREATE TABLE IF NOT EXISTS anbi_share (
  id VARCHAR(32) NOT NULL PRIMARY KEY, body TEXT NOT NULL, user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL,
  at VARCHAR(32) NOT NULL, expires_at VARCHAR(32));
CREATE TABLE IF NOT EXISTS anbi_state (k VARCHAR(64) NOT NULL PRIMARY KEY, v VARCHAR(500) NOT NULL);`,
  mysql: `
CREATE TABLE IF NOT EXISTS anbi_doc (
  kind VARCHAR(16) NOT NULL, id VARCHAR(64) NOT NULL, version INT NOT NULL, body MEDIUMTEXT,
  user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL, actor VARCHAR(16) NOT NULL, at VARCHAR(32) NOT NULL,
  PRIMARY KEY (kind, id)) DEFAULT CHARSET = utf8mb4;
CREATE TABLE IF NOT EXISTS anbi_doc_version (
  kind VARCHAR(16) NOT NULL, id VARCHAR(64) NOT NULL, version INT NOT NULL, body MEDIUMTEXT,
  user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL, actor VARCHAR(16) NOT NULL, at VARCHAR(32) NOT NULL,
  text VARCHAR(500) NOT NULL, revision INT NOT NULL,
  PRIMARY KEY (kind, id, version)) DEFAULT CHARSET = utf8mb4;
CREATE TABLE IF NOT EXISTS anbi_commit (
  revision INT NOT NULL PRIMARY KEY, at VARCHAR(32) NOT NULL, user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL,
  actor VARCHAR(16) NOT NULL, command VARCHAR(200) NOT NULL, text VARCHAR(500) NOT NULL, docs TEXT NOT NULL) DEFAULT CHARSET = utf8mb4;
CREATE TABLE IF NOT EXISTS anbi_release (
  id INT NOT NULL PRIMARY KEY, name VARCHAR(40) NOT NULL, note VARCHAR(500) NOT NULL,
  user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL, at VARCHAR(32) NOT NULL, docs MEDIUMTEXT NOT NULL) DEFAULT CHARSET = utf8mb4;
CREATE TABLE IF NOT EXISTS anbi_pref (user_id VARCHAR(64) NOT NULL PRIMARY KEY, body TEXT NOT NULL, at VARCHAR(32) NOT NULL) DEFAULT CHARSET = utf8mb4;
CREATE TABLE IF NOT EXISTS anbi_share (
  id VARCHAR(32) NOT NULL PRIMARY KEY, body MEDIUMTEXT NOT NULL, user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL,
  at VARCHAR(32) NOT NULL, expires_at VARCHAR(32)) DEFAULT CHARSET = utf8mb4;
CREATE TABLE IF NOT EXISTS anbi_state (k VARCHAR(64) NOT NULL PRIMARY KEY, v VARCHAR(500) NOT NULL) DEFAULT CHARSET = utf8mb4;`
};
/** 建表语句，DBA 手工建表时可以直接用 */
export const schemaSql = (dialect: SqlDb['dialect']) => DDL[dialect].trim();

export interface RepoOptions {
  /** 校验用的组件类型，要和前端注册的一致（自定义组件类型也要传） */
  types?: Record<string, WidgetType>;
  now?: () => Date;
  /** 单次提交的文档数上限 */
  maxChanges?: number;
}
export interface AuditEntry { revision: number; at: string; user: string; actor: Actor; command: string; text: string; docs: DocKey[] }

/** 改名前的库表叫 lb_*、dcbi_*：启动时如果只有旧表，原样改名过来，数据不丢 */
async function renameOldTables(db: SqlDb) {
  const exists = async (t: string) => (await db.all(db.dialect === 'sqlite'
    ? "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
    : 'SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?', [t])).length > 0;
  for (const t of ['doc', 'doc_version', 'commit', 'release', 'pref', 'share']) {
    if (await exists(`anbi_${t}`)) continue;
    for (const old of [`dcbi_${t}`, `lb_${t}`]) {
      if (!(await exists(old))) continue;
      await db.exec(db.dialect === 'sqlite' ? `ALTER TABLE ${old} RENAME TO anbi_${t}` : `RENAME TABLE ${old} TO anbi_${t}`);
      break;
    }
  }
}

type DocRow = { kind: DocKind; id: string; version: number; body: string | null; user_name: string; actor: Actor; at: string };
const SYSTEM: User = { id: 'system', name: '系统' };

export async function createRepo(db: SqlDb, o: RepoOptions = {}) {
  const types = { ...builtinWidgets, ...o.types }, now = () => (o.now?.() ?? new Date()).toISOString(), maxChanges = o.maxChanges ?? 200;
  const subs = new Set<(e: ConfigEvent) => void>();
  await renameOldTables(db);
  await db.exec(DDL[db.dialect]);

  const metaOf = (r: DocRow): DocMeta => ({ version: Number(r.version), by: r.user_name, actor: r.actor, at: r.at });
  const revisionOf = async (x: SqlExec) => Number((await x.all<{ r: number | null }>('SELECT MAX(revision) AS r FROM anbi_commit'))[0]?.r ?? 0);
  async function snapshot(x: SqlExec): Promise<ConfigSnapshot> {
    const rows = await x.all<DocRow>('SELECT kind, id, version, body, user_name, actor, at FROM anbi_doc WHERE body IS NOT NULL');
    return {
      config: fromDocs(rows.map(r => [docKey(r.kind, r.id), JSON.parse(r.body!)])),
      meta: Object.fromEntries(rows.map(r => [docKey(r.kind, r.id), metaOf(r)])),
      revision: await revisionOf(x)
    };
  }

  async function commit(user: User, changes: DocChange[], meta: Partial<CommitMeta> = {}): Promise<CommitResult> {
    if (!Array.isArray(changes) || !changes.length) fail('没有要提交的改动');
    if (changes.length > maxChanges) fail(`一次最多提交 ${maxChanges} 个文档`);
    const keys = changes.map(c => {
      if (!c || typeof c !== 'object' || !Number.isInteger(c.base) || c.base < 0) fail('改动格式不正确：需要 { kind, id, body, base }');
      if (c.kind === 'menu' && c.id !== 'main') fail('目录文档的 id 固定为 main');
      if (typeof c.id !== 'string' || c.id.length > 64) fail('文档 id 不正确');
      return docKey(parseKey(docKey(c.kind, c.id)).kind, c.id);
    });
    if (new Set(keys).size < keys.length) fail('同一个文档在一次提交里出现了多次');
    const text = String(meta?.text ?? '').slice(0, 500) || '修改配置', command = String(meta?.command ?? '').slice(0, 200) || 'edit';
    const actor: Actor = meta?.by === 'ai' ? 'ai' : String(meta?.by ?? 'user').slice(0, 16);
    const r = await db.tx(async x => {
      const cur = new Map<DocKey, DocRow>();
      for (const c of changes) {
        const [row] = await x.all<DocRow>('SELECT kind, id, version, body, user_name, actor, at FROM anbi_doc WHERE kind = ? AND id = ?', [c.kind, c.id]);
        if (row) cur.set(docKey(c.kind, c.id), row);
      }
      const bad = changes.filter(c => Number(cur.get(docKey(c.kind, c.id))?.version ?? 0) !== c.base);
      if (bad.length) {
        const docs = bad.flatMap(c => { const row = cur.get(docKey(c.kind, c.id)); return row ? [{ key: docKey(c.kind, c.id), ...metaOf(row) }] : []; });
        throw new ConflictError(bad.map(c => {
          const k = docKey(c.kind, c.id), row = cur.get(k);
          return row ? `${docTitle(k, row.body && JSON.parse(row.body))}已被 ${row.user_name} 修改（版本 ${row.version}）` : `${k} 已不存在`;
        }).join('；') + '，请载入最新内容后再改', docs);
      }
      for (const c of changes) if (c.body == null && !cur.get(docKey(c.kind, c.id))?.body) fail(`${docKey(c.kind, c.id)} 不存在，不能删除`);
      // 套用改动后整体校验
      const next: BIConfig = (await snapshot(x)).config;
      for (const c of changes) putDoc(next, docKey(c.kind, c.id), c.body);
      try { checkConfig(next, types); } catch (e) { throw new BIError((e as Error).message, 422); }
      const rev = (await revisionOf(x)) + 1, at = now(), out: Record<DocKey, DocMeta> = {};
      for (const c of changes) {
        const k = docKey(c.kind, c.id), v = c.base + 1, body = c.body == null ? null : JSON.stringify(c.body);
        if (cur.has(k)) {
          const u = await x.run('UPDATE anbi_doc SET version = ?, body = ?, user_id = ?, user_name = ?, actor = ?, at = ? WHERE kind = ? AND id = ? AND version = ?', [v, body, user.id, user.name, actor, at, c.kind, c.id, c.base]);
          if (u.changes !== 1) throw new ConflictError(`${k} 刚被别人修改，请载入最新内容后再改`);
        } else await x.run('INSERT INTO anbi_doc (kind, id, version, body, user_id, user_name, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [c.kind, c.id, v, body, user.id, user.name, actor, at]);
        await x.run('INSERT INTO anbi_doc_version (kind, id, version, body, user_id, user_name, actor, at, text, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [c.kind, c.id, v, body, user.id, user.name, actor, at, text, rev]);
        out[k] = { version: v, by: user.name, actor, at };
      }
      await x.run('INSERT INTO anbi_commit (revision, at, user_id, user_name, actor, command, text, docs) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [rev, at, user.id, user.name, actor, command, text, JSON.stringify(keys)]);
      return { meta: out, revision: rev };
    });
    const ev: ConfigEvent = { revision: r.revision, keys, by: user.name, actor, text };
    subs.forEach(f => { try { f(ev); } catch { /* 订阅方自己的错误不影响提交 */ } });
    return r;
  }

  /** 早先的库不分草稿和发布，改完就对所有人生效：第一次用新版本启动时，把现有看板都发布一次，看的人看到的不变 */
  async function publishExisting() {
    if ((await db.all('SELECT v FROM anbi_state WHERE k = ?', ['published'])).length) return;
    const s = await snapshot(db), todo = Object.entries(s.config.dashboards).filter(([id]) => !s.meta[docKey('published', id)]);
    // 多个实例同时启动时只有一个能写进去，另一个的冲突可以忽略
    try {
      for (let i = 0; i < todo.length; i += maxChanges) await commit(SYSTEM, todo.slice(i, i + maxChanges).map(([id, body]) => ({ kind: 'published', id, body, base: 0 })), { by: 'system', command: 'upgrade', text: '升级：发布现有看板' });
    } catch (e) { if (!(e instanceof ConflictError)) throw e; }
    await db.run('INSERT INTO anbi_state (k, v) VALUES (?, ?)', ['published', now()]).catch(() => {});
  }
  await publishExisting();

  return {
    db, types,
    load: () => snapshot(db),
    revision: () => revisionOf(db),
    commit,
    async history(key: DocKey, limit = 50): Promise<VersionInfo[]> {
      const { kind, id } = parseKey(key);
      const rows = await db.all<DocRow & { text: string; del: number }>('SELECT version, user_name, actor, at, text, CASE WHEN body IS NULL THEN 1 ELSE 0 END AS del FROM anbi_doc_version WHERE kind = ? AND id = ? ORDER BY version DESC LIMIT ?', [kind, id, Math.min(Math.max(1, limit), 200)]);
      return rows.map(r => ({ ...metaOf(r), text: r.text, deleted: !!Number(r.del) }));
    },
    async version(key: DocKey, version: number): Promise<unknown | null> {
      const { kind, id } = parseKey(key);
      const [r] = await db.all<{ body: string | null }>('SELECT body FROM anbi_doc_version WHERE kind = ? AND id = ? AND version = ?', [kind, id, version]);
      if (!r) fail(`${docTitle(key, null)}没有版本 ${version}`);
      return r.body == null ? null : JSON.parse(r.body);
    },
    async deleted(kind: DocKind): Promise<DeletedDoc[]> {
      const rows = await db.all<DocRow>('SELECT kind, id, version, body, user_name, actor, at FROM anbi_doc WHERE kind = ? AND body IS NULL ORDER BY at DESC', [kind]);
      const out: DeletedDoc[] = [];
      for (const r of rows) {
        const [p] = await db.all<{ body: string }>('SELECT body FROM anbi_doc_version WHERE kind = ? AND id = ? AND body IS NOT NULL ORDER BY version DESC LIMIT 1', [kind, r.id]);
        out.push({ kind, id: r.id, title: (p && JSON.parse(p.body).title) ?? r.id, version: Number(r.version), by: r.user_name, at: r.at });
      }
      return out;
    },
    async releases(): Promise<Release[]> {
      const rows = await db.all<{ id: number; name: string; note: string; user_name: string; at: string; docs: string }>('SELECT id, name, note, user_name, at, docs FROM anbi_release ORDER BY id DESC LIMIT 200');
      return rows.map(r => ({ id: Number(r.id), name: r.name, note: r.note, by: r.user_name, at: r.at, docs: JSON.parse(r.docs) }));
    },
    async createRelease(user: User, name: string, note = ''): Promise<Release> {
      if (typeof name !== 'string' || !name.trim() || name.length > 40) fail('发布标签需要 1–40 字的名称');
      if (typeof note !== 'string' || note.length > 500) fail('发布说明最多 500 字');
      return db.tx(async x => {
        const docs = Object.fromEntries((await x.all<DocRow>('SELECT kind, id, version FROM anbi_doc')).map(r => [docKey(r.kind, r.id), Number(r.version)]));
        const id = Number((await x.all<{ m: number | null }>('SELECT MAX(id) AS m FROM anbi_release'))[0]?.m ?? 0) + 1, at = now();
        await x.run('INSERT INTO anbi_release (id, name, note, user_id, user_name, at, docs) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, name.trim(), note, user.id, user.name, at, JSON.stringify(docs)]);
        return { id, name: name.trim(), note, by: user.name, at, docs };
      });
    },
    async audit(limit = 50, before?: number): Promise<AuditEntry[]> {
      const rows = await db.all<{ revision: number; at: string; user_name: string; actor: Actor; command: string; text: string; docs: string }>(
        `SELECT revision, at, user_name, actor, command, text, docs FROM anbi_commit${before ? ' WHERE revision < ?' : ''} ORDER BY revision DESC LIMIT ?`, [...(before ? [before] : []), Math.min(Math.max(1, limit), 500)]);
      return rows.map(r => ({ revision: Number(r.revision), at: r.at, user: r.user_name, actor: r.actor, command: r.command, text: r.text, docs: JSON.parse(r.docs) }));
    },
    async getPrefs(user: User): Promise<Prefs | null> {
      const [r] = await db.all<{ body: string }>('SELECT body FROM anbi_pref WHERE user_id = ?', [user.id]);
      return r ? JSON.parse(r.body) : null;
    },
    async setPrefs(user: User, p: Prefs) {
      if (!p || !Array.isArray(p.favorites) || p.favorites.length > 200 || p.favorites.some(x => typeof x !== 'string')) fail('偏好格式不正确');
      if (p.theme != null && !THEME_MODES.includes(p.theme)) fail(`主题只能是 ${THEME_MODES.join('、')}`);
      const body = JSON.stringify({ favorites: p.favorites, ...(p.theme && { theme: p.theme }) });
      await db.tx(async x => {
        await x.run('DELETE FROM anbi_pref WHERE user_id = ?', [user.id]);
        await x.run('INSERT INTO anbi_pref (user_id, body, at) VALUES (?, ?, ?)', [user.id, body, now()]);
      });
    },
    /** 保存分享：按当前配置校验内容，id 随机生成（链接不可猜）。expiresDays 为 null 时永久有效 */
    async createShare(user: User, input: unknown, expiresDays: number | null): Promise<Share> {
      if (expiresDays != null && (!Number.isInteger(expiresDays) || expiresDays < 1 || expiresDays > 3650)) fail('有效天数应为 1–3650 的整数，永久有效不传');
      const body = checkShare(input, (await snapshot(db)).config, types), at = now();
      const s: Share = { ...body, id: randomBytes(12).toString('base64url'), by: user.name, at, expiresAt: expiresDays ? new Date(Date.parse(at) + expiresDays * 86_400_000).toISOString() : null };
      await db.run('INSERT INTO anbi_share (id, body, user_id, user_name, at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [s.id, JSON.stringify(body), user.id, user.name, at, s.expiresAt]);
      return s;
    },
    /** 读分享；不存在返回 null，过期抛出 410 */
    async getShare(id: string): Promise<Share | null> {
      const [r] = await db.all<{ body: string; user_name: string; at: string; expires_at: string | null }>('SELECT body, user_name, at, expires_at FROM anbi_share WHERE id = ?', [id]);
      if (!r) return null;
      if (r.expires_at && r.expires_at <= now()) throw new BIError('分享链接已过期，请联系分享人重新分享', 410);
      return { ...JSON.parse(r.body), id, by: r.user_name, at: r.at, expiresAt: r.expires_at };
    },
    /** 库是空的时候写入初始配置（首次部署、演示）。没有单独给出发布内容时，看板全部直接发布 */
    async seed(config: BIConfig, text = '初始化') {
      if ((await db.all('SELECT kind FROM anbi_doc LIMIT 1')).length) return false;
      const c = Object.keys(config.published ?? {}).length ? config : { ...config, published: config.dashboards };
      await commit(SYSTEM, [...docsOf(c)].map(([k, body]) => ({ ...parseKey(k), body, base: 0 })), { by: 'system', command: 'seed', text });
      return true;
    },
    subscribe(fn: (e: ConfigEvent) => void) { subs.add(fn); return () => { subs.delete(fn); }; }
  };
}
export type Repo = Awaited<ReturnType<typeof createRepo>>;
