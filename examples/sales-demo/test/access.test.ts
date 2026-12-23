// 数据口径：编码转名称、用自己的账号查时的行范围；升级时补发布。按身份走的整套权限在 people.test.ts。
import { describe, expect, test } from 'vitest';
import type { Dataset } from '@anbi/core';
import { codecOf, createRepo, openSqlite } from '@anbi/server';
import { createMockSource, mockDict } from '../server/mock-warehouse';
import { seedConfig } from '../server/seed';

describe('编码和名称', () => {
  const ds: Dataset = { id: 'x', title: 'x', table: 't.x', dateField: 'dt', dims: { kind: { label: '类型', codes: { '1': '个人', '2': '机构' } } }, measures: { n: { label: 'n' } } };
  test('查出来是编码，界面和条件里都用名称；没登记的编码原样显示', async () => {
    const c = await codecOf(ds, ['kind'], mockDict);
    expect(c.rows([{ kind: '1', n: 1 }, { kind: '9', n: 2 }, { kind: null, n: 3 }], ['kind']).map(r => r.kind)).toEqual(['个人', '9', '（空）']);
    expect(c.filters([{ field: 'kind', values: ['机构'] }])).toMatchObject([{ field: 'kind', values: ['2'] }]);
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

test('升级：早先不分草稿和发布的库，第一次启动时把现有看板都发布；之后没发布的不会被自动发布', async () => {
  const db = openSqlite(':memory:'), a = await createRepo(db);
  await a.seed(seedConfig);
  await db.exec("DELETE FROM anbi_doc WHERE kind = 'published'; DELETE FROM anbi_doc_version WHERE kind = 'published'; DELETE FROM anbi_state;");
  const b = await createRepo(db), c = (await b.load()).config;
  expect(Object.keys(c.published).sort()).toEqual(Object.keys(c.dashboards).sort());
  await db.exec("DELETE FROM anbi_doc WHERE kind = 'published' AND id = 'region'; DELETE FROM anbi_doc_version WHERE kind = 'published' AND id = 'region';");
  expect((await (await createRepo(db)).load()).config.published.region).toBeUndefined();
});
