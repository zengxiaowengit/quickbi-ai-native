// 空间页面里的文字和小计算，不碰界面。
import type { AccessLog, Engine, ScopeRule, ScopeValue, SpaceDoc, SpaceInfo } from '@anbi/core';

/** 能切换过去的空间：在里面有角色，没有停用 */
export const openSpaces = (all: SpaceInfo[]) => all.filter(s => s.on && s.role);

export const ACTIONS: Record<string, string> = { open: '打开', query: '查询', export: '导出', share: '分享', check: '权限检查', login: '登录', logout: '退出登录' };
/** 一条访问记录说成一句话 */
export function logText(l: AccessLog): string {
  const act = ACTIONS[l.action] ?? l.action, board = l.title ? `「${l.title}」` : l.board ? `看板 ${l.board}` : '';
  if (l.action === 'check') return [`检查${board || '看板'}${!l.title && l.board ? ' ' : ''}的权限`, l.scope].filter(Boolean).join('，');
  if (l.action === 'share') return `分享${board}${l.scope ? `：${l.scope}` : ''}`;
  return `${act}${board}${l.dataset ? `${board ? '，' : ''}数据集「${l.dataset}」` : ''}`;
}
/** 记下的是当时给看的人说的那句话（“你能看：…”），列在记录里时去掉称呼 */
const said = (t = '') => t.replace(/^正在/, '').replace('你自己的', '本人的').replace(/你/g, '');
/** 当时怎么查的：范围、账号、是不是共用的结果 */
export const logHow = (l: AccessLog): string => l.action === 'check' || l.action === 'share' ? '' : [said(l.scope), l.account && `账号 ${l.account}`, l.cached && '用了共用的结果'].filter(Boolean).join('；');

/** 结果：没有成功、多少行、用了多久 */
export const logRows = (l: AccessLog): string => l.rows == null ? '—' : `${l.rows.toLocaleString('zh-CN')} 行${l.ms != null && !l.cached ? `，${l.ms < 1000 ? `${Math.max(1, Math.round(l.ms))} 毫秒` : `${(l.ms / 1000).toFixed(1)} 秒`}` : ''}`;

/** 标出加进去的条件：把 SQL 切成一段一段，on 是加进去的 */
export function cutSql(sql: string, marks: [number, number][] = []): { text: string; on: boolean }[] {
  const out: { text: string; on: boolean }[] = [];
  let at = 0;
  for (let [a, b] of [...marks].sort((x, y) => x[0] - y[0])) {
    while (a < b && /\s/.test(sql[a])) a++;
    if (a < at || a >= b) continue;
    if (a > at) out.push({ text: sql.slice(at, a), on: false });
    out.push({ text: sql.slice(a, b), on: true });
    at = b;
  }
  if (at < sql.length) out.push({ text: sql.slice(at), on: false });
  return out;
}

/** 权限来源一行一个值；全部写成一行，已经到期的也列出来 */
export function sourceRows(rules: ScopeRule[]): { key: string; table: string; label: string; value: string; from: string; until: string; off: boolean }[] {
  return rules.flatMap(r => {
    const base = { table: r.title ?? r.table, label: r.label }, row = (v: ScopeValue, off: boolean) => ({ ...base, key: `${r.table}|${r.dim}|${v.value}|${off}`, value: v.label, from: v.source ?? '—', until: v.until ? `${v.until}${off ? '，已到期' : ''}` : '长期', off });
    if (r.values === 'all') return [{ ...base, key: `${r.table}|${r.dim}|*`, value: '全部', from: '—', until: '长期', off: false }];
    const rows = [...r.values.map(v => row(v, false)), ...(r.expired ?? []).map(v => row(v, true))];
    return rows.length ? rows : [{ ...base, key: `${r.table}|${r.dim}|`, value: '没有', from: '权限表里没有记录', until: '—', off: false }];
  });
}

/** 没有看板时说什么、下一步找谁 */
export function blankText(e: Pick<Engine, 'canEdit' | 'canAdmin' | 'isOwner' | 'conf' | 'user'>, owners: string): { text: string; next: 'dataset' | 'board' | 'tables' | 'spaces' | null } {
  const s: SpaceDoc | undefined = e.conf.space;
  if (!e.canEdit) return e.canAdmin ? { text: '平台管理员看不到各空间的看板和数据。要搭报表，请空间超管把你加进空间。', next: 'spaces' } : { text: '还没有发布给你的看板。能看哪些看板由你的用户角色决定，请联系看板的负责人或管理员。', next: null };
  if (Object.keys(e.conf.datasets).length) return { text: '新建一个看板，选好数据集，再往里加图表。', next: 'board' };
  const mine = s && (e.isOwner ? s.tables.length : s.members.find(m => m.user === e.user.id)?.tables?.length ?? 0);
  if (mine === 0) return { text: e.isOwner ? '空间里还没有表。请数据平台把表推过来，然后就能新建数据集和看板。' : `你还没有能用的表。请${owners}把表分给你，然后就能新建数据集和看板。`, next: 'tables' };
  return { text: '先新建一个数据集（选一张 StarRocks 表，标出维度和指标），再新建看板。', next: 'dataset' };
}

