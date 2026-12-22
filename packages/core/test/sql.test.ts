import { describe, expect, test } from 'vitest';
import { toDetailSql, toSql, validateDetail, validateQuery, type Dataset } from '../src';

const ds: Dataset = {
  id: 'orders', title: '订单', table: 'dw.orders_d', dateField: 'dt', rowKey: { field: 'order_id', label: '订单号' },
  dims: { region: { label: '区域', column: 'region_name' }, shop: { label: '门店' } },
  measures: { gmv: { label: '成交额' }, cnt: { label: '订单数', agg: 'count', column: 'order_id' }, aov: { label: '客单价', ratio: ['gmv', 'cnt'] } }
};
const base = { dataset: 'orders', range: { from: '2026-01-01', to: '2026-01-31' }, filters: [] };

describe('SQL 生成', () => {
  test('维度映射列名，时间维度格式化，比率指标除零保护', () => {
    const sql = toSql(ds, { ...base, dims: ['region', 'month'], measures: ['gmv', 'aov'], filters: [{ field: 'shop', values: ['A', 'B'] }], sort: { key: 'gmv', desc: true }, limit: 10 });
    expect(sql).toContain('region_name AS region');
    expect(sql).toContain("DATE_FORMAT(dt, '%Y-%m') AS `month`");
    expect(sql).toContain('(1.0 * SUM(gmv) / NULLIF(COUNT(order_id), 0)) AS aov');
    expect(sql).toContain("shop IN ('A', 'B')");
    expect(sql).toMatch(/GROUP BY region_name, DATE_FORMAT\(dt, '%Y-%m'\)\nORDER BY gmv DESC, region, `month`\nLIMIT 10;$/);
  });

  test('取值转义，防止注入', () => {
    const sql = toSql(ds, { ...base, dims: [], measures: ['gmv'], filters: [{ field: 'shop', values: ["x' OR '1'='1", 'a\\'] }] });
    expect(sql).toContain("shop IN ('x'' OR ''1''=''1', 'a\\\\')");
  });

  test('明细带主键排序和分页', () => {
    const sql = toDetailSql(ds, { ...base, dims: ['day', 'region'], measures: ['gmv'], offset: 40, limit: 20 });
    expect(sql).toMatch(/^SELECT order_id, DATE_FORMAT\(dt, '%Y-%m-%d'\) AS `day`, region_name AS region, gmv/);
    expect(sql).toMatch(/ORDER BY dt DESC, order_id\nLIMIT 40, 20;$/);
  });
});

describe('查询服务端请求校验', () => {
  test('只接受数据集白名单里的字段', () => {
    expect(() => validateQuery(ds, { ...base, dims: ['password'], measures: ['gmv'] })).toThrow(/没有维度 password/);
    expect(() => validateQuery(ds, { ...base, dims: [], measures: ['gmv); DROP TABLE x; --'] })).toThrow(/没有指标/);
    expect(() => validateQuery(ds, { ...base, dims: [], measures: ['gmv'], filters: [{ field: 'shop', values: [1 as any] }] })).toThrow(/字符串/);
    expect(() => validateQuery(ds, { ...base, dims: [], measures: ['gmv'], sort: { key: 'x', desc: true } })).toThrow(/排序/);
    expect(validateQuery(ds, { ...base, dims: ['region'], measures: ['gmv'], limit: 1e9 }).limit).toBe(5000);
  });

  test('明细不能查比率，分页参数必须合法', () => {
    expect(() => validateDetail(ds, { ...base, dims: ['region'], measures: ['aov'], offset: 0, limit: 20 })).toThrow(/比率/);
    expect(() => validateDetail(ds, { ...base, dims: ['region'], measures: ['gmv'], offset: -1, limit: 20 })).toThrow(/分页/);
  });
});
