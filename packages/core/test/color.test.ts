// 图表配色：每套都分得开、看得清；看板选配色；公司配色和主题色换算出来的颜色看得清。
import { describe, expect, test } from 'vitest';
import {
  builtinWidgets, changeSettings, CHART_COLORS, closeColors, colorCss, colorVars, contrast, createEngine, createMemoryStore, eightColors, lookOf, PALETTE_NAMES, paletteColors, PALETTES,
  type BIConfig, type DataSource, type Look, type PaletteKey, type Settings
} from '../src';

const CARD = { light: '#ffffff', dark: '#181d26' }, MODES = ['light', 'dark'] as const, KEYS = Object.keys(PALETTES) as Exclude<PaletteKey, 'custom'>[];
const look = (x: Partial<Look>): Look => ({ accent: '', palette: 'classic', colors: [], ...x });

// 色觉模拟：Machado 等 2009，红色盲、绿色盲。颜色的距离用 OKLab × 100
type V3 = [number, number, number];
const SIM = { 红色盲: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]], 绿色盲: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]] };
const linear = (h: string) => [1, 3, 5].map(i => { const c = parseInt(h.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as V3;
const lab = ([r, g, b]: V3): V3 => {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
const seen = (h: string, how?: keyof typeof SIM) => { const c = linear(h); return lab(how ? SIM[how].map(m => Math.min(1, Math.max(0, m[0] * c[0] + m[1] * c[1] + m[2] * c[2]))) as V3 : c); };
const far = (a: string, b: string, how?: keyof typeof SIM) => { const x = seen(a, how), y = seen(b, how); return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
const hue = (h: string) => { const [, a, b] = seen(h); return (Math.atan2(b, a) * 180) / Math.PI; };

describe.each(KEYS)('内置配色 %s', k => {
  test.each(MODES)('%s：相邻的颜色分得开，红绿色盲也分得开；和卡片底色分得开', m => {
    const cs = PALETTES[k][m];
    expect(cs).toHaveLength(8);
    expect(cs.every(c => /^#[0-9a-f]{6}$/.test(c))).toBe(true);
    cs.forEach((a, i) => cs.slice(i + 1).forEach((b, j) => expect(far(a, b), `第 ${i + 1}、${i + j + 2} 个`).toBeGreaterThanOrEqual(9)));
    for (let i = 0; i < 7; i++) {
      expect(far(cs[i], cs[i + 1]), `第 ${i + 1}、${i + 2} 个`).toBeGreaterThanOrEqual(15);
      for (const how of ['红色盲', '绿色盲'] as const) expect(far(cs[i], cs[i + 1], how), `${how}看第 ${i + 1}、${i + 2} 个`).toBeGreaterThanOrEqual(8);
    }
    // 浅色主题里允许偏淡的填色，图上有数字和提示框；细线用另外加深过的
    for (const c of cs) expect(contrast(c, CARD[m]), c).toBeGreaterThanOrEqual(m === 'dark' ? 3 : 2);
  });
  test('深色主题里还认得出是同一个颜色', () => {
    PALETTES[k].light.forEach((c, i) => expect(Math.abs(((hue(c) - hue(PALETTES[k].dark[i]) + 540) % 360) - 180), `第 ${i + 1} 个`).toBeLessThanOrEqual(25));
  });
  test.each(MODES)('%s：细线在卡片上看得清，加深以后也不会撞色；通栏标题上的白字看得清', m => {
    if (k === 'classic') return;
    const v = colorVars(look({ palette: k }), m), ts = [1, 2, 3, 4, 5, 6, 7, 8].map(i => v[`t${i}`]);
    for (const t of ts) expect(contrast(t, CARD[m]), t).toBeGreaterThanOrEqual(3);
    for (const b of [v.band, v.band2]) expect(contrast(b, '#ffffff'), `通栏标题 ${b}`).toBeGreaterThanOrEqual(5);
    expect(closeColors(ts)).toEqual([]);
  });
});

describe('换算', () => {
  test('用经典配色、没有主题色时不出样式；设了的部分才覆盖', () => {
    expect(colorCss(look({}))).toBe('');
    expect(Object.keys(colorVars(look({ accent: '#c8102e' }), 'light')).sort()).toEqual(['hover', 'on', 'pri', 'pri-bg']);
    expect(colorCss(look({ accent: '#c8102e', palette: 'fresh' }))).toMatch(/^\.anbi\{[^{}]+\}@media\(prefers-color-scheme:dark\)\{\.anbi:not\(\[data-theme=light\]\)\{[^{}]+\}\}\.anbi\[data-theme=dark\]\{[^{}]+\}$/);
  });
  test('什么主题色、公司配色都看得清：字在底色上 4.5 以上，线条在卡片上 3 以上', () => {
    for (const c of ['#c8102e', '#ffe600', '#000000', '#ffffff', '#00ff66', '#7a7a7a', '#1a0a6b']) for (const m of MODES) {
      const v = colorVars(look({ accent: c, palette: 'custom', colors: [c] }), m);
      expect(contrast(v.pri, v['pri-bg']), `${c} ${m} 选中的字`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v.on, v.pri), `${c} ${m} 按钮上的字`).toBeGreaterThanOrEqual(4.5);
      for (let i = 1; i <= 8; i++) expect(contrast(v[`t${i}`], CARD[m]), `${c} ${m} 第 ${i} 条线`).toBeGreaterThanOrEqual(3);
    }
  });
  test('公司配色不够 8 个时用内置的补，跳过和已有的太接近的', () => {
    expect(eightColors([])).toEqual(CHART_COLORS);
    const out = eightColors(['#2060e8', '#c8102e']);
    expect([out.length, new Set(out).size, out.slice(0, 2), out.includes('#2563eb')]).toEqual([8, 8, ['#2060e8', '#c8102e'], false]);
    expect(closeColors(['#c8102e', '#2563eb', '#c8142f'])).toEqual([[1, 3]]);
  });
  test('有正有负的热力图：两端的颜色分得开，主色是暖色时负的一端换成蓝色', () => {
    const NEG = { light: '#b45309', dark: '#e08a4f' };
    for (const k of KEYS.slice(1)) for (const m of MODES) { const v = colorVars(look({ palette: k }), m); expect(far(v.hn ?? NEG[m], v.h3), `${k} ${m}`).toBeGreaterThanOrEqual(15); }
    expect([colorVars(look({ palette: 'warm' }), 'light').hn, colorVars(look({ palette: 'fresh' }), 'light').hn]).toEqual(['#2563eb', undefined]);
  });
});

const source: DataSource = { dateRange: async () => ({ from: '2025-01-01', to: '2026-03-31' }), query: async () => ({ rows: [] }), values: async () => [], detail: async () => ({ rows: [], total: 0 }) };
const conf = (settings?: Partial<Settings>): BIConfig => ({
  menu: [{ id: 'm', title: '目录', items: ['d'] }], published: {}, ...(settings && { settings }),
  dashboards: { d: { title: '看板', dataset: 'a', widgets: [{ id: 'w', type: 'bar', title: '图', w: 6, dims: ['area'], measures: ['fee'] }] } },
  datasets: { a: { id: 'a', title: '数据', table: 'dw.a', dateField: 'dt', dims: { area: { label: '区域' } }, measures: { fee: { label: '手续费', unit: '元' } } } }
});
const boot = async (settings?: Partial<Settings>) => createEngine({ store: createMemoryStore(conf(settings), { types: builtinWidgets }), source, canAdmin: true });

describe('选配色', () => {
  test('看板自己选的优先，没选就用系统设置的；公司配色没填时当没选', () => {
    const s = { accent: '', palette: 'fresh' as const, colors: [] as string[] };
    expect([lookOf(s).palette, lookOf(s, 'wine').palette, lookOf(s, 'custom').palette, lookOf({ ...s, palette: 'custom' }).palette, lookOf({ ...s, colors: ['#c8102e'] }, 'custom').palette]).toEqual(['fresh', 'wine', 'fresh', 'classic', 'custom']);
    expect(paletteColors({ palette: 'custom', colors: ['#c8102e'] }, 'light')[0]).toBe('#c8102e');
  });
  test('命令：换上、跟回系统、撤销；历史里写得出改了什么', async () => {
    const e = await boot();
    await e.run('update_dashboard', { palette: 'warm' });
    expect(e.board().palette).toBe('warm');
    await e.run('update_dashboard', { palette: 'default' });
    expect('palette' in e.board()).toBe(false);
    await e.run('undo');
    expect(e.board().palette).toBe('warm');
    const { items } = await e.run('list_versions', {});
    expect(JSON.stringify(items)).toContain('配色「暖阳」');
    expect((await e.run('get_version', { version: items.at(-1).version })).diff).toContain('配色');
    const id = (await e.run('create_dashboard', { title: '新看板', dataset: 'a', palette: 'soft' })).dashboard as string;
    expect(e.board(id).palette).toBe('soft');
  });
  test('没有的配色、没填的公司配色都拦住，说清怎么办', async () => {
    const e = await boot();
    await expect(e.run('update_dashboard', { palette: 'neon' })).rejects.toThrow(/classic/);
    await expect(e.run('update_dashboard', { palette: 'custom' })).rejects.toThrow('公司配色还没有填');
    await expect(e.run('update_settings', { palette: 'custom' })).rejects.toThrow('还没有填公司配色');
    await e.run('update_settings', { palette: 'custom', colors: ['#c8102e', '#f0a500'] });
    await e.run('update_dashboard', { palette: 'custom' });
    expect(lookOf(e.settings, e.board().palette)).toMatchObject({ palette: 'custom', colors: ['#c8102e', '#f0a500'] });
  });
  test('清空公司配色：默认配色回到内置的，选了它的看板跟着系统走，不出错', async () => {
    const e = await boot({ palette: 'custom', colors: ['#c8102e'] });
    await e.run('update_dashboard', { palette: 'custom' });
    await e.run('update_settings', { colors: [] });
    expect([e.settings.palette, lookOf(e.settings, e.board().palette).palette]).toEqual(['classic', 'classic']);
    expect(changeSettings({ palette: 'custom', colors: ['#c8102e'] }, {}, ['colors'])).toEqual({});
  });
  test('每套都有名称，AI 的参数里列得全', () => {
    expect(Object.keys(PALETTE_NAMES)).toEqual([...KEYS, 'custom']);
  });
});
