// 看报表的人由 ANBI 给 SQL 加条件，搭建人由数据库按行策略过滤：同一个人，两边的结果要一样。
// 数据库是示例里的模拟数仓（SQLite），所以这里只能验证结果对不对，验证不了 StarRocks 上的快慢。
import { describe, expect, test } from 'vitest';
import { checkDataset, createEngine, guardSql, type BIConfig, type Dataset, type Row, type TableGuard } from '@anbi/core';
import { createDataService, createRules } from '@anbi/server';
import { seedConfig } from '../server/seed';
import { CLIENT_TABLE, createMockExecute, fixedRepo, FUND_TABLE, mockDict, ownSpace, TABLES } from '../server/mock-warehouse';

const end = new Date(2026, 3, 18), run = createMockExecute({ end }), at = { user: { id: 'svc', name: '空间账号' }, as: 'space' as const }, byOrg = (values: string[]): Record<string, TableGuard> => ({ [FUND_TABLE]: [{ col: 'company_id', values }] });

describe('两种做法结果一样', () => {
  // 手写 SQL 的数据集：WITH、JOIN、子查询、UNION、不写别名、三段表名都有
  const joined: Dataset = checkDataset({
    id: 'joined', title: '手写 SQL', dateField: 'd', dims: { co: { label: '分公司' }, sector: { label: '板块' } }, measures: { turnover: { label: '成交额' }, fee: { label: '手续费' } },
    sql: `WITH big AS (SELECT company_id, SUM(fee) AS f FROM ${FUND_TABLE} GROUP BY company_id HAVING SUM(fee) > 0) -- FROM demo.fake
      SELECT c.stat_date AS d, c.company_id AS co, c.sector AS sector, c.turnover AS turnover, c.fee AS fee FROM default_catalog.${CLIENT_TABLE} AS c JOIN big b ON b.company_id = c.company_id
      WHERE c.company_id IN (SELECT company_id FROM ${FUND_TABLE} WHERE equity > 0) AND c.sector <> 'FROM demo.x'
      UNION ALL SELECT stat_date AS d, company_id AS co, '（合计）' AS sector, turnover, fee FROM ${FUND_TABLE}`
  });
  const board = { title: '手写 SQL', dataset: 'joined', widgets: [{ id: 'a', type: 'bar', title: '分公司', w: 6, dims: ['co'], measures: ['turnover', 'fee'] }, { id: 'b', type: 'cross', title: '板块', w: 6, dims: ['sector', 'month'], measures: ['turnover', 'fee'] }] };
  const conf: BIConfig = { ...seedConfig, settings: {}, datasets: { ...seedConfig.datasets, joined }, dashboards: { ...seedConfig.dashboards, joined: board }, published: { ...seedConfig.published, joined: board } }, sort = (rs: Row[]) => rs.map(r => JSON.stringify(Object.values(r).map(v => (typeof v === 'number' ? +v.toPrecision(10) : v)))).sort();
  /** 同一个人：builder 是用自己的账号预览，另一个是按权限表加条件 */
  const source = (id: string, builder: boolean) => {
    const me = { id, name: id }, space = ownSpace(builder ? me : { id: 'x', name: '别人' }, Object.keys(TABLES));
    return createDataService(fixedRepo({ ...conf, space }), { execute: run, dict: mockDict, mergeMs: 0, rules: createRules({ read: sql => run(sql) }) }).forUser(me, { space: 'main' });
  };
  /** 每个看板的每个组件、下拉取值、明细各查一遍 */
  async function sweep(id: string, builder: boolean) {
    const src = source(id, builder), e = await createEngine({ config: conf, source: src, role: builder ? 'builder' : 'viewer' }, 'overview'), out = new Map<string, unknown>(), put = async (k: string, p: Promise<unknown>) => { out.set(k, await p.catch(() => '出错')); };
    const range = { from: '2026-01-01', to: '2026-03-31' }, each = Object.entries(conf.dashboards).filter(([, d]) => conf.datasets[d.dataset].view !== 'same');
    for (const [b, d] of each) {
      await e.run('open_dashboard', { dashboard: b }).catch(() => {});
      await e.run('set_query', { range }).catch(() => {});
      for (const w of d.widgets) await put(`${b}/${w.id}`, e.widgetData(w).then(x => sort(x.rows)));
      for (const k of Object.keys(conf.datasets[d.dataset].dims)) if (JSON.stringify(d).includes(`"${k}"`)) await put(`${b} 取值 ${k}`, src.values(d.dataset, k, undefined, { board: b }));
    }
    await put('明细', src.detail({ dataset: 'fund', dims: ['branch'], measures: ['fee'], filters: [], range, limit: 50, offset: 0 }).then(x => [x.total, sort(x.rows)]));
    return out;
  }
  for (const id of ['east', 'newcomer', 'partner']) test(`${id}：示例里每个看板的每个组件、下拉取值、明细`, async () => {
    const native = await sweep(id, true), ours = await sweep(id, false);
    expect([...ours.keys()]).toEqual([...native.keys()]);
    expect([...ours].filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(native.get(k))).map(([k]) => k)).toEqual([]);
    expect([...ours.values()].filter(v => Array.isArray(v) && v.length).length).toBeGreaterThan(id === 'east' ? 40 : 0);
  });
  test('各家分公司分开看，加起来等于全部', async () => {
    const sql = `SELECT SUM(fee) AS v FROM ${FUND_TABLE}`, all = Number((await run(sql, at))[0].v), ids = (await run(`SELECT DISTINCT company_id AS c FROM ${FUND_TABLE}`, at)).map(r => String(r.c));
    let sum = 0; for (const c of ids) sum += Number((await run(guardSql(sql, byOrg([c])).sql, at))[0].v);
    expect(ids.length).toBeGreaterThan(3); expect(sum / all).toBeCloseTo(1, 10);
  });
  test('经对应表过滤：表上没有这个维度，先换算成能看的键', async () => {
    const via: TableGuard = [{ col: 'branch_id', values: ['31'], via: { table: 'demo.dim_branch', key: 'branch_id', dim: 'company_id' } }], sql = `SELECT SUM(fee) AS v FROM ${FUND_TABLE}`;
    const got = (await run(guardSql(sql, { [FUND_TABLE]: via }).sql, at))[0].v, want = (await run(`${sql} WHERE company_id = '31'`, at))[0].v;
    expect(got).toBe(want); expect(Number(got)).toBeGreaterThan(0);
  });
});
