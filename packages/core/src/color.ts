// 配色换算：管理员只给主题色和图表颜色，深浅两种主题要用的整套颜色由这里算出来，保证看得清。
// 用 OKLCH（亮度 L、浓度 C、色相 H）：只动亮度时，看起来还是同一个颜色。

/** 内置的图表颜色，和 styles/base.css 里浅色主题的 --s1 至 --s8 一致 */
export const CHART_COLORS = ['#2563eb', '#eea536', '#14a3b8', '#8b7cf6', '#a35a2a', '#6ebdf3', '#0a8470', '#872e78'];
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
/** 一种主题下要换掉的 CSS 变量（不带 --）。没设的不出现，沿用内置的 */
export function colorVars(x: { accent: string; colors: string[] }, mode: 'light' | 'dark'): Record<string, string> {
  const dark = mode === 'dark', card = dark ? DARK : LIGHT, out: Record<string, string> = {};
  if (x.accent) {
    const [l, c, h] = lch(x.accent), bg = hexOf(dark ? [0.31, Math.min(c, 0.2) * 0.35, h] : [0.95, Math.min(c, 0.2) * 0.12, h]);
    out['pri-bg'] = bg;
    out.pri = readable(dark ? hexOf([Math.max(l, 0.7), c * 0.8, h]) : x.accent, bg, 4.5);
    out.on = contrast(out.pri, '#ffffff') >= 4.5 ? '#ffffff' : '#0e131c';
    out.hover = hexOf(dark ? [0.285, Math.min(c, 0.2) * 0.12, h] : [0.97, Math.min(c, 0.2) * 0.05, h]);
  }
  if (x.colors.length) {
    eightColors(x.colors).forEach((c, i) => { out[`s${i + 1}`] = dark ? readable(c, card, 3) : c; out[`t${i + 1}`] = readable(c, card, 3); });
    const [, c, h] = lch(x.colors[0]);
    for (const [k, l, f] of SCALE[mode]) out[k] = hexOf([l, c * f, h]);
  }
  return out;
}
/** 覆盖内置主题的样式；没有设颜色时为空。选择器和 base.css 一样，写在它后面就生效 */
export function colorCss(x: { accent: string; colors: string[] }): string {
  const css = (m: 'light' | 'dark') => Object.entries(colorVars(x, m)).map(([k, v]) => `--${k}:${v}`).join(';'), light = css('light'), dark = css('dark');
  return light && `.anbi{${light}}@media(prefers-color-scheme:dark){.anbi:not([data-theme=light]){${dark}}}.anbi[data-theme=dark]{${dark}}`;
}
