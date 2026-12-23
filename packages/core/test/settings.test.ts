// 系统设置：默认值、校验、改和恢复、谁能改；配色换算出来的颜色看得清。
import { describe, expect, test } from 'vitest';
import {
  builtinWidgets, changeSettings, CHART_COLORS, checkSettings, closeColors, colorCss, colorVars, contrast, createEngine, createMemoryStore, DEFAULT_SETTINGS, eightColors, resolveSettings, SETTING_KEYS, SETTINGS, settingsDiff, settingText,
  type BIConfig, type DataSource, type Settings
} from '../src';

const source: DataSource = { dateRange: async () => ({ from: '2025-01-01', to: '2026-03-31' }), query: async () => ({ rows: [] }), values: async () => [], detail: async () => ({ rows: [], total: 0 }) };
const conf = (settings?: Partial<Settings>): BIConfig => ({
  menu: [{ id: 'm', title: '目录', items: ['d'] }], published: {}, ...(settings && { settings }),
  dashboards: { d: { title: '看板', dataset: 'a', widgets: [{ id: 'w', type: 'bar', title: '图', w: 6, dims: ['area'], measures: ['fee'] }] } },
  datasets: { a: { id: 'a', title: '数据', table: 'dw.a', dateField: 'dt', dims: { area: { label: '区域' } }, measures: { fee: { label: '手续费', unit: '元' } } } }
});
const boot = async (o: { settings?: Partial<Settings>; canAdmin?: boolean; canEdit?: boolean } = {}) => createEngine({ store: createMemoryStore(conf(o.settings), { types: builtinWidgets }), source, canAdmin: o.canAdmin, canEdit: o.canEdit });

describe('取值', () => {
  test('每一项的默认值自己就通过校验，都有名称和说明', () => {
    expect(() => checkSettings(DEFAULT_SETTINGS)).not.toThrow();
    for (const k of SETTING_KEYS) expect([k, !!SETTINGS[k].title, !!SETTINGS[k].desc, !!SETTINGS[k].schema.description]).toEqual([k, true, true, true]);
  });
  test('只存改过的；改回默认值等于没改；写法先整理好', () => {
    const a = changeSettings({}, { brand: ' 数据看板 ', embedHosts: ['https://OA.example.com/home?x=1', 'oa.example.com', '*.wiki.example.com:8443', ''], exportLimit: 50_000 });
    expect(a).toEqual({ brand: '数据看板', embedHosts: ['oa.example.com', '*.wiki.example.com:8443'] });
    expect(settingText('controls', ['date', 'area'])).toBe('日期、area');
    expect(changeSettings(a, { brand: 'ANBI' }, ['embedHosts'])).toEqual({});
  });
  test('检查规则只动传了的，null 恢复默认', () => {
    const a = changeSettings({ checks: { gap: 'off', axis: 'error' } }, { checks: { gap: null, height: 'warn' } });
    expect(a).toEqual({ checks: { axis: 'error', height: 'warn' } });
    expect(changeSettings(a, { checks: { axis: null, height: null } })).toEqual({});
  });
  test('不对的值说清哪一项、应该怎么写', () => {
    const bad = (x: Record<string, unknown>) => { try { changeSettings({}, x); return ''; } catch (e) { return (e as Error).message; } };
    expect([
      bad({ brand: '' }), bad({ accent: 'red' }), bad({ embedHosts: ['a b'] }), bad({ exportLimit: 60_000 }), bad({ rateLimit: 5 }), bad({ logDays: 7 }), bad({ trendColor: 'jp' }), bad({ checks: { nope: 'off' } }), bad({ checks: { gap: 'x' } }), bad({ colour: 1 }), bad({ applyUrl: 'javascript:alert(1)' })
    ]).toEqual([
      '「产品名」需要 1–20 字', '「主题色」应写成 #c8102e 这样的颜色', expect.stringMatching(/^「看板里能打开的网站」：“a b”不是域名/), '「一次最多导出」 应在 100–50000', '「每人每分钟请求」至少 100，再少页面就打不开了', '「访问记录保留」至少保留 30 天',
      '「涨跌颜色」 必须是：cn、intl', expect.stringMatching(/没有规则 nope。可用：query、/), '「检查规则」规则 gap 只能是 error、warn、tip、off', expect.stringMatching(/^没有设置 colour。可用：brand、/), '「数据权限申请地址」应是 http 或 https 开头的网址'
    ]);
  });
  test('库里有这个版本不认识的项、不对的值时照常用：不认识的不管，不对的按默认', () => {
    const saved = { brand: '数据看板', next: 1, exportLimit: 9_999_999 } as unknown as Partial<Settings>;
    expect(resolveSettings(saved)).toEqual({ ...DEFAULT_SETTINGS, brand: '数据看板' });
    expect(() => checkSettings({ next: 1 })).not.toThrow();
  });
  test('改了什么说得清楚', () => {
    expect(settingsDiff({}, { brand: '数据看板', exportLimit: 1000, watermark: '', embedHosts: ['oa.example.com'], checks: { gap: 'off' }, trendColor: 'intl' })).toEqual([
      '产品名：ANBI → 数据看板', '涨跌颜色：红涨绿跌 → 绿涨红跌', '水印：{user} {time} → 不加', '看板里能打开的网站：没有 → oa.example.com', '一次最多导出：50,000 行 → 1,000 行', '检查规则：全部按默认 → 右边留空 不查'
    ]);
  });
});

describe('命令', () => {
  test('改了马上生效，不进入编辑模式；能撤销，有历史，能恢复', async () => {
    const e = await boot();
    expect(await e.run('update_settings', { trendColor: 'intl', exportLimit: 1000 })).toMatchObject({ changed: ['涨跌颜色：红涨绿跌 → 绿涨红跌', '一次最多导出：50,000 行 → 1,000 行'] });
    expect([e.settings.trendColor, e.settings.exportLimit, e.state.layout.edit]).toEqual(['intl', 1000, false]);
    await e.run('undo');
    expect(e.settings).toEqual(DEFAULT_SETTINGS);
    await e.run('update_settings', { brand: '甲' }); await e.whenSaved();
    await e.run('update_settings', { brand: '乙' }); await e.whenSaved();
    const { items } = await e.run('list_versions', { kind: 'settings' });
    expect(items[0].text).toContain('产品名：甲 → 乙');
    const old = items.find((v: { text: string }) => v.text.includes('→ 甲')).version;
    expect((await e.run('get_version', { kind: 'settings', version: old })).diff).toBe('产品名：甲 → 乙');
    await e.run('restore_version', { kind: 'settings', version: old });
    expect(e.settings.brand).toBe('甲');
  });
  test('读出来能看到哪些改过、默认是什么', async () => {
    const e = await boot({ settings: { brand: '数据看板' } }), all = await e.run('get_settings') as { key: string; value: unknown; default?: unknown }[];
    expect(all).toHaveLength(SETTING_KEYS.length);
    expect(all.filter(x => 'default' in x)).toEqual([expect.objectContaining({ key: 'brand', value: '数据看板', default: 'ANBI' })]);
  });
  test('不是管理员：看不到这两条命令，直接调也不行；用绕路的写法也不行', async () => {
    const store = createMemoryStore(conf({ brand: '甲' }), { types: builtinWidgets }), boss = await createEngine({ store, source });
    await boss.run('update_settings', { brand: '乙' }); await boss.whenSaved();
    const e = await createEngine({ store: store.as({ id: 'li', name: '小李' }), source, canAdmin: false });
    expect(e.tools().map(t => t.name).filter(n => n.endsWith('_settings'))).toEqual([]);
    for (const [c, a] of [['update_settings', { brand: '甲' }], ['get_settings', {}], ['restore_version', { kind: 'settings', version: 1 }]] as const) await expect(e.run(c, a), c).rejects.toThrow(/管理/);
    expect(e.settings.brand).toBe('乙');
  });
  test('快照不带系统设置：整体退回时设置不变', async () => {
    const e = await boot();
    await e.run('create_release', { name: '改版之前' });
    await e.run('update_settings', { brand: '数据看板' }); await e.run('update_dashboard', { title: '改了' }); await e.whenSaved();
    await e.run('restore_release', { release: (await e.run('list_releases')).items[0].id });
    expect([e.conf.dashboards.d.title, e.settings.brand]).toEqual(['看板', '数据看板']);
  });
  test('分享链接有上限时：没写天数按上限，超过的拒绝', async () => {
    const e = await boot({ settings: { shareDays: 7 } }), days = (r: { expires_at: string | null }) => r.expires_at && Math.round((Date.parse(r.expires_at) - Date.now()) / 86_400_000);
    expect([days(await e.run('share')), days(await e.run('share', { expires_days: 3 }))]).toEqual([7, 3]);
    await expect(e.run('share', { expires_days: 30 })).rejects.toThrow('分享链接最长有效 7 天，请改短一些');
    expect((await (await boot()).run('share')).expires_at).toBeNull();
  });
  test('检查规则可以不查，也可以改轻重', async () => {
    const rules = async (checks: Settings['checks']) => (await (await boot({ settings: { checks } })).run('check_dashboard')).problems.map((p: { rule: string; level: string }) => [p.rule, p.level]) as [string, string][];
    const all = await rules({}), [rule, level] = all[0], other = level === 'error' ? 'tip' : 'error';
    expect((await rules({ [rule]: 'off' })).some(p => p[0] === rule)).toBe(false);
    expect((await rules({ [rule]: other })).filter(p => p[0] === rule).every(p => p[1] === other)).toBe(true);
  });
});

describe('配色', () => {
  const CARD = { light: '#ffffff', dark: '#181d26' };
  test('没有设颜色时不出样式；设了的部分才覆盖', () => {
    expect(colorCss({ accent: '', colors: [] })).toBe('');
    expect(Object.keys(colorVars({ accent: '#c8102e', colors: [] }, 'light')).sort()).toEqual(['hover', 'on', 'pri', 'pri-bg']);
    expect(colorCss({ accent: '#c8102e', colors: ['#c8102e'] })).toMatch(/^\.anbi\{[^{}]+\}@media\(prefers-color-scheme:dark\)\{\.anbi:not\(\[data-theme=light\]\)\{[^{}]+\}\}\.anbi\[data-theme=dark\]\{[^{}]+\}$/);
  });
  test('什么主题色都看得清：字在底色上 4.5 以上，线条在卡片上 3 以上', () => {
    for (const c of ['#c8102e', '#ffe600', '#000000', '#ffffff', '#00ff66', '#7a7a7a', '#1a0a6b']) for (const m of ['light', 'dark'] as const) {
      const v = colorVars({ accent: c, colors: [c] }, m);
      expect(contrast(v.pri, v['pri-bg']), `${c} ${m} 选中的字`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v.on, v.pri), `${c} ${m} 按钮上的字`).toBeGreaterThanOrEqual(4.5);
      for (let i = 1; i <= 8; i++) expect(contrast(v[`t${i}`], CARD[m]), `${c} ${m} 第 ${i} 条线`).toBeGreaterThanOrEqual(3);
    }
  });
  test('不够 8 个时用内置的补，跳过和已有的太接近的', () => {
    expect(eightColors([])).toEqual(CHART_COLORS);
    const out = eightColors(['#2060e8', '#c8102e']);
    expect([out.length, new Set(out).size, out.slice(0, 2), out.includes('#2563eb')]).toEqual([8, 8, ['#2060e8', '#c8102e'], false]);
    expect(closeColors(['#c8102e', '#2563eb', '#c8142f'])).toEqual([[1, 3]]);
    expect(closeColors(CHART_COLORS)).toEqual([]);
  });
});
