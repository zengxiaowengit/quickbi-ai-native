// 服务端测试共用的东西：小配置、临时库文件、用 SQLite 顶替的 MySQL 连接池。
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BIError, type BIConfig, type Dashboard, type Dataset, type Row, type Settings, type SpaceDoc, type User } from '@anbi/core';
import { createApi, createAudit, createDataService, createMetrics, createRepo, createRoles, createRules, memoryRoles, openSqlite, type ApiOptions, type DataServiceOptions, type MysqlPoolLike, type QueryCtx, type RepoOptions, type RoleSource, type SqlDb, type SqlValue } from '../src';

export const board = (title: string, o: Partial<Dashboard> = {}): Dashboard => ({ title, dataset: 'a', widgets: [{ id: 'w1', type: 'bar', title: '图', w: 6, dims: ['area'], measures: ['fee'] }], ...o });
export const dataset = (id: string, o: Partial<Dataset> = {}): Dataset => ({ id, title: `数据集${id}`, table: `dw.${id}`, dateField: 'dt', dims: { area: { label: '区域', values: ['华东', '华南'] } }, measures: { fee: { label: '手续费', unit: '元' } }, ...o });
/** 发布给销售的看板 */
export const live = (b: Dashboard, ...roles: string[]) => ({ ...b, roles: roles.length ? roles : ['sales'] });

// —— 人 ——
// admin 平台管理员，也是空间超管；li 搭建人，三张表都能用；zhou 搭建人，只能用 dw.b；
// wang 看报表的人，在“销售”里，能看华东；sun 看报表的人，只在“人事”里；ops 只是平台管理员，不是成员
const person = (id: string, name: string): User => ({ id, name });
export const admin = person('admin', '管理员'), li = person('li', '小李'), zhou = person('zhou', '小周'), wang = person('wang', '小王'), sun = person('sun', '小孙'), ops = person('ops', '平台');
export const people = [admin, li, zhou, wang, sun, ops].map(u => ({ user: u.id, name: u.name }));
export const spaceDoc = (o: Partial<SpaceDoc> = {}): SpaceDoc => ({
  title: '统一空间', kind: 'unified', account: 'sr_main', on: true,
  members: [{ user: 'admin', name: '管理员', role: 'owner' }, { user: 'li', name: '小李', role: 'builder', tables: ['dw.a', 'dw.b', 'dw.c'] }, { user: 'zhou', name: '小周', role: 'builder', tables: ['dw.b'] }],
  tables: ['dw.a', 'dw.b', 'dw.c'].map(name => ({ name, at: '2026-01-01' })), ...o
});
/** 三个看板：one、two 发布给销售，draft 只有草稿；two 用数据集 b。数据集都是“各看各的” */
export const conf = (space: Partial<SpaceDoc> = {}): BIConfig => ({
  menu: [{ id: 'f1', title: '经营', items: ['one', 'two'] }, { id: 'f2', title: '草稿箱', items: ['draft'] }],
  dashboards: { one: board('一'), two: board('二', { dataset: 'b' }), draft: board('没发布的') },
  published: { one: live(board('一')), two: live(board('二', { dataset: 'b' })) },
  datasets: Object.fromEntries(['a', 'b', 'c'].map(id => [id, dataset(id)])),
  space: spaceDoc(space)
});
/** 部门空间：只有 wang 不在里面的一个看板，表也是另外的 */
export const deptConf = (): BIConfig => ({
  menu: [{ id: 'g1', title: '部门', items: ['one'] }], dashboards: { one: board('部门的一') }, published: { one: live(board('部门的一'), 'hr') },
  datasets: { a: dataset('a', { title: '部门数据', table: 'mart.a' }) },
  space: spaceDoc({ title: '人事部', kind: 'dept', account: 'sr_hr', members: [{ user: 'zhou', name: '小周', role: 'owner' }], tables: [{ name: 'mart.a', at: '2026-01-01' }] })
});

/** 管理控制台：销售里有 wang、zhou，人事里有 sun */
export const console0 = () => memoryRoles([{ id: 'sales', name: '销售', members: ['wang', 'zhou'] }, { id: 'hr', name: '人事', members: ['sun'] }], people);

/** SR 的权限表。dw.a、mart.a 按区域过滤，dw.b 不用过滤，dw.c 没有登记；wang 能看华东。改里面的内容、down 都马上算数（要先 clear 缓存） */
export function permits(o: { rules?: { table: string; dim: string; col?: string; via?: [string, string, string] }[]; grants?: Record<string, { dim: string; value: string; source?: string; until?: string }[]> } = {}) {
  const w = {
    rules: o.rules ?? [{ table: 'dw.a', dim: 'area', col: 'area' }, { table: 'mart.a', dim: 'area', col: 'area' }, { table: 'dw.b', dim: 'open' }],
    dims: { area: { label: '区域', names: { 华东: '华东大区' } as Record<string, string> }, branch: { label: '营业部', names: {} as Record<string, string> } } as Record<string, { label: string; names: Record<string, string> }>,
    grants: o.grants ?? { wang: [{ dim: 'area', value: '华东', source: '岗位' }], sun: [{ dim: 'area', value: '华南' }], admin: [{ dim: 'area', value: '华南' }] },
    now: '2026-06-01 10:00:00', down: false, sqls: [] as string[]
  };
  const read = async (sql: string): Promise<Row[]> => {
    w.sqls.push(sql);
    if (w.down) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const names = [...sql.matchAll(/'([^']*)'/g)].map(m => m[1]);
    if (sql.includes('v_row_rule')) return w.rules.filter(r => names.includes(`default_catalog.${r.table}`)).map(r => ({ table_name: `default_catalog.${r.table}`, dim: r.dim, col_name: r.col ?? '', map_table: r.via?.[0] ?? null, map_key_col: r.via?.[1] ?? null, map_dim_col: r.via?.[2] ?? null }));
    if (sql.includes('v_row_dim')) return Object.entries(w.dims).filter(([k]) => names.includes(k)).map(([code, d]) => ({ code, label: d.label, dim_values: JSON.stringify(Object.entries(d.names).map(([value, label]) => ({ value, label }))) }));
    if (sql.includes('v_bi_scope')) return (w.grants[names[0]] ?? []).map(g => ({ dim: g.dim, dim_value: g.value, source: g.source ?? null, until: g.until ? `${g.until} 00:00:00` : null, at: w.now }));
    throw new Error(`没想到的语句：${sql}`);
  };
  return Object.assign(w, { read });
}
export type Permits = ReturnType<typeof permits>;

/** 按 SQL 的样子返回数据的假取数 */
export const execute = async (sql: string): Promise<Row[]> => {
  if (/^SELECT DATE_FORMAT\((MIN|MAX)/.test(sql)) return [{ d: /MIN/.test(sql) ? '2025-01-01' : '2026-03-31' }];
  if (/COUNT\(\*\)/i.test(sql) && /total/.test(sql)) return [{ total: 3 }];
  return [{ area: '华东', fee: 1 }, { area: '华南', fee: 2 }];
};

const dirs: string[] = [];
/** 临时库文件：两个 createApi 打开同一个文件就是两个副本 */
export const tempDb = () => { const d = mkdtempSync(join(tmpdir(), 'anbi-')); dirs.push(d); return join(d, 'anbi.db'); };
export const cleanTemp = () => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); };

/**
 * 顶替 mysql2 的连接池：SQL 文本按 MySQL 的样子检查，去掉 SQLite 不认识的部分后真的执行，流程和结果都能测到。
 * sqls 是收到的全部语句；fail 返回错误码时这一句报错（死锁、断线）。
 */
export function fakeMysql(fail: (sql: string) => string | undefined = () => undefined) {
  const db = new DatabaseSync(':memory:'), sqls: string[] = [], state = { ended: false, released: 0 };
  // 真实的连接池有多个连接：事务期间别的连接要等
  let chain = Promise.resolve();
  const query = async (sql: string, ps: unknown[] = []): Promise<[unknown, unknown]> => {
    sqls.push(sql);
    const code = fail(sql);
    if (code) throw Object.assign(new Error(code), { code });
    if (/;\s*\S/.test(sql.replace(/'[^']*'/g, "''"))) throw new Error(`一次只能执行一条语句：${sql.slice(0, 80)}`);
    if (/ON CONFLICT|INSERT OR|AUTOINCREMENT|PRAGMA|sqlite_master/i.test(sql)) throw new Error(`不是 MySQL 的写法：${sql}`);
    if ((sql.match(/\?/g) ?? []).length !== ps.length) throw new Error(`参数个数不对：${sql}`);
    if (/information_schema\.columns/.test(sql)) return [db.prepare('SELECT name FROM pragma_table_info(?)').all(...(ps as SqlValue[])), null];
    // MySQL 改表时会把前面的修改先提交掉，回滚不了
    if (/^\s*(ALTER|CREATE|DROP|RENAME)/.test(sql) && db.isTransaction) db.exec('COMMIT');
    // SQLite 不能改主键：照新的主键重新建一张
    const key = /^ALTER TABLE (\w+) ADD COLUMN (\w+) ([^,]+?) FIRST, DROP PRIMARY KEY, ADD PRIMARY KEY \(([^)]+)\)$/.exec(sql);
    if (key) {
      const [, t, col, type, pk] = key, cols = db.prepare('SELECT name, type FROM pragma_table_info(?)').all(t) as { name: string; type: string }[];
      db.exec(`ALTER TABLE ${t} RENAME TO ${t}_was; CREATE TABLE ${t} (${col} ${type}, ${cols.map(c => `${c.name} ${c.type}`).join(', ')}, PRIMARY KEY (${pk})); INSERT INTO ${t} (${cols.map(c => c.name).join(', ')}) SELECT * FROM ${t}_was; DROP TABLE ${t}_was;`);
      return [{ affectedRows: 0 }, null];
    }
    const lite = sql.replace(/,\s*INDEX \w+ \([^)]*\)/g, '').replace(/\) DEFAULT CHARSET[\s\S]*$/, ')').replace(/RENAME TABLE (\w+) TO (\w+)/, 'ALTER TABLE $1 RENAME TO $2');
    try {
      if (/^\s*SELECT/i.test(lite)) return [db.prepare(lite).all(...(ps as SqlValue[])), null];
      return [{ affectedRows: Number(db.prepare(lite).run(...(ps as SqlValue[])).changes) }, null];
    } catch (e) {
      if (/duplicate column name/.test((e as Error).message)) throw Object.assign(new Error('Duplicate column name'), { code: 'ER_DUP_FIELDNAME' });
      throw [1555, 2067].includes((e as { errcode?: number }).errcode ?? 0) ? Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' }) : e;
    }
  };
  const pool: MysqlPoolLike = {
    query: async (s, p) => { await chain; return query(s, p); },
    async getConnection() {
      let free = () => {};
      const before = chain;
      chain = new Promise<void>(r => { free = r; });
      await before;
      return {
        query, beginTransaction: async () => { db.exec('BEGIN'); }, commit: async () => { if (db.isTransaction) db.exec('COMMIT'); }, rollback: async () => { if (db.isTransaction) db.exec('ROLLBACK'); },
        release: () => { state.released++; free(); }
      };
    },
    end: async () => { state.ended = true; db.close(); }
  };
  return { pool, sqls, state, db };
}

export interface Reply { status: number; body: any; headers: Headers }

export interface ReplicaOptions extends Partial<Omit<ApiOptions, 'repo' | 'data'>>, Pick<DataServiceOptions, 'meta' | 'dict' | 'mergeMs'> {
  db?: SqlDb; file?: string; repoOptions?: RepoOptions; settings?: Partial<Settings>;
  config?: BIConfig;
  execute?(sql: string, ctx: QueryCtx): Promise<Row[]>;
  /** 管理控制台；null 是没有接 */
  roles?: RoleSource | null;
  /** SR 的权限表；null 是没有接 */
  permits?: Permits | null;
}
/** 起一个副本：真实的 HTTP 服务 + 配置库 + 访问记录。身份从 x-user 头来，只在测试里这样用。角色和权限不留缓存，改了马上算数 */
export async function replica({ db, file, repoOptions, settings, config, execute: run, roles: source = console0(), permits: sr = permits(), meta, dict, mergeMs, ...o }: ReplicaOptions = {}) {
  const repo = await createRepo(db ?? openSqlite(file ?? ':memory:'), { poll: 20, ...repoOptions }), errors: unknown[] = [];
  await repo.seed({ ...(config ?? conf()), ...(settings && { settings }) }, '初始化', li);
  const onError = (e: unknown) => { errors.push(e); }, ran: { sql: string; ctx: QueryCtx }[] = [];
  const audit = createAudit({ db: repo.db, flushMs: 10, settings: repo.settings, onError }), metrics = createMetrics(), roles = createRoles(repo, source ?? undefined, { ttl: 0, onError });
  const data = createDataService(repo, {
    execute: (sql, ctx) => { ran.push({ sql, ctx }); return (run ?? execute)(sql, ctx); }, settings: repo.settings, roles, ...(sr && { rules: createRules({ read: sr.read, onError }) }), meta, dict, mergeMs,
    onQuery: r => { audit.onQuery(r); metrics.onQuery(r); }, onAccess: a => { audit.onAccess(a); metrics.onAccess(a); }
  });
  const api = createApi({ repo, data, audit, metrics, admin: u => u.id === 'admin' || u.id === 'ops', onError, auth: req => { const id = req.headers['x-user'], p = people.find(p => p.user === id); return typeof id === 'string' ? { id, name: p?.name ?? id } : null; }, ...o });
  const server = createServer((q, s) => { void api(q, s, (q.url ?? '/').replace(/^\/api/, '') || '/'); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  async function call(user: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { ...(user && { 'x-user': user }), ...(body !== undefined && { 'content-type': 'application/json' }), ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) }), text = await res.text();
    let json: unknown = text;
    try { json = JSON.parse(text); } catch { /* 不是 JSON 就给原文 */ }
    return { status: res.status, body: json, headers: res.headers };
  }
  /** 调一条命令，出错时抛出和页面上一样的错误 */
  const tool = async (user: string, name: string, args: object = {}, session?: string) => { const r = await call(user, 'POST', `/tools/${name}`, args, session ? { 'x-anbi-session': session } : {}); if (r.status !== 200) throw new BIError(r.body.message, r.status); return r.body.result; };
  return { repo, api, audit, metrics, data, roles, source, sr, ran, base, call, tool, errors, close: async () => { await api.close(); roles.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); await audit.close(); await repo.close(); } };
}

export type Replica = Awaited<ReturnType<typeof replica>>;
/** 再加一个部门空间：看板发布给人事，表是 mart.a，看板、数据集的 id 和统一空间的一样 */
export async function addDept(a: Pick<Replica, 'repo'>, c = deptConf()) {
  await a.repo.saveSpace(admin, 'hr', { title: '人事部', account: 'sr_hr', owners: [{ user: 'zhou', name: '小周' }] }, true);
  await a.repo.in('hr').commit(zhou, [{ kind: 'space', id: 'main', body: c.space!, base: 1 }, { kind: 'menu', id: 'main', body: c.menu, base: 1 }, ...Object.entries(c.datasets).map(([id, body]) => ({ kind: 'dataset' as const, id, body, base: 0 })), { kind: 'dashboard', id: 'one', body: c.dashboards.one, base: 0 }, { kind: 'published', id: 'one', body: c.published.one, base: 0 }]);
}

/** 自己签发令牌用的 */
export const b64 = (x: unknown) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
export const rsa = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
export const sign = (claims: object, key: KeyObject, head: object = {}) => { const d = `${b64({ alg: 'RS256', typ: 'JWT', ...head })}.${b64(claims)}`; return `${d}.${createSign('RSA-SHA256').update(d).sign(key, 'base64url')}`; };
export const later = (s = 600) => Math.floor(Date.now() / 1000) + s;
export const query = (dataset = 'a', o: object = {}) => ({ dataset, dims: ['area'], measures: ['fee'], filters: [], range: { from: '2026-01-01', to: '2026-01-31' }, ...o });
