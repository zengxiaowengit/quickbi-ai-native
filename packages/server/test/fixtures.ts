// 服务端测试共用的东西：小配置、临时库文件、用 SQLite 顶替的 MySQL 连接池。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BIConfig, Dashboard, Row, User } from '@anbi/core';
import type { MysqlPoolLike, SqlValue } from '../src';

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
  if (/date_from/.test(sql)) return [{ date_from: '2025-01-01', date_to: '2026-03-31' }];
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
