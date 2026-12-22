// StarRocks 取数：给 createDataService 的 execute 用。把会让行列权限失效的几种用法挡在这里：
//   - 只用文本协议（query），不用 execute / PREPARE：预编译语句不会应用 Ranger 的行过滤和脱敏（StarRocks #78176）
//   - 每次查询用新连接，用完断开，不放回连接池：切换过身份的连接不能给下一个人用（#81876）
// 不依赖具体驱动，传入 mysql2/promise 的 createConnection 即可。
import { fail, type Row, type User } from '@anbi/core';
import type { QueryCtx } from './data';

/** mysql2/promise 的 Connection 里用到的部分 */
export interface StarRocksConnection {
  query(sql: string): Promise<unknown>;
  /** 立即断开 */
  destroy(): void;
}
export interface StarRocksOptions {
  /** 建一个新连接。直接用当前用户的账号连，或者用服务账号连再配合 runAs 切换身份 */
  connect(user: User): Promise<StarRocksConnection>;
  /** 用服务账号连接时，返回要切换到的 SR 用户名（需要 IMPERSONATE 权限）。不填表示 connect 已经是用户自己的身份 */
  runAs?(user: User): string;
  /** 同时执行的查询数，默认 16。超出的排队 */
  concurrency?: number;
}

export function starrocks(o: StarRocksOptions) {
  const max = o.concurrency ?? 16, waiting: (() => void)[] = [];
  let running = 0;
  return async (sql: string, { user }: Pick<QueryCtx, 'user'>): Promise<Row[]> => {
    const as = o.runAs?.(user);
    // 用户名要拼进语句，只接受常见字符；为空时绝不能退回服务账号的身份去查
    if (o.runAs && !/^[\w.@-]+$/.test(as ?? '')) fail('当前用户没有对应的 StarRocks 账号，不能查询');
    if (running >= max) await new Promise<void>(r => waiting.push(r)); else running++;
    let c: StarRocksConnection | undefined;
    try {
      c = await o.connect(user);
      if (as) await c.query(`EXECUTE AS '${as}' WITH NO REVERT`);
      const [rows] = (await c.query(sql)) as [Row[]];
      return rows;
    } finally {
      c?.destroy();
      const next = waiting.shift();
      if (next) next(); else running--;
    }
  };
}
