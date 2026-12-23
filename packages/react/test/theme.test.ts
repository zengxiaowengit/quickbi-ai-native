// 深色、浅色主题：两套变量完整一致；图表颜色从主题读取；用户可以切换，接入方可以固定
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CHART_COLORS, colorVars, contrast as ratio, PALETTES, type Engine, type PaletteKey } from '@anbi/core';
import { Anbi } from '../src/Anbi';
import { charts, contrast, readable } from '../src/widgets/charts';
import { colorsFrom, type Colors } from '../src/theme';
import { bootScenario, LIGHT } from './scenarios';

const css = readFileSync(join(import.meta.dirname, '../src/styles/base.css'), 'utf8');
/** 一个规则块里的 CSS 变量 */
const vars = (selector: string) => {
  const at = css.indexOf(selector + '{');
  expect(at, `样式表里要有 ${selector}`).toBeGreaterThanOrEqual(0);
  const body = css.slice(at + selector.length + 1, css.indexOf('}', at));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):([^;]+)/g)].map(m => [m[1], m[2].trim()]));
};
const light = vars('.anbi'), dark = vars('.anbi[data-theme=dark]'), auto = vars('@media(prefers-color-scheme:dark){.anbi:not([data-theme=light])');
const colorsOf = (v: Record<string, string>) => colorsFrom(k => v[k], 'sans-serif');
const DARK = colorsOf(dark);
/** 每套内置配色，在一种主题下的整套颜色 */
const OTHERS = (Object.keys(PALETTES) as PaletteKey[]).flatMap(palette => (['light', 'dark'] as const).map(m => [`${palette} ${m}`, colorsOf({ ...(m === 'light' ? light : dark), ...colorVars({ accent: '', palette, colors: [] }, m) })] as const));

describe('主题变量', () => {
  test('跟随系统的深色和手动选的深色是同一套变量', () => {
    expect(auto).toEqual(dark);
  });

  test('深色主题覆盖了浅色主题里所有和颜色有关的变量', () => {
    const missing = Object.keys(light).filter(k => !['font', 'radius', 'radius-s'].includes(k) && !(k in dark));
    expect(missing, `深色主题缺少：${missing.join('、')}`).toEqual([]);
  });

  test('配色换算用的内置颜色和样式表一致：原样填内置的颜色，主题几乎不变', () => {
    expect([PALETTES.classic.light, PALETTES.classic.dark]).toEqual([light, dark].map(v => [1, 2, 3, 4, 5, 6, 7, 8].map(i => v[`s${i}`])));
    expect(CHART_COLORS[0]).toBe(light.pri);
    const v = colorVars({ accent: light.pri, palette: 'custom', colors: CHART_COLORS }, 'light');
    expect([v.s1, v.s8, v.h3]).toEqual([light.s1, light.s8, light.h3]);
    expect(ratio(v.pri, light.pri)).toBeLessThan(1.05);
  });
  test('测试用的浅色主题和样式表一致', () => {
    expect(colorsOf(light)).toEqual(LIGHT);
  });
});

describe('图表跟着主题取色', () => {
  async function heat(C: Colors) {
    const e = await bootScenario('normal'), w = e.eff(e.widget('heat')), d = await e.widgetData(w), m = w.measures![0];
    const o = charts.heat({ e, w, d, sel: null, C, f: e.formatter(w) }).option as Record<string, any>;
    const cells = o.series[0].data as { value: [number, number, number]; label: { color: string } }[];
    const lo = cells.reduce((a, c) => (c.value[2] < a.value[2] ? c : a)), hi = cells.reduce((a, c) => (c.value[2] > a.value[2] ? c : a));
    return { o, lo: lo.label.color, hi: hi.label.color, m };
  }

  test('热力图：色阶来自主题；格子里的文字按格子颜色选对比度高的', async () => {
    const l = await heat(LIGHT), dk = await heat(DARK);
    expect(l.o.visualMap.inRange.color).toEqual(LIGHT.heat);
    expect(dk.o.visualMap.inRange.color).toEqual(DARK.heat);
    // 浅色主题：浅格子深色字，深格子白字；深色主题的色阶方向相反
    expect([l.lo, l.hi]).toEqual([LIGHT.ink, LIGHT.card]);
    expect([dk.lo, dk.hi]).toEqual([DARK.ink, DARK.card]);
    // 不做入场动画：切换主题后马上打开看板时，图表会在动画中被重设，格子里的数字曾停在透明
    expect(l.o.animation).toBe(false);
  });

  test('对比度选择：深背景选浅色字，浅背景选深色字；认不出的颜色不出错', () => {
    expect(readable('#1f4fc4', '#1f2329', '#ffffff')).toBe('#ffffff');
    expect(readable('#eaf1fe', '#1f2329', '#ffffff')).toBe('#1f2329');
    expect(readable('rgb(157, 187, 255)', '#e8eaee', '#1d2027')).toBe('#1d2027');
    expect(readable('var(--x)', '#000', '#fff')).toBe('#000');
  });

  test('整条色阶上格子里的文字对比度都不低于 4.5:1（每套配色、深浅主题、单向和双向色阶）', async () => {
    for (const [name, C] of OTHERS) {
      for (const id of ['normal', 'negative']) {
        const x = await bootScenario(id), xw = x.eff(x.widget('heat')), xd = await x.widgetData(xw);
        const o = charts.heat({ e: x, w: xw, d: xd, sel: null, C, f: x.formatter(xw) }).option as Record<string, any>;
        const { min, max, inRange } = o.visualMap, stops = inRange.color as string[];
        for (const c of o.series[0].data as { value: number[]; label: { color: string } }[]) {
          const t = (c.value[2] - min) / (max - min), seg = Math.min(stops.length - 2, Math.floor(t * (stops.length - 1)));
          const [a, b] = [stops[seg], stops[seg + 1]].map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
          const k = t * (stops.length - 1) - seg, bg = a.map((v, j) => Math.round(v + (b[j] - v) * k)), ink = c.label.color.replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3');
          expect(contrast(bg, [1, 3, 5].map(i => parseInt(ink.slice(i, i + 2), 16))), `${name} ${id} rgb(${bg}) 上的 ${ink}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  test('环图：圆环按最长的名称收小，外侧标签放得下；中间的合计居中', async () => {
    const e = await bootScenario('normal');
    const id = (await e.run('add_widget', { widget: { type: 'pie', title: '渠道', w: 4, h: 300, dims: ['channel'], measures: ['amt'] } })).widget as string;
    const w = e.eff(e.widget(id)), d = await e.widgetData(w), s = charts.pie({ e, w, d, sel: null, C: LIGHT, f: e.formatter(w) });
    expect((s.option as any).title[0].textAlign).toBeUndefined();
    const narrow = s.fit!({ width: 360, height: 300 }).series[0], wide = s.fit!({ width: 800, height: 300 }).series[0], tiny = s.fit!({ width: 240, height: 170 }).series[0];
    expect(narrow.label.show).toBe(true);
    // 渠道名约 30px，加上引导线 30px
    expect(narrow.radius[1] + 30 + 30).toBeLessThanOrEqual(180);
    expect(wide.radius[1]).toBe(300 / 2 - 34);
    expect(tiny.label.show).toBe(false);
  });
});

describe('切换主题和配色', () => {
  const page = (e: Engine, theme?: 'light' | 'dark') => renderToStaticMarkup(createElement(Anbi, { engine: e, theme }));

  test('看板选了配色，页面就换成那套；换到别的看板跟着变；编辑时工具条上能选', async () => {
    const e = await bootScenario('normal'), home = e.state.dash;
    expect(page(e)).not.toContain(`--s1:${PALETTES.warm.light[0]}`);
    await e.run('update_dashboard', { palette: 'warm' });
    expect(page(e)).toContain(`--s1:${PALETTES.warm.light[0]}`);
    const { dashboard } = await e.run('create_dashboard', { title: '另一个', dataset: e.board().dataset });
    expect(page(e)).not.toContain(`--s1:${PALETTES.warm.light[0]}`);
    await e.run('open_dashboard', { dashboard: home });
    await e.run('set_layout', { edit: true });
    expect([dashboard === home, page(e).includes('<span>配色</span>')]).toEqual([false, true]);
  });

  test('按用户的选择设置主题；顶栏有切换入口', async () => {
    const e = await bootScenario('normal');
    expect(page(e)).not.toMatch(/data-theme=/);
    expect(page(e)).toContain('aria-label="主题"');
    await e.run('set_theme', { theme: 'dark' });
    expect(page(e)).toContain('data-theme="dark"');
  });

  test('接入方固定了主题：不跟随用户的选择，也不显示切换入口', async () => {
    const e = await bootScenario('normal');
    await e.run('set_theme', { theme: 'dark' });
    const html = page(e, 'light');
    expect(html).toContain('data-theme="light"');
    expect(html).not.toContain('aria-label="主题"');
  });
});
