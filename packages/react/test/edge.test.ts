// 边界场景测试：scenarios.ts 里的每个数据场景 × 每个组件（所有图表类型和写法），每个组合都真正画出来——
// 图表用 ECharts 的服务端 SVG 渲染（三种尺寸），HTML 组件用 react-dom/server 渲染，
// 检查不报错、没有 NaN / Infinity / undefined、ECharts 没有告警；再逐个检查各图表在边界上的默认表现。
import { describe, expect, test, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import '../src/widgets/EChart';
import { hasData, num, periods, type Engine, type WidgetData, type WidgetDef } from '@anbi/core';
import { charts, clip, textWidth, type Box, type ChartSpec } from '../src/widgets/charts';
import { chartOption, renderers } from '../src/widgets/registry';
import { UIContext, type UI } from '../src/context';
import { placeLabel } from '../src/widgets/base';
import { bootScenario, LIGHT, SCENARIOS, WIDGETS } from './scenarios';

echarts.use([SVGRenderer]);

/** 卡片里（6 栅格）、很小的组件、放大弹窗里 */
const SIZES: Box[] = [{ width: 560, height: 300 }, { width: 240, height: 170 }, { width: 1180, height: 560 }];
const BAD = /NaN|Infinity|undefined/;

const engines = new Map<string, Promise<Engine>>();
const engine = (id: string) => { let p = engines.get(id); if (!p) engines.set(id, p = bootScenario(id)); return p; };
async function load(id: string, wid: string, patch: Partial<WidgetDef> = {}) {
  const e = await engine(id), w = { ...e.widget(wid), ...patch }, x = e.eff(w), d = await e.widgetData(w);
  return { e, w: x, d, f: e.formatter(x) };
}
async function spec(id: string, wid: string, patch: Partial<WidgetDef> = {}): Promise<ChartSpec & { d: WidgetData }> {
  const { e, w, d, f } = await load(id, wid, patch);
  return { ...charts[w.type]({ e, w, d, sel: null, C: LIGHT, f }), d };
}
const fit = (s: ChartSpec, width = 560, height = 300) => s.fit!({ width, height });

/** 用 ECharts 服务端渲染画成 SVG，收集期间的告警 */
function draw(option: Record<string, any>, { width, height }: Box) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), err = vi.spyOn(console, 'error').mockImplementation(() => {});
  const c = echarts.init(null as unknown as HTMLElement, undefined, { renderer: 'svg', ssr: true, width, height });
  try {
    c.setOption(option);
    return { svg: c.renderToSVGString(), warnings: [...warn.mock.calls, ...err.mock.calls].map(a => a.join(' ')) };
  } finally { c.dispose(); warn.mockRestore(); err.mockRestore(); }
}
const ui: UI = { act: async () => undefined, toast() {}, menu() {}, panel() {}, confirm: async () => true, root: null, colors: LIGHT };
async function html(id: string, wid: string, patch: Partial<WidgetDef> = {}) {
  const { e, w, d, f } = await load(id, wid, patch);
  const C = renderers[w.type].component;
  return renderToStaticMarkup(createElement(UIContext.Provider, { value: ui }, createElement(C, { e, w, d, sel: null, clickable: false, pick() {}, C: LIGHT, f })));
}

describe.each(SCENARIOS)('$title：每个组件都能正常画出来', s => {
  test.each(WIDGETS.map(w => [w.title, w.id]))('%s', async (_t, wid) => {
    const { e, w, d, f } = await load(s.id, wid);
    expect(d.error).toBeUndefined();
    if (!d.rows.length) return; // 外框显示“当前条件下没有数据”
    const r = renderers[w.type];
    if (r.kind !== 'chart') {
      const out = await html(s.id, wid);
      expect(out.length).toBeGreaterThan(0);
      expect(out).not.toMatch(BAD);
      return;
    }
    const sp = charts[w.type]({ e, w, d, sel: null, C: LIGHT, f });
    if (sp.empty) { expect(sp.empty.length).toBeGreaterThan(3); return; }
    for (const box of SIZES) {
      const { svg, warnings } = draw(chartOption(sp, LIGHT, box), box);
      expect(warnings).toEqual([]);
      expect(svg).toMatch(/^<svg/);
      expect(svg).not.toMatch(BAD);
    }
  });
});

describe('热力图', () => {
  test('只有一个格子：时间列仍按区间补齐，格子不撑满组件（高 ≤ 40、宽 ≤ 120），数值直接标在格子里，不显示只有一个值的色阶', async () => {
    const s = await spec('single', 'heat'), cols = s.option.xAxis.data.length;
    expect(cols).toBe(s.d.axis!.length);
    for (const [w, h] of [[560, 300], [1180, 560]]) {
      const x = fit(s, w, h);
      expect(x.grid.height).toBeLessThanOrEqual(40);
      expect(x.grid.width / cols).toBeLessThanOrEqual(120);
      expect(x.grid.top).toBe(8);
      expect(x.series[0].label.show).toBe(true);
    }
    expect(s.option.visualMap.show).toBe(false);
    expect(s.option.series[0].data).toHaveLength(1);
  });

  test('列是时间，粒度跟趋势图一样按区间自动选（短区间按日、中等按周、长区间按月），可以切换；没有数据的列留空', async () => {
    const e = await bootScenario('normal'), w = e.widget('heat'), cols = async () => {
      const d = await e.widgetData(w), s = charts.heat({ e, w: e.eff(w), d, sel: null, C: LIGHT, f: e.formatter(w) }), o = s.option as Record<string, any>, x = fit(s, 1180, 300);
      return { s, g: d.grain, xs: (o.xAxis.data as string[]).map(x.xAxis.axisLabel.formatter) as string[], tip: o.tooltip.formatter({ dataIndex: 0 }) as string };
    };
    await e.run('set_query', { range: { from: '2026-11-01', to: '2026-11-16' } });
    let c = await cols();
    expect(c.g).toBe('day');
    expect(c.xs).toEqual(periods({ from: '2026-11-01', to: '2026-11-16' }, 'day').map(x => `${+x.slice(5, 7)}/${+x.slice(8)}`));
    // 手机宽度放不下 16 天：出现横向滚动条，默认停在最近的几天
    const z = fit(c.s, 340, 300).dataZoom[0];
    expect(z.xAxisIndex).toBe(0);
    expect(z.endValue).toBe(15);
    expect(z.startValue).toBeGreaterThan(0);
    expect(fit(c.s, 560, 300).dataZoom).toEqual([]);
    await e.run('set_query', { range: { from: '2026-08-01', to: '2026-11-15' } });
    c = await cols();
    expect(c.g).toBe('week');
    expect(c.xs[0]).toBe('7/27');
    expect(c.tip).toMatch(/2026年第\d+周（\d+\/\d+–\d+\/\d+）/);
    await e.run('set_widget_view', { widget: 'heat', grain: 'month' });
    c = await cols();
    expect(c.g).toBe('month');
    expect(c.xs).toEqual(['8月', '9月', '10月', '11月']);
    await expect(e.run('set_widget_view', { widget: 'bar', grain: 'day' })).rejects.toThrow(/趋势图、面积图和热力图/);
  });

  test('正常数据（一年，按月）：7 行 × 12 月放得下，不出滚动条；色阶紧跟在格子下方', async () => {
    const s = await spec('normal', 'heat'), x = fit(s, 560, 320);
    expect(x.dataZoom).toEqual([]);
    expect(x.grid.height).toBeLessThanOrEqual(7 * 40);
    expect(x.visualMap.top).toBeGreaterThan(x.grid.top + x.grid.height);
    expect(x.visualMap.top).toBeLessThan(320 - 20);
    expect(s.option.visualMap.show).toBe(true);
    expect(s.option.visualMap.inRange.color).toEqual(LIGHT.heat);
  });

  test('数值全部相同：不显示色阶；全是 0 时也一样', async () => {
    expect((await spec('flat', 'heat')).option.visualMap.show).toBe(false);
    expect((await spec('zeros', 'heat')).option.visualMap.show).toBe(false);
  });

  test('有正有负：双向色阶，0 在正中间（中性灰）', async () => {
    const v = (await spec('negative', 'heat')).option.visualMap;
    expect(v.inRange.color).toEqual(LIGHT.div);
    expect(v.min).toBe(-v.max);
  });

  test('40 行放不下：出现竖向滚动条，每行至少 18px；style.scroll=false 时挤在一屏', async () => {
    const x = fit(await spec('many', 'heat'));
    expect(x.dataZoom).toHaveLength(1);
    expect(x.dataZoom[0].yAxisIndex).toBe(0);
    expect(x.dataZoom[0].endValue + 1).toBeLessThan(40);
    expect(x.grid.height / (x.dataZoom[0].endValue + 1)).toBeGreaterThanOrEqual(18);
    expect(x.yAxis.axisLabel.formatter('华东大区·上海浦东新区第12营业部')).toMatch(/….*12营业部$/);
    const y = fit(await spec('many', 'heat', { style: { scroll: false } }));
    expect(y.dataZoom).toEqual([]);
    expect(y.grid.top + y.grid.height).toBeLessThanOrEqual(300);
  });

  test('格子放不下数字时自动隐藏数据标签；style.labels=false 时始终不显示', async () => {
    expect(fit(await spec('normal', 'heat'), 300, 300).series[0].label.show).toBe(false);
    expect(fit(await spec('normal', 'heat'), 1180, 560).series[0].label.show).toBe(true);
    expect(fit(await spec('single', 'heat', { style: { labels: false } })).series[0].label.show).toBe(false);
  });
});

describe('趋势图和面积图', () => {
  test('时间轴按区间补齐：只有 12 月有数据时也显示 1–12 月，孤立的点画圆点；没有去年同期时不画那条线', async () => {
    const s = await spec('single', 'trend');
    expect(s.d.rows.map(r => r.month)).toEqual(periods({ from: '2026-01-01', to: '2026-12-15' }, 'month'));
    expect(s.d.rows.filter(r => r.amt != null)).toHaveLength(1);
    expect(s.option.legend.data).toEqual(['金额']);
    // 12 月还没过完：单独一条，画成空心圆点
    const tail = s.option.series.at(-1);
    expect(tail.showSymbol).toBe(true);
    expect(tail.data.at(-1)).toMatchObject({ value: expect.any(Number), itemStyle: { color: LIGHT.card } });
  });

  test('有缺口：缺的月份为空（断开），不跳过也不当成 0', async () => {
    const s = await spec('sparse', 'trend'), now = s.option.series[0].data as (number | null)[];
    expect(now).toHaveLength(12);
    expect([3, 4, 6, 7, 11].map(m => now[m - 1])).toEqual([null, null, null, null, null]);
    // 12 月没过完，画在单独的虚线上
    expect(now.filter(v => v != null)).toHaveLength(6);
    expect(s.option.series.at(-1).data[11].value).toBeGreaterThan(0);
    expect(s.option.series[0].showSymbol).toBe(true);
    const a = await spec('sparse', 'area');
    expect(a.option.series[0].data[2]).toBeNull();
    expect(a.option.series[0].data[0]).toBeGreaterThan(0);
    expect(a.option.series[0].showSymbol).toBe(true);
  });

  test('没有数据：趋势图显示空状态，检查看板也会提示', async () => {
    expect((await spec('empty', 'trend')).empty).toBeTruthy();
    const e = await engine('empty'), r = await e.run('check_dashboard', {});
    for (const w of r.widgets) expect(r.problems.filter((x: any) => x.widget === w.id).map((x: any) => x.text).join(), w.id).toContain('当前条件下没有数据');
  });

  test('没有去年同期：只画本期；有同期时两条线都有', async () => {
    expect((await spec('noprev', 'trend')).option.legend.data).toEqual(['金额']);
    expect((await spec('normal', 'trend')).option.legend.data).toEqual(['金额', '去年同期']);
  });
});

describe('柱图', () => {
  test('40 个类别：出现滚动条，名称倾斜并截断；style.scroll=false 时全部挤在一屏', async () => {
    const x = fit(await spec('many', 'bar'));
    // 滚动条，加上按住图左右拖。只能拖动不能缩放；滚动时数值轴保持全部数据的刻度
    expect(x.dataZoom.map((z: any) => z.type)).toEqual(['slider', 'inside']);
    for (const z of x.dataZoom) expect(z).toMatchObject({ xAxisIndex: 0, startValue: 0, zoomLock: true, filterMode: 'empty' });
    expect(x.dataZoom[0].endValue).toBeLessThan(39);
    expect(x.xAxis.axisLabel).toMatchObject({ rotate: 40, interval: 0 });
    // 名称有相同的长前缀：从中间省略，保留能区分各项的结尾
    expect(x.xAxis.axisLabel.formatter('华东大区·上海浦东新区第12营业部')).toMatch(/^华.*….*营业部$/);
    expect(fit(await spec('many', 'bar', { style: { scroll: false } })).dataZoom).toEqual([]);
  });

  test('横向柱图：竖向滚动条，类别名最多占宽度的 30%', async () => {
    const x = fit(await spec('many', 'barh'));
    expect(x.dataZoom[0].yAxisIndex).toBe(0);
    expect(textWidth(x.yAxis.axisLabel.formatter('华东大区·上海浦东新区第12营业部'))).toBeLessThanOrEqual(560 * 0.3);
  });

  test('类别少时不滚动、不倾斜', async () => {
    for (const id of ['normal', 'single', 'flat']) {
      const x = fit(await spec(id, 'bar'));
      expect(x.dataZoom, id).toEqual([]);
      expect(x.xAxis.axisLabel.rotate, id).toBe(0);
    }
  });

  test('负值：圆角朝下，数据标签在柱子下方', async () => {
    const data = (await spec('negative', 'bar')).option.series[0].data as any[];
    const neg = data.find(x => x.value < 0), pos = data.find(x => x.value > 0);
    expect(neg.itemStyle.borderRadius).toEqual([0, 0, 2, 2]);
    expect(neg.label.position).toBe('bottom');
    expect(pos.itemStyle.borderRadius).toEqual([2, 2, 0, 0]);
    const h = (await spec('negative', 'barh')).option.series[0].data as any[];
    expect(h.find(x => x.value < 0).itemStyle.borderRadius).toEqual([2, 0, 0, 2]);
  });
});

describe('堆积柱图', () => {
  test('占比：合计为 0 时占比为 0；有负数时按绝对值算，不超过 ±100%', async () => {
    for (const v of (await spec('zeros', 'stackp')).option.series.flatMap((x: any) => x.data.map((y: any) => y.value))) expect(v).toBe(0);
    const ser = (await spec('negative', 'stackp')).option.series as any[];
    for (let i = 0; i < ser[0].data.length; i++) {
      const vs = ser.map(x => x.data[i].value as number);
      for (const v of vs) expect(Math.abs(v)).toBeLessThanOrEqual(1);
      const t = vs.reduce((a, b) => a + Math.abs(b), 0);
      expect(t === 0 || Math.abs(t - 1) < 1e-9).toBe(true);
    }
  });
});

describe('环图', () => {
  test('有负数：只画正数，底部注明有几项没画出', async () => {
    const s = await spec('negative', 'pie');
    expect(s.option.series[0].data.every((x: any) => x.value > 0)).toBe(true);
    expect(s.option.title[0].subtext).toBe('金额正数合计');
    expect(s.option.title[1]).toMatchObject({ text: '另有 3 项为 0 或负数，没有画出', bottom: 0 });
  });
  test('全是 0：显示说明，建议换成柱图', async () => {
    expect((await spec('zeros', 'pie')).empty).toMatch(/都是 0 或负数.*柱图/);
  });
  test('只有一项：不画分隔线和外侧标签（必然是 100%），名称写在中间；组件很小时不显示外侧标签', async () => {
    const s = await spec('single', 'pie');
    expect(s.option.series[0].itemStyle.borderWidth).toBe(0);
    expect(fit(s, 560, 300).series[0].label.show).toBe(false);
    expect(s.option.title[0].subtext).toBe('华东');
    const n = await spec('normal', 'pie');
    expect(fit(n, 240, 170).series[0].label.show).toBe(false);
    expect(fit(n, 560, 300).series[0].label.show).toBe(true);
  });
  test('类别多：前 5 项 + 其他', async () => {
    const data = (await spec('many', 'pie')).option.series[0].data as any[];
    expect(data).toHaveLength(6);
    expect(data.at(-1)).toMatchObject({ name: '其他 35 项', itemStyle: { color: LIGHT.mute } });
  });
});

describe('散点图', () => {
  test('点太少或数值都一样：不分象限、不画平均线', async () => {
    for (const id of ['single', 'flat']) {
      const s = await spec(id, 'scatter');
      expect(s.option.graphic, id).toEqual([]);
      expect(s.option.series[0].markLine, id).toBeUndefined();
    }
    expect((await spec('normal', 'scatter')).option.graphic).toHaveLength(4);
    expect((await spec('single', 'scatter')).option.title).toBeUndefined();
  });
  test('平均值写在绘图区上方的说明里，不放在线端；靠近上边的点名称移到点的下方', async () => {
    const s = await spec('sparse', 'scatter'), o = s.option, top = o.grid.top;
    expect(o.title.text).toMatch(/^虚线为平均：金额 [\d.]+万 · 利润率 [\d.]+%$/);
    expect(o.title.top + 11).toBeLessThan(top);
    expect(o.series[0].markLine.label.show).toBe(false);
    expect(o.series[0].markLine.data.every((x: any) => !x.label)).toBe(true);
    // 说明太长时按宽度截断
    expect(fit(s, 300).title.textStyle.width).toBe(300 - o.grid.left - o.grid.right);
    // 象限名称：放得下时显示；很窄时放不下左右两个名称，隐藏，名称也不再需要避开它们
    expect(fit(s, 560).graphic.map((x: any) => x.invisible)).toEqual([false, false, false, false]);
    expect(fit(s, 260).graphic.map((x: any) => x.invisible)).toEqual([true, true, true, true]);
  });
  test('点的名称不超出绘图区、不压住四角的象限名称：依次换到下方、右侧、左侧', async () => {
    const s = await spec('sparse', 'scatter'), g = s.option.grid, lay = fit(s, 560, 300).series[0].labelLayout as (p: any) => any;
    // 名称框 30×14，点 11×11；labelRect 的位置故意给成上一次偏移后的位置，结果只取决于点的位置
    const at = (x: number, y: number) => lay({ rect: { x, y, width: 11, height: 11 }, labelRect: { x: -999, y: -999, width: 30, height: 14 } });
    expect(at(300, 150)).toEqual({ hideOverlap: true, dx: 0, dy: 0 });
    // 贴着上边：上方放不下，换到下方
    expect(at(300, g.top + 1)).toEqual({ hideOverlap: true, dx: 0, dy: 11 + 5 + 5 + 14 });
    // 左上角象限名称的正下方：上方压住象限名称，换到下方
    expect(at(g.left + 20, g.top + 6 + 14 + 8).dy).toBe(11 + 5 + 5 + 14);
    // 贴着左边：上方、下方都超出左边，换到右侧
    expect(at(g.left - 2, 150)).toMatchObject({ dx: 5 + 11 / 2 + 15 });
    // 点在左上角象限名称上：哪都会压住时，选压得最少的位置，不回到绘图区外面
    expect(at(g.left + 30, g.top - 5).dy).toBe(11 + 5 + 5 + 14);
    // 面积很小，哪都放不下：留在上方
    expect((fit(s, 120, 90).series[0].labelLayout as (p: any) => any)({ rect: { x: 60, y: 40, width: 11, height: 11 }, labelRect: { x: 0, y: 0, width: 30, height: 14 } })).toMatchObject({ dx: 0, dy: 0 });
  });
  test('点挤在一起时，名称避开别的点和前面放好的名称', () => {
    // 第二个点正上方紧挨着第三个点
    const dots = [{ x: 10, y: 10, size: 10 }, { x: 0, y: 0, size: 10 }, { x: 0, y: 2, size: 10 }, { x: 0, y: -2, size: 10 }], px = (d: { x: number; y: number }) => ({ x: 95 + d.x * 10, y: 195 - d.y * 10, width: 10, height: 10 });
    const lay = placeLabel({ x: 0, y: 0, width: 400, height: 300 }, [], dots), at = (i: number) => lay({ dataIndex: i, rect: px(dots[i]), labelRect: { x: 0, y: 0, width: 30, height: 14 } });
    const round = () => dots.map((_, i) => { const r = at(i); return [r.dx, r.dy]; }), side = [5 + 5 + 15, 5 + 5 + 7];
    // 第二个点：上面、下面都有点，换到右侧；第一、第三个点上面空着，不动
    const first = round();
    expect(first.slice(0, 3)).toEqual([[0, 0], side, [0, 0]]);
    // 重新布局结果不变
    expect(round()).toEqual(first);
  });
  test('点多时默认不显示名称，明确打开时显示', async () => {
    expect((await spec('many', 'scatter')).option.series[0].label.show).toBe(false);
    expect((await spec('many', 'scatter', { style: { labels: true } })).option.series[0].label.show).toBe(true);
    expect((await spec('normal', 'scatter')).option.series[0].label.show).toBe(true);
  });
  test('比率指标全部为空（分母为 0）：显示空状态', async () => {
    expect((await spec('zeros', 'scatter')).empty).toBeTruthy();
  });
});

describe('标签宽度', () => {
  test('短名称不截断（估算留了余量）；长名称从中间省略', async () => {
    const x = fit(await spec('normal', 'barh')), h = fit(await spec('normal', 'heat'));
    for (const n of ['华东', '东北']) { expect(x.yAxis.axisLabel.formatter(n)).toBe(n); expect(h.yAxis.axisLabel.formatter(n)).toBe(n); }
    expect(clip('华东大区·上海浦东新区第12营业部', 96)).toMatch(/^华东?…/);
    expect(clip('华东', 96)).toBe('华东');
  });
  test('柱子都是 0 时，绘图区中间注明', async () => {
    expect((await spec('zeros', 'bar')).option.graphic[0].style.text).toBe('金额都是 0');
    expect((await spec('zeros', 'stack')).option.graphic[0].style.text).toBe('金额都是 0');
    expect((await spec('normal', 'bar')).option.graphic).toEqual([]);
  });
  test('孤立的点画成实心大圆点', async () => {
    const now = (await spec('sparse', 'trend')).option.series[0].data as any[];
    expect(now[4]).toMatchObject({ symbol: 'circle', symbolSize: 8 });
    expect(typeof now[0]).toBe('number');
  });
});

describe('HTML 组件', () => {
  test('指标卡没有数据：显示“—”，检查看板提示没有数据', async () => {
    const { d } = await load('empty', 'kpi');
    expect(hasData(d)).toBe(false);
    expect(await html('empty', 'kpi')).toContain('—');
  });
  test('红绿只表示涨跌：负数本身不标红，交叉表的数据条换成灰色', async () => {
    expect(await html('negative', 'rank')).toMatch(/<em>-/);
    expect(await html('negative', 'cross')).toMatch(/class="[^"]*\bdb minus"/);
  });
  test('目标完成率没有去年同期：说明原因，不显示“目标 0”', async () => {
    const out = await html('noprev', 'goal');
    expect(out).toContain('没有去年同期数据');
    expect(out).toContain('算不出目标');
    expect(out).not.toContain('目标 0');
  });
  test('目标完成率：达成的对勾和上涨同色，跟着涨跌配色的设置变', async () => {
    const e = await engine('normal'), color = (trendColor: string) => e.run('update_settings', { trendColor });
    try {
      expect(await html('normal', 'goal', { growth: 0.1 })).toContain('<small class="up" aria-label="达成">');
      await color('intl');
      expect(await html('normal', 'goal', { growth: 0.1 })).toContain('<small class="down" aria-label="达成">');
    } finally { await color('cn'); }
  });
  test('目标完成率：去年同期为负数或 0 时不设目标，不会出现“负数达成”', async () => {
    const { d } = await load('negative', 'goal');
    for (const r of d.rows) if (r.goal != null) expect(r.goal).toBeGreaterThan(0);
    expect(d.rows.filter(r => r.done != null).every(r => r.cur > 0)).toBe(true);
    const out = await html('negative', 'goal');
    expect(out).toMatch(/（\d 项没有目标）/);
    // 没有目标的行是中性空轨道，有目标的行是指标颜色的浅色轨道
    const none = d.rows.filter(r => !(r.goal > 0)).length;
    expect(out.match(/class="track nogoal"/g)?.length).toBe(none);
    expect(out.match(/class="track"/g)?.length).toBe(d.rows.length - none);
  });
  test('排行榜名称列按名称长度变宽，最多占三分之一；长名称不省略，折成两行', async () => {
    const nw = async (id: string) => +(await html(id, 'rank')).match(/--nw:(\d+)px/)![1];
    expect(await nw('many')).toBeGreaterThan(await nw('normal'));
    expect(await nw('many')).toBeLessThanOrEqual(168);
    expect(await html('many', 'rank')).toContain('>华东大区·上海浦东新区第1营业部<');
  });
});

describe('配置校验', () => {
  test('style.scroll 只接受 true / false，只对柱图、堆积柱图、热力图开放', async () => {
    const e = await engine('normal'), w = e.widget('bar');
    expect(() => e.checkWidget({ ...w, style: { scroll: false } })).not.toThrow();
    expect(() => e.checkWidget({ ...w, style: { scroll: 'no' as unknown as boolean } })).toThrow(/style\.scroll/);
    expect(e.types.heat.styles).toContain('scroll');
    expect(e.types.pie.styles).not.toContain('scroll');
  });
});

describe('数值格式', () => {
  test('万亿和很小的数', () => {
    expect(num(1.2e12)).toBe('1.2万亿');
    expect(num(3.4e11)).toBe('3400亿');
    expect(num(0.0003)).toBe('0.0003');
    expect(num(-0.001)).toBe('-0.001');
    expect(num(0)).toBe('0');
    expect(num(0.004, 1)).toBe('0.004');
    expect(num(12.5)).toBe('12.5');
  });
  test('坐标轴刻度最多 2 位小数，刻度间隔小时不重复；格子里用 1 位小数', async () => {
    const { f } = await load('normal', 'scatter');
    expect([0.1025, 0.105, 0.1075, 0.11].map(v => f(v, 'rate', 'axis'))).toEqual(['10.25%', '10.5%', '10.75%', '11%']);
    expect(f(12500, 'amt', 'axis')).toBe('1.25万');
    expect(f(3114000, 'amt', 'short')).toBe('311万');
    expect(f(32287700, 'amt', 'short')).toBe('3229万');
    expect(f(123400, 'amt', 'short')).toBe('12.3万');
    expect(f(1234, 'amt', 'short')).toBe('1,234');
    expect(f(0.5612, 'rate', 'short')).toBe('56.1%');
    expect(f(0.51, 'rate', 'short')).toBe('51.0%');
    expect(f(0.10789, 'rate', 'short')).toBe('10.8%');
  });
  test('时间点：月跨年、周从周一开始', () => {
    expect(periods({ from: '2025-11-20', to: '2026-02-03' }, 'month')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(periods({ from: '2026-12-02', to: '2026-12-15' }, 'week')).toEqual(['2026-11-30', '2026-12-07', '2026-12-14']);
    expect(periods({ from: '2026-02-27', to: '2026-03-01' }, 'day')).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
  });
});
