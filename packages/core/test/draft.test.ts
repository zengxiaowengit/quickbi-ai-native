// 选一张表（或写一条 SQL）自动生成数据集，以及血缘。
import { describe, expect, test } from 'vitest';
import { checkSql, createEngine, describeSql, draftDataset, lineage, type BIConfig, type Column, type DataSource, type TableMeta } from '../src';

const c = (name: string, type: string, label?: string, x: Partial<Column> = {}): Column => ({ name, type, ...(label && { label }), ...x });
const FUND: TableMeta = {
  name: 'ads.ads_branch_fund_d', title: '营业部资金日汇总', owner: '示例负责人', grain: '每天每个营业部每种客户类型一行', dateField: 'stat_date', partitions: ['stat_date'],
  columns: [
    c('stat_date', 'DATE', '统计日期'), c('company_id', 'VARCHAR(8)', '分公司编码', { dict: 'company' }), c('branch_id', 'VARCHAR(8)', '营业部编码', { dict: 'branch' }), c('client_type', 'VARCHAR(2)', '客户类型', { values: [{ value: 'P', label: '自然人' }, { value: 'G', label: '法人' }] }),
    c('equity', 'DECIMAL(18,2)', '客户权益', { unit: '元', comment: '日终权益' }), c('margin', 'DECIMAL(18,2)', '保证金占用', { unit: '元' }), c('net_deposit', 'DECIMAL(18,2)', '净入金', { unit: '元' }), c('new_clients', 'BIGINT', '新开户数', { unit: '户' }), c('total_clients', 'BIGINT', '客户数', { unit: '户' }),
    c('active_clients', 'BIGINT', '活跃客户数', { unit: '户', comment: '当日去重' }), c('active_bm', 'BITMAP', '活跃客户'), c('risk', 'DECIMAL(10,4)', '风险度'), c('fee_rate', 'DECIMAL(10,6)', '佣金率'), c('yield', 'DECIMAL(10,2)', '收益率', { unit: '%' }), c('etl_time', 'DATETIME', '装载时间'), c('ext', 'JSON', '扩展')
  ]
};

describe('选表生成数据集', () => {
  const { dataset: ds, notes } = draftDataset(FUND), say = notes.join('\n');
  test('维度：编码用字典、枚举换成名称、上下级、粒度', () => {
    expect(ds).toMatchObject({ id: 'branch_fund', title: '营业部资金日汇总', table: 'ads.ads_branch_fund_d', owner: '示例负责人', dateField: 'stat_date', grain: ['branch_id', 'client_type'] });
    expect(ds.dims.branch_id).toMatchObject({ dict: 'branch', parent: 'company_id' });
    expect(ds.dims.client_type).toMatchObject({ codes: { P: '自然人', G: '法人' }, values: ['自然人', '法人'] });
    expect(Object.keys(ds.dims)).toEqual(['company_id', 'branch_id', 'client_type']);
    expect(say).toContain('ext');
  });
  test('指标：发生额相加、时点值取期末、算好的去重数不能加、BITMAP 列去重计数', () => {
    expect(ds.measures.net_deposit.nature).toBeUndefined(); expect(ds.measures.new_clients.nature).toBeUndefined(); expect(ds.measures.new_clients.additive).toBeUndefined();
    expect(ds.measures.equity.nature).toBe('stock'); expect(ds.measures.margin.nature).toBe('stock'); expect(ds.measures.total_clients.nature).toBe('stock');
    expect(ds.measures.active_clients.additive).toBe(false);
    expect(ds.measures.active_bm).toMatchObject({ agg: 'distinct', sketch: 'bitmap' });
    expect(ds.measures.equity).toMatchObject({ unit: '元', desc: '日终权益' });
  });
  test('比率：同表有分子分母时改成公式；没有时原样保留，并提醒只在粒度内出数', () => {
    expect(ds.measures.risk).toEqual({ label: '风险度', ratio: ['margin', 'equity'], format: 'percent' });
    expect(say).toContain('“风险度”表里有算好的值，已经改成 保证金占用 ÷ 客户权益');
    expect(ds.measures.fee_rate).toMatchObject({ nature: 'rate', format: 'percent' }); expect(ds.measures.yield).toMatchObject({ nature: 'rate', unit: '%' }); expect(ds.measures.yield.format).toBeUndefined();
    expect(say).toContain('只有按营业部编码 × 客户类型看时才出数');
  });
  test('分子是算好的去重数：同表有 BITMAP 列就用它，没有就说明合并时不出数', () => {
    const t = (bm: boolean) => draftDataset({ name: 'ads.x_d', columns: [c('dt', 'DATE'), c('n', 'BIGINT', '客户总数'), c('a', 'BIGINT', '活跃客户数'), c('r', 'DOUBLE', '活跃率', { comment: '活跃客户数/客户总数' }), ...(bm ? [c('b', 'BITMAP', '活跃客户')] : [])] });
    expect(t(true).dataset.measures.r.ratio).toEqual(['b', 'n']); expect(t(false).dataset.measures.r.ratio).toEqual(['a', 'n']); expect(t(false).notes.join()).toContain('活跃客户数是算好的去重数，要合并时仍然不出数');
  });
  test('说明里写了算法、登记了参考 SQL 的比率也能认出来', () => {
    const t = (x: Partial<Column>, m?: TableMeta['metrics']) => draftDataset({ name: 'ads.x_d', columns: [c('dt', 'DATE'), c('amt', 'DOUBLE', '成交金额'), c('qty', 'BIGINT', '成交件数'), c('r', 'DOUBLE', '件均价', x)], ...(m && { metrics: m }) }).dataset.measures.r;
    expect(t({ comment: '成交金额/成交件数' }).ratio).toEqual(['amt', 'qty']); expect(t({ comment: 'amt ÷ qty' }).ratio).toEqual(['amt', 'qty']);
    expect(t({}, [{ name: '件均价', sql: 'SELECT SUM(amt) / NULLIF(SUM(qty), 0) FROM ads.x_d' }]).ratio).toEqual(['amt', 'qty']);
    expect(t({}).ratio).toBeUndefined();
  });
  test('平台登记的指标：去重、相除按登记的公式加，已有的补口径和单位；带其他条件的不照搬，提醒自己加', () => {
    const sql = (x: string, w = '') => `SELECT ${x} FROM default_catalog.dwd.x_d WHERE dt BETWEEN :from AND :to${w}`;
    const { dataset, notes } = draftDataset({ name: 'dwd.x_d', columns: [c('dt', 'DATE'), c('client_id', 'BIGINT', '客户号'), c('fee', 'DOUBLE', '手续费'), c('amt', 'DOUBLE', '成交额')], metrics: [
      { name: '成交客户数', unit: '户', desc: '去重', sql: sql('COUNT(DISTINCT client_id)') }, { name: '费率', unit: '%', desc: '先汇总再相除', sql: sql('SUM(fee) / NULLIF(SUM(amt), 0)') }, { name: '手续费', desc: '不含返还', sql: 'SUM(fee)' },
      { name: '法人成交额', sql: sql('SUM(amt)', " AND kind = '法人'") }, { name: '户均', sql: sql('SUM(amt) / COUNT(DISTINCT client_id)') }
    ] });
    expect(dataset.measures).toEqual({
      fee: { label: '手续费', desc: '不含返还' }, amt: { label: '成交额' }, client_cnt: { label: '成交客户数', agg: 'distinct', column: 'client_id', decimals: 0, unit: '户', desc: '去重' }, fee_per_amt: { label: '费率', ratio: ['fee', 'amt'], format: 'percent', desc: '先汇总再相除' }
    });
    expect(notes.join('\n')).toContain('口径按平台登记的带进来：成交客户数、费率（手续费 ÷ 成交额）、手续费'); expect(notes.join('\n')).toContain('平台登记了 法人成交额、户均，公式不能直接照搬');
  });
  test('按月的表、实时表、只有时间列的表、没有日期的表', () => {
    const m = draftDataset({ name: 'ads.income_m', columns: [c('month', 'DATE', '月份'), c('income', 'DOUBLE', '收入')] }).dataset;
    expect(m).toMatchObject({ dateField: 'month', timeGrain: 'month', id: 'income' });
    const r = draftDataset({ name: 'rt.rt_trade_1m', realtime: true, columns: [c('d', 'DATE'), c('t', 'DATETIME'), c('lots', 'BIGINT', '成交手数')] }).dataset;
    expect(r).toMatchObject({ realtime: true, timeField: 't' }); expect(r.timeGrain).toBeUndefined();
    const s = draftDataset({ name: 'dwd.dwd_order', columns: [c('pay_ts', 'DATETIME', '支付时间'), c('order_id', 'BIGINT', '订单编号'), c('client_id', 'BIGINT', '客户号'), c('day', 'INT', '天数'), c('amt', 'DOUBLE', '金额')] }).dataset;
    expect(s.sql).toContain('CAST(pay_ts AS DATE) AS stat_date'); expect(s.dateField).toBe('stat_date');
    expect(s.measures.client_cnt).toMatchObject({ label: '客户数', agg: 'distinct', column: 'client_id' }); expect(s.measures.order_cnt.label).toBe('订单数');
    expect(s.measures.day_).toMatchObject({ column: 'day' });
    expect(() => draftDataset({ name: 'dim.dim_branch', columns: [c('id', 'INT')] })).toThrow('没有日期列');
  });
  test('重名、超长、没有指标都能生成合规的定义', () => {
    const { dataset } = draftDataset({ name: 'ads.a', title: '很'.repeat(50), columns: [c('dt', 'DATE'), c('a', 'VARCHAR(8)', '名'.repeat(30)), c('b', 'VARCHAR(8)', '名'.repeat(30)), c('is_vip', 'TINYINT', '是否会员')] });
    expect(new Set(Object.values(dataset.dims).map(d => d.label)).size).toBe(3); expect(dataset.dims.is_vip.codes).toEqual({ 0: '否', 1: '是' }); expect(Object.keys(dataset.measures)).toEqual(['row_cnt']);
  });
});

describe('写 SQL 生成数据集', () => {
  const SQL = 'SELECT f.stat_date, f.branch_id, SUM(f.equity) AS eq, COUNT(DISTINCT f.client_type) AS kinds, SUM(f.equity) - 1 AS odd FROM ads.ads_branch_fund_d f GROUP BY 1, 2';
  const cols = [c('stat_date', 'DATE'), c('branch_id', 'VARCHAR'), c('eq', 'VARCHAR'), c('kinds', 'DOUBLE'), c('odd', 'DOUBLE')];
  test('中文名、单位、编码从引用的表带过来；带不出来的列在 notes 里', () => {
    const { meta, lost } = describeSql(SQL, cols, [FUND]), { dataset, notes } = draftDataset(meta, { sql: SQL, lost });
    expect(lost).toEqual(['odd']);
    expect(dataset).toMatchObject({ sql: SQL, id: 'branch_fund_sql', dateField: 'stat_date', owner: '示例负责人', dims: { branch_id: { label: '营业部编码', dict: 'branch' } }, measures: { eq: { label: '客户权益', nature: 'stock', unit: '元' }, kinds: { additive: false } } });
    expect(dataset.table).toBeUndefined(); expect(notes.join('\n')).toContain('没有找到说明，名称、单位和数值性质请自己补：odd');
    expect(() => draftDataset(describeSql('SELECT f.branch_id FROM ads.ads_branch_fund_d f', [cols[1]], [FUND]).meta, { sql: 'x', lost: [] })).toThrow('要输出一个 DATE 类型的日期列');
  });
  test('汇总过的 SQL：分组的列就是粒度，去重数按粒度看时能出数', () => {
    const q = 'SELECT f.stat_date, f.branch_id, COUNT(DISTINCT f.client_type) AS kinds FROM ads.ads_branch_fund_d f GROUP BY 1, 2', { meta, lost } = describeSql(q, [cols[0], cols[1], cols[3]], [FUND]), { dataset, notes } = draftDataset(meta, { sql: q, lost });
    expect(dataset.grain).toEqual(['branch_id']); expect(notes.join()).not.toContain('请选好表的粒度');
    expect(describeSql('SELECT f.stat_date, f.branch_id FROM ads.ads_branch_fund_d f', cols.slice(0, 2), [FUND]).meta.keys).toBeUndefined();
  });
  test('命令：表和 SQL 二选一；先检查 SQL 再预览；引用的表没有登记时照样能建', async () => {
    const asked: string[] = [], source = { table: async (n: string) => { asked.push(n); if (n !== FUND.name) throw new Error('没有登记'); return FUND; }, preview: async () => ({ columns: cols, rows: [{}], sql: '' }) } as unknown as DataSource;
    const e = await createEngine({ config: { menu: [], dashboards: {}, published: {}, datasets: {} }, source });
    expect((await e.run('draft_dataset', { table: FUND.name })).dataset.id).toBe('branch_fund');
    expect((await e.run('draft_dataset', { sql: SQL })).dataset.sql).toBe(SQL);
    await expect(e.run('draft_dataset', {})).rejects.toThrow('给其中一个'); await expect(e.run('draft_dataset', { table: 'a.b', sql: SQL })).rejects.toThrow('给其中一个');
    asked.length = 0; await expect(e.run('draft_dataset', { sql: 'DELETE FROM a.b' })).rejects.toThrow(); expect(asked).toEqual([]);
    const r = await e.run('draft_dataset', { sql: SQL.replaceAll('ads.ads_branch_fund_d', 'ads.other') }); expect(r.notes.join()).toContain('branch_id');
  });
});

describe('血缘', () => {
  const conf: BIConfig = {
    menu: [], datasets: {
      f: { id: 'f', title: '资金', owner: '甲', table: 'ads.fund_d', dateField: 'dt', dims: { branch: { label: '营业部', column: 'branch_id' }, kind: { label: '类型' } }, measures: { fee: { label: '手续费' }, eq: { label: '权益', column: 'equity' }, rate: { label: '费率', ratio: ['fee', 'eq'] } } },
      s: { id: 's', title: 'SQL 集', sql: 'SELECT a.dt, b.name AS nm, SUM(a.fee) AS fee, a.x + b.y AS mix FROM ads.fund_d a JOIN dim.branch AS b ON a.id = b.id GROUP BY 1, 2', dateField: 'dt', dims: { nm: { label: '名称' } }, measures: { fee: { label: '手续费' }, mix: { label: '混合' } } }
    },
    dashboards: { a: { title: '看板甲', dataset: 'f', controls: ['date', 'branch'], widgets: [{ id: 'w1', type: 'bar', title: '费率', w: 6, dims: ['kind'], measures: ['rate'] }, { id: 'w2', type: 'kpi', title: '权益', w: 6, measures: ['eq'] }] }, b: { title: '草稿乙', dataset: 's', controls: [], widgets: [{ id: 'w', type: 'bar', title: '图', w: 6, dims: ['nm'], measures: ['fee'] }] } },
    published: {}
  };
  conf.published.a = conf.dashboards.a;
  test('改一列影响哪些图：公式里用到的也算，查询条件也算', () => {
    const [t] = lineage(conf, { table: 'ads.fund_d', column: 'fee' }).tables, f = t.datasets.find(d => d.id === 'f')!;
    expect(f).toMatchObject({ owner: '甲', level: 'column', fields: [{ column: 'fee', key: 'fee', label: '手续费', kind: 'measure' }], boards: [{ id: 'a', published: true, widgets: [{ id: 'w1', fields: ['fee', 'rate'] }], controls: [] }] });
    expect(lineage(conf, { table: 'ads.fund_d', column: 'branch_id' }).tables[0].datasets.find(d => d.id === 'f')!.boards[0]).toMatchObject({ widgets: [], controls: [{ id: 'branch', label: '营业部' }] });
    expect(lineage(conf, { table: 'ads.fund_d', column: 'dt', dataset: 'f' }).tables[0].datasets[0].boards[0].widgets).toHaveLength(2);
  });
  test('SQL 数据集：能确定的列到字段，确定不了的只到表；没发布的标出来', () => {
    const l = lineage(conf, { dataset: 's' }); expect(l.version).toBe(1); expect(l.tables.map(t => t.table)).toEqual(['ads.fund_d', 'dim.branch']);
    const at = (t: number) => Object.fromEntries(l.tables[t].datasets[0].fields.map(f => [f.key, f.column]));
    expect(at(0)).toEqual({ date: 'dt', fee: 'fee', mix: null }); expect(at(1)).toEqual({ nm: 'name', mix: null });
    expect(l.tables[0].datasets[0]).toMatchObject({ level: 'table', boards: [{ id: 'b', published: false }] });
  });
  test('从 SQL 里认出输出列的来源', () => {
    expect(checkSql('SELECT t.a, b AS c, COUNT(DISTINCT uid) AS n, a + b AS s FROM dw.t').from).toEqual({ a: { table: 'dw.t', column: 'a' }, c: { table: 'dw.t', column: 'b' }, n: { table: 'dw.t', column: 'uid', fn: 'count distinct' } });
    expect(checkSql('SELECT x.a, y.b FROM (SELECT a FROM dw.t) x JOIN dw.u y ON x.a = y.a').from).toEqual({ b: { table: 'dw.u', column: 'b' } });
    expect(checkSql('WITH q AS (SELECT a FROM dw.t) SELECT a FROM q').from).toEqual({});
    expect(checkSql('SELECT a FROM dw.t UNION ALL SELECT a FROM dw.u').from).toEqual({});
  });
});
