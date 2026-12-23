// 主区域里不是看板时显示什么，写进地址的 # 后面，刷新、发链接、前进后退都对得上。看板的 id 里没有斜杠，不会混。
//   #/space/members、#/space/tables、#/space/notes、#/space/log、#/space/check?user=…&board=…&dataset=…
//   #/spaces、#/spaces/log
import { createContext, useContext } from 'react';
import { SPACE_ID } from '@anbi/core';

export const SPACE_TABS = { members: '成员', tables: '表', notes: '给 AI 的说明', log: '访问记录', check: '权限检查' } as const;
export type SpaceTab = keyof typeof SPACE_TABS;
/** 权限检查查的是谁、哪个看板、哪个数据集 */
export interface CheckAsk { user?: string; board?: string; dataset?: string }
export type Page = { kind: 'space'; tab: SpaceTab; ask?: CheckAsk } | { kind: 'spaces'; tab: 'list' | 'log' };

export function pageOf(hash: string): Page | null {
  const m = /^#\/(spaces?)(?:\/(\w+))?(?:\?(.*))?$/.exec(hash);
  if (!m) return null;
  if (m[1] === 'spaces') return { kind: 'spaces', tab: m[2] === 'log' ? 'log' : 'list' };
  const tab = (m[2] && Object.hasOwn(SPACE_TABS, m[2]) ? m[2] : 'members') as SpaceTab, q = new URLSearchParams(m[3]);
  const ask = Object.fromEntries((['user', 'board', 'dataset'] as const).flatMap(k => (q.get(k) ? [[k, q.get(k)!]] : [])));
  return { kind: 'space', tab, ...(tab === 'check' && Object.keys(ask).length && { ask }) };
}
export function hashOf(p: Page): string {
  if (p.kind === 'spaces') return p.tab === 'log' ? '#/spaces/log' : '#/spaces';
  const q = p.tab === 'check' ? new URLSearchParams(Object.entries(p.ask ?? {}).filter(([, v]) => v) as [string, string][]).toString() : '';
  return `#/space/${p.tab}${q && `?${q}`}`;
}

/** 地址里写的空间；没有写、写得不对时是空字符串 */
export function spaceIn(search: string): string { const s = new URLSearchParams(search).get('space') ?? ''; return SPACE_ID.test(s) ? s : ''; }
/** 换成这个空间的地址。看板只属于一个空间，换空间时 # 后面的去掉；keep 留着 */
export function spaceUrl(href: string, space: string, keep = false): string {
  const u = new URL(href);
  if (space) u.searchParams.set('space', space); else u.searchParams.delete('space');
  if (!keep) u.hash = '';
  return u.href;
}
/** 地址里的看板 id */
export function boardIn(hash: string): string { if (hash.startsWith('#/')) return ''; try { return decodeURIComponent(hash.slice(1)); } catch { return ''; } }

export const PageContext = createContext<{ page: Page | null; /** null 回到看板 */ go(p: Page | null): void }>({ page: null, go() {} });
export const usePage = () => useContext(PageContext);
