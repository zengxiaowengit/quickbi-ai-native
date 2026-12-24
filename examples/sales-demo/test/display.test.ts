// 样式与快速计算：数值格式、条件格式、占比 / 累计 / 排名 / 同比 / 环比、前 N 项加“其他”、组件级筛选，以及校验和查看状态。
import { describe, expect, test } from 'vitest';
import { createEngine, growth, type Engine, type WidgetDef } from '@anbi/core';
import { sales, seedConfig } from '../server/seed';
import { createMockSource } from '../server/mock-warehouse';
import { createDemoAgent } from '../src/demo-agent';

const source = createMockSource(sales);
const boot = (dash = 'overview') => createEngine({ config: seedConfig, source }, dash);
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(Math.abs(b) * 1e-9 + 1e-9);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const data = (e: Engine, id: string) => e.widgetData(e.widget(id));
const add = async (e: Engine, widget: Partial<WidgetDef>) => (await e.run('add_widget', { widget: { title: '测试', w: 6, ...widget } })).widget as string;

describe('数值格式和条件格式', () => {
  test('组件级数值格式：小数位、单位，坐标轴更短，明细精确', async () => {
    const e = await boot(), plain = e.formatter();
    const f = e.formatter({ id: 'x', type: 'bar', title: 'x', w: 6, measures: ['amount', 'rate'], style: { formats: { amount: { decimals: 1, scale: '万' }, rate: { decimals: 2 } } } });
    expect(plain(123456789, 'amount')).toBe('1.23亿');
    expect(f(123456789, 'amount')).toBe('12,345.7万');
    expect(f(123456789, 'amount', 'axis')).toBe('12,345.7万');
    expect(f(0.15678, 'rate')).toBe('15.68%');
    expect(f(0.15678, 'rate', 'axis')).toBe('15.7%');
    expect(plain(1234.5, 'amount', 'exact')).toBe(e.exact(1234.5, 'amount'));
    expect(f(null, 'amount')).toBe('--');
  });

  test('单元格：排名为整数，百分比指标的同比显示百分点', async () => {
    const e = await boot();
    expect(e.cell({ key: 'k', label: '', rank: true }, 3, {})).toBe('3');
    expect(e.cell({ key: 'k', label: '', diff: true, m: 'rate' }, 0.012, {})).toBe('1.2pp');
    expect(e.cell({ key: 'k', label: '', diff: true, m: 'amount' }, 0.012, {})).toBe('1.2%');
  });

  test('条件格式按顺序取第一条命中的规则', async () => {
    const e = await boot(), w = e.widget('cross');
    expect(e.rule(w, 'rate', 0.05)?.tone).toBe('bad');
    expect(e.rule(w, 'rate', 0.15)).toBeNull();
    expect(e.rule(w, 'amount:yoy', -0.1)?.tone).toBe('warn');
    expect(e.rule(w, 'amount', -1)).toBeNull();
  });
});

describe('快速计算', () => {
  test('交叉表：占比合计为 1，同比与去年同期的独立查询一致', async () => {
    const e = await boot(), d = await data(e, 'cross');
    expect(d.cols.map(c => c.key)).toEqual(expect.arrayContaining(['amount:share', 'amount:yoy']));
    near(sum(d.rows.map(r => r['amount:share'])), 1);
    expect(d.foot!['amount:share']).toBe(1);
    const yr = e.shifted('yoy')!, dims = ['area', 'province', 'type'];
    const prev = (await source.query({ dataset: 'sales', range: yr, filters: [], dims, measures: ['amount'] })).rows;
    const key = (r: Record<string, any>) => dims.map(k => r[k]).join('|'), p = new Map(prev.map(r => [key(r), r.amount]));
    for (const r of d.rows.slice(0, 20)) near(r['amount:yoy'], growth(r.amount, p.get(key(r)))!);
    const t0 = (await source.query({ dataset: 'sales', range: yr, filters: [], dims: [], measures: ['amount'] })).rows[0].amount;
    near(d.foot!['amount:yoy'], growth(d.foot!.amount, t0)!);
  });

  test('交叉表：累计的最后一行等于合计，排名第一是最大值；比率指标的同比是百分点', async () => {
    const e = await boot();
    await e.run('update_widget', { widget: 'cross', patch: { calc: [...e.widget('cross').calc!, { m: 'amount', fn: 'cum' }, { m: 'amount', fn: 'rank' }, { m: 'rate', fn: 'pop' }] } });
    const d = await data(e, 'cross'), last = d.rows.at(-1)!;
    near(last['amount:cum'], d.foot!.amount);
    const top = d.rows.reduce((a, b) => (b.amount > a.amount ? b : a));
    expect(top['amount:rank']).toBe(1);
    expect(new Set(d.rows.map(r => r['amount:rank'])).size).toBe(d.rows.length);
    const pr = e.shifted('pop')!, t = (await source.query({ dataset: 'sales', range: pr, filters: [], dims: [], measures: ['rate', 'profit', 'amount'] })).rows[0];
    near(d.foot!['rate:pop'], d.foot!.rate - t.rate);
  });

  test('透视交叉表：每个列取值各自算占比', async () => {
    const e = await boot('region');
    await e.run('update_widget', { widget: 'pivot', patch: { calc: [{ m: 'amount', fn: 'share' }] } });
    const d = await data(e, 'pivot');
    for (const h of d.heads!) {
      const col = d.cols.find(c => c.key === `${h}|amount:share`)!;
      expect(col).toMatchObject({ head: h, name: '订单金额占比', pct: true });
      near(sum(d.rows.map(r => r[col.key] ?? 0)), 1);
    }
  });

  test('排行榜：同比按省份对齐', async () => {
    const e = await boot('region'), d = await data(e, 'rank');
    expect(d.rows).toHaveLength(8);
    const prev = (await source.query({ dataset: 'sales', range: e.shifted('yoy')!, filters: [], dims: ['province'], measures: ['amount'] })).rows;
    const p = new Map(prev.map(r => [r.province, r.amount]));
    for (const r of d.rows) near(r['amount:yoy'], growth(r.amount, p.get(r.province))!);
  });

  test('趋势图累计：最后一个点等于区间合计', async () => {
    const e = await boot();
    await e.run('update_widget', { widget: 'trend', patch: { calc: [{ fn: 'cum' }] } });
    const d = await data(e, 'trend'), total = (await source.query({ dataset: 'sales', range: e.state.range, filters: [], dims: [], measures: ['amount'] })).rows[0].amount;
    near(d.rows.at(-1)!.amount, total);
    expect(d.cols.map(c => c.label)).toEqual(['月份', '累计订单金额', '去年同期累计', '累计同比']);
  });

  test('前 N 项 + 其他：其他 = 合计 − 前 N 项，比率指标用分子分母重算', async () => {
    const e = await boot(), id = await add(e, { type: 'bar', dims: ['province'], measures: ['amount', 'profit'], top: 5, other: true, calc: [{ m: 'amount', fn: 'share' }] });
    const d = await data(e, id), rows = d.rows, total = (await source.query({ dataset: 'sales', range: e.state.range, filters: [], dims: [], measures: ['amount', 'profit'] })).rows[0];
    expect(rows).toHaveLength(6);
    expect(rows.slice(0, 5).every((r, i, a) => i === 0 || a[i - 1].amount >= r.amount)).toBe(true);
    const o = rows[5];
    expect(o).toMatchObject({ province: '其他', _other: true });
    near(o.amount, total.amount - sum(rows.slice(0, 5).map(r => r.amount)));
    near(sum(rows.map(r => r['amount:share'])), 1);

    const id2 = await add(e, { type: 'rank', dims: ['province'], measures: ['rate'], top: 5, other: true });
    const r2 = (await data(e, id2)).rows, o2 = r2.at(-1)!, all = await source.query({ dataset: 'sales', range: e.state.range, filters: [], dims: [], measures: ['rate', 'profit', 'amount'] });
    const t = all.rows[0], top5 = r2.slice(0, 5);
    near(o2.rate, (t.profit - sum(top5.map(r => r.profit))) / (t.amount - sum(top5.map(r => r.amount))));
  });
});

describe('组件级筛选', () => {
  test('只作用于本组件，和看板条件叠加', async () => {
    const e = await boot(), id = await add(e, { type: 'bar', dims: ['area'], measures: ['amount'], filters: [{ field: 'channel', values: ['线上商城'] }] });
    await e.run('set_query', { filters: [{ field: 'type', values: ['技术产品'] }] });
    expect(e.filtersFor(e.widget(id))).toEqual([{ field: 'type', values: ['技术产品'] }, { field: 'channel', values: ['线上商城'] }]);
    expect(e.filtersFor(e.widget('area'))).toEqual([{ field: 'type', values: ['技术产品'] }]);
    const d = await data(e, id), want = await source.query({ dataset: 'sales', range: e.state.range, filters: e.filtersFor(e.widget(id)), dims: ['area'], measures: ['amount'] });
    expect(new Map(d.rows.map(r => [r.area, r.amount]))).toEqual(new Map(want.rows.map(r => [r.area, r.amount])));
  });
});

describe('校验和查看状态', () => {
  test('不支持或不合法的配置给出可用的取值', async () => {
    const e = await boot(), bad = (patch: object) => e.run('update_widget', { widget: 'kpi', patch });
    await expect(bad({ calc: [{ fn: 'share' }] })).rejects.toThrow(/fn 只能是：ytd（年累计）/);
    await expect(e.run('update_widget', { widget: 'cross', patch: { calc: [{ m: 'rate', fn: 'share' }] } })).rejects.toThrow(/利润率不能相加，不能算占比/);
    await expect(e.run('update_widget', { widget: 'cross', patch: { calc: [{ m: 'amount', fn: 'median' }] } })).rejects.toThrow(/share（占比）/);
    await expect(e.run('update_widget', { widget: 'mix', patch: { style: { smooth: true } } })).rejects.toThrow(/不支持样式 smooth，支持：/);
    await expect(bad({ style: { formats: { rate: { scale: '万' } } } })).rejects.toThrow(/只能设置 decimals/);
    await expect(bad({ style: { formats: { cost2: {} } } })).rejects.toThrow(/不是组件指标/);
    await expect(e.run('update_widget', { widget: 'cross', patch: { style: { rules: [{ m: 'amount:pop', op: '<', value: 0, tone: 'bad' }] } } })).rejects.toThrow(/amount:yoy/);
    await expect(e.run('update_widget', { widget: 'area', patch: { filters: [{ field: 'channel', values: ['线下'] }] } })).rejects.toThrow(/没有取值 线下。可用：线上商城/);
    await expect(e.run('update_widget', { widget: 'mix', patch: { top: 5 } })).rejects.toThrow(/不支持 top/);
    await expect(e.run('update_widget', { widget: 'area', patch: { other: true } })).rejects.toThrow(/和 top 一起用/);
    await expect(e.run('update_widget', { widget: 'area', patch: { style: { colors: { 华东: 9 } } } })).rejects.toThrow(/1–8/);
    expect(e.undoStack).toHaveLength(0);
  });

  test('只改样式：保留页签和下钻，不重新取数', async () => {
    const e = await boot(), w = () => e.widget('trend');
    await e.run('set_widget_view', { widget: 'trend', variant: 1 });
    const key = e.requestKey(w());
    await e.run('update_widget', { widget: 'trend', patch: { style: { smooth: true, labels: true } } });
    expect(e.vs('trend').variant).toBe(1);
    expect(e.requestKey(w())).toBe(key);
    await e.run('update_widget', { widget: 'trend', patch: { calc: [{ fn: 'cum' }] } });
    expect(e.vs('trend').variant).toBeUndefined();
  });

  test('修改样式按设置项合并：只传要改的，返回修改后的完整值，一步撤销', async () => {
    const e = await boot('product');
    const r = await e.run('update_widget', { widget: 'chan', patch: { style: { ref: { value: 'avg' } } } }, 'ai');
    expect(e.widget('chan').style).toEqual({ labels: true, ref: { value: 'avg' } });
    expect(r.updated).toEqual({ style: { labels: true, ref: { value: 'avg' } } });
    // 显示设置里取消勾选“类别多时滚动”再勾回：去掉这项设置，回到默认
    await e.run('update_widget', { widget: 'chan', patch: { style: { scroll: false } } });
    await e.run('update_widget', { widget: 'chan', patch: { style: { scroll: null } } });
    expect(e.widget('chan').style).toEqual({ labels: true, ref: { value: 'avg' } });
    await e.run('undo'); await e.run('undo'); await e.run('undo');
    expect(e.widget('chan').style).toEqual({ labels: true });
  });

  test('合并后的结果照样校验；换类型时一起去掉新类型不支持的样式', async () => {
    const e = await boot('product');
    await e.run('update_widget', { widget: 'chan', patch: { style: { ref: { value: 'avg' } } } });
    await expect(e.run('update_widget', { widget: 'chan', patch: { type: 'pie' } })).rejects.toThrow(/不支持样式 ref/);
    expect(e.widget('chan').type).toBe('bar');
    const r = await e.run('update_widget', { widget: 'chan', patch: { type: 'pie', style: { ref: null } } });
    expect(r.updated).toEqual({ type: 'pie', style: { labels: true } });
  });

  test('组件说明里有样式和快速计算，AI 能看到；工具定义里只列常用属性并指过去', async () => {
    const e = await boot(), add = e.tools().find(t => t.name === 'add_widget')!;
    expect((add.inputSchema.properties!.widget as { description: string }).description).toMatch(/style[^。]*describe_widget/);
    const { types } = await e.run('describe_widget', { types: ['cross', 'bar'] });
    expect(types.cross.calc).toMatch(/share、cum、rank、yoy、pop/);
    expect(Object.keys(types.bar.style)).toEqual(expect.arrayContaining(['labels', 'legend', 'ref', 'colors']));
  });
});

describe('演示助手', () => {
  test('显示数据标签、加平均线、加快速计算列', async () => {
    const e = await boot(), agent = createDemoAgent(e, { pace: 0 });
    await agent.send('柱图显示数据标签');
    expect(e.board().widgets.find(w => w.style?.labels)?.type).toBe('trend');
    await agent.send('交叉表加上环比');
    expect(e.widget('cross').calc).toContainEqual({ m: 'amount', fn: 'pop' });
    expect(await agent.send('交叉表加上环比')).toMatch(/已经有订单金额环比/);
    await e.run('open_dashboard', { dashboard: 'product' });
    await agent.send('加平均线');
    expect(e.board().widgets.filter(w => w.style?.ref?.value === 'avg')).toHaveLength(1);
  });

  test('切换深色、浅色主题，或跟随系统', async () => {
    const e = await boot(), agent = createDemoAgent(e, { pace: 0 });
    expect(await agent.send('切换成深色主题')).toMatch(/深色/);
    expect(e.state.theme).toBe('dark');
    await agent.send('换回浅色模式');
    expect(e.state.theme).toBe('light');
    await agent.send('主题跟随系统');
    expect(e.state.theme).toBe('auto');
  });
});
