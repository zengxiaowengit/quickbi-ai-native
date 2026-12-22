// 看板检查：每条规则一个用例，能自动改的改完就不再报；fix_dashboard 一次改完、一次撤销。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, createEngine, createMemoryStore, RULES, type BIConfig, type Dashboard, type Dataset, type DataSource, type Problem, type WidgetDef } from '../src';

const many = Array.from({ length: 40 }, (_, i) => `城市${i + 1}`), few = ['华东', '华南'];
const A: Dataset = {
  id: 'a', title: '成交', table: 'dw.a', dateField: 'dt',
  dims: { area: { label: '区域', values: few }, city: { label: '城市' }, kind: { label: '类型', values: Array.from({ length: 8 }, (_, i) => `类${i + 1}`) }, cust_no: { label: 'cust_no' } },
  measures: { fee: { label: '佣金', unit: '元' }, amt: { label: '成交额', unit: '元' }, rate: { label: '佣金率', format: 'percent', ratio: ['fee', 'amt'] }, bad: { label: '转化率', format: 'percent', column: 'bad' }, uv: { label: '客户数', unit: '人', additive: false }, equity: { label: '总资产', unit: '元', nature: 'stock' }, plan: { label: '佣金目标', unit: '元' }, times: { label: '次数' } }
};
const B: Dataset = { id: 'b', title: '财务', table: 'dw.b', dateField: 'dt', dims: { region: { label: '区域', values: few } }, measures: { fee: { label: '佣金', unit: '万元' } } };
const L: Dataset = { id: 'l', title: '实时', table: 'dw.l', dateField: 'dt', timeField: 'ts', realtime: true, dims: { area: { label: '区域', values: few } }, measures: { fee: { label: '佣金', unit: '元' } } };
const SETS: Record<string, Dataset> = { a: A, b: B, l: L };
let blank = false;
const source: DataSource = {
  async dateRange() { return { from: '2026-01-01', to: '2026-03-31' }; },
  async values(ds, k) { return SETS[ds].dims[k]?.values ?? many; },
  async query(q) {
    if (blank) return { rows: [] };
    if (q.filters.some(f => f.values?.includes('坏'))) throw new Error('Unknown column');
    const vals = (k: string) => (k === 'city' ? many : /^(day|week|month|hour)$/.test(k) ? ['2026-03-30', '2026-03-31'].filter(x => x >= q.range.from) : SETS[q.dataset].dims[k]?.values ?? few);
    const rows = q.dims.reduce<Record<string, unknown>[]>((acc, k) => acc.flatMap(r => vals(k).map(v => ({ ...r, [k]: v }))), [{}]);
    return { rows: rows.slice(0, q.limit ?? 1e4).map((r, i) => ({ ...r, ...Object.fromEntries(q.measures.map(m => [m, m === 'bad' ? 56 : 100 + i])) })) };
  },
  async detail() { return { rows: [], total: 0 }; }
};
const W = (id: string, o: Partial<WidgetDef> = {}): WidgetDef => ({ id, type: 'bar', title: `图${id}`, w: 6, dims: ['area'], measures: ['fee'], ...o });
const boot = async (widgets: WidgetDef[], o: Partial<Dashboard> = {}, more: Record<string, Dashboard> = {}) => {
  const d: Dashboard = { title: '看板', dataset: 'a', widgets, ...o }, conf: BIConfig = { menu: [{ id: 'm', title: '目录', items: ['d', ...Object.keys(more)] }], dashboards: { d, ...more }, datasets: SETS, published: { d: structuredClone(d) } };
  return createEngine({ store: createMemoryStore(conf, { types: builtinWidgets }), source, draft: true });
};
const run = async (e: Awaited<ReturnType<typeof boot>>) => (await e.run('check_dashboard')).problems as Problem[];
const pair = (a: Partial<WidgetDef>, b: Partial<WidgetDef> = {}) => [W('1', a), W('2', { dims: ['kind'], measures: ['amt'], ...b })];

/** 规则 → 有这个问题的看板。fixed 为 true 表示执行给出的命令后就不再报 */
const CASES: Record<string, { ws: WidgetDef[]; board?: Partial<Dashboard>; more?: Record<string, Dashboard>; level: Problem['level']; fixed?: boolean; text?: RegExp }> = {
  query: { ws: pair({ filters: [{ field: 'area', values: ['坏'] }] }), level: 'error', text: /Unknown column/ },
  notes: { ws: pair({ measures: ['fee', 'uv'], type: 'cross' }), level: 'warn', fixed: true, text: /客户数/ },
  scale: { ws: pair({ measures: ['bad'] }), level: 'warn' },
  'goal-none': { ws: pair({ type: 'goal' }), level: 'warn', fixed: true },
  crowded: { ws: pair({ dims: ['city'] }), level: 'warn', fixed: true, text: /40 个类别/ },
  slices: { ws: pair({ type: 'pie', dims: ['kind'], style: { labels: true } }), level: 'tip', fixed: true },
  lines: { ws: pair({ type: 'trend', dims: undefined, series: 'kind', style: { smooth: true } }), level: 'tip', fixed: true },
  steps: { ws: pair({ type: 'funnel', dims: ['kind'], measures: ['amt'] }), level: 'tip', text: /“类2”比上一步“类1”/ },
  'one-point': { ws: pair({ type: 'trend', dims: undefined, range: { preset: 'last1' }, grain: 'day' }), level: 'tip', fixed: true },
  axis: { ws: pair({ style: { axis: { min: 50 } } }), level: 'warn', fixed: true },
  height: { ws: pair({ h: 120 }), level: 'warn', fixed: true },
  narrow: { ws: [W('1', { type: 'cross', w: 4, dims: ['area', 'kind'], measures: ['fee', 'amt', 'rate'] }), W('2', { w: 8, dims: ['kind'] })], level: 'tip' },
  'title-long': { ws: [W('1', { w: 2, title: '各区域今年以来实收佣金的完整对比情况' }), W('2', { w: 10, dims: ['kind'] })], level: 'tip' },
  'title-same': { ws: pair({ title: '佣金' }, { title: '佣金' }), level: 'tip' },
  copy: { ws: [W('1'), W('2'), W('3', { dims: ['kind'], w: 12 })], level: 'warn', fixed: true },
  conflict: { ws: pair({}, { dataset: 'b', dims: ['region'], measures: ['fee'] }), level: 'warn', fixed: true, text: /两种口径/ },
  'time-name': { ws: pair({ measures: ['equity'], time: { equity: 'avg' } }), level: 'tip', fixed: true, text: /日均/ },
  label: { ws: pair({ dims: ['cust_no'], top: 5 }), level: 'tip' },
  unit: { ws: pair({ measures: ['times'] }), level: 'tip' },
  colors: { ws: pair({ style: { colors: { 类1: 1 } }, dims: ['kind'] }, { style: { colors: { 类1: 3 } } }), level: 'tip', fixed: true },
  'text-token': { ws: [W('1', { type: 'text', w: 12, dims: undefined, measures: undefined, text: '本期 {{佣金}}，同比 {{佣金:yoy}}' })], level: 'warn', fixed: true },
  'text-number': { ws: [W('1', { type: 'text', w: 12, dims: undefined, measures: undefined, text: '佣金同比增长 12.5%，来自 {{fee}}' })], level: 'tip' },
  'no-date': { ws: pair({}), board: { controls: ['area'] }, level: 'tip', fixed: true },
  filter: { ws: pair({}, { dataset: 'b', dims: ['region'], measures: ['fee'], style: { names: { fee: '财务佣金' } } }), board: { controls: ['date', 'area'] }, level: 'warn', fixed: true },
  site: { ws: pair({ href: 'https://no.example.com/{area}' }), level: 'error' },
  jump: { ws: pair({ jump: 'x' }), more: { x: { title: '没发布的', dataset: 'a', widgets: [] } }, level: 'warn' },
  live: { ws: [W('1', { w: 12 })], board: { dataset: 'l' }, level: 'tip', fixed: true },
  gap: { ws: [W('1', { w: 5 })], level: 'tip', fixed: true },
  overlap: { ws: [W('1', { x: 0, y: 0 }), W('2', { x: 1, y: 40, dims: ['kind'] })], board: { canvas: 'free' }, level: 'warn' },
  tall: { ws: Array.from({ length: 9 }, (_, i) => W(`${i}`, { w: 12, filters: [{ field: 'city', values: [many[i]] }] })), level: 'tip' },
  'empty-tab': { ws: [W('1', { w: 12, tab: 'x' })], board: { tabs: [{ id: 'x', title: '分析' }, { id: 'y', title: '明细' }] }, level: 'warn', fixed: true },
  none: { ws: [], level: 'warn' }
};

describe('检查规则', () => {
  test('没有问题的看板不误报', async () => { expect(await run(await boot(pair({})))).toEqual([]); });
  test.each(Object.entries(CASES))('%s', async (rule, c) => {
    const e = await boot(c.ws, c.board, c.more), ps = await run(e), p = ps.find(x => x.rule === rule);
    expect(p, JSON.stringify(ps)).toMatchObject({ level: c.level, how: expect.any(String), ...(rule === 'unit' && { dataset: 'a' }) });
    if (c.text) expect(p!.text).toMatch(c.text);
    expect(!!p!.fix).toBe(!!c.fixed);
    if (!c.fixed) return;
    expect(p!.fix!.label).toBeTruthy();
    await e.run(p!.fix!.command, p!.fix!.args);
    expect((await run(e)).map(x => x.rule)).not.toContain(rule);
  });
  test('没有数据', async () => { blank = true; try { expect((await run(await boot(pair({})))).map(p => p.rule)).toEqual(['empty', 'empty']); } finally { blank = false; } });
  test('每条规则都有用例', () => { expect(Object.keys(RULES).filter(k => k !== 'empty' && !CASES[k])).toEqual([]); });
  test('随口说到的数字、缩写的字段名、故意叠放的文字不误报', async () => {
    const t = (text: string) => W('t', { type: 'text', w: 12, dims: undefined, measures: undefined, text });
    expect(await run(await boot([t('单笔 50 万以上算大额，按 T+1 统计'), ...pair({})]))).toEqual([]);
    expect(await run(await boot([W('1', { x: 0, y: 0, w: 12 }), { ...t('说明'), x: 1, y: 10, w: 3 }], { canvas: 'free' }))).toEqual([]);
  });
});

describe('fix_dashboard', () => {
  test('一次改完，返回改了什么、还剩什么；一次撤销全部退回', async () => {
    const e = await boot([W('1', { dims: ['city'] }), W('2', { dims: ['city'] }), W('3', { measures: ['times'], w: 5 })]), before = structuredClone(e.conf.dashboards.d), n = e.undoStack.length;
    const r = await e.run('fix_dashboard');
    expect(r.fixed.map((x: Problem) => x.rule)).toEqual(expect.arrayContaining(['crowded', 'copy', 'gap']));
    expect(r.left.map((x: Problem) => x.rule)).toEqual(['unit']);
    expect(e.undoStack.length).toBe(n + 1);
    await e.run('undo');
    expect(e.conf.dashboards.d).toEqual(before);
  });
  test('只改指定的规则；没有能改的时说明', async () => {
    const e = await boot([W('1', { dims: ['city'], w: 5 })]);
    expect((await e.run('fix_dashboard', { rules: ['gap'] })).fixed.map((x: Problem) => x.rule)).toEqual(['gap']);
    expect(e.widget('1').top).toBeUndefined();
    expect((await e.run('fix_dashboard', { rules: ['unit'] })).note).toMatch(/没有能自动改/);
    await expect(e.run('fix_dashboard', { rules: ['x'] })).rejects.toThrow();
  });
});
