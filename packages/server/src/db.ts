// 数据库访问的最小接口。配置库只用到参数化的 SELECT / INSERT / UPDATE 和事务，换数据库只要实现这个接口。
// 自带两种：SQLite（Node 内置 node:sqlite，单机部署、开发、测试）和 MySQL（传入 mysql2/promise 的连接池）。
import { DatabaseSync } from 'node:sqlite';

export type SqlValue = string | number | null;
export interface SqlExec {
  all<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
}
export interface SqlDb extends SqlExec {
  readonly dialect: 'sqlite' | 'mysql';
  /** 在一个事务里执行；fn 抛错时回滚 */
  tx<T>(fn: (x: SqlExec) => Promise<T>): Promise<T>;
  /** 执行不带参数的语句（建表等），可以包含多条 */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

const vals = (ps: SqlValue[] = []) => ps.map(v => (v === undefined ? null : v));

/**
 * SQLite。file 为 ':memory:' 时只在内存里（测试用）。
 * node:sqlite 是同步接口：这里把所有访问排成一队，事务期间别的请求等它结束，避免读到一半的数据。
 */
export function openSqlite(file: string): SqlDb {
  const db = new DatabaseSync(file);
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  let chain: Promise<unknown> = Promise.resolve();
  const lock = <T>(fn: () => T | Promise<T>): Promise<T> => {
    const p = chain.then(fn);
    chain = p.then(() => {}, () => {});
    return p;
  };
  const raw: SqlExec = {
    all: async <T>(sql: string, ps?: SqlValue[]) => db.prepare(sql).all(...vals(ps)) as T[],
    run: async (sql, ps) => ({ changes: Number(db.prepare(sql).run(...vals(ps)).changes) })
  };
  return {
    dialect: 'sqlite',
    all: (sql, ps) => lock(() => raw.all(sql, ps)),
    run: (sql, ps) => lock(() => raw.run(sql, ps)),
    exec: sql => lock(() => { db.exec(sql); }),
    tx: fn => lock(async () => {
      db.exec('BEGIN IMMEDIATE');
      try { const r = await fn(raw); db.exec('COMMIT'); return r; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    }),
    close: () => lock(() => { db.close(); })
  };
}

/** mysql2/promise 连接池的最小形状（不直接依赖 mysql2：接入方自己安装，createPool 后传进来） */
export interface MysqlPoolLike {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
  getConnection(): Promise<{
    query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
    beginTransaction(): Promise<void>; commit(): Promise<void>; rollback(): Promise<void>; release(): void;
  }>;
  end(): Promise<void>;
}

/** MySQL：用 mysql2/promise 的 createPool({ ..., multipleStatements: true }) 创建连接池后传入 */
export function mysqlDb(pool: MysqlPoolLike): SqlDb {
  const wrap = (q: (sql: string, ps?: unknown[]) => Promise<[unknown, unknown]>): SqlExec => ({
    all: async <T>(sql: string, ps?: SqlValue[]) => (await q(sql, vals(ps)))[0] as T[],
    run: async (sql, ps) => ({ changes: Number(((await q(sql, vals(ps)))[0] as { affectedRows?: number }).affectedRows ?? 0) })
  });
  const base = wrap((s, p) => pool.query(s, p));
  return {
    dialect: 'mysql', ...base,
    exec: async sql => { await pool.query(sql); },
    async tx(fn) {
      const c = await pool.getConnection();
      try {
        await c.beginTransaction();
        const r = await fn(wrap((s, p) => c.query(s, p)));
        await c.commit();
        return r;
      } catch (e) { await c.rollback().catch(() => {}); throw e; }
      finally { c.release(); }
    },
    close: () => pool.end()
  };
}
