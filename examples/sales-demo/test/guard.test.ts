// 由 ANBI 改写 SQL，和由数据库按账号的行策略过滤，结果要一样。
// 数据库是示例里的模拟数仓（SQLite），所以这里只能验证结果对不对，验证不了 StarRocks 上的快慢。
import { describe, expect, test } from 'vitest';
import { checkDataset, createEngine, guardSql, type Dataset, type Row, type TableGuard } from '@anbi/core';
import { createDataService } from '@anbi/server';
import { seedConfig } from '../server/seed';
import { CLIENT_TABLE, createMockExecute, CUSTOMER_TABLE, FUND_TABLE, mockDict, MONTH_TABLE, TABLE, TRADE_TABLE, WECOM_TABLE } from '../server/mock-warehouse';

const end = new Date(2026, 3, 18), run = createMockExecute({ end }), at = { user: { id: 'svc', name: '空间账号' }, as: 'platform' as const };
/** 和模拟数仓里登记的规则、权限值一样 */
const RULES: Record<string, string[]> = { region: [TABLE, WECOM_TABLE, CUSTOMER_TABLE], org: [FUND_TABLE, CLIENT_TABLE, MONTH_TABLE] };
const COL: Record<string, string> = { region: 'area', org: 'company_id' };
const guardsFor = (scope: Record<string, string[]>): Record<string, TableGuard> => ({
  [TRADE_TABLE]: 'open', 'demo.dim_branch': 'open',
  ...Object.fromEntries(Object.entries(RULES).flatMap(([d, ts]) => ts.map(t => [t, [{ col: COL[d], values: scope[d] ?? [] }]])))
});
const PEOPLE = { east: { region: ['华东'], org: ['31', '32', '33'] }, newcomer: {} } as Record<string, Record<string, string[]>>;

describe('两种做法结果一样', () => {
  // 手写 SQL 的数据集：WITH、JOIN、子查询、UNION、不写别名、三段表名都有
  const joined: Dataset = checkDataset({
    id: 'joined', title: '手写 SQL', dateField: 'd', dims: { co: { label: '分公司' }, sector: { label: '板块' } }, measures: { turnover: { label: '成交额' }, fee: { label: '手续费' } },
    sql: `WITH big AS (SELECT company_id, SUM(fee) AS f FROM ${FUND_TABLE} GROUP BY company_id HAVING SUM(fee) > 0) -- FROM demo.fake
      SELECT c.stat_date AS d, c.company_id AS co, c.sector AS sector, c.turnover AS turnover, c.fee AS fee FROM default_catalog.${CLIENT_TABLE} AS c JOIN big b ON b.company_id = c.company_id
      WHERE c.company_id IN (SELECT company_id FROM ${FUND_TABLE} WHERE equity > 0) AND c.sector <> 'FROM demo.x'
      UNION ALL SELECT stat_date AS d, company_id AS co, '（合计）' AS sector, turnover, fee FROM ${FUND_TABLE}`
  });
  const conf = { ...seedConfig, settings: {}, datasets: { ...seedConfig.datasets, joined } };
  for (const id of Object.keys(PEOPLE)) test(`${id}：示例里每个看板的每个组件、下拉取值、明细`, async () => {
    let n = 0;
    const bad: string[] = [], kinds = new Set<string>(), sort = (rs: Row[]) => rs.map(r => JSON.stringify(Object.values(r).map(v => (typeof v === 'number' ? +v.toPrecision(10) : v)))).sort().join('\n');
    const svc = createDataService({ load: async () => ({ config: conf, meta: {}, revision: 1 }), subscribe: () => () => {} }, {
      dict: mockDict, mergeMs: 0,
      async execute(sql, ctx) {
        if (ctx.purpose === 'meta') return run(sql, at);
        const native = await run(sql, { user: { id, name: id }, as: 'self' }), ours = await run(guardSql(sql, guardsFor(PEOPLE[id])).sql, at);
        n++; kinds.add(ctx.purpose);
        if (sort(native) !== sort(ours)) bad.push(sql);
        return ours;
      }
    });
    const src = svc.forUser({ id, name: id }), e = await createEngine({ config: conf, source: src }, 'overview');
    for (const [b, d] of Object.entries(conf.dashboards)) { await e.run('open_dashboard', { dashboard: b }).catch(() => {}); for (const w of d.widgets) await e.widgetData(w).catch(() => {}); }
    const range = { from: '2026-01-01', to: '2026-03-31' };
    for (const ds of Object.values(conf.datasets)) for (const k of Object.keys(ds.dims)) await src.values(ds.id, k).catch(() => {});
    for (const dims of [['co'], ['sector', 'month'], []]) await src.query({ dataset: 'joined', dims, measures: ['turnover', 'fee'], filters: [], range });
    await src.detail({ dataset: 'fund', dims: ['branch'], measures: ['fee'], filters: [], range, limit: 50, offset: 0 });
    expect(bad).toEqual([]);
    expect([...kinds].sort()).toEqual(['dates', 'detail', 'query', 'values']);
    expect(n).toBeGreaterThan(id === 'east' ? 100 : 20);
    if (process.env.SHOW) console.log(`${id}：对了 ${n} 条 SQL`);
  });
  test('各家分公司分开看，加起来等于全部', async () => {
    const sql = `SELECT SUM(fee) AS v FROM ${FUND_TABLE}`, all = Number((await run(sql, at))[0].v), ids = (await run(`SELECT DISTINCT company_id AS c FROM ${FUND_TABLE}`, at)).map(r => String(r.c));
    let sum = 0; for (const c of ids) sum += Number((await run(guardSql(sql, guardsFor({ org: [c] })).sql, at))[0].v);
    expect(ids.length).toBeGreaterThan(3); expect(sum / all).toBeCloseTo(1, 10);
  });
  test('经对应表过滤：表上没有这个维度，先换算成能看的键', async () => {
    const via: TableGuard = [{ col: 'branch_id', values: ['31'], via: { table: 'demo.dim_branch', key: 'branch_id', dim: 'company_id' } }], sql = `SELECT SUM(fee) AS v FROM ${FUND_TABLE}`;
    const got = (await run(guardSql(sql, { [FUND_TABLE]: via }).sql, at))[0].v, want = (await run(`${sql} WHERE company_id = '31'`, at))[0].v;
    expect(got).toBe(want); expect(Number(got)).toBeGreaterThan(0);
  });
});
