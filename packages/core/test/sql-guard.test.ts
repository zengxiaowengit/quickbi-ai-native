import { describe, expect, test } from 'vitest';
import { checkSql, guardSql, MAX_GUARD_VALUES, type TableGuard } from '../src';

const G: Record<string, TableGuard> = { 'mart.t': [{ col: 'org', values: ['31'] }], 'mart.u': 'open' }, cut = (sql: string, g = G) => guardSql(sql, g).sql;

describe('给每一处表加行条件', () => {
  test('有没有别名都行，外层的写法不用改', () => {
    expect(cut('SELECT a.k FROM mart.t a')).toBe("SELECT a.k FROM (SELECT * FROM mart.t WHERE org = '31') a");
    expect(cut('SELECT a.k FROM mart.t AS a')).toBe("SELECT a.k FROM (SELECT * FROM mart.t WHERE org = '31') AS a");
    expect(cut('SELECT t.k FROM mart.t WHERE t.k > 1')).toBe("SELECT t.k FROM (SELECT * FROM mart.t WHERE org = '31') t WHERE t.k > 1");
    expect(cut('SELECT k FROM default_catalog.mart.t')).toBe("SELECT k FROM (SELECT * FROM default_catalog.mart.t WHERE org = '31') t");
  });
  test.each([
    ['子查询', 'SELECT k FROM mart.u WHERE k IN (SELECT k FROM mart.t)', 1], ['EXISTS', 'SELECT k FROM mart.u u WHERE EXISTS (SELECT 1 FROM mart.t b WHERE b.k = u.k)', 1], ['逗号', 'SELECT u.k FROM mart.u u, mart.t t', 1],
    ['JOIN 带提示和 ON 里的子查询', 'SELECT u.k FROM mart.u u JOIN [broadcast] mart.t t ON u.k = t.k AND u.k IN (SELECT k FROM mart.t), mart.t z', 3], ['WITH', 'WITH t AS (SELECT k FROM mart.t) SELECT k FROM t', 1],
    ['括号里的 JOIN', 'SELECT k FROM (mart.u u JOIN mart.t t ON u.k = t.k)', 1], ['自然连接', 'SELECT k FROM mart.t NATURAL JOIN mart.t x', 2], ['UNION 和反引号', 'SELECT k FROM mart.u UNION ALL SELECT k FROM `mart`.`t`', 1], ['ORDER BY 里的子查询', 'SELECT k FROM mart.u ORDER BY (SELECT max(k) FROM mart.t)', 1],
    ['EXTRACT 的 FROM 不是表', 'SELECT EXTRACT(YEAR FROM d) AS y FROM/**/mart.t', 1], ['引号和注释里的不算', "SELECT 'FROM mart.t' AS x, k FROM mart.t -- FROM mart.t", 1]
  ])('%s', (_n, sql, n) => {
    const r = guardSql(sql, G);
    expect(r.marks.length).toBe(n);
    expect(r.marks.map(([a, b]) => r.sql.slice(a, b))).toEqual(Array(n).fill(" WHERE org = '31'"));
    // 改写后的还是合规的 SQL，用到的表不变
    expect(checkSql(r.sql).refs.map(x => x.table)).toEqual(checkSql(sql).refs.map(x => x.table));
  });
  test('经对照表过滤写成子查询；几个条件都要满足；值里的引号不会破坏 SQL', () => {
    expect(cut('SELECT k FROM mart.t c', { 'mart.t': [{ col: 'cust_id', values: ['E1'], via: { table: 'dim.owner', key: 'cust_id', dim: 'manager_id' } }, { col: 'org', values: ['1', "a' OR 1=1 --"] }] }))
      .toBe("SELECT k FROM (SELECT * FROM mart.t WHERE cust_id IN (SELECT m.cust_id FROM dim.owner m WHERE m.manager_id = 'E1') AND org IN ('1', 'a'' OR 1=1 --')) c");
  });
});

describe('分不清的一律不查', () => {
  const one = (values: string[]) => cut('SELECT k FROM mart.t', { 'mart.t': [{ col: 'org', values }] });
  test('一个值也没有就一行都查不到；最多 1,000 个值', () => {
    expect(one([])).toContain('WHERE 1 = 0');
    const n = (k: number) => Array.from({ length: k }, (_, i) => String(i));
    expect(one(n(MAX_GUARD_VALUES))).toContain("'999')"); expect(() => one(n(MAX_GUARD_VALUES + 1))).toThrow(/范围太大/);
  });
  test('没登记的表、规则里的名字不对', () => {
    expect(() => cut('SELECT k FROM mart.x')).toThrow(/没有登记/); expect(() => cut('SELECT user_key FROM authz_scope.user_data_scope')).toThrow(/没有登记/); expect(() => cut('SELECT k FROM mart.t', { 'mart.t': [] })).toThrow(/没有登记/);
    expect(() => cut('SELECT k FROM mart.t', { 'mart.t': [{ col: 'org OR 1=1', values: ['1'] }] })).toThrow(/登记/);
  });
  test.each([
    ["SELECT dict_mapping('mart.t', k) AS x FROM mart.u", /不经过 FROM/], ["SELECT `dict_mapping`('mart.t', k) AS x FROM mart.u", /不经过 FROM/], ["SELECT dictionary_get('d', k) AS x FROM mart.u", /不经过 FROM/], ["SELECT lookup_string('mart.t', k, 'v') AS x FROM mart.u", /不经过 FROM/], ["SELECT k FROM TABLE(files('path' = 's3://x'))", /FILES/i],
    ['SELECT k FROM mart.t PARTITION (p1)', /只能写别名/], ['SELECT k FROM mart.t PARTITION (p1) a', /只能写别名/], ['SELECT k FROM mart.t TABLET (1)', /只能写别名/], ['SELECT max(k) AS m FROM mart.t [_META_]', /只能写别名/], ['SELECT max(k) AS m FROM mart.t a [_META_]', /只能写别名/], ['SELECT k FROM mart.t FOR VERSION AS OF 1 a', /只能写别名/], ['SELECT k FROM mart.t SAMPLE(\'percent\'=\'1\')', /只能写别名/],
    ['SELECT mart.t.k FROM mart.t', /不要带库名/], ['SELECT u.k FROM mart.u u JOIN mart.t t ON default_catalog.mart.t.k = u.k', /不要带库名/], ['SELECT k FROM `mart.t`', /特殊字符/], ['SELECT (SELECT max(k) FROM mart.t) AS m FROM mart.u', /子查询/], ['SHOW TABLES', /SELECT/], ['SELECT 1 AS x FROM mart.u; SELECT k FROM mart.t', /分号/]
  ])('%s', (sql, why) => { expect(() => checkSql(sql)).toThrow(why); expect(() => cut(sql)).toThrow(why); });
});
