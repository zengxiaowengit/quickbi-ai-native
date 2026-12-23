// 配色：内置几套图表配色；公司自己的颜色和主题色只给浅色的，深浅两种主题要用的整套颜色由这里算出来，保证看得清。
// 用 OKLCH（亮度 L、浓度 C、色相 H）：只动亮度时，看起来还是同一个颜色。
import type { PaletteKey, Settings } from './types';

/**
 * 内置的图表配色。第一个颜色是主色：单个指标的图、数据条、热力图用它。
 * 每套都用色觉模拟校验过（test/color.test.ts）：在浅色、深色卡片上，相邻的颜色红绿色盲也分得开。改颜色要重新跑测试。
 * classic 和 styles/base.css 里的 --s1 至 --s8 一致
 */
export const PALETTES: Record<Exclude<PaletteKey, 'custom'>, { title: string; light: string[]; dark: string[] }> = {
  classic: { title: '经典', light: ['#2563eb', '#eea536', '#14a3b8', '#8b7cf6', '#a35a2a', '#6ebdf3', '#0a8470', '#872e78'], dark: ['#3a72e8', '#d58a17', '#0e9db1', '#8b7cf6', '#b46b3f', '#54a3e9', '#008370', '#cc70c0'] },
  business: { title: '商务', light: ['#2b5291', '#cb970f', '#4993d9', '#994a61', '#2aa48d', '#dd6d4c', '#7267ae', '#779310'], dark: ['#416aaa', '#c29305', '#439bd8', '#a15268', '#2da58f', '#de6c4d', '#8972d7', '#728e02'] },
  fresh: { title: '清新', light: ['#019f85', '#429cf9', '#ec9e56', '#8464db', '#8fa410', '#ef67a3', '#216bb5', '#a36a01'], dark: ['#029e85', '#409bfa', '#d98344', '#8365db', '#809f00', '#f65c94', '#216cb9', '#a36a03'] },
  warm: { title: '暖阳', light: ['#e9721f', '#1b93ae', '#8b4397', '#c7b431', '#3e64b7', '#4faa49', '#c14a75', '#804605'], dark: ['#d9680d', '#239db3', '#8b53a8', '#a0a151', '#3a68c4', '#3c9b34', '#c73e84', '#975d20'] },
  elegant: { title: '典雅', light: ['#6d4ac2', '#de8d21', '#0094a9', '#e54a7e', '#0077ee', '#87ab4d', '#9f413f', '#66a4f4'], dark: ['#7352c8', '#d48401', '#0093a5', '#e24a78', '#197ef6', '#82a64c', '#ab4e49', '#769bdf'] },
  wine: { title: '酒红', light: ['#a8324a', '#468ac3', '#db9b27', '#61409f', '#0fab91', '#eb6f56', '#186696', '#829825'], dark: ['#b33f54', '#5191d0', '#c99001', '#7559bc', '#0caa93', '#ea6d58', '#15729d', '#7b8c10'] },
  soft: { title: '柔和', light: ['#6e8dd8', '#e99f60', '#15aeab', '#9a5b9a', '#789038', '#dc7f97', '#0179a9', '#a56618'], dark: ['#6e8dd8', '#c88e49', '#14adab', '#995793', '#798b30', '#d67a94', '#1675ac', '#a16016'] }
};
/** 全部可选的配色和名称。custom 是管理员在系统设置里填的公司配色 */
export const PALETTE_NAMES = { ...Object.fromEntries(Object.entries(PALETTES).map(([k, p]) => [k, p.title])), custom: '公司配色' } as Record<PaletteKey, string>;
/** 内置的图表颜色（经典，浅色主题） */
export const CHART_COLORS = PALETTES.classic.light;
/** 画面用什么颜色：主题色，加一套图表配色。colors 只有用公司配色时才有 */
export interface Look { accent: string; palette: PaletteKey; colors: string[] }
/** 看板现在用的颜色：看板自己选的配色，没选就用系统设置的。选了公司配色但没填的，当没选 */
export function lookOf(s: Pick<Settings, 'accent' | 'palette' | 'colors'>, own?: PaletteKey): Look {
  const ok = (k?: PaletteKey) => k && (k !== 'custom' || s.colors.length > 0) && k;
  return { accent: s.accent, palette: ok(own) || ok(s.palette) || 'classic', colors: s.colors };
}
export const HEX = /^#[0-9a-f]{6}$/i;
const LIGHT = '#ffffff', DARK = '#181d26';

type Lch = [number, number, number];
const linear = (hex: string) => [1, 3, 5].map(i => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
function lab(hex: string): Lch {
  const [r, g, b] = linear(hex), l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const lch = (hex: string): Lch => { const [l, a, b] = lab(hex); return [l, Math.hypot(a, b), Math.atan2(b, a)]; };
/** 屏幕显示不出来的颜色，降低浓度直到显示得出来 */
function hexOf([l, c, h]: Lch): string {
  for (let k = c; ; k -= 0.004) {
    const a = Math.max(0, k) * Math.cos(h), b = Math.max(0, k) * Math.sin(h), x = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3, y = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, z = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z, -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z];
    if (k <= 0 || rgb.every(v => v > -0.001 && v < 1.001)) return `#${rgb.map(v => { const u = Math.min(1, Math.max(0, v)); return Math.round((u <= 0.0031308 ? u * 12.92 : 1.055 * u ** (1 / 2.4) - 0.055) * 255).toString(16).padStart(2, '0'); }).join('')}`;
  }
}
const lum = (hex: string) => { const [r, g, b] = linear(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** 对比度，1–21。文字要 4.5 以上，线条和图形要 3 以上 */
export function contrast(a: string, b: string): number { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
/** 和底色的对比不够时，调亮或调深到够为止 */
function readable(hex: string, bg: string, min: number): string {
  const [l0, c, h] = lch(hex), step = lum(bg) < 0.2 ? 0.01 : -0.01;
  let out = hex.toLowerCase();
  for (let l = l0 + step; contrast(out, bg) < min && l > 0 && l < 1; l += step) out = hexOf([l, c, h]);
  return out;
}

/** 太接近、图里不好分辨的几对颜色（第几个，从 1 开始） */
export function closeColors(colors: string[]): [number, number][] {
  const xs = colors.map(lab), out: [number, number][] = [];
  xs.forEach((a, i) => xs.slice(i + 1).forEach((b, j) => { if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.1) out.push([i + 1, i + j + 2]); }));
  return out;
}
/** 补满 8 个：先用内置颜色里和已有的不接近的 */
export function eightColors(colors: string[]): string[] {
  const out = colors.slice(0, 8).map(c => c.toLowerCase());
  for (const far of [true, false]) for (const c of CHART_COLORS) if (out.length < 8 && !out.includes(c) && (!far || !closeColors([...out, c]).some(p => p[1] === out.length + 1))) out.push(c);
  return out;
}

/** 顺序色和数据条：[变量, 亮度, 浓度占原色的比例]，取自内置蓝色 */
const SCALE: Record<'light' | 'dark', [string, number, number][]> = {
  light: [['h0', 0.97, 0.07], ['h1', 0.882, 0.27], ['h2', 0.714, 0.66], ['h3', 0.546, 1], ['h4', 0.379, 0.64], ['bar', 0.9, 0.22]],
  dark: [['h0', 0.285, 0.23], ['h1', 0.38, 0.46], ['h2', 0.51, 0.78], ['h3', 0.67, 0.72], ['h4', 0.86, 0.3], ['bar', 0.375, 0.42]]
};
/** 双向色阶负的一端：内置的是橙色。主色也是橙、红、黄时，两端分不清，换成蓝色 */
const COOL = { light: '#2563eb', dark: '#5c94f2' }, isWarm = (h: number) => h > -0.4 && h < 1.9;
/** 一套配色在一种主题下的 8 个颜色 */
export function paletteColors(x: Pick<Look, 'palette' | 'colors'>, mode: 'light' | 'dark'): string[] {
  if (x.palette !== 'custom') return PALETTES[x.palette][mode];
  const all = eightColors(x.colors);
  return mode === 'dark' ? all.map(c => readable(c, DARK, 3)) : all;
}
/** 一种主题下要换掉的 CSS 变量（不带 --）。和内置的一样时不出现 */
export function colorVars(x: Look, mode: 'light' | 'dark'): Record<string, string> {
  const dark = mode === 'dark', card = dark ? DARK : LIGHT, out: Record<string, string> = {};
  if (x.accent) {
    const [l, c, h] = lch(x.accent), bg = hexOf(dark ? [0.31, Math.min(c, 0.2) * 0.35, h] : [0.95, Math.min(c, 0.2) * 0.12, h]);
    out['pri-bg'] = bg;
    out.pri = readable(dark ? hexOf([Math.max(l, 0.7), c * 0.8, h]) : x.accent, bg, 4.5);
    out.on = contrast(out.pri, '#ffffff') >= 4.5 ? '#ffffff' : '#0e131c';
    out.hover = hexOf(dark ? [0.285, Math.min(c, 0.2) * 0.12, h] : [0.97, Math.min(c, 0.2) * 0.05, h]);
  }
  if (x.palette !== 'classic') {
    const all = paletteColors(x, mode), [, c, h] = lch(paletteColors(x, 'light')[0]);
    all.forEach((v, i) => { out[`s${i + 1}`] = v; out[`t${i + 1}`] = readable(v, card, 3); });
    for (const [k, l, f] of SCALE[mode]) out[k] = hexOf([l, c * f, h]);
    if (isWarm(h)) out.hn = COOL[mode];
    out.band = hexOf([0.379, c * 0.64, h]);
    out.band2 = readable(hexOf([0.546, c, h]), '#ffffff', 5);
  }
  return out;
}
/** 覆盖内置主题的样式；没有设颜色时为空。选择器和 base.css 一样，写在它后面就生效 */
export function colorCss(x: Look): string {
  const css = (m: 'light' | 'dark') => Object.entries(colorVars(x, m)).map(([k, v]) => `--${k}:${v}`).join(';'), light = css('light'), dark = css('dark');
  return light && `.anbi{${light}}@media(prefers-color-scheme:dark){.anbi:not([data-theme=light]){${dark}}}.anbi[data-theme=dark]{${dark}}`;
}
