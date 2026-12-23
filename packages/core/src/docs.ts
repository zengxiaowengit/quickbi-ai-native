// 配置 ⇄ 文档：配置按文档存储、加锁和留历史。目录（menu:main）、系统设置（settings:main）、空间设置（space:main）各是一个文档，每个看板的草稿（dashboard:id）、已发布内容（published:id）、每个数据集各是一个文档。
import type { BIConfig, DocKey, DocKind, MenuGroup, Settings, SpaceDoc } from './types';
import { clone, fail } from './util';

export const MENU_KEY = 'menu:main', SETTINGS_KEY = 'settings:main', SPACE_KEY = 'space:main';
export const DOC_KINDS: readonly DocKind[] = ['menu', 'dashboard', 'dataset', 'published', 'settings', 'space'];
export const DOC_NAMES: Record<DocKind, string> = { menu: '目录', dashboard: '看板', dataset: '数据集', published: '已发布的看板', settings: '系统设置', space: '空间设置' };

const TABLE = { dashboard: 'dashboards', dataset: 'datasets', published: 'published' } as const;

export const docKey = (kind: DocKind, id: string): DocKey => `${kind}:${id}`;
export function parseKey(key: DocKey): { kind: DocKind; id: string } {
  const i = key.indexOf(':'), kind = key.slice(0, i) as DocKind, id = key.slice(i + 1);
  if (i < 1 || !DOC_KINDS.includes(kind) || !id) fail(`文档键 ${key} 不正确，应为 menu:main、space:main、settings:main、dashboard:<id>、published:<id> 或 dataset:<id>`);
  return { kind, id };
}
/** 只有一份的文档：目录、空间设置、系统设置 */
export const isSingle = (kind: DocKind): kind is 'menu' | 'settings' | 'space' => kind === 'menu' || kind === 'settings' || kind === 'space';

const emptyConfig = (): BIConfig => ({ menu: [], dashboards: {}, datasets: {}, published: {} });

/** 拆成文档：DocKey → 内容 */
export function docsOf(c: BIConfig): Map<DocKey, unknown> {
  const m = new Map<DocKey, unknown>([[MENU_KEY, c.menu]]);
  if (c.settings) m.set(SETTINGS_KEY, c.settings);
  if (c.space) m.set(SPACE_KEY, c.space);
  for (const [id, d] of Object.entries(c.dashboards)) m.set(docKey('dashboard', id), d);
  for (const [id, d] of Object.entries(c.datasets)) m.set(docKey('dataset', id), d);
  for (const [id, d] of Object.entries(c.published ?? {})) m.set(docKey('published', id), d);
  return m;
}
export function docOf(c: BIConfig, key: DocKey): unknown | null {
  const { kind, id } = parseKey(key);
  return kind === 'menu' ? c.menu : isSingle(kind) ? c[kind] ?? null : (c[TABLE[kind]]?.[id] as unknown) ?? null;
}

/** 把文档写回配置（原地修改）：body 为 null 表示删除 */
export function putDoc(c: BIConfig, key: DocKey, body: unknown | null) {
  const { kind, id } = parseKey(key), v = body == null ? null : clone(body);
  if (kind === 'menu') c.menu = (v as MenuGroup[] | null) ?? [];
  else if (kind === 'settings') v ? (c.settings = v as Partial<Settings>) : delete c.settings;
  else if (kind === 'space') v ? (c.space = v as SpaceDoc) : delete c.space;
  else {
    const t = (c[TABLE[kind]] ??= {}) as Record<string, unknown>;
    v ? (t[id] = v) : delete t[id];
  }
}
export function fromDocs(docs: Iterable<[DocKey, unknown]>): BIConfig {
  const c = emptyConfig();
  for (const [k, v] of docs) putDoc(c, k, v);
  return c;
}

/** 两份配置之间改动过的文档 */
export function changedKeys(a: BIConfig, b: BIConfig): DocKey[] {
  const x = docsOf(a), y = docsOf(b), out: DocKey[] = [];
  for (const k of new Set([...x.keys(), ...y.keys()])) if (JSON.stringify(x.get(k) ?? null) !== JSON.stringify(y.get(k) ?? null)) out.push(k);
  return out;
}

/** 文档的显示名称，用在历史、冲突和回收站里 */
export function docTitle(key: DocKey, body: unknown): string {
  const { kind, id } = parseKey(key);
  if (isSingle(kind)) return DOC_NAMES[kind];
  const t = (body as { title?: string } | null)?.title;
  return `${kind === 'published' ? '看板' : DOC_NAMES[kind]}「${t ?? id}」${kind === 'published' ? '的发布' : ''}`;
}
