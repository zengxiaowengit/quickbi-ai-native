// 图表的公共部件和点击取值：时间写法、刻度、滚动位置、双轴、排布、展开收起、点中图形得到的维度取值。
import { describe, expect, test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Engine, Row, WidgetData, WidgetDef } from '@anbi/core';
import { charts, nearAxis, timeTicks, wrap, type ChartSpec } from '../src/widgets/charts';
import { dualTicks } from '../src/widgets/cartesian';
import { axisParts, periodText, periodTitle, popText, rangeText, weekOf } from '../src/widgets/dates';
import { keepZoom } from '../src/widgets/EChart';
import { kpiCols } from '../src/widgets/kpi';
import { renderers } from '../src/widgets/registry';
import { openRows } from '../src/widgets/tables';
import type { RenderProps } from '../src/widgets/types';
import { UIContext, type UI } from '../src/context';
import { bootScenario, LIGHT } from './scenarios';

const ui: UI = { act: async () => undefined, toast() {}, menu() {}, panel() {}, confirm: async () => true, root: null, colors: LIGHT };
async function load(id: string, wid: string) { const e = await bootScenario(id), w = e.eff(e.widget(wid)), d = await e.widgetData(w); return { e, w, d, f: e.formatter(w) }; }
const spec = async (id: string, wid: string): Promise<ChartSpec> => { const x = await load(id, wid); return charts[x.w.type]({ ...x, sel: null, C: LIGHT }); };
const html = (x: { e: Engine; w: WidgetDef; d: WidgetData; f: RenderProps['f'] }, more: Partial<RenderProps> = {}) =>
  renderToStaticMarkup(createElement(UIContext.Provider, { value: ui }, createElement(renderers[x.w.type].component, { ...x, sel: null, clickable: false, pick() {}, C: LIGHT, ...more })));

describe('时间的中文写法', () => {
  test('周按国家标准编号，跨年的周算在周四所在的年', () => {
    expect(weekOf('2026-06-15')).toEqual([2026, 25]);
    expect(weekOf('2025-12-29')).toEqual([2026, 1]);
    expect(weekOf('2026-12-28')).toEqual([2026, 53]);
  });
  test('各种粒度的完整写法；认不出的原样返回', () => {
    expect([periodText('2026-06', 'month'), periodText('2026-Q3', 'quarter'), periodText('2026-06-15', 'week'), periodText('2026-06-15 09:31', 'minute'), periodText('合计', 'day')])
      .toEqual(['2026年6月', '2026年三季度', '2026年第25周（6/15–6/21）', '2026年6月15日 09:31', '合计']);
    expect(periodTitle('2026-06-18', 'day')).toBe('2026年6月18日 周四');
    expect(rangeText({ from: '2025-12-01', to: '2026-01-15' })).toBe('2025/12/1–2026/1/15');
  });
  test('环比说清楚和谁比', () => {
    const r = (from: string, to: string) => ({ from, to });
    expect(popText(r('2026-06-18', '2026-06-18'), r('2026-06-17', '2026-06-17'))).toBe('比前一天');
    expect(popText(r('2026-06-18', '2026-06-18'), r('2026-06-17', '2026-06-17'), true)).toBe('比前一天同一时刻');
    expect(popText(r('2026-06-01', '2026-06-18'), r('2026-05-01', '2026-05-18'))).toBe('比上月同期');
    expect(popText(r('2026-06-01', '2026-06-30'), r('2026-05-01', '2026-05-31'))).toBe('比上月');
    expect(popText(r('2026-06-05', '2026-06-18'), r('2026-05-22', '2026-06-04'))).toBe('比前 14 天');
  });
});

describe('坐标轴', () => {
  const ticks = (xs: string[], ...a: [Parameters<typeof timeTicks>[1], number, string?]) => { const l = timeTicks(xs, ...a).axisLabel; return xs.filter(x => l.interval(0, x)).map(l.formatter); };
  test('时间轴：放不下时隔几个标一个，最近的一定标出来；没过完的注明；跨年时写年份', () => {
    const xs = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
    expect(ticks(xs, 'month', 60)).toHaveLength(12);
    const few = ticks(xs, 'month', 22, '2026-12');
    expect(few.length).toBeLessThan(7);
    expect(few.at(-1)).toBe('12月\n未过完');
    expect(axisParts(['2025-12', '2026-01'], 'month').group('2026-01')).toBe('2026年');
  });
  test('分钟轴：标在整点或半点上；跨很多天时只标日期', () => {
    const day = (d: string) => Array.from({ length: 120 }, (_, i) => `${d} ${String(9 + Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`);
    expect(ticks(day('2026-06-15'), 'minute', 4)).toEqual(['09:00', '09:15', '09:30', '09:45', '10:00', '10:15', '10:30', '10:45']);
    const days = ['15', '16', '17', '18'].flatMap(d => day(`2026-06-${d}`));
    expect(ticks(days, 'minute', 0.8)).toEqual(['6月15日', '6月16日', '6月17日', '6月18日']);
  });
  test('数值几乎不变：轴至少留出 1% 的高度，不把微小的变化放大；相差大或跨 0 时从 0 开始', () => {
    const a = nearAxis([100, 100.1]) as { min: number; max: number };
    expect(a.max - a.min).toBeGreaterThanOrEqual(1);
    expect(a.min).toBeLessThan(100);
    expect(nearAxis([90, 100])).toEqual({ scale: true });
    expect(nearAxis([10, 100])).toBeNull();
    expect(nearAxis([-1, 1])).toBeNull();
  });
  test('双轴有负数：两边的 0 在同一条线上，格数一样，数据都放得下', () => {
    const [a, b] = dualTicks([-300, 1200], [-0.05, 0.12]) as { min: number; max: number; interval: number }[];
    expect(a.min / a.interval).toBeCloseTo(b.min / b.interval);
    expect(a.max / a.interval).toBeCloseTo(b.max / b.interval);
    expect(a.min <= -300 && a.max >= 1200 && b.min <= -0.05 && b.max >= 0.12).toBe(true);
  });
  test('折行不拆开数字和英文单词，放不下返回 null', () => {
    expect(wrap('第12营业部', 40)).toBe('第12\n营业部');
    expect(wrap('Q3Revenue2026', 40)).toBeNull();
  });
});

describe('滚动位置', () => {
  const z = (startValue: number, endValue: number, o: object = {}) => ({ xAxisIndex: 0, startValue, endValue, zoomLock: true, ...o });
  test('改变大小后留在原来的地方；停在最后的仍停在最后；缩略轴保留缩放范围', () => {
    expect(keepZoom([z(0, 9)], [z(12, 24)], 40, 0)).toEqual([z(12, 21)]);
    expect(keepZoom([z(0, 9)], [z(27, 39)], 40, 0)).toEqual([z(30, 39)]);
    expect(keepZoom([z(0, 39, { zoomLock: false })], [z(5, 8, { zoomLock: false })], 40, 0)).toEqual([z(5, 8, { zoomLock: false })]);
  });
  test('横纵都能滚时各自保留，不串', () => {
    const y = { yAxisIndex: 0, startValue: 0, endValue: 4, zoomLock: true }, was = { ...y, startValue: 10, endValue: 16 };
    expect(keepZoom([y, z(0, 9)], [was, z(3, 14)], 30, 50)).toEqual([{ ...y, startValue: 10, endValue: 14 }, z(3, 12)]);
  });
});

describe('排布', () => {
  test('指标卡：放不下一行时各行尽量一样多', () => {
    expect([kpiCols(6, 1200, 150), kpiCols(6, 700, 150), kpiCols(5, 700, 150), kpiCols(4, 340, 140), kpiCols(1, 1200, 150)]).toEqual([6, 3, 3, 2, 1]);
  });
  test('交叉表收起一级时，它下面的各级都不显示；单独展开的优先于全部', () => {
    const p = (...xs: string[]) => xs.join('\u0001'), rows: Row[] = [{ _sub: 1, _path: 'a' }, { _sub: 2, _path: p('a', 'x') }, { _path: p('a', 'x', '1') }, { _sub: 1, _path: 'ab' }, { _path: p('ab', 'y') }];
    const paths = (collapse: number | undefined, open?: Record<string, boolean>) => openRows(rows, { collapse }, open).map(r => r._path);
    expect(paths(undefined)).toHaveLength(5);
    expect(paths(1)).toEqual(['a', 'ab']);
    expect(paths(2)).toEqual(['a', p('a', 'x'), 'ab', p('ab', 'y')]);
    // 收起 a 不影响名称开头一样的 ab
    expect(paths(undefined, { a: false })).toEqual(['a', 'ab', p('ab', 'y')]);
    expect(paths(undefined, { '*': false, ab: true })).toEqual(['a', 'ab', p('ab', 'y')]);
  });
});

describe('点击取值', () => {
  test('趋势：点在线上得到时间和系列；点在空白处按最近的时间点', async () => {
    const s = await spec('normal', 'trends');
    expect(s.pickOf({ componentType: 'series', seriesIndex: 0, dataIndex: 2 })).toEqual({ field: 'month', value: '2026-03', measure: 'amt', where: [{ field: 'month', value: '2026-03' }, { field: 'channel', value: '门店' }] });
    expect(s.pickAt!(2)).toMatchObject({ field: 'month', value: '2026-03' });
  });
  test('环图：“其他”不能点；桑基图的连线带两头的取值', async () => {
    const pie = await spec('many', 'pie'), at = (i: number) => pie.pickOf({ componentType: 'series', dataIndex: i });
    expect(at(0)).toMatchObject({ field: 'region' });
    expect(at(5)).toBeNull();
    const o = await spec('normal', 'sankey'), link = o.option.series[0].links[0];
    expect(o.pickOf({ componentType: 'series', dataType: 'edge', data: link })!.where).toEqual([{ field: 'region', value: link.a }, { field: 'channel', value: link.b }]);
  });
  test('外框提供“看明细”时，表格数字和指标卡数值可以点；不提供时只是文字', async () => {
    const cross = await load('normal', 'cross'), kpi = await load('normal', 'kpi');
    expect(html(cross)).not.toContain('data-at');
    expect(html(cross, { detail() {} })).toContain('data-at');
    expect(html(kpi)).not.toContain('<button');
    expect(html(kpi, { detail() {} })).toContain('<button title="看明细"');
  });
});

describe('不能出数时看得到原因', () => {
  const why = '金额按现在的维度不能相加，算不出来';
  test('整张图都没有数：显示原因，不说“没有数据”', async () => {
    const x = await load('normal', 'bar');
    expect(html({ ...x, d: { ...x.d, rows: x.d.rows.map(r => ({ ...r, amt: null })), notes: [why] } })).toBe(`<div class="none">${why}</div>`);
  });
  test('指标卡里只有一个指标不能出数：这一格显示“—”和原因', async () => {
    const x = await load('normal', 'kpi'), out = html({ ...x, d: { ...x.d, rows: x.d.rows.map(r => (r.m === 'amt' ? { ...r, value: null } : r)), notes: [why] } });
    expect(out).toContain('—');
    expect(out.split(`class="why"`)).toHaveLength(2);
  });
});
