// 服务端测试共用的东西：小配置、临时库文件、用 SQLite 顶替的 MySQL 连接池。
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BIError, type BIConfig, type Dashboard, type Row, type Settings, type User } from '@anbi/core';
import { createApi, createAudit, createDataService, createMetrics, createRepo, openSqlite, type ApiOptions, type MysqlPoolLike, type RepoOptions, type SqlDb, type SqlValue } from '../src';

export const board = (title: string, o: Partial<Dashboard> = {}): Dashboard => ({ title, dataset: 'a', widgets: [{ id: 'w1', type: 'bar', title: '图', w: 6, dims: ['area'], measures: ['fee'] }], ...o });
/** 三个看板：one、two 已发布，draft 只有草稿；two 用数据集 b */
export const conf = (): BIConfig => ({
  menu: [{ id: 'f1', title: '经营', items: ['one', 'two'] }, { id: 'f2', title: '草稿箱', items: ['draft'] }],
  dashboards: { one: board('一'), two: board('二', { dataset: 'b' }), draft: board('没发布的') },
  published: { one: board('一'), two: board('二', { dataset: 'b' }) },
  datasets: Object.fromEntries(['a', 'b', 'c'].map(id => [id, { id, title: `数据集${id}`, table: `dw.${id}`, dateField: 'dt', dims: { area: { label: '区域', values: ['华东', '华南'] } }, measures: { fee: { label: '手续费', unit: '元' } } }]))
});
export const admin: User = { id: 'admin', name: '管理员' }, li: User = { id: 'li', name: '小李' }, wang: User = { id: 'wang', name: '小王' };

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
    if (/information_schema\.tables/.test(sql)) return [db.prepare("SELECT name AS table_name FROM sqlite_master WHERE type = 'table' AND name = ?").all(...(ps as SqlValue[])), null];
    const lite = sql.replace(/,\s*INDEX \w+ \([^)]*\)/g, '').replace(/\) DEFAULT CHARSET[\s\S]*$/, ')').replace(/RENAME TABLE (\w+) TO (\w+)/, 'ALTER TABLE $1 RENAME TO $2');
    try {
      if (/^\s*SELECT/i.test(lite)) return [db.prepare(lite).all(...(ps as SqlValue[])), null];
      return [{ affectedRows: Number(db.prepare(lite).run(...(ps as SqlValue[])).changes) }, null];
    } catch (e) {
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
        query, beginTransaction: async () => { db.exec('BEGIN'); }, commit: async () => { db.exec('COMMIT'); }, rollback: async () => { if (db.isTransaction) db.exec('ROLLBACK'); },
        release: () => { state.released++; free(); }
      };
    },
    end: async () => { state.ended = true; db.close(); }
  };
  return { pool, sqls, state, db };
}

/** 测试里的角色：admin 什么都能做，li 能编辑，wang 只能看 */
export const roles: NonNullable<ApiOptions['authorize']> = (u, a) => (u.id === 'admin' ? true : a === 'admin' ? false : a === 'ai' || a === 'export' ? true : a === 'edit' ? u.id === 'li' : undefined);
export interface Reply { status: number; body: any; headers: Headers }

/** 起一个副本：真实的 HTTP 服务 + 配置库 + 访问记录。身份从 x-user 头来，只在测试里这样用 */
export async function replica(o: { db?: SqlDb; file?: string; repoOptions?: RepoOptions; onError?(e: unknown): void; execute?(sql: string): Promise<Row[]>; settings?: Partial<Settings> } & Partial<Omit<ApiOptions, 'repo' | 'data'>> = {}) {
  const repo = await createRepo(o.db ?? openSqlite(o.file ?? ':memory:'), { poll: 20, ...o.repoOptions }), errors: unknown[] = [];
  await repo.seed({ ...conf(), ...(o.settings && { settings: o.settings }) });
  const onError = (e: unknown) => { errors.push(e); };
  const audit = createAudit({ db: repo.db, flushMs: 10, sharedAccount: 'anbi_public', settings: repo.settings, onError }), metrics = createMetrics();
  const data = createDataService(repo, { execute: o.execute ?? execute, settings: repo.settings, onQuery: r => { audit.onQuery(r); metrics.onQuery(r); } });
  const api = createApi({ repo, data, audit, metrics, authorize: roles, onError, auth: req => { const id = req.headers['x-user']; return typeof id === 'string' ? { id, name: id } : null; }, ...o });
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
  return { repo, api, audit, metrics, data, base, call, tool, errors, close: async () => { await api.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); await audit.close(); await repo.close(); } };
}

/** 自己签发令牌用的 */
export const b64 = (x: unknown) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
export const rsa = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
export const sign = (claims: object, key: KeyObject, head: object = {}) => { const d = `${b64({ alg: 'RS256', typ: 'JWT', ...head })}.${b64(claims)}`; return `${d}.${createSign('RSA-SHA256').update(d).sign(key, 'base64url')}`; };
export const later = (s = 600) => Math.floor(Date.now() / 1000) + s;
export const query = (dataset = 'a', o: object = {}) => ({ dataset, dims: ['area'], measures: ['fee'], filters: [], range: { from: '2026-01-01', to: '2026-01-31' }, ...o });
