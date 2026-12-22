// 核对数字：和参考 SQL 逐项比、认列名、猜原因；没有参考时用登记的口径或分组相加自查。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, createEngine, createMemoryStore, type BIConfig, type Dataset, type DataSource, type TableMeta, type WidgetDef } from '../src';

const DS: Dataset = {
  id: 'a', title: '成交', table: 'dw.a', dateField: 'dt', dims: { area: { label: '区域', column: 'area_cd', codes: { '1': '华东', '2': '华南' }, values: ['华东', '华南'] } },
  measures: { fee: { label: '佣金', unit: '元', column: 'fee_amt' }, amt: { label: '成交额', unit: '元' }, rate: { label: '佣金率', format: 'percent', ratio: ['fee', 'amt'] }, uv: { label: '客户数', unit: '人' } }
};
const FEE: Record<string, number> = { 华东: 100, 华南: 200 };
const boot = async (o: { preview?: (sql: string) => Record<string, unknown>[]; metrics?: TableMeta['metrics'] }, w: Partial<WidgetDef> = {}) => {
  const widget: WidgetDef = { id: 'w', type: 'bar', title: '各区域佣金', w: 12, dims: ['area'], measures: ['fee'], ...w }, sqls: string[] = [];
  const conf: BIConfig = { menu: [{ id: 'm', title: '目录', items: ['d'] }], dashboards: { d: { title: '看板', dataset: 'a', widgets: [widget] } }, datasets: { a: DS }, published: {} };
  const source: DataSource = {
    async dateRange() { return { from: '2026-01-01', to: '2026-03-31' }; },
    async values() { return ['华东', '华南']; },
    async query(q) {
      const val = (m: string, k: string[]) => k.reduce((n, x) => n + (m === 'fee' ? FEE[x] : m === 'amt' ? FEE[x] * 100 : 50), 0);
      if (q.dims.includes('area')) return { rows: Object.keys(FEE).map(k => ({ area: k, ...Object.fromEntries(q.measures.map(m => [m, val(m, [k])])) })) };
      // uv 按人去重：总数比分组相加少
      return { rows: [Object.fromEntries(q.measures.map(m => [m, m === 'uv' ? 80 : val(m, Object.keys(FEE))]))] };
    },
    async detail() { return { rows: [], total: 0 }; },
    ...(o.metrics && { async table() { return { name: 'dw.a', columns: [], metrics: o.metrics }; } }),
    ...(o.preview && { async preview(p: { sql?: string }) { sqls.push(p.sql!); const rows = o.preview!(p.sql!); return { columns: Object.keys(rows[0] ?? {}).map(name => ({ name, type: '' })), rows, sql: p.sql! }; } })
  };
  return { e: await createEngine({ store: createMemoryStore(conf, { types: builtinWidgets }), source, draft: true }), sqls };
};

describe('和参考 SQL 比', () => {
  test('一致：日期占位符换成组件的时间，编码换成名称，按列名或中文名认列', async () => {
    const { e, sqls } = await boot({ preview: () => [{ area_cd: 1, 佣金: '100.0' }, { area_cd: 2, 佣金: 200.00001 }] });
    const r = await e.run('reconcile', { widget: 'w', sql: 'SELECT area_cd, SUM(fee) AS 佣金 FROM dw.a WHERE dt BETWEEN :from AND :to GROUP BY area_cd' });
    expect(r).toMatchObject({ ok: true, summary: '2 个数全部一致', by: ['area:区域'] });
    expect(sqls[0]).toContain("BETWEEN '2026-01-01' AND '2026-03-31'");
  });
  test('对不上：列出差多少，猜出是单位不同', async () => {
    const { e } = await boot({ preview: () => [{ area: '华东', fee: 0.01 }, { area: '华南', fee: 0.02 }] });
    const r = await e.run('reconcile', { widget: 'w', sql: 'select 1' });
    expect(r.ok).toBe(false);
    expect(r.diffs[0]).toMatchObject({ area: '华南', measure: 'fee', board: 200, ref: 0.02 });
    expect(r.likely[0]).toMatch(/10000 倍.*单位/);
  });
  test('取值只有一边有；只给合计时和总数比；比率由分子分母算', async () => {
    const a = await boot({ preview: () => [{ area: '华东', fee: 100 }, { area: '西北', fee: 5 }] });
    expect(await a.e.run('reconcile', { widget: 'w', sql: 'select 1' })).toMatchObject({ ok: false, onlyRef: ['西北'], onlyBoard: ['华南'] });
    const b = await boot({ preview: () => [{ fee: 300 }] });
    expect(await b.e.run('reconcile', { widget: 'w', sql: 'select 1' })).toMatchObject({ ok: true, by: [] });
    const c = await boot({ preview: () => [{ area: '华东', rate: 0.01 }, { area: '华南', rate: 0.01 }] }, { measures: ['rate'] });
    expect((await c.e.run('reconcile', { widget: 'w', sql: 'select 1' })).ok).toBe(true);
  });
  test('列对不上、没写组件、不能执行 SQL 时，说清楚怎么改', async () => {
    const { e } = await boot({ preview: () => [{ x: 1, y: 2, z: 3 }, { x: 2, y: 3, z: 3 }] });
    await expect(e.run('reconcile', { widget: 'w', sql: 'select 1' })).rejects.toThrow(/用 AS 写成 area、fee/);
    await expect(e.run('reconcile', { sql: 'select 1' })).rejects.toThrow(/要写 widget/);
    await expect((await boot({})).e.run('reconcile', { widget: 'w', sql: 'select 1' })).rejects.toThrow(/不能执行参考 SQL/);
  });
});

describe('没有参考 SQL', () => {
  test('分组相加和总数比：能相加的一致；其实不能相加的指标查得出来', async () => {
    expect(await (await boot({})).e.run('reconcile')).toMatchObject({ ok: true, note: expect.stringContaining('没有登记参考口径') });
    const r = await (await boot({}, { measures: ['fee', 'uv'], type: 'cross' })).e.run('reconcile');
    expect(r.items[0]).toMatchObject({ ok: false, diffs: [{ measure: '客户数', board: 100, ref: 80 }], note: expect.stringContaining('distinct') });
  });
  test('表上登记了口径时，套上组件的条件算一遍', async () => {
    const { e, sqls } = await boot({ metrics: [{ name: '佣金', sql: 'SUM(fee_amt)' }], preview: () => [{ v: 301 }] }, { filters: [{ field: 'area', values: ['华东', '华南'] }] });
    const r = await e.run('reconcile', { widget: 'w' });
    expect(r.items[0]).toMatchObject({ ok: false, by: '登记的口径', diffs: [{ measure: '佣金', board: 300, ref: 301 }] });
    expect(sqls[0]).toMatch(/^SELECT SUM\(fee_amt\) AS v\nFROM dw\.a\nWHERE dt BETWEEN[\s\S]+area_cd IN/);
  });
});
