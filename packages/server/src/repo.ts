// 配置库（数据库版）。表结构见 schema.ts。
// 并发：提交时逐个比对 base 版本，UPDATE ... WHERE version = base，任何一个不一致整个事务回滚并返回冲突。
//       只有目录冲突、而且两边改的不是同一处时，自动合并后提交（见 menu-merge.ts）。
// 多副本：修订号是主键，两个副本同时提交时后到的那个重新校验再提交。每个副本定时看一次最新修订号，把别的副本的提交推给自己的订阅者。
// 数据库连不上：用内存里最近一次的配置继续展示，写操作提示稍后再试。
// 校验：提交前把改动套到当前完整配置上，用 @anbi/core 的同一份规则校验，不信任客户端。
import {
  BIError, builtinWidgets, checkConfig, checkShare, ConflictError, docKey, docsOf, docTitle, fail, fromDocs, isSingle, MENU_KEY, parseKey, putDoc, resolveSettings, SETTINGS_KEY, shareDaysOf, THEME_MODES,
  type Actor, type BIConfig, type CommitMeta, type CommitResult, type ConfigEvent, type ConfigSnapshot, type DeletedDoc, type DocChange,
  type Dashboard, type Dataset, type DocKey, type DocKind, type DocMeta, type MenuGroup, type Prefs, type Release, type Settings, type Share, type User, type VersionInfo, type WidgetType
} from '@anbi/core';
import { randomBytes } from 'node:crypto';
import { isDown, isRace, txRetry, type SqlDb, type SqlExec, type SqlValue } from './db';
import { keepHidden, mergeMenu } from './menu-merge';
import { schemaSql } from './schema';
import { every, within } from './util';

export interface RepoOptions {
  /** 校验用的组件类型，要和前端注册的一致（自定义组件类型也要传） */
  types?: Record<string, WidgetType>;
  now?: () => Date;
  /** 单次提交的文档数上限 */
  maxChanges?: number;
  /** 多久看一次别的副本有没有新提交（毫秒），默认 2000；0 表示只有一个副本，不用看 */
  poll?: number;
  /** 启动时自动建表，默认是。应用账号没有建表权限时设为 false，由 DBA 先执行 schemaSql() 的内容 */
  migrate?: boolean;
  onError?(e: unknown): void;
}
/** 提交的人能做什么。都不传表示不限制（系统自己的提交） */
export interface CommitAccess {
  /** 能看到的看板；null 或不传表示全部。看不到的看板不能改，提交目录时放回原来的位置 */
  visible?: ReadonlySet<string> | null;
  /** 能不能发布、下线看板 */
  publish?: boolean;
  /** 能不能把看板设成用公共账号查数，或发布这样的看板 */
  shared?: boolean;
  /** 能不能改系统设置 */
  admin?: boolean;
}
type Visible = ReadonlySet<string> | null | undefined;
interface AuditEntry { revision: number; at: string; user: string; actor: Actor; command: string; text: string; docs: DocKey[] }

/** 改名前的库表叫 lb_*、dcbi_*：启动时如果只有旧表，原样改名过来，数据不丢 */
async function renameOldTables(db: SqlDb) {
  const exists = async (t: string) => (await db.all(db.dialect === 'sqlite'
    ? "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
    : 'SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?', [t])).length > 0;
  for (const t of ['doc', 'doc_version', 'commit', 'release', 'pref', 'share']) {
    if (await exists(`anbi_${t}`)) continue;
    for (const old of [`dcbi_${t}`, `lb_${t}`]) {
      if (!(await exists(old))) continue;
      // 几个副本同时启动时只有一个能改成功，别的看到新表已经在了就行
      await db.exec(db.dialect === 'sqlite' ? `ALTER TABLE ${old} RENAME TO anbi_${t}` : `RENAME TABLE ${old} TO anbi_${t}`).catch(async e => { if (!(await exists(`anbi_${t}`))) throw e; });
      break;
    }
  }
}

type DocRow = { kind: DocKind; id: string; version: number; body: string | null; user_id: string; user_name: string; actor: Actor; at: string };
const SYSTEM: User = { id: 'system', name: '系统' };
const DOC_COLS = 'kind, id, version, body, user_id, user_name, actor, at';
const DOWN = '配置库暂时连不上，现在只能看、不能修改，请稍后再试';
/** 这个文档是不是这个人看不到的看板 */
const hidden = (key: DocKey, v: Visible) => { const { kind, id } = parseKey(key); return !!v && (kind === 'dashboard' || kind === 'published') && !v.has(id); };
const HIDDEN_TEXT = '涉及你看不到的看板';

/** 数据集里决定“查什么数”的部分。只改名称、说明、单位、显示格式时这一部分不变 */
function physical(d: Dataset | undefined) {
  if (!d) return '';
  const { title: _t, desc: _d, owner: _o, dims, measures, ...rest } = d;
  const bare = (x: object) => { const { label: _l, desc: _d, unit: _u, format: _f, decimals: _c, ...y } = x as Record<string, unknown>; return y; };
  return JSON.stringify([rest, Object.entries(dims ?? {}).map(([k, x]) => [k, bare(x)]), Object.entries(measures ?? {}).map(([k, x]) => [k, bare(x)])]);
}
const uses = (d: Dashboard, ds: string) => d.dataset === ds || d.widgets.some(w => w.dataset === ds);

/** 提交的人有没有权限改这些文档。before 是提交之前的完整配置，rows 是这些文档的当前版本 */
function checkAccess(user: User, changes: DocChange[], rows: Map<DocKey, DocRow>, before: BIConfig, a: CommitAccess) {
  const deny = (m: string): never => { throw new BIError(m, 403); };
  for (const c of changes) {
    const board = c.kind === 'dashboard' || c.kind === 'published';
    if (board && a.visible && !a.visible.has(c.id)) {
      // 新建的、自己刚删掉要找回的可以；已经有的、别人的不行。不说标题，免得透露看不到的看板
      const gone = rows.get(docKey('dashboard', c.id));
      if (Object.hasOwn(before.dashboards, c.id) || (gone && gone.user_id !== user.id)) deny(`看板 ${c.id} 不能修改：你没有它的权限，或者这个 id 已经被占用`);
    }
    if (c.kind === 'menu' && a.visible && Array.isArray(c.body)) {
      const bad = (c.body as MenuGroup[]).flatMap(g => (Array.isArray(g?.items) ? g.items : [])).find(id => Object.hasOwn(before.dashboards, id) && !a.visible!.has(id));
      if (bad) deny(`看板 ${bad} 不能移动：你没有它的权限`);
    }
    if (c.kind === 'published' && a.publish === false) deny('你没有发布权限，不能发布、下线或删除已发布的看板，请让有权限的人来做');
    if (c.kind === 'settings' && a.admin === false) deny('只有管理员能改系统设置');
    if (a.shared !== false) continue;
    const shared = '用公共账号查数的看板，能打开的人看到的都是公共账号能看的数。你没有设置它的权限，';
    if (board && (c.body as Dashboard | null)?.access === 'menu' && (c.kind === 'published' || before.dashboards[c.id]?.access !== 'menu')) deny(`${shared}${c.kind === 'published' ? '请让有权限的人来发布' : '请保持“按打开人的数据权限”，或让有权限的人来设置'}`);
    if (c.kind === 'dataset' && physical(before.datasets[c.id]) !== physical((c.body as Dataset | null) ?? undefined)) {
      const d = Object.values(before.published).find(d => d.access === 'menu' && uses(d, c.id));
      if (d) deny(`${shared}这个数据集正用在${a.visible ? '这样的看板' : `看板「${d.title}」`}里，不能改它查什么数（名称、说明、单位、格式可以改）`);
    }
  }
}

export async function createRepo(db: SqlDb, o: RepoOptions = {}) {
  const types = { ...builtinWidgets, ...o.types }, now = () => (o.now?.() ?? new Date()).toISOString(), maxChanges = o.maxChanges ?? 200;
  const subs = new Set<(e: ConfigEvent) => void>();
  if (o.migrate !== false) {
    await renameOldTables(db);
    await db.exec(schemaSql(db.dialect));
  }

  const metaOf = (r: DocRow): DocMeta => ({ version: Number(r.version), by: r.user_name, actor: r.actor, at: r.at });
  const revisionOf = async (x: SqlExec) => Number((await x.all<{ r: number | null }>('SELECT MAX(revision) AS r FROM anbi_commit'))[0]?.r ?? 0);
  async function snapshot(x: SqlExec): Promise<ConfigSnapshot> {
    // 先读修订号再读内容：中间有人提交时，内容比修订号新，下次会再读一遍；反过来就会一直用着旧内容
    const revision = await revisionOf(x), rows = await x.all<DocRow>(`SELECT ${DOC_COLS} FROM anbi_doc WHERE body IS NOT NULL`);
    return {
      config: fromDocs(rows.map(r => [docKey(r.kind, r.id), JSON.parse(r.body!)])),
      meta: Object.fromEntries(rows.map(r => [docKey(r.kind, r.id), metaOf(r)])),
      revision
    };
  }

  // ———————————————— 内存里的配置和别的副本的提交 ————————————————

  /** 现在生效的系统设置：留在内存里随时能取，自己或别的副本改了马上换 */
  let settings = resolveSettings();
  async function readSettings() { const [r] = await db.all<{ body: string | null }>('SELECT body FROM anbi_doc WHERE kind = ? AND id = ?', ['settings', 'main']); settings = resolveSettings(r?.body ? JSON.parse(r.body) : null); }
  await readSettings();
  /** 已经通知过的最新修订号 */
  let known = await revisionOf(db), snap: ConfigSnapshot | null = null, loading: Promise<ConfigSnapshot> | null = null, checking: Promise<void> | null = null, down = 0;
  const emit = (e: ConfigEvent) => subs.forEach(f => { try { f(e); } catch (err) { o.onError?.(err); /* 订阅方自己的错误不影响提交 */ } });
  /** 看一次最新修订号，把还没通知过的提交按顺序通知出去。同时来的请求合并成一次；库连不上时用手里的配置，过 2 秒再试 */
  async function refresh(): Promise<void> {
    if (!checking && down && Date.now() - down < 2000) return;
    await (checking ??= within((async () => {
      if ((await revisionOf(db)) <= known) return;
      const rows = await db.all<{ revision: number; user_name: string; actor: Actor; text: string; docs: string }>('SELECT revision, user_name, actor, text, docs FROM anbi_commit WHERE revision > ? ORDER BY revision', [known]);
      if (rows.some(r => (JSON.parse(r.docs) as DocKey[]).includes(SETTINGS_KEY))) await readSettings();
      for (const r of rows) if (Number(r.revision) > known) { known = Number(r.revision); emit({ revision: known, keys: JSON.parse(r.docs), by: r.user_name, actor: r.actor, text: r.text }); }
    })(), 5000, '配置库没有响应').then(() => { down = 0; }, e => { if (!down) o.onError?.(e); down = Date.now(); }).finally(() => { checking = null; }));
  }
  /** 当前配置。内容按修订号缓存，返回的对象大家共用，不能改 */
  async function load(): Promise<ConfigSnapshot> {
    await refresh();
    for (;;) {
      if (snap && (snap.revision >= known || down)) return snap;
      try {
        const s = await (loading ??= snapshot(db).finally(() => { loading = null; }));
        if (!snap || s.revision > snap.revision) snap = s;
      } catch (e) {
        if (!snap || !isDown(e)) throw isDown(e) ? new BIError(DOWN, 503) : e;
        down = Date.now();
      }
    }
  }
  /** 写库：和别的副本撞上时重做；连不上时说人话 */
  const write = <T>(fn: (x: SqlExec) => Promise<T>): Promise<T> => txRetry(db, fn).catch(e => { if (isDown(e)) { o.onError?.(e); throw new BIError(DOWN, 503); } throw e; });
  const stop = o.poll === 0 ? () => {} : every(o.poll ?? 2000, refresh, o.onError);

  async function commit(user: User, changes: DocChange[], meta: Partial<CommitMeta> = {}, access: CommitAccess = {}): Promise<CommitResult> {
    if (!Array.isArray(changes) || !changes.length) fail('没有要提交的改动');
    if (changes.length > maxChanges) fail(`一次最多提交 ${maxChanges} 个文档`);
    const keys = changes.map(c => {
      if (!c || typeof c !== 'object' || !Number.isInteger(c.base) || c.base < 0) fail('改动格式不正确：需要 { kind, id, body, base }');
      if (isSingle(c.kind) && c.id !== 'main') fail('目录和系统设置的 id 固定为 main');
      if (typeof c.id !== 'string' || c.id.length > 64) fail('文档 id 不正确');
      return docKey(parseKey(docKey(c.kind, c.id)).kind, c.id);
    });
    if (new Set(keys).size < keys.length) fail('同一个文档在一次提交里出现了多次');
    const text = String(meta?.text ?? '').slice(0, 500) || '修改配置', command = String(meta?.command ?? '').slice(0, 200) || 'edit';
    const actor: Actor = meta?.by === 'ai' ? 'ai' : String(meta?.by ?? 'user').slice(0, 16);
    const r = await write(async x => {
      const cur = new Map<DocKey, DocRow>(), before = (await snapshot(x)).config;
      for (const c of changes) for (const kind of c.kind === 'published' ? ['published', 'dashboard'] as const : [c.kind]) {
        const [row] = await x.all<DocRow>(`SELECT ${DOC_COLS} FROM anbi_doc WHERE kind = ? AND id = ?`, [kind, c.id]);
        if (row) cur.set(docKey(kind, c.id), row);
      }
      checkAccess(user, changes, cur, before, access);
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
      // 套用改动后整体校验
      const next: BIConfig = { ...before, dashboards: { ...before.dashboards }, datasets: { ...before.datasets }, published: { ...before.published } };
      for (const c of list) putDoc(next, docKey(c.kind, c.id), c.body);
      try { checkConfig(next, types); } catch (e) {
        const keep = (t: Record<string, Dashboard>) => Object.fromEntries(Object.entries(t).filter(([id]) => access.visible!.has(id) || !Object.hasOwn(before.dashboards, id)));
        // 只是影响到他看不到的看板时，不说出是哪个
        if (access.visible) { const seen = { ...next, dashboards: keep(next.dashboards), published: keep(next.published) }; seen.menu = seen.menu.map(g => ({ ...g, items: g.items.filter(id => Object.hasOwn(seen.dashboards, id)) })); try { checkConfig(seen, types, new Set(Object.keys(before.dashboards).filter(id => !access.visible!.has(id)))); } catch (own) { throw new BIError((own as Error).message, 422); } throw new BIError('这个改动会影响你看不到的看板，不能保存，请联系管理员', 422); }
        throw new BIError((e as Error).message, 422);
      }
      const rev = (await revisionOf(x)) + 1, at = now(), out: Record<DocKey, DocMeta> = {};
      for (const c of list) {
        const k = docKey(c.kind, c.id), v = c.base + 1, body = c.body == null ? null : JSON.stringify(c.body);
        if (cur.has(k)) {
          const u = await x.run('UPDATE anbi_doc SET version = ?, body = ?, user_id = ?, user_name = ?, actor = ?, at = ? WHERE kind = ? AND id = ? AND version = ?', [v, body, user.id, user.name, actor, at, c.kind, c.id, c.base]);
          if (u.changes !== 1) throw new ConflictError(`${k} 刚被别人修改，请载入最新内容后再改`);
        } else await x.run(`INSERT INTO anbi_doc (${DOC_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [c.kind, c.id, v, body, user.id, user.name, actor, at]);
        await x.run(`INSERT INTO anbi_doc_version (${DOC_COLS}, text, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [c.kind, c.id, v, body, user.id, user.name, actor, at, text, rev]);
        out[k] = { version: v, by: user.name, actor, at };
      }
      await x.run('INSERT INTO anbi_commit (revision, at, user_id, user_name, actor, command, text, docs) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [rev, at, user.id, user.name, actor, command, text, JSON.stringify(keys)]);
      return { meta: out, revision: rev, ...(merged && { merged }) };
    });
    const own = changes.find(c => c.kind === 'settings');
    if (own) settings = resolveSettings(own.body as Partial<Settings> | null);
    if (r.revision === known + 1) { known = r.revision; emit({ revision: known, keys, by: user.name, actor, text }); }
    // 中间还有别的副本的提交：从库里按顺序读出来一起通知
    else for (let i = 0; known < r.revision && i < 3; i++) await refresh();
    return r;
  }
  /** 目录的改动写进库之前：补回提交的人看不到的看板；别人先改过目录时，改的不是同一处就合起来 */
  async function mergeMenuChange(x: SqlExec, changes: DocChange[], cur: Map<DocKey, DocRow>): Promise<{ list: DocChange[]; merged: boolean }> {
    const c = changes.find(c => c.kind === 'menu'), row = cur.get(MENU_KEY);
    if (!c || !row?.body || !Array.isArray(c.body) || !c.body.every(g => Array.isArray(g?.items))) return { list: changes, merged: false };
    const theirs = JSON.parse(row.body) as MenuGroup[], late = Number(row.version) !== c.base, gone = new Set(changes.filter(d => d.kind === 'dashboard' && d.body == null).map(d => d.id));
    let base: MenuGroup[] | null = theirs;
    if (late) {
      const [old] = await x.all<{ body: string | null }>('SELECT body FROM anbi_doc_version WHERE kind = ? AND id = ? AND version = ?', ['menu', 'main', c.base]);
      base = old?.body ? JSON.parse(old.body) : null;
    }
    if (!base) return { list: changes, merged: false };
    // 别人在这期间删掉的看板，不用放回去
    const still = new Set(theirs.flatMap(g => g.items)), mine = keepHidden(base, c.body as MenuGroup[], id => !gone.has(id) && (!late || still.has(id)));
    const body = late ? mergeMenu(base, theirs, mine) : mine;
    return body ? { list: changes.map(d => (d === c ? { ...c, body, base: Number(row.version) } : d)), merged: late } : { list: changes, merged: false };
  }

  /** 早先的库不分草稿和发布，改完就对所有人生效：第一次用新版本启动时，把现有看板都发布一次，看的人看到的不变 */
  async function publishExisting() {
    if ((await db.all('SELECT v FROM anbi_state WHERE k = ?', ['published'])).length) return;
    const s = await snapshot(db), todo = Object.entries(s.config.dashboards).filter(([id]) => !s.meta[docKey('published', id)]);
    // 多个实例同时启动时只有一个能写进去，另一个的冲突可以忽略
    try {
      for (let i = 0; i < todo.length; i += maxChanges) await commit(SYSTEM, todo.slice(i, i + maxChanges).map(([id, body]) => ({ kind: 'published', id, body, base: 0 })), { by: 'system', command: 'upgrade', text: '升级：发布现有看板' });
    } catch (e) { if (!(e instanceof ConflictError)) throw e; }
    await db.run('INSERT INTO anbi_state (k, v) VALUES (?, ?)', ['published', now()]).catch(e => { if (!isRace(e)) throw e; });
  }
  await publishExisting();

  return {
    db, types, load,
    /** 最新修订号；库连不上时是手里这一份的 */
    revision: async () => { await refresh(); return known; },
    /** 看一次有没有别的副本的新提交 */
    refresh,
    /** 健康检查用：读一次库；手里有没有能继续用的配置 */
    async ping() { await db.all('SELECT v FROM anbi_state LIMIT 1'); },
    status: () => ({ revision: known, loaded: !!snap, down: down > 0 }),
    commit,
    settings: () => settings,
    /** visible 限定能看的看板时，不返回看不到的看板的内容 */
    async history(key: DocKey, limit = 50, visible?: Visible): Promise<VersionInfo[]> {
      if (hidden(key, visible)) throw new BIError(NO_BOARD, 403);
      const { kind, id } = parseKey(key);
      const rows = await db.all<DocRow & { text: string; del: number; docs: string | null }>(`SELECT v.version, v.user_name, v.actor, v.at, v.text, CASE WHEN v.body IS NULL THEN 1 ELSE 0 END AS del, c.docs
FROM anbi_doc_version v LEFT JOIN anbi_commit c ON c.revision = v.revision WHERE v.kind = ? AND v.id = ? ORDER BY v.version DESC LIMIT ?`, [kind, id, Math.min(Math.max(1, Math.floor(limit) || 50), 200)]);
      return rows.map(r => ({ ...metaOf(r), text: visible && (JSON.parse(r.docs ?? '[]') as DocKey[]).some(k => hidden(k, visible)) ? HIDDEN_TEXT : r.text, deleted: !!Number(r.del) }));
    },
    async version(key: DocKey, version: number, visible?: Visible): Promise<unknown | null> {
      if (hidden(key, visible)) throw new BIError(NO_BOARD, 403);
      const { kind, id } = parseKey(key);
      const [r] = await db.all<{ body: string | null }>('SELECT body FROM anbi_doc_version WHERE kind = ? AND id = ? AND version = ?', [kind, id, version]);
      if (!r) fail(`${docTitle(key, null)}没有版本 ${version}`);
      const body = r.body == null ? null : JSON.parse(r.body);
      return visible && kind === 'menu' && body ? (body as MenuGroup[]).map(g => ({ ...g, items: g.items.filter(x => visible.has(x)) })) : body;
    },
    /** 回收站。限定能看的看板时，只有能看的和自己删掉的 */
    async deleted(kind: DocKind, who?: { user: User; visible: Visible }): Promise<DeletedDoc[]> {
      const rows = await db.all<DocRow>(`SELECT ${DOC_COLS} FROM anbi_doc WHERE kind = ? AND body IS NULL ORDER BY at DESC`, [kind]);
      const out: DeletedDoc[] = [];
      for (const r of rows) {
        if (who && hidden(docKey(kind, r.id), who.visible) && r.user_id !== who.user.id) continue;
        const [p] = await db.all<{ body: string }>('SELECT body FROM anbi_doc_version WHERE kind = ? AND id = ? AND body IS NOT NULL ORDER BY version DESC LIMIT 1', [kind, r.id]);
        out.push({ kind, id: r.id, title: (p && JSON.parse(p.body).title) ?? r.id, version: Number(r.version), by: r.user_name, at: r.at });
      }
      return out;
    },
    async releases(visible?: Visible): Promise<Release[]> {
      const rows = await db.all<{ id: number; name: string; note: string; user_name: string; at: string; docs: string }>('SELECT id, name, note, user_name, at, docs FROM anbi_release ORDER BY id DESC LIMIT 200');
      return rows.map(r => ({ id: Number(r.id), name: r.name, note: r.note, by: r.user_name, at: r.at, docs: Object.fromEntries(Object.entries(JSON.parse(r.docs) as Record<DocKey, number>).filter(([k]) => !hidden(k, visible))) }));
    },
    async createRelease(user: User, name: string, note = ''): Promise<Release> {
      if (typeof name !== 'string' || !name.trim() || name.length > 40) fail('快照需要 1–40 字的名称');
      if (typeof note !== 'string' || note.length > 500) fail('发布说明最多 500 字');
      return write(async x => {
        const docs = Object.fromEntries((await x.all<DocRow>('SELECT kind, id, version FROM anbi_doc WHERE kind <> ?', ['settings'])).map(r => [docKey(r.kind, r.id), Number(r.version)]));
        const id = Number((await x.all<{ m: number | null }>('SELECT MAX(id) AS m FROM anbi_release'))[0]?.m ?? 0) + 1, at = now();
        await x.run('INSERT INTO anbi_release (id, name, note, user_id, user_name, at, docs) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, name.trim(), note, user.id, user.name, at, JSON.stringify(docs)]);
        return { id, name: name.trim(), note, by: user.name, at, docs };
      });
    },
    async audit(limit = 50, before?: number, visible?: Visible): Promise<AuditEntry[]> {
      const ps: SqlValue[] = [...(before ? [before] : []), Math.min(Math.max(1, Math.floor(limit) || 50), 500)];
      const rows = await db.all<{ revision: number; at: string; user_name: string; actor: Actor; command: string; text: string; docs: string }>(
        `SELECT revision, at, user_name, actor, command, text, docs FROM anbi_commit${before ? ' WHERE revision < ?' : ''} ORDER BY revision DESC LIMIT ?`, ps);
      return rows.map(r => {
        const all = JSON.parse(r.docs) as DocKey[], docs = all.filter(k => !hidden(k, visible));
        return { revision: Number(r.revision), at: r.at, user: r.user_name, actor: r.actor, command: r.command, text: docs.length < all.length ? HIDDEN_TEXT : r.text, docs };
      });
    },
    async getPrefs(user: User): Promise<Prefs | null> {
      const [r] = await db.all<{ body: string }>('SELECT body FROM anbi_pref WHERE user_id = ?', [user.id]);
      return r ? JSON.parse(r.body) : null;
    },
    async setPrefs(user: User, p: Prefs) {
      if (!p || !Array.isArray(p.favorites) || p.favorites.length > 200 || p.favorites.some(x => typeof x !== 'string')) fail('偏好格式不正确');
      if (p.theme != null && !THEME_MODES.includes(p.theme)) fail(`主题只能是 ${THEME_MODES.join('、')}`);
      const body = JSON.stringify({ favorites: p.favorites, ...(p.theme && { theme: p.theme }) });
      await write(async x => {
        await x.run('DELETE FROM anbi_pref WHERE user_id = ?', [user.id]);
        await x.run('INSERT INTO anbi_pref (user_id, body, at) VALUES (?, ?, ?)', [user.id, body, now()]);
      });
    },
    /** 保存分享：按 conf（分享人看到的配置，不传为完整配置）校验内容，id 随机生成（链接不可猜）。days 为 null 时永久有效，系统设置了上限时按上限 */
    async createShare(user: User, input: unknown, days: number | null, conf?: BIConfig): Promise<Share> {
      const expiresDays = shareDaysOf(settings, days);
      if (expiresDays != null && (!Number.isInteger(expiresDays) || expiresDays < 1 || expiresDays > 3650)) fail('有效天数应为 1–3650 的整数，永久有效不传');
      const body = checkShare(input, conf ?? (await load()).config, types), at = now();
      const s: Share = { ...body, id: randomBytes(12).toString('base64url'), by: user.name, at, expiresAt: expiresDays ? new Date(Date.parse(at) + expiresDays * 86_400_000).toISOString() : null };
      await write(x => x.run('INSERT INTO anbi_share (id, body, user_id, user_name, at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [s.id, JSON.stringify(body), user.id, user.name, at, s.expiresAt]));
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
      try { await commit(SYSTEM, [...docsOf(c)].map(([k, body]) => ({ ...parseKey(k), body, base: 0 })), { by: 'system', command: 'seed', text }); }
      // 几个副本同时首次启动：别的副本先写了
      catch (e) { if (e instanceof ConflictError) return false; throw e; }
      return true;
    },
    subscribe(fn: (e: ConfigEvent) => void) { subs.add(fn); return () => { subs.delete(fn); }; },
    /** 停止定时检查并关闭数据库 */
    async close() { stop(); await checking; await db.close(); }
  };
}
export type Repo = Awaited<ReturnType<typeof createRepo>>;
/** 看不到的看板一律这样回答，不透露标题，也不说它存不存在 */
export const NO_BOARD = '打不开这个看板：你没有它的权限，或者它已经被删除。需要看的话请联系管理员开通';
