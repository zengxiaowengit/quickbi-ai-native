// 数据口径和权限：编码转名称、公共账号只能查看板用到的字段、行范围、看的人只拿到已发布的内容、升级时补发布。
import { describe, expect, test } from 'vitest';
import { clone, type Dataset } from '@anbi/core';
import { accountOf, codecOf, createRepo, eventFor, openSqlite, viewOf } from '@anbi/server';
import { createMockSource, mockDict } from '../server/mock-warehouse';
import { seedConfig } from '../server/seed';

const snap = { config: seedConfig, meta: Object.fromEntries(Object.keys(seedConfig.dashboards).flatMap(id => [[`dashboard:${id}`, { version: 5, by: '甲', actor: 'user', at: '' }], [`published:${id}`, { version: 2, by: '乙', actor: 'user', at: '' }]])), revision: 9 };

describe('编码和名称', () => {
  const ds: Dataset = { id: 'x', title: 'x', table: 't.x', dateField: 'dt', dims: { kind: { label: '类型', codes: { '1': '个人', '2': '机构' } } }, measures: { n: { label: 'n' } } };
  test('查出来是编码，界面和条件里都用名称；没登记的编码原样显示', async () => {
    const c = await codecOf(ds, ['kind'], mockDict);
    expect(c.rows([{ kind: '1', n: 1 }, { kind: '9', n: 2 }, { kind: null, n: 3 }], ['kind']).map(r => r.kind)).toEqual(['个人', '9', '（空）']);
    expect(c.filters([{ field: 'kind', values: ['机构'] }])).toMatchObject([{ field: 'kind', values: ['2'] }]);
  });
});

describe('公共账号', () => {
  const conf = clone(seedConfig);
  conf.published.region.access = 'menu';
  const sales = conf.datasets.sales;
  test('只有已发布、权限方式是“只按菜单”的看板才用公共账号，而且只能查看板用到的字段', () => {
    expect(accountOf(conf, 'region', sales, ['area', 'amount'])).toBe('platform');
    expect(accountOf(conf, 'overview', sales, ['area', 'amount'])).toBe('self');
    expect(accountOf(conf, undefined, sales, ['area'])).toBe('self');
    expect(accountOf(conf, 'nope', sales, ['area'])).toBe('self');
    expect(() => accountOf(conf, 'region', sales, ['ship_cost'])).toThrow(/没有用到字段/);
  });
  test('草稿里改成“只按菜单”不生效', () => {
    const c = clone(seedConfig);
    c.dashboards.region.access = 'menu';
    expect(accountOf(c, 'region', sales, ['area'])).toBe('self');
  });
});

describe('行范围', () => {
  test('只能看部分数据的人：查出来的数变少，并能说明范围', async () => {
    const all = createMockSource(seedConfig.datasets), east = createMockSource(seedConfig.datasets, { user: { id: 'east', name: '华东' } });
    const q = { dataset: 'sales', dims: ['area'], measures: ['amount'], filters: [], range: { from: '2025-01-01', to: '2025-12-31' } };
    expect((await all.query(q)).rows).toHaveLength(7);
    expect((await east.query(q)).rows.map(r => r.area)).toEqual(['华东']);
  });
});

describe('每个人看到的配置', () => {
  test('看的人：只有已发布的看板，没发布的不进目录，不带草稿', () => {
    const c = clone(seedConfig);
    c.dashboards.region.title = '草稿标题';
    delete c.published.live;
    const v = viewOf({ ...snap, config: c } as never, { edit: false });
    expect(v.config.dashboards.region.title).toBe(seedConfig.dashboards.region.title);
    expect(v.config.menu.flatMap(g => g.items)).not.toContain('live');
    expect(v.config.published).toEqual({});
    expect(v.meta['dashboard:region'].version).toBe(2);
    expect(Object.keys(v.config.datasets)).not.toContain('trade');
  });
  test('限定能看的看板时，编辑的人也只拿到这些', () => {
    const v = viewOf(snap as never, { edit: true, visible: new Set(['region']) });
    expect(Object.keys(v.config.dashboards)).toEqual(['region']);
    expect(v.config.menu.flatMap(g => g.items)).toEqual(['region']);
  });
  test('变更通知：看的人收不到草稿的修改，收到发布', () => {
    const ev = { revision: 1, keys: ['dashboard:region'], by: '甲', actor: 'user', text: '' } as const;
    expect(eventFor({ ...ev, keys: [...ev.keys] }, { edit: false })).toBeNull();
    expect(eventFor({ ...ev, keys: ['dashboard:region', 'published:region'] }, { edit: false })?.keys).toEqual(['dashboard:region']);
    expect(eventFor({ ...ev, keys: [...ev.keys] }, { edit: true })?.keys).toEqual(['dashboard:region']);
  });
});

test('升级：早先不分草稿和发布的库，第一次启动时把现有看板都发布；之后没发布的不会被自动发布', async () => {
  const db = openSqlite(':memory:'), a = await createRepo(db);
  await a.seed(seedConfig);
  await db.exec("DELETE FROM anbi_doc WHERE kind = 'published'; DELETE FROM anbi_doc_version WHERE kind = 'published'; DELETE FROM anbi_state;");
  const b = await createRepo(db), c = (await b.load()).config;
  expect(Object.keys(c.published).sort()).toEqual(Object.keys(c.dashboards).sort());
  await db.exec("DELETE FROM anbi_doc WHERE kind = 'published' AND id = 'region'; DELETE FROM anbi_doc_version WHERE kind = 'published' AND id = 'region';");
  expect((await (await createRepo(db)).load()).config.published.region).toBeUndefined();
});
