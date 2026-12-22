// 看板级配色：没有固定颜色时，同一个看板里同一个指标、同一个维度取值在所有图表里颜色相同
import { describe, expect, test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Engine, WidgetDef } from '@anbi/core';
import { charts } from '../src/widgets/charts';
import { measureColors } from '../src/widgets/palette';
import { renderers } from '../src/widgets/registry';
import { UIContext, type UI } from '../src/context';
import { bootScenario, LIGHT } from './scenarios';

const S = LIGHT.s;
const add = async (e: Engine, widget: Partial<WidgetDef>) => (await e.run('add_widget', { widget: { title: '测试', w: 6, h: 300, ...widget } })).widget as string;
async function option(e: Engine, id: string) {
  const w = e.eff(e.widget(id)), d = await e.widgetData(w);
  return charts[w.type]({ e, w, d, sel: null, C: LIGHT, f: e.formatter(w) }).option as Record<string, any>;
}
/** 系列名 → 颜色 */
const seriesColors = (o: Record<string, any>) => Object.fromEntries(o.series.map((s: any) => [s.name, s.itemStyle.color]));
/** 环图扇区名 → 颜色 */
const sliceColors = (o: Record<string, any>) => Object.fromEntries(o.series[0].data.map((x: any) => [x.name, x.itemStyle.color]));
const ui: UI = { act: async () => undefined, toast() {}, menu() {}, panel() {}, confirm: async () => true, root: null, colors: LIGHT };
async function html(e: Engine, id: string) {
  const w = e.eff(e.widget(id)), d = await e.widgetData(w);
  return renderToStaticMarkup(createElement(UIContext.Provider, { value: ui }, createElement(renderers[w.type].component, { e, w, d, sel: null, clickable: false, pick() {}, C: LIGHT, f: e.formatter(w) })));
}

describe('指标的颜色在整个看板上一致', () => {
  // 看板上第一次用颜色画出来的顺序：仪表盘 金额、利润率 → 两个指标的趋势图 利润；指标卡、散点图不占颜色
  test('多指标柱图里换了顺序，颜色还是跟着指标走', async () => {
    const e = await bootScenario('normal'), id = await add(e, { type: 'bar', dims: ['region'], measures: ['profit', 'amt'] });
    expect(seriesColors(await option(e, 'bar2'))).toEqual({ 金额: S[0], 利润: S[2] });
    expect(seriesColors(await option(e, id))).toEqual({ 利润: S[2], 金额: S[0] });
  });

  test('单指标的柱图、趋势线、排行榜、目标完成率、交叉表数据条也用这个指标的颜色', async () => {
    const e = await bootScenario('normal');
    const bar = await add(e, { type: 'bar', dims: ['region'], measures: ['profit'] }), trend = await add(e, { type: 'trend', measures: ['profit'] });
    const rank = await add(e, { type: 'rank', dims: ['region'], measures: ['cnt'] }), goal = await add(e, { type: 'goal', dims: ['region'], measures: ['profit'] });
    expect((await option(e, bar)).series[0].itemStyle.color).toBe(S[2]);
    const t = (await option(e, trend)).series[0];
    expect([t.itemStyle.color, t.lineStyle.color]).toEqual([S[2], S[2]]);
    expect((await option(e, 'trend')).series[0].itemStyle.color).toBe(S[0]);
    // 订单数是看板上新加的第四个上色指标
    expect(await html(e, rank)).toContain('--c:var(--s4)');
    expect(await html(e, goal)).toContain('--c:var(--s3)');
    expect(await html(e, 'cross')).toMatch(/style="[^"]*--c:var\(--s1\)" class="[^"]*\bdb"/);
  });

  test('组件固定的颜色优先，只影响这个组件；其他系列避开被占用的颜色', async () => {
    const e = await bootScenario('normal');
    const id = await add(e, { type: 'bar', dims: ['region'], measures: ['amt', 'profit'], style: { colors: { profit: 1 } } });
    expect(seriesColors(await option(e, id))).toEqual({ 金额: S[1], 利润: S[0] });
    expect(seriesColors(await option(e, 'bar2'))).toEqual({ 金额: S[0], 利润: S[2] });
  });

  test('指标卡、散点图里的指标不占颜色', async () => {
    const e = await bootScenario('normal');
    await e.run('update_widget', { widget: 'kpi', patch: { measures: ['cnt', 'price', 'rate', 'profit', 'amt'] } });
    expect(seriesColors(await option(e, 'bar2'))).toEqual({ 金额: S[0], 利润: S[2] });
  });

  test('看板上超过 8 个指标时，同一个图表里撞色的系列顺延', () => {
    const ms = Array.from({ length: 10 }, (_, i) => `m${i}`);
    const e = { board: () => board, state: { dash: 'd' }, dataset: () => ({ dims: {} }) } as unknown as Engine, board = { dataset: 'x', widgets: [{ type: 'bar', measures: ms }] };
    expect(measureColors(e, LIGHT, undefined, ['m0', 'm8', 'm1'])).toEqual([S[0], S[1], S[2]]);
    expect(measureColors(e, LIGHT, undefined, ['m8'])).toEqual([S[0]]);
  });
});

describe('维度取值的颜色在整个看板上一致', () => {
  test('声明了取值的维度：堆积柱图、面积图、环图里同一个渠道颜色相同', async () => {
    const e = await bootScenario('normal'), pie = await add(e, { type: 'pie', dims: ['channel'], measures: ['amt'] });
    const stack = seriesColors(await option(e, 'stack')), area = seriesColors(await option(e, 'area')), slices = sliceColors(await option(e, pie));
    expect(Object.keys(stack).length).toBeGreaterThan(1);
    for (const [v, c] of Object.entries(slices)) {
      if (v === '其他') continue;
      expect([stack[v], area[v]]).toEqual([c, c]);
    }
  });

  test('没声明取值的维度：两个环图里同一个区域颜色相同，筛选后颜色不变，不按名次上色', async () => {
    const e = await bootScenario('normal'), other = await add(e, { type: 'pie', dims: ['region'], measures: ['profit'] });
    const a = sliceColors(await option(e, 'pie')), b = sliceColors(await option(e, other));
    for (const v of Object.keys(a)) if (v !== '其他' && v in b) expect(b[v]).toBe(a[v]);
    const [top] = Object.keys(a);
    // 去掉占比最大的区域：剩下的区域颜色不变，排到第一的区域不会换成第一个颜色
    const rest = (await e.widgetData(e.widget('pie'))).rows.map(r => r.region as string).filter(v => v !== top);
    await e.run('set_query', { filters: [{ field: 'region', values: rest }] });
    const c = sliceColors(await option(e, 'pie'));
    for (const v of Object.keys(c)) if (v !== '其他' && v in a) expect(c[v]).toBe(a[v]);
    expect(c[Object.keys(c)[0]]).not.toBe(S[0]);
    expect(c['其他'] ?? LIGHT.mute).toBe(LIGHT.mute);
  });
});
