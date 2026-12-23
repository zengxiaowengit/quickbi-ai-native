// 数据范围说明：这个数据集按什么过滤、你能看哪些、为什么是 0 行。只读，不做权限管理——过滤由 StarRocks 的行策略完成。
// 和问数读的是同样的表、用同样的判断，所以两边给出的说明一致：
//   哪张表按哪个维度过滤：authz_scope.v_row_policy（实际生效的），和 authz_rule.v_row_rule（登记的）对比得出“还没同步”，用公共账号读
//   能看哪些值：authz_scope.user_data_scope 和 scope_all、scope_all_<维度> 角色，在查数的账号自己的会话里读
import { randomUUID } from 'node:crypto';
import { checkSql, list, quote, type Dataset, type Row, type ScopeInfo, type Settings, type User } from '@anbi/core';
import type { DataServiceOptions, MetaSource } from './data';
import { createKeeper } from './keep';
import { QueryError } from './query-error';

interface ScopeOptions {
  execute: DataServiceOptions['execute'];
  /** 给了数据网关时，标出哪些字段是敏感字段 */
  meta?: MetaSource;
  /** 现在生效的系统设置（repo.settings）。每次用时取，管理员改了马上生效 */
  settings?(): Settings;
}
/** pending 登记的规则和实际生效的不一样；off 登记了、还没有生效 */
interface Rules { on: { table: string; dim: string; pending?: boolean; off?: boolean }[]; dims: Record<string, { label: string; names: Record<string, string> }> }

const full = (t: string) => (t.split('.').length === 2 ? `default_catalog.${t}` : t), short = (t: string) => t.replace(/^default_catalog\./, '');
/** 当前会话的用户名，和行策略里取用户名的写法一样 */
const ME = "regexp_extract(current_user(), '^''(.+)''@', 1)";
/** 这个角色不受行策略限制（和问数的默认配置一致） */
const EXEMPT = 'policy_exempt';
const json = (x: unknown): any => { if (typeof x !== 'string') return x; try { return JSON.parse(x); } catch { return null; } };

/** 一句话说清楚：为什么看到的是这些数 */
function say(rules: ScopeInfo['rules'], as: 'self' | 'platform'): string {
  const who = as === 'self' ? '你' : '公共账号', by = [...new Map(rules.map(r => [r.dim, r])).values()], none = by.filter(r => !r.values.length), part = by.filter(r => r.values !== 'all' && r.values.length), wait = by.filter(r => r.pending);
  return [
    as === 'platform' && '这个看板用公共账号查，能打开的人看到的都一样',
    none.length ? `${who}在${none.map(r => `“${r.label}”`).join('、')}上还没有任何取值，所以查出来是 0 行，不是表里没有数据`
      : part.length ? part.map(r => `按${r.label}过滤，${who}能看：${list(r.values as string[], 6)}${r.expires ? `（最早 ${r.expires} 到期）` : ''}`).join('；')
      : `${who}能看全部数据`,
    wait.length && `${wait.map(r => `“${r.label}”`).join('、')}的过滤规则刚改过、还没有生效，现在仍按原来的规则`
  ].filter(Boolean).join('。');
}

export function createScopeSource(o: ScopeOptions): NonNullable<DataServiceOptions['scope']> {
  // 规则很少改，读一次用 5 分钟；一时读不到用上次的
  const keep = createKeeper({ ttl: 300_000, down: e => e instanceof QueryError });
  const read = (sql: string, user: User, as: 'self' | 'platform') => o.execute(sql, { qid: randomUUID().slice(0, 8), user, as, purpose: 'meta' });

  async function rulesOf(tables: string[], user: User): Promise<Rules> {
    const at = `table_name IN (${tables.map(t => quote(full(t))).join(', ')})`;
    const rows = await read(`SELECT 'on' AS k, table_name, dim FROM authz_scope.v_row_policy WHERE ${at} UNION ALL SELECT 'said' AS k, table_name, dim FROM authz_rule.v_row_rule WHERE ${at}`, user, 'platform');
    const has = (k: string, r: Row) => rows.some(x => x.k === k && x.table_name === r.table_name && x.dim === r.dim), dims = [...new Set(rows.map(r => String(r.dim)))];
    const names = dims.length ? await read(`SELECT code, label, dim_values FROM authz_rule.v_row_dim WHERE code IN (${dims.map(quote).join(', ')})`, user, 'platform') : [];
    return {
      on: rows.filter(r => r.k === 'on' || !has('on', r)).map(r => ({ table: String(r.table_name), dim: String(r.dim), ...((r.k !== 'on' || !has('said', r)) && { pending: true }), ...(r.k !== 'on' && { off: true }) })),
      dims: Object.fromEntries(names.map(r => [String(r.code), { label: String(r.label), names: Object.fromEntries(((json(r.dim_values) ?? []) as { value: string; label?: string }[]).map(v => [String(v.value), v.label ?? String(v.value)])) }]))
    };
  }
  /** 被脱敏的字段：网关上登记为敏感的列 */
  async function masked(ds: Dataset, tables: string[], user: User): Promise<string[]> {
    const from = ds.sql ? checkSql(ds.sql).from : null, metas = await Promise.all(tables.map(t => o.meta?.table?.(t, user).catch(() => null)));
    const secret = new Set(metas.flatMap(m => (m ? m.columns.filter(c => c.masked).map(c => `${m.name}.${c.name}`) : [])));
    return secret.size ? [...Object.entries(ds.dims), ...Object.entries(ds.measures)].filter(([k, f]) => { const c = f.column ?? k, s = from ? from[c] : { table: tables[0], column: c }; return s && secret.has(`${s.table}.${s.column}`); }).map(([, f]) => f.label) : [];
  }

  return async ({ user, as, dataset: ds, tables }): Promise<ScopeInfo> => {
    const applyUrl = o.settings?.().applyUrl, base = { by: as, account: as === 'self' ? '你的账号' : '公共账号', ...(applyUrl && as === 'self' && { applyUrl }) };
    const secret = masked(ds, tables, user).catch(() => []);
    try {
      const { on, dims } = (await keep.get(JSON.stringify([...tables].sort()), () => rulesOf(tables, user))).v, active = [...new Set(on.filter(r => !r.off).map(r => r.dim))];
      const mine = active.length ? await read([
        `SELECT dim, dim_value AS v, CAST(expire_at AS VARCHAR) AS until FROM authz_scope.user_data_scope WHERE user_key = ${ME} AND dim IN (${active.map(quote).join(', ')}) AND (expire_at IS NULL OR expire_at > now())`,
        ...active.map(d => `SELECT ${quote(d)} AS dim, NULL AS v, NULL AS until FROM (SELECT 1 AS x) t WHERE ${['scope_all', `scope_all_${d}`, EXEMPT].map(r => `is_role_in_session('${r}')`).join(' OR ')}`)
      ].join(' UNION ALL '), user, as) : [];
      const rules = on.map(({ table, dim, pending, off }): ScopeInfo['rules'][number] => {
        const d = dims[dim], got = mine.filter(r => r.dim === dim), all = off || got.some(r => r.v == null), until = all ? [] : got.map(r => r.until).filter(x => x != null).map(String).sort();
        return { table: short(table), dim, label: d?.label ?? dim, values: all ? 'all' : got.map(r => d?.names[String(r.v)] ?? String(r.v)), ...(until.length && { expires: until[0].slice(0, 10) }), ...(pending && { pending }) };
      });
      return { ...base, rules, masked: await secret, summary: say(rules, as) };
    } catch (e) {
      return { ...base, rules: [], masked: await secret, error: `暂时无法确认是否按权限过滤：${(e as Error).message}` };
    }
  };
}
