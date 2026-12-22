// 组件这一层的合计、累计、同环比：和直接写 SQL 查出来的数一致。
import { describe, expect, test } from 'vitest';
import { createEngine, type Dataset, type Row, type WidgetDef } from '@anbi/core';
import { createDataService, QueryError, type DataServiceOptions } from '@anbi/server';
import { seedConfig } from '../server/seed';
import { createMockExecute, createMockSource, FUND_TABLE, TABLE } from '../server/mock-warehouse';

const end = new Date(2026, 3, 18), run = createMockExecute({ end }), one = async (sql: string) => (await run(sql))[0]?.v as number;
const boot = () => createEngine({ config: seedConfig, source: createMockSource(seedConfig.datasets, { end }), settings: { controls: ['date'] } }, 'overview');
const near = (a: number | null, b: number | null, at = '') => { if (a == null || b == null) expect(a ?? null, at).toBe(b ?? null); else expect(Math.abs(a - b), `${at}：${a}，应为 ${b}`).toBeLessThanOrEqual(Math.max(1, Math.abs(b)) * 1e-9); };
const amt = (from: string, to: string, more = '') => one(`SELECT SUM(amount) AS v FROM ${TABLE} WHERE stat_date BETWEEN '${from}' AND '${to}'${more}`);
const w = (x: Partial<WidgetDef>): WidgetDef => ({ id: 'x', type: 'bar', title: 't', w: 6, dims: ['month'], measures: ['amount'], ...x });

describe('累计', () => {
  test('从月中开始按月看：年累计从 1 月 1 日算起，月累计从当月 1 日算起，近 3 期包含完整的前几个月', async () => {
    const e = await boot(), d = await e.widgetData(w({ range: { from: '2026-02-15', to: '2026-04-10' }, calc: [{ fn: 'ytd' }, { fn: 'mtd' }, { fn: 'roll', n: 3 }] }));
    const at = (m: string) => d.rows.find(r => r.month === m)!;
    near(at('2026-02')['amount:ytd'], await amt('2026-01-01', '2026-02-28'), '2 月年累计');
    near(at('2026-02').amount, await amt('2026-02-15', '2026-02-28'), '2 月本期');
    near(at('2026-02')['amount:mtd'], await amt('2026-02-01', '2026-02-28'), '2 月月累计');
    near(at('2026-02')['amount:roll'], await amt('2025-12-01', '2026-02-28'), '2 月近 3 期');
    near(at('2026-04')['amount:ytd'], await amt('2026-01-01', '2026-04-10'), '4 月年累计');
    near(at('2026-04')['amount:mtd'], await amt('2026-04-01', '2026-04-10'), '4 月月累计');
  });
  test('按周看：跨年、跨月的那一周只算新的一年、新的一月', async () => {
    const e = await boot(), d = await e.widgetData(w({ dims: ['week'], range: { from: '2025-12-15', to: '2026-02-08' }, calc: [{ fn: 'ytd' }, { fn: 'mtd' }] })), at = (x: string) => d.rows.find(r => r.week === x)!;
    near(at('2025-12-22')['amount:ytd'], await amt('2025-01-01', '2025-12-28'));
    near(at('2025-12-29')['amount:ytd'], await amt('2026-01-01', '2026-01-04'));
    near(at('2026-01-26')['amount:mtd'], await amt('2026-02-01', '2026-02-01'));
  });
  test('数据没有那么早：近 N 期凑不齐时不出数；趋势图和指标卡的年累计一致', async () => {
    const e = await boot(), d = await e.widgetData(w({ range: { from: '2023-12-01', to: '2024-04-30' }, calc: [{ fn: 'roll', n: 3 }] }));
    expect(d.rows.map(r => r['amount:roll'] == null)).toEqual([true, true, false, false, false]);
    const range = { from: '2026-03-01', to: '2026-04-18' }, k = await e.widgetData(w({ type: 'kpi', dims: undefined, range, calc: [{ fn: 'ytd' }] })), t = await e.widgetData(w({ type: 'trend', dims: undefined, grain: 'month', range, lastYear: false, calc: [{ fn: 'ytd' }] }));
    near(k.rows[0].ytd, await amt('2026-01-01', '2026-04-18')); near(t.rows.at(-1)!['amount:ytd'], k.rows[0].ytd);
  });
});

describe('合计、小计、其他、占比', () => {
  const range = { from: '2026-01-01', to: '2026-03-31' };
  test('交叉表：小计和总计都单独算，时点值、去重数、比率不会加错', async () => {
    const e = await boot(), d = await e.widgetData(w({ type: 'cross', dataset: 'fund', dims: ['company', 'branch'], cols: 'client_type', measures: ['equity', 'fee', 'risk'].filter(k => seedConfig.datasets.fund.measures[k]), subtotal: true, range }));
    const last = (await run(`SELECT MAX(stat_date) AS v FROM ${FUND_TABLE} WHERE stat_date <= '2026-03-31'`))[0].v as string, eq = (more = '') => one(`SELECT SUM(equity) AS v FROM ${FUND_TABLE} WHERE stat_date = '${last}'${more}`);
    near(d.foot!['合计|equity'], await eq()); near(d.foot!['自然人|equity'], await eq(" AND client_type = 'P'"));
    const sh = d.rows.find(r => r._sub && r.company === '上海分公司')!; near(sh['合计|equity'], await eq(" AND company_id = '31'"));
    near(d.foot!['合计|fee'], await one(`SELECT SUM(fee) AS v FROM ${FUND_TABLE} WHERE stat_date BETWEEN '2026-01-01' AND '2026-03-31'`));
  });
  test('前 N 项 + 其他 = 合计；占比加起来是 1；同比按同一段日期', async () => {
    const e = await boot(), d = await e.widgetData(w({ dims: ['province'], top: 5, other: true, range, calc: [{ fn: 'share' }, { fn: 'yoy' }] })), sum = (k: string) => d.rows.reduce((s, r) => s + (r[k] ?? 0), 0);
    expect(d.rows).toHaveLength(6);
    near(sum('amount'), await amt(range.from, range.to)); near(sum('amount:share'), 1);
    const p = d.rows[0].province, a = await amt(range.from, range.to, ` AND province = '${p}'`), b = await amt('2025-01-01', '2025-03-31', ` AND province = '${p}'`);
    near(d.rows[0]['amount:yoy'], (a - b) / b);
  });
  test('算好的去重数：粒度一致时原样显示；要合并多行、多天时不出数并说明原因', async () => {
    const e = await boot(), day = { from: '2026-03-31', to: '2026-03-31' }, ask = (x: Partial<WidgetDef>) => e.widgetData(w({ dataset: 'fund', measures: ['active_clients'], ...x }));
    const ok = await ask({ dims: ['branch'], range: day, filters: [{ field: 'client_type', values: ['自然人'] }] });
    expect(ok.rows.every(r => r.active_clients > 0)).toBe(true); expect(ok.notes).toBeUndefined();
    const no = await ask({ dims: ['branch'], range: day }); expect(no.rows.every(r => r.active_clients == null)).toBe(true); expect(no.notes!.join()).toContain('客户类型');
    const many = await ask({ dims: ['branch'], range, filters: [{ field: 'client_type', values: ['自然人'] }] }); expect(many.rows.every(r => r.active_clients == null)).toBe(true); expect(many.notes!.join()).toContain('多天');
    const avg = await ask({ dims: ['branch'], range, time: { active_clients: 'avg' }, filters: [{ field: 'client_type', values: ['自然人'] }] }); expect(avg.rows.every(r => r.active_clients > 0)).toBe(true);
  });
});

// ———— 查询服务：合并、取消、列类型、空字符串、报错 ————
const DS: Dataset = { id: 't', title: '测试集', owner: '示例负责人', table: 'dw.t', dateField: 'dt', dims: { a: { label: '甲' } }, measures: { x: { label: '成交额' }, y: { label: '笔数' }, u: { label: '客户数', agg: 'distinct', column: 'uid_bm' }, h: { label: '访客', agg: 'distinct', column: 'uid_hll' } } };
const R = { from: '2026-01-01', to: '2026-01-31' };
function service(execute: DataServiceOptions['execute'], o: Partial<DataServiceOptions> = {}) {
  const log: string[] = [], s = createDataService({ load: async () => ({ config: { menu: [], dashboards: {}, published: {}, datasets: { t: DS } }, meta: {}, revision: 1 }), subscribe: () => () => {} }, { execute: async (sql, c) => { log.push(sql); return execute(sql, c); }, ...o });
  return { s, log, main: () => log.filter(x => x.startsWith('SELECT\n')), user: (signal?: AbortSignal) => s.forUser({ id: 'u', name: 'u' }, signal) };
}
const cols = [{ Field: 'uid_bm', Type: 'bitmap' }, { Field: 'uid_hll', Type: 'hll' }], ask = (measures: string[], x: object = {}) => ({ dataset: 't', dims: [] as string[], measures, range: R, filters: [], ...x });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('查询服务', () => {
  test('去重列是 BITMAP / HLL 时自动换成对应的函数，明细显示个数', async () => {
    const x = service(async sql => (sql.startsWith('SHOW') ? cols : [{ u: 3, h: 4 }]));
    await x.user().query(ask(['u', 'h']));
    expect(x.main()[0]).toContain('BITMAP_UNION_COUNT(uid_bm) AS u'); expect(x.main()[0]).toContain('HLL_UNION_AGG(uid_hll) AS h');
    await x.user().query(ask(['u'], { time: { u: 'max' }, dims: ['month'] }));
    expect(x.main()[1]).toMatch(/MAX\(u\) AS u[\s\S]*BITMAP_UNION_COUNT\(uid_bm\) AS u/);
    await x.user().detail({ ...ask(['u']), dims: ['a'], offset: 0, limit: 10 });
    expect(x.log.at(-2)).toContain('BITMAP_COUNT(uid_bm) AS u');
    expect(x.log.filter(s => s.startsWith('SHOW'))).toHaveLength(1);
  });
  test('同时发来、只有指标不同的查询合并成一条；各自只拿到自己的指标；合并后出错时分开再查', async () => {
    const x = service(async () => [{ x: 1, y: 2 }]);
    const [a, b] = await Promise.all([x.user().query(ask(['x'], { widget: 'w1' })), x.user().query(ask(['y'], { widget: 'w2' })), x.user().query(ask(['x'], { filters: [{ field: 'a', values: ['1'] }] }))]);
    expect(x.main()).toHaveLength(2); expect(a.rows).toEqual([{ x: 1 }]); expect(b.rows).toEqual([{ y: 2 }]); expect(a.sql).not.toContain('SUM(y)');
    const bad = service(async sql => { if (sql.includes('SUM(y)')) throw new QueryError('no_column', '没有列', { column: 'y' }); return [{ x: 1 }]; });
    const [p, q] = await Promise.allSettled([bad.user().query(ask(['x'])), bad.user().query(ask(['y']))]);
    expect(p.status).toBe('fulfilled');
    expect((q as PromiseRejectedResult).reason.message).toBe('数据集「测试集」的字段「笔数」用到的列 y 在表 dw.t 里找不到了，可能是表结构改了。请联系数据集负责人 示例负责人处理');
  });
  test('取消：还有别人在等同一个结果时不停；都不等了才停，之后再查会重新执行', async () => {
    let stopped = 0;
    const x = service((_s, c) => new Promise((ok, no) => { const t = setTimeout(() => ok([{ x: 1 }]), 40); c.signal!.addEventListener('abort', () => { clearTimeout(t); stopped++; no(new QueryError('cancelled', '查询已取消')); }); }), { mergeMs: 0 });
    const a = new AbortController(), b = new AbortController(), pa = x.user(a.signal).query(ask(['x'])).catch(e => e.kind), pb = x.user(b.signal).query(ask(['x']));
    await wait(10); a.abort(); expect(await pa).toBe('cancelled'); expect((await pb).rows).toEqual([{ x: 1 }]); expect(stopped).toBe(0);
    const c = new AbortController(), pc = x.user(c.signal).query(ask(['y'])).catch(e => e.kind); await wait(10); c.abort(); expect(await pc).toBe('cancelled'); expect(stopped).toBe(1);
    const n = x.main().length; await x.user().query(ask(['y'])); expect(x.main().length).toBe(n + 1);
  });
  test('维度里既有 NULL 又有空字符串：合并成一个（空）；到了行数上限会说明', async () => {
    const rows: Row[] = [{ a: null, x: 1 }, { a: '', x: 2 }, { a: 'k', x: 3 }];
    const x = service(async sql => (sql.includes("NULLIF(a, '')") ? [{ a: null, x: 3 }, { a: 'k', x: 3 }] : rows));
    expect((await x.user().query(ask(['x'], { dims: ['a'] }))).rows).toEqual([{ a: '（空）', x: 3 }, { a: 'k', x: 3 }]);
    await x.user().query(ask(['x'], { dims: ['a'], filters: [{ field: 'a', values: ['（空）'] }] }));
    expect(x.main().at(-1)).toContain("(a = '' OR a IS NULL)");
    const y = service(async () => rows.slice(0, 2).map(r => ({ ...r, a: String(r.x) })), { maxRows: 2 });
    expect(Object.values((await y.user().query(ask(['x'], { dims: ['a'] }))).notes!).join()).toContain('只显示前 2 行');
    expect((await y.user().query(ask(['x'], { dims: ['a'], limit: 1 }))).notes).toBeUndefined();
  });
  test('数据截至取日期列的最大值：先只看最近的分区，没有才看全表；最早一天不重复查', async () => {
    const x = service(async sql => (sql.includes('MIN(dt)') ? [{ d: '2020-01-01' }] : sql.includes('WHERE') ? [{ d: null }] : [{ d: '2021-05-06' }]), { cacheTtl: 1 });
    expect(await x.user().dateRange('t')).toEqual({ from: '2020-01-01', to: '2021-05-06' });
    expect(x.log.filter(s => s.includes('MAX(dt)')).map(s => s.includes('WHERE dt >='))).toEqual([true, false]);
    await expect(service(async () => []).user().dateRange('t')).rejects.toThrow('没有查到数据，或者你没有权限看');
  });
});
