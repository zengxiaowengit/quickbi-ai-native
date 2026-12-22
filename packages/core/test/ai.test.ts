// 给 AI 用的内容：工具清单、组件说明、模板在各种数据集上都能用、文字组件里的日期。
import { describe, expect, test } from 'vitest';
import {
  builtinWidgets, checkConfig, createEngine, createMemoryStore, fromTemplate, sampleWidget, TEMPLATES,
  type BIConfig, type Dashboard, type Dataset, type DataSource, type TemplateId, type WidgetDef
} from '../src';

const base = { table: 'dw.t', dateField: 'dt' };
/** 几种典型的数据集：层级加比率和目标、实时加时点值、按月、只有算好的比率、没有维度 */
const SETS: Record<string, Dataset> = {
  trade: {
    ...base, id: 'trade', title: '成交', dims: { area: { label: '区域', values: ['华东', '华南', '华北'] }, branch: { label: '营业部', parent: 'area' }, kind: { label: '客户类型', values: ['个人', '机构'] }, stock: { label: '证券' } },
    measures: { fee: { label: '佣金', unit: '元', desc: '实收佣金' }, plan: { label: '佣金目标', unit: '元' }, amt: { label: '成交额', unit: '元' }, rate: { label: '佣金率', format: 'percent', ratio: ['fee', 'amt'] }, users: { label: '交易客户数', unit: '人', agg: 'distinct', column: 'cust_id' } }
  },
  live: { ...base, id: 'live', title: '实时资产', realtime: true, timeField: 'ts', dims: { kind: { label: '客户类型', values: ['个人', '机构'] }, branch: { label: '营业部' } }, measures: { equity: { label: '总资产', unit: '元', nature: 'stock' }, net: { label: '净流入', unit: '元' } } },
  month: { ...base, id: 'month', title: '月度考核', timeGrain: 'month', dims: { branch: { label: '营业部' } }, measures: { score: { label: '收入', unit: '元' } } },
  flat: { ...base, id: 'flat', title: '全国日汇总', dims: {}, measures: { pv: { label: '访问量', unit: '次' }, uv: { label: '访客数', unit: '人', additive: false } } }
};
const conf = (ds: Dataset, d: Partial<Dashboard>): BIConfig => ({ menu: [{ id: 'm', title: '目录', items: ['d'] }], dashboards: { d: { title: '看板', dataset: ds.id, widgets: [], ...d } }, datasets: { [ds.id]: ds }, published: {} });
const source: DataSource = {
  async dateRange() { return { from: '2025-01-01', to: '2026-03-31' }; },
  async values(ds, k) { return SETS[ds].dims[k]?.values ?? ['甲', '乙', '丙']; },
  async query(q) {
    const vals = (k: string) => (k === 'month' ? ['2026-02', '2026-03'] : k === 'hour' ? ['2026-03-31 09:00', '2026-03-31 10:00'] : /day|week|quarter|year/.test(k) ? ['2026-03-30', '2026-03-31'] : SETS[q.dataset].dims[k]?.values ?? ['甲', '乙', '丙']);
    const rows = q.dims.reduce<Record<string, unknown>[]>((acc, k) => acc.flatMap(r => vals(k).map(v => ({ ...r, [k]: v }))), [{}]);
    return { rows: rows.map((r, i) => ({ ...r, ...Object.fromEntries(q.measures.map(m => [m, 100 + i])) })) };
  },
  async detail(q) { return { rows: [Object.fromEntries([...q.dims.map(k => [k, '2026-03-31']), ...q.measures.map(m => [m, 1])])], total: 1 }; }
};
const boot = (ds: Dataset, widgets: WidgetDef[] = [], o: Partial<Dashboard> = {}) => createEngine({ store: createMemoryStore(conf(ds, { widgets, ...o }), { types: builtinWidgets }), source });

describe('模板', () => {
  for (const ds of Object.values(SETS)) test.each(Object.keys(TEMPLATES) as TemplateId[])(`${ds.title}用模板 %s：能通过校验，检查不出问题`, async id => {
    const t = fromTemplate(id, ds);
    expect(() => checkConfig(conf(ds, t), builtinWidgets)).not.toThrow();
    expect(t.widgets[0]).toMatchObject({ type: 'text', style: { look: 'banner' } });
    expect(t.widgets.some(w => w.type === 'kpi')).toBe(true);
    expect(t.refresh).toBe(ds.realtime ? 60 : undefined);
    const e = await boot(ds, t.widgets, t);
    expect((await e.run('check_dashboard')).problems).toEqual([]);
  });
  test('新建看板用模板时，自动刷新也带上；用不能相加的指标时不画构成图', async () => {
    const e = await boot(SETS.live);
    await e.run('create_dashboard', { id: 'n', title: '实时', template: 'overview' });
    expect(e.conf.dashboards.n.refresh).toBe(60);
    expect(fromTemplate('overview', SETS.flat).widgets.flatMap(w => w.measures ?? [])).not.toContain('uv');
  });
});

describe('组件说明', () => {
  test('每种类型都有说明；给出的例子都能通过校验', async () => {
    const e = await boot(SETS.trade), r = await e.run('describe_widget', { types: Object.keys(builtinWidgets) });
    for (const type of Object.keys(builtinWidgets)) {
      expect(r.types[type].needs, type).toBeTruthy();
      for (const ds of Object.values(SETS)) {
        const w = sampleWidget(type, ds);
        if (w && type !== 'web') expect(() => checkConfig(conf(ds, { widgets: [{ ...w, id: 'x' } as WidgetDef] }), builtinWidgets), `${ds.id} ${type}`).not.toThrow();
      }
      if (type !== 'funnel') expect(r.types[type].example, type).toBeTruthy();
    }
    expect(r.types.stack.needs).toMatch(/必须有 series/);
    expect(Object.keys(r.types.bar.style)).toEqual(expect.arrayContaining(['labels', 'legend', 'ref', 'colors']));
    expect(r.types.cross.calc).toMatch(/share、cum、rank、yoy、pop/);
    expect(r.types.cross.props).toHaveProperty('cols');
    expect(r.types.bar.props).not.toHaveProperty('cols');
    expect(r.common).toHaveProperty('filters');
  });
  test('不传类型时列出全部类型；写错类型时告诉有哪些；字段不够画的说明原因', async () => {
    const e = await boot(SETS.flat);
    expect(Object.keys((await e.run('describe_widget')).types)).toEqual(Object.keys(builtinWidgets));
    await expect(e.run('describe_widget', { types: ['line'] })).rejects.toThrow(/没有组件类型 line。可用：.*trend/);
    expect((await e.run('describe_widget', { types: ['pie'] })).types.pie).toMatchObject({ example: null, why: expect.stringContaining('不够画') });
  });
});

describe('读取命令少返回用不上的', () => {
  const W = (id: string): WidgetDef => ({ id, type: 'bar', title: `图 ${id}`, w: 6, dims: ['area'], measures: ['fee'] });
  test('get_state 只要几个组件时，其余只给名称', async () => {
    const r = await (await boot(SETS.trade, [W('a'), W('b')])).run('get_state', { widgets: ['a'] });
    expect(r.widgets.map((w: WidgetDef) => w.id)).toEqual(['a']);
    expect(r.others).toEqual(['b:bar:图 b']);
  });
  test('list_dashboards 按标题、说明、组件名找', async () => {
    const e = await boot(SETS.trade, [W('a')]);
    expect((await e.run('list_dashboards', { q: '图 a' })).folders[0].dashboards[0].id).toBe('d');
    expect((await e.run('list_dashboards', { q: '没有的' })).folders).toEqual([]);
  });
});

test('工具都有中文名和级别：删除、影响看的人的标为危险，读和看的标为只读', async () => {
  const ts = new Map((await boot(SETS.trade)).tools().map(t => [t.name, t]));
  for (const k of ['delete_dashboard', 'delete_dataset', 'publish_dashboard', 'unpublish_dashboard', 'discard_draft', 'remove_tab', 'delete_folder', 'restore_release']) expect(ts.get(k)!.level, k).toBe('danger');
  for (const k of ['get_state', 'query_data', 'set_query', 'open_dashboard', 'check_dashboard']) expect(ts.get(k)!.level, k).toBe('read');
  for (const k of ['add_widget', 'update_dashboard', 'save_dataset']) expect(ts.get(k)!.level, k).toBe('edit');
  for (const t of ts.values()) expect(t.title).toMatch(/[一-龥]/);
});

test('文字组件里的 {{日期}} 换成当前时间范围，和指标可以一起用', async () => {
  const e = await boot(SETS.trade, [{ id: 't', type: 'text', title: '标题', w: 12, text: '统计范围：{{日期}}' }, { id: 'u', type: 'text', title: '结论', w: 12, text: '{{日期}} 佣金 {{fee}}' }]);
  await e.run('set_query', { range: { from: '2026-03-01', to: '2026-03-31' } });
  expect((await e.widgetData(e.widget('t'))).text).toBe('统计范围：2026-03-01 至 2026-03-31');
  expect((await e.widgetData(e.widget('u'))).text).toMatch(/^2026-03-01 至 2026-03-31 佣金 100/);
  await e.run('set_query', { range: { from: '2026-03-31', to: '2026-03-31' } });
  expect((await e.widgetData(e.widget('t'))).text).toBe('统计范围：2026-03-31');
});
