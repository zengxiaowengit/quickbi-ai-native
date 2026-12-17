// 配置 ⇄ 文档：配置按文档存储、加锁和留历史。目录是一个文档（menu:main），每个看板、每个数据集各是一个文档。
import type { BIConfig, Dashboard, Dataset, DocKey, DocKind, MenuGroup } from './types';
import { clone, fail } from './util';

export const MENU_KEY = 'menu:main';
export const DOC_KINDS: readonly DocKind[] = ['menu', 'dashboard', 'dataset'];
export const DOC_NAMES: Record<DocKind, string> = { menu: '目录', dashboard: '看板', dataset: '数据集' };

export const docKey = (kind: DocKind, id: string): DocKey => `${kind}:${id}`;
export function parseKey(key: DocKey): { kind: DocKind; id: string } {
  const i = key.indexOf(':'), kind = key.slice(0, i) as DocKind, id = key.slice(i + 1);
  if (i < 1 || !DOC_KINDS.includes(kind) || !id) fail(`文档键 ${key} 不正确，应为 menu:main、dashboard:<id> 或 dataset:<id>`);
  return { kind, id };
}

export const emptyConfig = (): BIConfig => ({ menu: [], dashboards: {}, datasets: {} });

/** 拆成文档：DocKey → 内容 */
export function docsOf(c: BIConfig): Map<DocKey, unknown> {
  const m = new Map<DocKey, unknown>([[MENU_KEY, c.menu]]);
  for (const [id, d] of Object.entries(c.dashboards)) m.set(docKey('dashboard', id), d);
  for (const [id, d] of Object.entries(c.datasets)) m.set(docKey('dataset', id), d);
  return m;
}
export function docOf(c: BIConfig, key: DocKey): unknown | null {
  const { kind, id } = parseKey(key);
  return kind === 'menu' ? c.menu : kind === 'dashboard' ? c.dashboards[id] ?? null : c.datasets[id] ?? null;
}

/** 把文档写回配置（原地修改）：body 为 null 表示删除 */
export function putDoc(c: BIConfig, key: DocKey, body: unknown | null) {
  const { kind, id } = parseKey(key), v = body == null ? null : clone(body);
  if (kind === 'menu') c.menu = (v as MenuGroup[] | null) ?? [];
  else if (kind === 'dashboard') v ? (c.dashboards[id] = v as Dashboard) : delete c.dashboards[id];
  else v ? (c.datasets[id] = v as Dataset) : delete c.datasets[id];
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
  if (kind === 'menu') return '目录';
  const t = (body as { title?: string } | null)?.title;
  return `${DOC_NAMES[kind]}「${t ?? id}」`;
}
