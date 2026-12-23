// 浏览器用的配置库：连 ANBI 配置服务（@anbi/server 的 createApi），配置存在服务端数据库里。
// 接口（JSON）：
//   GET  /config                         → ConfigSnapshot
//   POST /config/commit {changes, meta}  → CommitResult；冲突返回 409 { message, docs }
//   GET  /config/history?key=&limit=     → { items: VersionInfo[] }
//   GET  /config/version?key=&v=         → { body }
//   GET  /config/deleted?kind=           → { items: DeletedDoc[] }
//   GET  /config/releases                → { items: Release[] }；POST { name, note } → Release
//   GET  /config/events                  → text/event-stream，每次提交推送一条 ConfigEvent
//   GET  /spaces                         → { spaces, accounts? }；POST { id, patch } 新建，PUT /spaces/<id> 修改
//   GET  /space/tables?user=、/space/roles、/space/people?q=、/space/view-impact?dataset=、/space/log?…
//   POST /space/publish-check、/space/access-check
//   GET  /prefs、PUT /prefs              → 个人偏好
//   POST /shares { body, expiresDays }    → ShareLink（分享链接）
//   POST /track  TrackEvent               → {}（打开看板、导出的记录，写进审计）
import { httpClient, readEvents, type HttpOptions } from './http';
import type { AccessCheck, AccessLog, CommitResult, ConfigEvent, ConfigSnapshot, ConfigStore, DeletedDoc, Person, Prefs, PublishCheck, Release, ShareLink, SpaceAccount, SpaceInfo, SpaceTable, UserRole, VersionInfo, ViewImpact } from './types';

type HttpStoreOptions = HttpOptions & { /** 订阅服务端推送，默认开启 */ events?: boolean };

export function createHttpStore(o: HttpStoreOptions): ConfigStore {
  const h = httpClient(o), q = encodeURIComponent;
  return {
    load: () => h.call<ConfigSnapshot>('GET', '/config'),
    commit: (changes, meta) => h.call<CommitResult>('POST', '/config/commit', { changes, meta }),
    history: async (key, limit = 50) => (await h.call<{ items: VersionInfo[] }>('GET', `/config/history?key=${q(key)}&limit=${limit}`)).items,
    version: async (key, v) => (await h.call<{ body: unknown }>('GET', `/config/version?key=${q(key)}&v=${v}`)).body,
    deleted: async kind => (await h.call<{ items: DeletedDoc[] }>('GET', `/config/deleted?kind=${q(kind)}`)).items,
    releases: async () => (await h.call<{ items: Release[] }>('GET', '/config/releases')).items,
    createRelease: (name, note) => h.call<Release>('POST', '/config/releases', { name, note }),
    ...(o.events !== false && { subscribe: (fn: (e: ConfigEvent) => void) => readEvents(o, '/config/events', d => fn(d as ConfigEvent)) }),
    loadPrefs: async () => (await h.call<{ prefs: Prefs | null }>('GET', '/prefs')).prefs,
    savePrefs: async p => { await h.call('PUT', '/prefs', p); },
    createShare: (body, expiresDays) => h.call<ShareLink>('POST', '/shares', { body, expiresDays }),
    track: e => { h.call('POST', '/track', e).catch(() => {}); },
    spaces: {
      list: async () => (await h.call<{ spaces: SpaceInfo[] }>('GET', '/spaces')).spaces,
      accounts: async () => (await h.call<{ accounts?: SpaceAccount[] }>('GET', '/spaces')).accounts ?? [],
      save: (id, patch, create) => (create ? h.call<SpaceInfo>('POST', '/spaces', { id, patch }) : h.call<SpaceInfo>('PUT', `/spaces/${q(id)}`, { patch })),
      tables: user => h.call<{ tables: SpaceTable[]; asOf?: string }>('GET', `/space/tables${user ? `?user=${q(user)}` : ''}`),
      roles: async () => (await h.call<{ roles: UserRole[] }>('GET', '/space/roles')).roles,
      people: async x => (await h.call<{ people: Person[] }>('GET', `/space/people?q=${q(x)}`)).people,
      publishCheck: (board, roles) => h.call<PublishCheck>('POST', '/space/publish-check', { board, roles }),
      viewImpact: dataset => h.call<ViewImpact>('GET', `/space/view-impact?dataset=${q(dataset)}`),
      accessCheck: (user, board, dataset) => h.call<AccessCheck>('POST', '/space/access-check', { user, board, dataset }),
      log: x => h.call<{ items: AccessLog[]; more: boolean }>('GET', `/space/log?${new URLSearchParams(Object.entries(x).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]))}`)
    }
  };
}
