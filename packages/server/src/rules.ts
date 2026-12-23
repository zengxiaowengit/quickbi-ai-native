// 行权限的规则和范围，从 StarRocks 的权限表读，和问数是同一份：
//   哪张表按什么过滤：authz_rule.v_row_rule；过滤字段和取值的中文名：authz_rule.v_row_dim
//   一个人能看哪些值：authz_scope.v_bi_scope。权限值表有行策略，一个账号只能读到自己的，所以要数仓给一个能读所有人的视图（DQ-011，名字和字段待定，只在这个文件里用）
// 用单独的账号读，空间账号读不到这几张表。改了最多 5 分钟生效，到期的当时就失效。
import { plainTable, quote, type RowCond, type Row, type User } from '@anbi/core';
import { createRecent } from './keep';

/** 一条规则：这张表的 col 列（或经对照表换算）按维度 dim 过滤 */
export type TableRule = Omit<RowCond, 'values'> & { dim: string };
export interface RuleBook {
  /** 每张表的规则；open 是登记为不用过滤。没登记的表不在里面 */
  tables: Map<string, TableRule[] | 'open'>;
  dims: Record<string, { label: string; names: Record<string, string> }>;
}
/** 能看的一个值。value 为 * 表示全部；ends 是失效的时刻（毫秒） */
export interface Grant { dim: string; value: string; source?: string; until?: string; ends?: number }
export interface RuleSource {
  rules(tables: string[]): Promise<RuleBook>;
  /** 一个人在所有过滤字段上的范围，包括最近到期的 */
  grants(user: User): Promise<Grant[]>;
  clear(): void;
}
interface RuleOptions {
  /** 用读权限表的账号执行 */
  read(sql: string): Promise<Row[]>;
  /** 权限表里的工号，默认就是用户 id */
  key?(user: User): string;
  onError?(e: unknown): void;
}

/** 登记为“不用过滤”的写法，问数还没有定（DQ-012），先按 dim 写 open */
const OPEN = 'open';
/** 到期多久以内的还告诉他“已经到期” */
const RECENT = 90 * 86_400_000, MAX_ROWS = 20_000;
const full = (t: string) => (t.split('.').length === 2 ? `default_catalog.${t}` : t), text = (x: unknown) => (x == null || x === '' ? undefined : String(x));
const json = (x: unknown): any => { if (typeof x !== 'string') return x; try { return JSON.parse(x); } catch { return null; } };
/** 数据库的时间没有时区，两个相减才准 */
const ms = (x: unknown) => Date.parse(`${String(x).slice(0, 19).replace(' ', 'T')}Z`);

export function createRules(o: RuleOptions): RuleSource {
  const recent = createRecent({ onError: o.onError });
  return {
    rules: tables => recent.get(`rules:${[...tables].sort().join()}`, async () => {
      const rows = await o.read(`SELECT table_name, dim, col_name, map_table, map_key_col, map_dim_col FROM authz_rule.v_row_rule WHERE table_name IN (${tables.map(t => quote(full(t))).join(', ')})`), out: RuleBook = { tables: new Map(), dims: {} };
      for (const r of rows) {
        const t = plainTable(String(r.table_name)), dim = String(r.dim), had = out.tables.get(t);
        if (dim === OPEN) { if (!had) out.tables.set(t, 'open'); continue; }
        const rule: TableRule = { dim, col: String(r.col_name), ...(text(r.map_table) && { via: { table: plainTable(String(r.map_table)), key: String(r.map_key_col), dim: String(r.map_dim_col) } }) };
        // 又登记了规则、又写了不用过滤：按要过滤的算
        out.tables.set(t, [...(Array.isArray(had) ? had : []), rule]);
      }
      const dims = [...new Set([...out.tables.values()].flatMap(x => (x === 'open' ? [] : x.map(r => r.dim))))];
      const names = dims.length ? await o.read(`SELECT code, label, dim_values FROM authz_rule.v_row_dim WHERE code IN (${dims.map(quote).join(', ')})`) : [];
      for (const d of dims) {
        const r = names.find(x => x.code === d);
        out.dims[d] = { label: text(r?.label) ?? d, names: Object.fromEntries(((json(r?.dim_values) ?? []) as { value: string; label?: string }[]).map(v => [String(v.value), v.label ?? String(v.value)])) };
      }
      return out;
    }),
    grants: user => recent.get(`grants:${user.id}`, async () => {
      const key = o.key?.(user) ?? user.id, rows = await o.read(`SELECT dim, dim_value, source, CAST(expire_at AS VARCHAR) AS until, CAST(now() AS VARCHAR) AS at FROM authz_scope.v_bi_scope WHERE user_key = ${quote(key)} LIMIT ${MAX_ROWS}`), here = Date.now();
      return rows.flatMap((r): Grant[] => {
        const left = r.until == null ? Infinity : ms(r.until) - ms(r.at);
        // 时间读不懂的按已经到期算
        if (Number.isNaN(left) || left < -RECENT) return [];
        return [{ dim: String(r.dim), value: String(r.dim_value), ...(text(r.source) && { source: String(r.source) }), ...(left < Infinity && { until: String(r.until).slice(0, 10), ends: here + left }) }];
      });
    }),
    clear: recent.clear
  };
}
