// 系统设置：管理员在界面上改，或让 AI 改，马上对所有人生效，不用重启，不用发版。
// 存在配置库的 settings:main 里，和看板一样有历史、能恢复。只存改过的项，没改的用这里的默认值。
// 每一项的名称、说明、默认值、取值范围只写在这里：保存时的校验、命令的参数、设置界面都从这里来。
// 连接地址、账号、密钥不放这里，它们在部署配置（环境变量）里：这份内容登录的人都读得到。
import { LEVELS, RULES } from './check-rules';
import { closeColors, HEX, PALETTE_NAMES } from './color';
import { A, check, I, S, type Schema } from './schema';
import { THEME_MODES, type Settings } from './types';
import { BIError, clone, fail, PRESETS } from './util';

export type SettingKey = keyof Settings;
export const SETTING_GROUPS = { look: '外观', board: '看板默认', link: '链接和嵌入', out: '分享和导出', ai: 'AI', people: '平台管理员', run: '查询和运行', check: '检查规则' } as const;
export type SettingGroup = keyof typeof SETTING_GROUPS;
export interface SettingDef {
  group: SettingGroup; title: string; desc: string; init: unknown; schema: Schema;
  /** 可选值的中文名 */
  names?: Record<string, string>;
  unit?: string;
  /** 0、空着是什么意思，如“不限”“不加” */
  none?: string;
  /** 界面上用什么控件，不写按类型来 */
  as?: 'area' | 'lines' | 'color' | 'palette' | 'colors' | 'fields' | 'rules';
  /** 保存前整理一下写法 */
  tidy?(v: any): unknown;
  /** 有问题时返回一句话 */
  check?(v: any): string | false;
}

/** 粘贴整个网址也行：只留域名和端口 */
const hosts = (xs: string[]) => [...new Set(xs.map(x => x.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '')).filter(Boolean))];
const HOST = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;
const hostList = (desc: string) => ({ as: 'lines' as const, init: [], none: '没有', schema: A(S('域名'), desc), tidy: hosts, check: (xs: string[]) => { const bad = xs.find(x => !HOST.test(x)); return bad ? `“${bad}”不是域名，应写成 oa.example.com 或 *.example.com` : xs.length > 100 && '最多 100 个'; } });
const text = (min: number, max: number) => (v: string) => (v.length < min || v.length > max) && (min ? `需要 ${min}–${max} 字` : `最多 ${max} 字`);
const isUrl = (v: string) => { try { return /^https?:$/.test(new URL(v).protocol); } catch { return false; } };

const paletteList = Object.entries(PALETTE_NAMES).map(([k, t]) => `${k} ${t}`).join('、');

export const SETTINGS: Record<SettingKey, SettingDef> = {
  brand: { group: 'look', title: '产品名', desc: '显示在顶栏、网页标题和 AI 客户端里', init: 'ANBI', schema: S('产品名，1–20 字'), tidy: (v: string) => v.trim(), check: text(1, 20) },
  theme: { group: 'look', title: '默认主题', desc: '自己没选过主题的人看到的', init: 'auto', schema: S('auto 跟随系统、light、dark', { enum: THEME_MODES }), names: { auto: '跟随系统', light: '浅色', dark: '深色' } },
  trendColor: { group: 'look', title: '涨跌颜色', desc: '同比、环比、涨跌幅、达成标记都用它', init: 'cn', schema: S('cn 红涨绿跌、intl 绿涨红跌', { enum: ['cn', 'intl'] }), names: { cn: '红涨绿跌', intl: '绿涨红跌' } },
  accent: { group: 'look', title: '主题色', desc: '按钮、链接、选中状态的颜色。深色主题会自动调亮', init: '', none: '内置蓝色', as: 'color', schema: S('主题色，如 #c8102e；空字符串用内置蓝色'), check: v => v !== '' && !HEX.test(v) && '应写成 #c8102e 这样的颜色' },
  palette: { group: 'look', title: '图表配色', desc: '看板没有自己选配色时用这一套', init: 'classic', as: 'palette', schema: S(`看板默认的图表配色：${paletteList}。custom 要先填 colors`, { enum: Object.keys(PALETTE_NAMES) }), names: PALETTE_NAMES },
  colors: { group: 'look', title: '公司配色', desc: '填了以后，图表配色里多一套“公司配色”，看板也能选。按顺序用在图表的系列上，不够 8 个的用内置颜色补；热力图、数据条用第一个颜色的深浅', init: [], none: '没有', as: 'colors', schema: A(S('颜色，如 #c8102e'), '公司配色，按顺序最多 8 个颜色；填了以后 palette 才能选 custom。空数组表示没有'), tidy: (v: string[]) => v.map(x => x.toLowerCase()), check: (v: string[]) => (v.length > 8 ? '最多 8 个颜色' : v.some(x => !HEX.test(x)) ? '应写成 #c8102e 这样的颜色' : new Set(v).size < v.length && '有重复的颜色') },
  watermark: { group: 'look', title: '水印', desc: '印在导出的图片和打印件上。{user}、{time} 换成导出人和时间，留空不加', init: '{user} {time}', none: '不加', schema: S('导出图片和打印件的水印，{user}、{time} 换成导出人和时间；空字符串不加'), tidy: (v: string) => v.trim(), check: text(0, 60) },

  defaultRange: { group: 'board', title: '默认时间', desc: '打开看板时看哪段时间。看板自己设了的按看板的，实时数据默认看今天', init: 'year', schema: S('快捷区间', { enum: Object.keys(PRESETS) }), names: PRESETS },
  controls: { group: 'board', title: '默认查询条件', desc: '看板没有设查询条件时用这些，数据集里没有的字段会跳过', init: ['date'], none: '没有', as: 'fields', schema: A(S('date 或维度字段名'), "没设查询控件的看板用哪些，如 ['date', 'area']"), check: (v: string[]) => (v.length > 12 ? '最多 12 个' : new Set(v).size < v.length && '有重复的条件') },

  embedHosts: { group: 'link', title: '看板里能打开的网站', desc: '网页组件、文字里的图片、点击跳转只能用这些网站。*.example.com 表示它的全部子域名。加了新的，已经打开的页面刷新后才能显示', ...hostList('看板里可以显示和跳转的网站域名，如 oa.example.com、*.example.com') },
  frameHosts: { group: 'link', title: '能嵌入看板的网站', desc: '这些网站可以把看板放进自己的页面。要和本系统在同一个主域名下，浏览器才会带上登录信息', ...hostList('可以把本系统放进 iframe 的网站域名') },
  applyUrl: { group: 'link', title: '数据权限申请地址', desc: '没有数据权限时，告诉他去这里申请', init: '', none: '没有', schema: S('数据权限申请页的网址；空字符串不显示'), tidy: (v: string) => v.trim(), check: v => v !== '' && !isUrl(v) && '应是 http 或 https 开头的网址' },

  exportLimit: { group: 'out', title: '一次最多导出', desc: '超过时只导出前面这些行，并写明没导全', init: 50_000, unit: '行', schema: I('明细一次最多看、最多导出多少行', 100, 50_000) },
  shareDays: { group: 'out', title: '分享链接最长有效', desc: '到期后打不开，要重新生成。已经发出去的不受影响', init: 90, unit: '天', schema: I('分享链接最长有效几天', 1, 365) },

  aiNotes: { group: 'ai', title: '业务说明', desc: 'AI 每次回答前都会看：公司的叫法、口径约定、要注意的事。每个空间还能写自己的说明，接在后面', init: '', none: '没有', as: 'area', schema: S('给 AI 看的业务说明，最多 8000 字'), tidy: (v: string) => v.trim(), check: text(0, 8000) },
  aiModel: { group: 'ai', title: '模型', desc: '页面助手和问数用哪个模型，要是模型网关上有的名字。留空用部署时配的', init: '', none: '部署时配的', schema: S('模型名，如 qwen-plus；空字符串用部署时配的'), tidy: (v: string) => v.trim(), check: v => v !== '' && !/^[\w.:/@-]{1,100}$/.test(v) && '只能有字母、数字和 . : / @ - _' },

  admins: { group: 'people', title: '平台管理员', desc: '能建空间、停用空间、指定空间超管、改系统设置、看全部访问记录；看不到各空间的看板和数据。写工号，一行一个。部署时配的管理员不用写', init: [], none: '只有部署时配的', as: 'lines', schema: A(S('工号'), '平台管理员的工号'), tidy: (v: string[]) => [...new Set(v.map(x => x.trim()).filter(Boolean))], check: (v: string[]) => (v.length > 50 ? '最多 50 个' : v.some(x => x.length > 64) && '工号最长 64 位') },

  queryTimeout: { group: 'run', title: '一次查询最长', desc: '超过就停掉，并提示缩小范围', init: 60, unit: '秒', schema: I('一次查询最长多少秒', 5, 600) },
  queryConcurrency: { group: 'run', title: '同时查询', desc: '每个副本同时在 StarRocks 上执行的查询，多的排队', init: 16, unit: '个', schema: I('每个副本同时执行多少个查询', 1, 200) },
  queryPerUser: { group: 'run', title: '每人同时查询', desc: '一个人打开很多图时，不会占满全部名额', init: 4, unit: '个', schema: I('每个人同时执行多少个查询', 1, 50) },
  cacheMinutes: { group: 'run', title: '查询结果保留', desc: '这段时间里同样的查询不再查库，点刷新会重新查。实时数据固定保留 10 秒', init: 5, unit: '分钟', none: '不保留', schema: I('查询结果缓存几分钟，0 不缓存', 0, 1440) },
  rateLimit: { group: 'run', title: '每人每分钟请求', desc: '防止失控的脚本。每个副本各算各的', init: 600, unit: '次', none: '不限', schema: I('每人每分钟最多多少个请求，0 不限；不为 0 时至少 100', 0, 100_000), check: v => v > 0 && v < 100 && '至少 100，再少页面就打不开了' },
  sessionHours: { group: 'run', title: '登录保持', desc: '到时间要重新登录。改了以后，新登录的人生效', init: 12, unit: '小时', schema: I('登录多久后要重新登录（小时）', 1, 720) },
  logDays: { group: 'run', title: '访问记录保留', desc: '谁打开、查询、导出了什么。改短后，更早的记录会删掉，找不回来', init: 180, unit: '天', none: '一直保留', schema: I('访问记录留多少天，0 一直保留；不为 0 时至少 30', 0, 3650), check: v => v > 0 && v < 30 && '至少保留 30 天' },

  checks: {
    group: 'check', title: '检查规则', desc: '检查看板时，每条规则算多严重、查不查', init: {}, as: 'rules',
    schema: { type: 'object', description: `检查看板的规则 { 规则: ${Object.keys(LEVELS).join('|')} }，null 恢复默认。规则：${Object.entries(RULES).map(([k, t]) => `${k} ${t}`).join('、')}`, brief: { type: 'object', description: `检查看板的规则 { 规则: ${Object.keys(LEVELS).join('|')} }，null 恢复默认；规则名见 check_dashboard 返回的 rule` } },
    check: (v: Record<string, string>) => { const k = Object.keys(v).find(k => !Object.hasOwn(RULES, k)), bad = Object.entries(v).find(([, l]) => !Object.hasOwn(LEVELS, l)); return k ? `没有规则 ${k}。可用：${Object.keys(RULES).join('、')}` : !!bad && `规则 ${bad[0]} 只能是 ${Object.keys(LEVELS).join('、')}`; }
  }
};
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];
export const DEFAULT_SETTINGS = Object.fromEntries(SETTING_KEYS.map(k => [k, SETTINGS[k].init])) as unknown as Settings;

function checkOne(k: SettingKey, v: unknown) {
  const d = SETTINGS[k];
  check(d.schema, v, `「${d.title}」`);
  const bad = d.check?.(v);
  if (bad) fail(`「${d.title}」${/^[“\w]/.test(bad) ? '：' : ''}${bad}`);
}
/** 校验改过的项。不认识的项不管：退回旧版本时，新版本加的设置还在库里，不能因此什么都存不了 */
export function checkSettings(s: unknown) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) fail('系统设置应为对象');
  for (const k of SETTING_KEYS) if (Object.hasOwn(s as object, k)) checkOne(k, (s as Settings)[k]);
}
/** 现在生效的设置：改过的，加上没改的默认值。改过的值这个版本不认时用默认值 */
export function resolveSettings(saved?: Partial<Settings> | null): Settings {
  const out = clone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>;
  for (const k of SETTING_KEYS) if (saved && saved[k] !== undefined) try { checkOne(k, saved[k]); out[k] = saved[k]; } catch { /* 用默认值 */ }
  return out as unknown as Settings;
}
/** 套用修改，返回新的“改过的项”。改回默认值的等于没改过。checks 只动传了的规则，其余的项整体替换 */
export function changeSettings(saved: Partial<Settings> | undefined, set: Record<string, unknown>, reset: string[] = []): Partial<Settings> {
  const out = { ...saved } as Record<string, unknown>;
  for (const k of reset) delete out[k];
  for (const [k, raw] of Object.entries(set)) {
    if (raw === undefined) continue;
    const d = SETTINGS[k as SettingKey] ?? fail(`没有设置 ${k}。可用：${SETTING_KEYS.join('、')}`);
    // 先看类型对不对，再整理写法
    check(d.schema, raw, `「${d.title}」`);
    const v = k === 'checks' ? Object.fromEntries(Object.entries({ ...(out.checks as object), ...(raw as object) }).filter(([, l]) => l != null)) : d.tidy ? d.tidy(raw) : raw;
    checkOne(k as SettingKey, v);
    if (JSON.stringify(v) === JSON.stringify(d.init)) delete out[k]; else out[k] = v;
  }
  // 清空公司配色时，正用着它的默认配色跟着回到内置的
  if (out.palette === 'custom' && !(out.colors as string[] | undefined)?.length) { if (set.palette === 'custom') fail('还没有填公司配色，不能选它。先填「公司配色」'); delete out.palette; }
  return out as Partial<Settings>;
}

/** 一项设置的值怎么说 */
export function settingText(k: SettingKey, v: any): string {
  const d = SETTINGS[k];
  if (k === 'checks') { const xs = Object.entries(v as Record<string, keyof typeof LEVELS>); return xs.length ? xs.map(([r, l]) => `${RULES[r] ?? r} ${LEVELS[l]}`).join('、') : '全部按默认'; }
  if (d.names) return d.names[v] ?? String(v);
  const s = Array.isArray(v) ? v.map(x => (d.as === 'fields' && x === 'date' ? '日期' : x)).join('、') : typeof v === 'number' ? (v ? `${v.toLocaleString('zh-CN')} ${d.unit}` : '') : String(v);
  return s.length > 40 ? `${s.slice(0, 40)}…` : s || d.none || '空';
}
/** 两份设置的差别，给人和 AI 看：产品名：ANBI → 星图 */
export function settingsDiff(a?: Partial<Settings> | null, b?: Partial<Settings> | null): string[] {
  const x = resolveSettings(a), y = resolveSettings(b);
  return SETTING_KEYS.filter(k => JSON.stringify(x[k]) !== JSON.stringify(y[k])).map(k => `${SETTINGS[k].title}：${settingText(k, x[k])} → ${settingText(k, y[k])}`);
}
/** 能存，但最好知道的事 */
export function settingNotes(s: Settings): string[] {
  const near = closeColors(s.colors);
  return near.length ? [`公司配色里${near.slice(0, 3).map(([a, b]) => `第 ${a} 个和第 ${b} 个`).join('、')}颜色太接近，放在一张图里不好分辨`] : [];
}

/** 分享链接的有效天数能选哪些 */
export const SHARE_DAYS = [7, 30, 90];
/** 分享链接实际的有效天数：没写按 30 天，超过系统上限的拒绝 */
export function shareDaysOf(s: Settings, days: number | null | undefined): number {
  const max = s.shareDays;
  if (days != null && days > max) throw new BIError(`分享链接最长有效 ${max} 天，请改短一些`, 400);
  return days ?? Math.min(30, max);
}
