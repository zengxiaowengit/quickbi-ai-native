// 内存配置库：和数据库版（@anbi/server）同样的语义——按文档加锁、留历史、回收站、快照、推送变更。
// 用于测试、离线演示，以及接入方还没有配置服务时先跑起来。
import { docKey, docsOf, docTitle, fromDocs, parseKey, putDoc, SETTINGS_KEY, SPACE_KEY } from './docs';
import { resolveSettings, shareDaysOf } from './settings';
import { checkShare, resolveShare } from './share';
import { checkRights, roleIn } from './space';
import type { Actor, BIConfig, CommitMeta, ConfigEvent, ConfigStore, Creator, DocKey, DocKind, DocMeta, OpenedShare, Prefs, Release, Share, SpaceService, User, VersionInfo } from './types';
import { BIError, clone, ConflictError, fail } from './util';
import { checkConfig } from './validate';
import type { WidgetType } from './widgets';

interface MemoryStoreOptions {
  /** 提交前用这些组件类型校验整份配置（和配置服务一致）。不传则不校验 */
  types?: Record<string, WidgetType>;
  user?: User;
  now?: () => Date;
  /** 平台管理员的工号。配置里没有空间设置时谁都什么都能做 */
  admins?: string[];
  /** 配置里已有内容是谁建的 */
  creator?: Creator;
  /** 空间、发布检查这些由接入方提供 */
  spaces?: SpaceService;
}
export interface MemoryStore extends ConfigStore {
  /** 同一个库、换一个用户身份（模拟多人同时编辑） */
  as(user: User): MemoryStore;
  /** 打开分享链接（和服务端 GET /shares/<id> 同样的结果）。不存在或过期时抛出 404 / 410 */
  openShare(id: string): OpenedShare;
}

interface Rec { version: number; body: string | null; by: string; actor: Actor; at: string; text: string; creator?: Creator }

export function createMemoryStore(seed?: BIConfig | null, o: MemoryStoreOptions = {}): MemoryStore {
  const st = {
    docs: new Map<DocKey, Rec[]>(), revision: 0, releases: [] as Release[], prefs: new Map<string, Prefs>(),
    subs: new Set<(e: ConfigEvent) => void>(), shares: new Map<string, Share>()
  };
  const now = () => (o.now?.() ?? new Date()).toISOString();
  if (seed) {
    const at = now();
    for (const [k, v] of docsOf(seed)) st.docs.set(k, [{ version: 1, body: JSON.stringify(v), by: '系统', actor: 'system', at, text: '初始化', creator: o.creator }]);
    st.revision = 1;
  }
  const head = (k: DocKey) => st.docs.get(k)?.at(-1);
  const metaOf = (r: Rec): DocMeta => ({ version: r.version, by: r.by, actor: r.actor, at: r.at, ...(r.creator && { creator: r.creator }) });
  const live = () => [...st.docs].filter(([, rs]) => rs.at(-1)!.body != null);
  const config = (): BIConfig => fromDocs(live().map(([k, rs]) => [k, JSON.parse(rs.at(-1)!.body!)]));

  function view(user: User = o.user ?? { id: 'anonymous', name: '访客' }): MemoryStore {
    const isAdmin = () => !config().space || !!o.admins?.includes(user.id);
    return {
      ...(o.spaces && { spaces: o.spaces }),
      as: u => view(u),
      openShare(id) {
        const s = st.shares.get(id) ?? (() => { throw new BIError('分享链接不存在', 404); })();
        if (s.expiresAt <= now()) throw new BIError('分享链接已过期', 410);
        return resolveShare(clone(s), config());
      },
      async createShare(body, want) {
        const days = shareDaysOf(resolveSettings(config().settings), want);
        const b = o.types ? checkShare(body, config(), o.types) : clone(body), id = `s${st.shares.size + 1}`;
        const expiresAt = new Date(Date.parse(now()) + days * 86_400_000).toISOString();
        st.shares.set(id, { ...b, id, by: user.name, at: now(), expiresAt });
        return { id, url: `?s=${id}`, expiresAt };
      },
      async load() {
        return { config: config(), meta: Object.fromEntries(live().map(([k, rs]) => [k, metaOf(rs.at(-1)!)])), revision: st.revision, space: 'main', admin: isAdmin() };
      },
      async commit(changes, meta: CommitMeta) {
        if (!Array.isArray(changes) || !changes.length) fail('没有要提交的改动');
        const conflicts = changes.map(c => ({ c, k: docKey(c.kind, c.id), h: head(docKey(c.kind, c.id)) })).filter(x => (x.h?.version ?? 0) !== x.c.base);
        if (conflicts.length) {
          const docs = conflicts.filter(x => x.h).map(x => ({ key: x.k, ...metaOf(x.h!) }));
          throw new ConflictError(conflicts.map(x => x.h ? `${docTitle(x.k, x.h.body && JSON.parse(x.h.body))}已被 ${x.h.by} 修改（版本 ${x.h.version}）` : `${x.k} 不存在`).join('；') + '，请载入最新内容后再改', docs);
        }
        const before = config(), next = config(), keys = changes.map(c => docKey(c.kind, c.id)), creator = (k: DocKey) => head(k)?.creator;
        for (const c of changes) putDoc(next, docKey(c.kind, c.id), c.body);
        checkRights({ before, after: next, keys, user, role: roleIn(before.space, user.id), admin: isAdmin(), creator });
        if (o.types) {
          try { checkConfig(next, o.types); } catch (e) { throw new BIError((e as Error).message, 422); }
        }
        const at = now(), out: Record<DocKey, DocMeta> = {};
        for (const c of changes) {
          const k = docKey(c.kind, c.id), r: Rec = { version: c.base + 1, body: c.body == null ? null : JSON.stringify(c.body), by: user.name, actor: meta.by, at, text: meta.text, creator: head(k)?.creator ?? { id: user.id, name: user.name } };
          st.docs.set(k, [...(st.docs.get(k) ?? []), r]);
          out[k] = metaOf(r);
        }
        st.revision++;
        const ev: ConfigEvent = { revision: st.revision, keys: Object.keys(out), by: user.name, actor: meta.by, text: meta.text };
        queueMicrotask(() => st.subs.forEach(f => f(ev)));
        return { meta: out, revision: st.revision };
      },
      async history(key, limit = 50): Promise<VersionInfo[]> {
        return [...(st.docs.get(key) ?? [])].reverse().slice(0, limit).map(r => ({ ...metaOf(r), text: r.text, deleted: r.body == null }));
      },
      async version(key, v) {
        const r = st.docs.get(key)?.find(x => x.version === v) ?? fail(`${key} 没有版本 ${v}`);
        return r.body == null ? null : JSON.parse(r.body);
      },
      async deleted(kind: DocKind) {
        return [...st.docs].filter(([k, rs]) => k.startsWith(kind + ':') && rs.at(-1)!.body == null).map(([k, rs]) => {
          const last = rs.at(-1)!, prev = [...rs].reverse().find(r => r.body != null);
          return { kind, id: parseKey(k).id, title: (prev && JSON.parse(prev.body!).title) ?? parseKey(k).id, version: last.version, by: last.by, at: last.at };
        });
      },
      async releases() { return clone(st.releases).reverse(); },
      async createRelease(name, note) {
        if (!name?.trim() || name.length > 40) fail('快照需要 1–40 字的名称');
        const r: Release = { id: st.releases.length + 1, name: name.trim(), note: note ?? '', by: user.name, at: now(), docs: Object.fromEntries([...st.docs].filter(([k]) => k !== SETTINGS_KEY && k !== SPACE_KEY).map(([k, rs]) => [k, rs.at(-1)!.version])) };
        st.releases.push(r);
        return clone(r);
      },
      subscribe(fn) { st.subs.add(fn); return () => { st.subs.delete(fn); }; },
      async loadPrefs() { return clone(st.prefs.get(user.id) ?? null); },
      async savePrefs(p) { st.prefs.set(user.id, clone(p)); }
    };
  }
  return view();
}
