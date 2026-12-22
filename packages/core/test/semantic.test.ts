// 语义层：公式指标、数值性质（发生额 / 时点值 / 比率）、不能相加的指标、SQL 数据集检查、生成的 SQL。
import { describe, expect, test } from 'vitest';
import { additive, blockedReason, checkDataset, checkSql, evalExpr, expandMeasures, fillDerived, needsDates, parseExpr, sumRows, toDatesSql, toSql, toTreeSql, toValuesSql, validateQuery, type Dataset, type QueryRequest } from '../src';

const ds: Dataset = {
  id: 'fund', title: '资金', table: 'dw.fund_d', dateField: 'dt', grain: ['branch'],
  dims: { area: { label: '分公司' }, branch: { label: '营业部', parent: 'area' }, kind: { label: '类型' } },
  measures: {
    fee: { label: '手续费', unit: '元' }, cost: { label: '成本', unit: '元' },
    equity: { label: '权益', unit: '元', nature: 'stock' }, uv: { label: '去重客户数', unit: '人', additive: false },
    net: { label: '净收入', expr: 'fee - cost', unit: '元' }, risk: { label: '风险度', ratio: ['cost', 'equity'], format: 'percent' }
  }
};
const R = { from: '2026-01-01', to: '2026-03-31' }, q = (o: Partial<QueryRequest>): QueryRequest => ({ dataset: 'fund', dims: [], measures: ['fee'], range: R, filters: [], ...o });

describe('公式', () => {
  test('四则运算、括号和优先级；除以 0 和空值得到空', () => {
    const run = (s: string, v: Record<string, number | null>) => evalExpr(parseExpr(s), k => v[k]);
    expect(run('a + b * 2', { a: 1, b: 3 })).toBe(7);
    expect(run('(a + b) * 2', { a: 1, b: 3 })).toBe(8);
    expect(run('-a + 10', { a: 4 })).toBe(6);
    expect(run('a / b', { a: 1, b: 0 })).toBeNull();
    expect(run('a - b', { a: 1, b: null })).toBeNull();
  });
  test('只认指标和四则运算，写函数、SQL 都不行', () => {
    for (const s of ['sum(a)', 'a; drop table t', "a + 'x'", 'a +', '(a', 'a b', '']) expect(() => parseExpr(s), s).toThrow();
  });
  test('公式引用的指标自动带上；引用不存在的指标、循环引用时不能保存', () => {
    expect(expandMeasures(ds, ['net', 'risk'])).toEqual(expect.arrayContaining(['cost', 'equity', 'fee']));
    expect(() => checkDataset({ ...ds, measures: { ...ds.measures, bad: { label: '坏', expr: 'fee / nope' } } })).toThrow(/nope/);
    expect(() => checkDataset({ ...ds, measures: { ...ds.measures, a: { label: 'a', expr: 'b' }, b: { label: 'b', expr: 'a' } } })).toThrow();
  });
  test('合计按公式重算，不是把每行的结果相加', () => {
    const rows = [{ fee: 10, cost: 5, equity: 100 }, { fee: 20, cost: 5, equity: 100 }].map(r => { fillDerived(ds, r); return r; }) as Record<string, number>[];
    expect(rows.map(r => r.net)).toEqual([5, 15]);
    expect(sumRows(ds, rows)).toMatchObject({ net: 20, risk: 0.05 });
  });
});

describe('能不能相加', () => {
  test('按表的粒度判断：去重客户数只在粒度内能出数，合并多行时给出原因', () => {
    expect(additive(ds.measures.uv)).toBe(false);
    expect(blockedReason(ds, 'uv', ['day', 'branch'], [])).toBeNull();
    expect(blockedReason(ds, 'uv', ['area'], [])).toMatch(/去重客户数/);
    expect(blockedReason(ds, 'fee', [], [])).toBeNull();
    const sql = toSql(ds, q({ dims: ['area'], measures: ['uv', 'fee'] }));
    expect(sql).toMatch(/NULL AS uv/);
    expect(sql).toContain('SUM(fee) AS fee');
  });
});

describe('时点值', () => {
  test('默认取期末：先查有数据的日期，再把日期写进条件', () => {
    const r = q({ measures: ['equity'] });
    expect(needsDates(ds, r)).toBe(true);
    expect(toDatesSql(ds, R)).toMatch(/SELECT DISTINCT|GROUP BY/);
    const sql = toSql(ds, r, ['2026-01-30', '2026-02-27', '2026-03-31']);
    expect(sql).toContain("'2026-03-31'");
    expect(sql).not.toContain('2026-01-30');
    // 按月看时每个月取月末那天
    const m = toSql(ds, q({ dims: ['month'], measures: ['equity'] }), ['2026-01-29', '2026-01-30', '2026-02-27', '2026-03-31']);
    for (const d of ['2026-01-30', '2026-02-27', '2026-03-31']) expect(m).toContain(d);
    expect(m).not.toContain('2026-01-29');
  });
  test('改成日均：按有数据的天数平均', () => {
    const sql = toSql(ds, q({ measures: ['equity'], time: { equity: 'avg' } }), ['2026-01-30', '2026-01-31']);
    expect(sql).toContain('SUM(equity) / 2.0 AS equity');
  });
  test('只看发生额时不用多查一次', () => { expect(needsDates(ds, q({}))).toBe(false); });
});

describe('条件', () => {
  test('排除、包含、数值范围、空值、树形', () => {
    const w = (f: object) => toSql(ds, validateQuery(ds, q({ filters: [f as never] })));
    expect(w({ field: 'kind', values: ['个人'], op: 'not' })).toMatch(/kind (NOT IN|IS NULL|<>)/);
    expect(w({ field: 'kind', values: ["a%'"], op: 'contains' })).toContain("INSTR(kind, 'a%''') > 0");
    expect(w({ field: 'kind', values: ['（空）', '个人'] })).toMatch(/kind IS NULL/);
    const t = w({ field: 'area', op: 'tree', values: [], levels: ['area', 'branch'], paths: [['华东'], ['华南', '广州营业部']] });
    expect(t).toContain("(area = '华东' OR (area = '华南' AND branch = '广州营业部'))");
  });
  test('对指标的筛选放在分组之后', () => {
    const r = validateQuery(ds, q({ dims: ['area'], having: { by: ['area'], filters: [{ field: 'fee', op: 'range', values: [], min: 100 }] } }));
    expect(toSql(ds, r)).toMatch(/HAVING SUM\(fee\) >= 100/);
  });
  test('取值和树都带条数上限', () => {
    expect(toValuesSql(ds, 'area')).toMatch(/LIMIT \d+/);
    expect(toTreeSql(ds, ['area', 'branch'])).toMatch(/LIMIT \d+/);
  });
});

describe('SQL 数据集', () => {
  test('一条 SELECT 可以用关联、WITH、UNION；找出用到的表', () => {
    expect(checkSql('SELECT a.x, b.y FROM dw.a a JOIN dw.b b ON a.id = b.id').tables.sort()).toEqual(['dw.a', 'dw.b']);
    expect(checkSql('WITH t AS (SELECT * FROM dw.a) SELECT x FROM t').tables).toEqual(['dw.a']);
  });
  test('写操作、多条语句、SELECT 列表里的子查询都不行', () => {
    for (const s of ['DELETE FROM dw.a', 'SELECT 1; SELECT 2', 'SELECT (SELECT max(x) FROM dw.b) FROM dw.a', 'SELECT * INTO OUTFILE "x" FROM dw.a', "SELECT * FROM FILES('path'='x')"]) expect(() => checkSql(s), s).toThrow();
  });
});
