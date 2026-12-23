// 查询失败时给人看的说法。数据库的原始报错里有角色名、语法位置这些帮不上忙的内容，这里换成“哪里不行、找谁、怎么办”。
import { BIError } from '@anbi/core';

/**
 * no_account 没有 StarRocks 账号；no_access 没权限；no_table、no_column 表或列不存在；timeout 超时；too_big 扫描或内存超限；
 * busy 排队的人太多；down 连不上；cancelled 已取消；other 其他
 */
type QueryErrorKind = 'no_account' | 'no_access' | 'no_table' | 'no_column' | 'timeout' | 'too_big' | 'busy' | 'down' | 'cancelled' | 'other';
const STATUS: Record<QueryErrorKind, number> = { no_account: 403, no_access: 403, no_table: 400, no_column: 400, timeout: 504, too_big: 400, busy: 503, down: 503, cancelled: 499, other: 400 };

export class QueryError extends BIError {
  override name = 'QueryError';
  constructor(readonly kind: QueryErrorKind, message: string, /** 出问题的表和列，由查询服务补上是哪个数据集的哪个字段 */ readonly at: { table?: string; column?: string } = {}) { super(message, STATUS[kind]); }
}

/** mysql2 形状的错误 */
interface DbError { message?: string; sqlMessage?: string; code?: string; errno?: number }
/** 连不上这一台、换一台可能就好的错误：2003 连不上，2006 / 2013 连接断了，1040 连接数满了 */
export const isLinkError = (e: unknown): boolean => {
  const x = e as DbError;
  return [2003, 2006, 2013, 1040].includes(x?.errno ?? 0) || /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|EPIPE|PROTOCOL_CONNECTION_LOST|PROTOCOL_SEQUENCE_TIMEOUT)$/.test(x?.code ?? '');
};
const plain = (t: string) => t.replace(/[`'"]/g, '').replace(/^default_catalog\./, '');

/** 把 StarRocks 的报错换成人话。who 是用的哪个账号；self 表示是他本人的，权限他自己去申请 */
export function explainError(e: unknown, o: { who: string; self: boolean; applyUrl?: string; seconds?: number }): QueryError {
  if (e instanceof QueryError) return e;
  const x = e as DbError, m = x.sqlMessage || x.message || String(e), hit = (r: RegExp) => r.exec(m);
  if (hit(/cannot find user|user .* (?:not exist|doesn't exist)|impersonate|role .* is not granted|access denied for user/i)) return new QueryError('no_account', o.self ? `${o.who}还没有开通，或者 ANBI 没有切换到它的权限。请联系数据平台开通` : `${o.who}连不上，请联系平台管理员`);
  let t = hit(/privilege(?:\(s\))? on (?:TABLE|VIEW|MATERIALIZED VIEW)\s+([\w.`]+)/i);
  if (t || x.errno === 5203 || hit(/access denied/i)) {
    const name = t && plain(t[1]);
    return new QueryError('no_access', `${o.who}还没有${name ? ` ${name} ` : '这次查询'}的权限，请${o.self ? `到数据平台申请${o.applyUrl ? `：${o.applyUrl}` : ''}` : '联系平台管理员'}`, name ? { table: name } : {});
  }
  if ((t = hit(/unknown table\s+[`'"]?([\w.`]+)/i) ?? hit(/table\s+[`'"]?([\w.`]+)[`'"]?\s+(?:is not found|does not exist|doesn't exist)/i))) return new QueryError('no_table', `StarRocks 里没有表 ${plain(t[1])}，可能改名或下线了`, { table: plain(t[1]) });
  if ((t = hit(/column\s+[`'"]*([\w.`]+?)[`'"]*\s+cannot be resolved/i) ?? hit(/unknown column\s+[`'"]?([\w.`]+)/i))) { const c = plain(t[1]).split('.').at(-1)!; return new QueryError('no_column', `表里没有列 ${c}，可能改名或删除了`, { column: c }); }
  if (hit(/scan.*(?:limit|exceed)|big query|mem(?:ory)?.{0,20}(?:limit|exceed)|exceed.{0,20}mem/i)) return new QueryError('too_big', '这次查询要扫描的数据太多，被 StarRocks 拦下了。请缩小时间范围、加上筛选，或减少维度');
  if (hit(/time ?out|time limit|timed out/i)) return new QueryError('timeout', `查询超过 ${o.seconds ?? 60} 秒没有返回，已经停止。请缩小时间范围或减少维度`);
  if (x.errno === 1040 || x.errno === 1203 || hit(/too many connections|limit of connections/i)) return new QueryError('busy', 'StarRocks 的连接数满了，请过一会儿再试');
  if (isLinkError(e)) return new QueryError('down', '连不上 StarRocks，请稍后再试；一直这样请联系数据平台');
  // 其余的错误只留第一句：后面常常跟着语法位置、当前角色这些内部信息
  return new QueryError('other', `查询失败：${m.replace(/\s*(?:Current role|Please ask the admin|Detail message:)[\s\S]*$/i, '').split('\n')[0].slice(0, 200)}`);
}
