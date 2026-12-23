// 空间：看板、数据集、表和成员的归属。空间设置也是一份文档（space:main），和目录、看板一样有版本、有历史。
// 平台角色能做什么只写在这里：页面、AI 命令、内存配置库、配置服务保存时都用同一段判断。
import { docOf, docTitle, parseKey } from './docs';
import { checkSql, plainTable, tablesOf } from './sql-check';
import type { BIConfig, Creator, Dashboard, Dataset, DocKey, Published, Role, SpaceDoc, SpaceMember, User } from './types';
import { BIError, fail, isObj } from './util';

export const ROLE_NAMES: Record<Role, string> = { owner: '空间超管', builder: '搭建人', viewer: '看报表的人' };
export const VIEW_NAMES: Record<'each' | 'same', string> = { each: '各看各的', same: '大家看一样的' };
export const SPACE_KINDS: Record<SpaceDoc['kind'], string> = { unified: '统一空间', dept: '部门空间' };
/** 新建看板的默认时间范围能选哪些；没设过按最近 30 天 */
export const SPACE_RANGES = ['last7', 'last30', 'month'] as const;
export const MAX_SPACE_NOTES = 2000;
/** 空间 id：地址里、数据库里都用它 */
export const SPACE_ID = /^[a-z][a-z0-9-]{0,31}$/;

const words = (v: unknown, min: number, max: number) => typeof v === 'string' && v.trim().length >= min && v.length <= max;

/** 校验空间设置 */
export function checkSpace(x: unknown): SpaceDoc {
  if (!isObj(x)) fail('空间设置应为对象');
  const s = x as unknown as SpaceDoc, bad = Object.keys(s).filter(k => !['title', 'kind', 'desc', 'account', 'on', 'members', 'tables', 'notes', 'defaults'].includes(k));
  if (bad.length) fail(`空间设置有不支持的属性：${bad.join('、')}`);
  if (!words(s.title, 1, 20)) fail('空间名称需要 1–20 字');
  if (!Object.hasOwn(SPACE_KINDS, s.kind)) fail('空间类型只能是 unified（统一空间）或 dept（部门空间）');
  if (s.desc != null && !words(s.desc, 0, 200)) fail('空间说明最多 200 字');
  if (typeof s.account !== 'string' || typeof s.on !== 'boolean') fail('空间要有空间账号 account 和状态 on');
  if (!Array.isArray(s.members) || !Array.isArray(s.tables)) fail('空间的 members、tables 应为数组');
  const users = new Set<string>();
  for (const m of s.members) {
    if (!isObj(m) || !words(m.user, 1, 64) || !words(m.name, 1, 64)) fail('成员要写工号和姓名');
    if (m.role !== 'owner' && m.role !== 'builder') fail(`成员「${m.name}」的角色只能是 owner（空间超管）或 builder（搭建人）`);
    if (users.has(m.user)) fail(`成员「${m.name}」重复`);
    users.add(m.user);
    if (m.tables != null && (!Array.isArray(m.tables) || m.tables.some(t => typeof t !== 'string'))) fail(`成员「${m.name}」的 tables 应为表名数组`);
  }
  if (!s.members.some(m => m.role === 'owner')) fail('至少留一个超管');
  for (const t of s.tables) if (!isObj(t) || typeof t.name !== 'string' || !t.name || typeof t.at !== 'string') fail('空间里的表要写表名和推送日期');
  if (new Set(s.tables.map(t => t.name)).size < s.tables.length) fail('空间里的表重复');
  if (s.notes != null && !words(s.notes, 0, MAX_SPACE_NOTES)) fail(`给 AI 的说明最多 ${MAX_SPACE_NOTES.toLocaleString('zh-CN')} 字`);
  if (s.defaults?.range != null && !SPACE_RANGES.includes(s.defaults.range as never)) fail(`默认时间范围只能是 ${SPACE_RANGES.join('、')}`);
  return s;
}

export const memberOf = (s: SpaceDoc | undefined, user: string): SpaceMember | undefined => s?.members.find(m => m.user === user);
/** 在空间里的角色。没有空间信息（测试、离线演示）时什么都能做 */
export const roleIn = (s: SpaceDoc | undefined, user: string): Role => (s ? memberOf(s, user)?.role ?? 'viewer' : 'owner');
/** 空间超管的名字，写进“找谁”的提示里 */
export const ownersText = (s: SpaceDoc | undefined) => { const names = s?.members.filter(m => m.role === 'owner').map(m => m.name) ?? []; return names.length ? `空间超管（${names.join('、')}）` : '空间超管'; };

/** 这个人搭报表能用哪些表；null 表示没有空间信息，不限 */
export function tablesFor(s: SpaceDoc | undefined, user: string): Set<string> | null {
  if (!s) return null;
  const m = memberOf(s, user), all = new Set(s.tables.map(t => plainTable(t.name)));
  return m?.role === 'owner' ? all : new Set((m?.tables ?? []).map(plainTable).filter(t => all.has(t)));
}
/** 数据集里有哪些表他不能用；空数组就是能用 */
export function lackOf(s: SpaceDoc | undefined, user: string, ds: Pick<Dataset, 'table' | 'sql'>): string[] {
  const mine = tablesFor(s, user);
  return mine ? tablesOf(ds).filter(t => !mine.has(t)) : [];
}
/** 不能用的原因：不在空间里，还是没有分给他 */
export function lackText(s: SpaceDoc, lack: string[]): string {
  const here = new Set(s.tables.map(t => plainTable(t.name))), out = lack.filter(t => !here.has(t)), mine = lack.filter(t => here.has(t));
  return [out.length && `表 ${out.join('、')} 不在「${s.title}」里，表由数据平台推过来`, mine.length && `表 ${mine.join('、')} 没有分给你，请联系${ownersText(s)}分配`].filter(Boolean).join('；');
}
/** 看板用到的全部数据集 id */
export const usedSets = (d: Pick<Dashboard, 'dataset' | 'widgets'>) => [...new Set([d.dataset, ...d.widgets.map(w => w.dataset ?? d.dataset)])];
/** 看板里他不能用的数据集；空数组就是能编辑 */
export const lackSets = (c: BIConfig, user: string, d: Dashboard) => usedSets(d).filter(id => !Object.hasOwn(c.datasets, id) || lackOf(c.space, user, c.datasets[id]).length > 0);
/** 发布记录去掉“发布给谁”，剩下的就是看板内容 */
export const boardOf = ({ roles: _r, ...d }: Published): Dashboard => d;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export interface RightsInput {
  before: BIConfig; after: BIConfig;
  /** 改了哪些文档 */
  keys: DocKey[];
  user: User; role: Role;
  /** 是不是平台管理员 */
  admin: boolean;
  /** 谁建的。刚新建的还没有，算他自己的 */
  creator(key: DocKey): Creator | undefined;
}
const no = (msg: string): never => { throw new BIError(msg, 403); };

/** 这些改动他能不能做。不能做时抛出 403，写明找谁 */
export function checkRights(o: RightsInput) {
  const { before: a, after: b, user, role, admin } = o, s = a.space, who = ownersText(s), owner = role === 'owner';
  const mine = (key: DocKey) => { const c = o.creator(key); return !c || c.id === user.id; }, by = (key: DocKey) => o.creator(key)?.name ?? '别人';
  for (const key of o.keys) {
    const { kind, id } = parseKey(key), x = docOf(a, key), y = docOf(b, key), name = docTitle(key, y ?? x);
    if (kind === 'settings') { if (!admin) no('平台管理员才能改系统设置'); continue; }
    if (kind === 'space') { spaceRights(x as SpaceDoc | null, y as SpaceDoc | null, owner, admin); continue; }
    if (role === 'viewer') no('你不是这个空间的成员，不能改这里的内容');
    if (kind === 'dataset') datasetRights(x as Dataset | null, y as Dataset | null, key);
    if (owner || kind === 'menu' || kind === 'dataset') continue;

    // —— 搭建人改看板 ——
    if (y == null) { if (!mine(docKeyOf(id))) no(`${name}是${by(docKeyOf(id))}建的，请他或${who}${kind === 'published' ? '下线' : '删除'}`); continue; }
    if (kind === 'published') {
      if (!mine(docKeyOf(id))) no(`${name}是${by(docKeyOf(id))}建的，请他或${who}发布`);
      if (!same(boardOf(y as Published), b.dashboards[id]) && !same(boardOf(y as Published), x && boardOf(x as Published))) no('只能把现在的草稿发布出去');
      continue;
    }
    const d = y as Dashboard, was = x as Dashboard | null;
    for (const [conf, board] of [[b, d], ...(was ? [[a, was]] : [])] as [BIConfig, Dashboard][]) {
      const lost = lackSets(conf, user.id, board).find(k => Object.hasOwn(conf.datasets, k));
      if (lost) no(`${name}用到的数据集「${conf.datasets[lost].title}」你不能用：${lackText(s!, lackOf(s, user.id, conf.datasets[lost]))}`);
    }
    if (!!d.detail !== !!was?.detail) no(`“允许看明细和导出”只有${who}才能改`);
  }

  function datasetRights(x: Dataset | null, y: Dataset | null, key: DocKey) {
    const name = docTitle(key, y ?? x), was = x?.view === 'same', now = y?.view === 'same';
    if (y && s) {
      const had = new Set(x ? tablesOf(x) : []), lack = lackOf(s, user.id, y).filter(t => !owner || !had.has(t));
      if (lack.length) no(`${name}不能这样保存：${lackText(s, lack)}`);
    }
    if (y && was !== now && !owner) no(`看数方式只有${who}才能改`);
    if (now && !was && y!.viewBy !== user.name) no('看数方式要写明是谁改的');
    if (owner) return;
    if (y == null && !mine(key)) no(`${name}是${by(key)}建的，请他或${who}删除`);
    if (was) no(`${name}是“${VIEW_NAMES.same}”，它的 SQL 和字段只有${who}才能改`);
    const lack = x ? lackOf(s, user.id, x) : [];
    if (lack.length) no(`${name}你不能改：${lackText(s!, lack)}`);
  }
}
const docKeyOf = (id: string): DocKey => `dashboard:${id}`;

function spaceRights(x: SpaceDoc | null, y: SpaceDoc | null, owner: boolean, admin: boolean) {
  if (!x || !y) { if (!admin || !y) no(y ? '平台管理员才能新建空间' : '空间不能删除，可以停用'); return; }
  const list = (s: SpaceDoc, role: SpaceMember['role']) => s.members.filter(m => m.role === role);
  if ((['title', 'kind', 'desc', 'account', 'on'] as const).some(k => !same(x[k], y[k])) && !admin) no('平台管理员才能改空间的名称、数据来源和状态');
  if (!same(list(x, 'owner'), list(y, 'owner')) && !owner && !admin) no(`成员只有${ownersText(x)}才能改`);
  if (!same(list(x, 'builder'), list(y, 'builder')) && !owner) {
    // 平台管理员换超管时，原来是搭建人的会从搭建人里挪走，这不算改搭建人
    const up = new Set(list(y, 'owner').map(m => m.user)), down = new Set(list(x, 'owner').map(m => m.user));
    if (!admin || !same(list(x, 'builder').filter(m => !up.has(m.user)), list(y, 'builder').filter(m => !down.has(m.user)))) no(`成员只有${ownersText(x)}才能改`);
  }
  const had = new Set(x.tables.map(t => t.name)), extra = y.tables.filter(t => !had.has(t.name));
  if (extra.length) no(`空间里的表由数据平台推过来，不能在这里加：${extra.map(t => t.name).join('、')}`);
  if (y.tables.length < x.tables.length && !owner) no(`空间里的表只有${ownersText(x)}才能移出`);
  if ((!same(x.notes, y.notes) || !same(x.defaults, y.defaults)) && !owner) no(`给 AI 的说明和默认条件只有${ownersText(x)}才能改`);
}

/** 移出一张表会影响哪些数据集和已发布的看板 */
export function tableImpact(c: BIConfig, table: string) {
  const t = plainTable(table), datasets = Object.values(c.datasets).filter(d => tablesOf(d).includes(t)), ids = new Set(datasets.map(d => d.id));
  return { datasets, boards: Object.entries(c.published).filter(([, d]) => usedSets(d).some(x => ids.has(x))) };
}
/** 去掉这些表以后，原来能用、现在不能用的数据集 */
export function lostSets(c: BIConfig, user: string, tables: string[]): Dataset[] {
  if (!c.space) return [];
  const next: SpaceDoc = { ...c.space, members: c.space.members.map(m => (m.user === user ? { ...m, role: 'builder' as const, tables } : m)) };
  return Object.values(c.datasets).filter(d => !lackOf(c.space, user, d).length && lackOf(next, user, d).length > 0);
}
/** SQL 里读了哪些表；写法不能用时抛错 */
export const readsOf = (ds: Pick<Dataset, 'table' | 'sql'>): string[] => (ds.sql ? checkSql(ds.sql).tables : tablesOf(ds));
/** 空间设置给不是成员的人看时，只留下名称、说明这些 */
export const spaceForViewer = (s: SpaceDoc): SpaceDoc => ({ title: s.title, kind: s.kind, account: '', on: s.on, members: [], tables: [], ...(s.notes && { notes: s.notes }), ...(s.defaults && { defaults: s.defaults }) });
