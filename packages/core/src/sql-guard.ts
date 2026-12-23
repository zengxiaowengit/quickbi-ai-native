// 行权限：把 SQL 里的每一处表换成只含能看的行的子查询。
// 不管 SQL 是组件生成的、数据集里手写的，还是 AI 问数拼的，都在发出去之前从这里过一遍，不会有哪条路忘了加。
// 没登记怎么过滤的表、写法认不出来的 SQL，一律不查，不当成“没有限制”。
import { quote } from './sql';
import { checkSql } from './sql-check';
import { BIError } from './util';

/** 一个条件：这一列的值要在 values 里。via：业务表上没有这个维度，要经对照表换算 */
export interface RowCond { col: string; values: string[]; via?: { table: string; key: string; dim: string } }
/** open：登记为不用过滤。数组：几个条件都要满足 */
export type TableGuard = 'open' | RowCond[];

/** 一个过滤字段最多把多少个值写进 SQL。再多应该按对照表过滤 */
export const MAX_GUARD_VALUES = 1000;
const COLUMN = /^[A-Za-z_]\w*$/, TABLE = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*){1,2}$/;
const stop = (m: string): never => { throw new BIError(m, 422); };

function condSql({ col, values, via }: RowCond): string {
  if (!COLUMN.test(col) || (via && !(TABLE.test(via.table) && COLUMN.test(via.key) && COLUMN.test(via.dim)))) stop('过滤规则里的表名或列名不对，请联系数仓检查登记');
  if (!values.length) return '1 = 0';
  if (values.length > MAX_GUARD_VALUES) stop('你能看的范围太大，这张表要换一种过滤方式，请联系空间超管');
  const list = (c: string) => (values.length > 1 ? `${c} IN (${values.map(quote).join(', ')})` : `${c} = ${quote(values[0])}`);
  return via ? `${col} IN (SELECT m.${via.key} FROM ${via.table} m WHERE ${list(`m.${via.dim}`)})` : list(col);
}

/** 改写。有一处不认识就抛错，不返回半成品。marks 是加进去的条件在结果里的起止位置，页面上用来标出来 */
export function guardSql(sql: string, guards: Record<string, TableGuard>): { sql: string; marks: [number, number][] } {
  const marks: [number, number][] = [];
  let out = '', last = 0;
  for (const r of checkSql(sql).refs) {
    const g = Object.hasOwn(guards, r.table) ? guards[r.table] : [];
    if (g === 'open') continue;
    if (!g.length) stop(`表 ${r.table} 还没有登记过滤方式，请联系空间超管`);
    out += `${sql.slice(last, r.at)}(SELECT * FROM ${sql.slice(r.at, r.end)}`;
    const where = ` WHERE ${g.map(condSql).join(' AND ')}`;
    marks.push([out.length, out.length + where.length]);
    // 原来没有别名的，用表名当别名：后面写 表名.列名 的地方不用改
    out += `${where})${r.alias ? '' : ` ${r.table.split('.').at(-1)}`}`;
    last = r.end;
  }
  return { sql: out + sql.slice(last), marks };
}
