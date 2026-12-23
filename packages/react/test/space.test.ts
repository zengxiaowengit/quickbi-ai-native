// 空间页面：地址、固定在一个空间里、文字和小计算。
import { describe, expect, test } from 'vitest';
import type { AccessLog, BIConfig, Engine, SpaceDoc, SpaceInfo } from '@anbi/core';
import { blankText, cutSql, logHow, logRows, logText, openSpaces, sourceRows } from '../src/space/model';
import { connectSpace } from '../src/space/open';
import { boardIn, hashOf, pageOf, spaceIn, spaceUrl, type Page } from '../src/space/page';

describe('地址', () => {
  test('每一页写进地址再读回来是同一页', () => {
    const pages: Page[] = [
      { kind: 'space', tab: 'members' }, { kind: 'space', tab: 'tables' }, { kind: 'space', tab: 'notes' }, { kind: 'space', tab: 'log' }, { kind: 'space', tab: 'check' },
      { kind: 'space', tab: 'check', ask: { user: 'E 1&2', board: 'sales', dataset: 'fund' } }, { kind: 'spaces', tab: 'list' }, { kind: 'spaces', tab: 'log' }
    ];
    for (const p of pages) expect(pageOf(hashOf(p))).toEqual(p);
  });
  test('看板的地址不会当成空间页面；认不出的页签回到第一个', () => {
    expect(pageOf('#sales')).toBeNull();
    expect(pageOf('#spaces')).toBeNull();
    expect(pageOf('')).toBeNull();
    expect(pageOf('#/other')).toBeNull();
    expect(pageOf('#/space/constructor')).toEqual({ kind: 'space', tab: 'members' });
    expect(boardIn('#sales')).toBe('sales');
    expect(boardIn('#/space/log')).toBe('');
    expect(boardIn('#%E0%A4%A')).toBe('');
  });
  test('换空间时留着别的参数，去掉原来空间的看板', () => {
    expect(spaceUrl('https://bi.example.com/?user=a&space=main#sales', 'retail')).toBe('https://bi.example.com/?user=a&space=retail');
    expect(spaceUrl('https://bi.example.com/#sales', 'main', true)).toBe('https://bi.example.com/?space=main#sales');
    expect(spaceUrl('https://bi.example.com/?space=main#sales', '')).toBe('https://bi.example.com/');
    expect(spaceIn('?space=retail')).toBe('retail');
    expect(spaceIn('?space=../x')).toBe('');
    expect(spaceIn('')).toBe('');
  });
});

describe('固定在一个空间里', () => {
  const asked: string[] = [], fetch = (async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify(url.includes('/config') ? { config: { menu: [], dashboards: {}, datasets: {}, published: {} }, meta: {}, revision: 1, space: 'retail' } : { from: '2026-01-01', to: '2026-01-02' }));
  }) as unknown as typeof globalThis.fetch;
  test('没有指定时，第一次读到以后每个请求都带上', async () => {
    asked.length = 0;
    const { store, source } = connectSpace({ baseUrl: './api/', fetch });
    await store.load();
    await store.load();
    await source.dateRange('fund');
    await store.history('menu:main');
    expect(asked).toEqual(['./api/config', './api/config?space=retail', './api/data/date-range?space=retail', './api/config/history?key=menu%3Amain&limit=50&space=retail']);
  });
  test('指定了就一直用指定的', async () => {
    asked.length = 0;
    const { store, source } = connectSpace({ baseUrl: './api', space: 'main', fetch });
    await store.load();
    await source.dateRange('fund');
    expect(asked).toEqual(['./api/config?space=main', './api/data/date-range?space=main']);
  });
});

test('能切换过去的空间：没有停用，并且在里面有角色', () => {
  const s = (id: string, x: Partial<SpaceInfo>): SpaceInfo => ({ id, title: id, kind: 'dept', on: true, ...x });
  expect(openSpaces([s('a', { role: 'owner' }), s('b', {}), s('c', { role: 'builder', on: false }), s('d', { role: 'viewer' })]).map(x => x.id)).toEqual(['a', 'd']);
});

describe('没有看板时说什么', () => {
  const space = (x: Partial<SpaceDoc>): SpaceDoc => ({ title: '甲', kind: 'dept', account: '', on: true, members: [{ user: 'u', name: '小王', role: 'builder', tables: [] }], tables: [], ...x });
  const e = (role: 'owner' | 'builder' | 'viewer', s?: SpaceDoc, datasets = {}, canAdmin = false) => ({ canEdit: role !== 'viewer', isOwner: role === 'owner', canAdmin, user: { id: 'u', name: '小王' }, conf: { menu: [], dashboards: {}, published: {}, datasets, space: s } as BIConfig }) as unknown as Engine;
  test('每种人都知道下一步找谁', () => {
    expect(blankText(e('viewer'), '空间超管')).toMatchObject({ next: null, text: expect.stringContaining('用户角色') });
    expect(blankText(e('viewer', undefined, {}, true), '空间超管')).toMatchObject({ next: 'spaces', text: expect.stringContaining('空间超管') });
    expect(blankText(e('owner', space({})), '空间超管')).toMatchObject({ next: 'tables', text: expect.stringContaining('数据平台') });
    expect(blankText(e('builder', space({ tables: [{ name: 'a.b', at: '' }] })), '空间超管（陈默）')).toMatchObject({ next: 'tables', text: expect.stringContaining('空间超管（陈默）') });
    expect(blankText(e('owner', space({ tables: [{ name: 'a.b', at: '' }] })), '').next).toBe('dataset');
    expect(blankText(e('builder', space({}), { d: {} }), '').next).toBe('board');
  });
  test('没有空间信息时（离线演示）按能新建数据集说', () => expect(blankText(e('owner'), '').next).toBe('dataset'));
});

describe('访问记录', () => {
  const log = (x: Partial<AccessLog>): AccessLog => ({ id: '1', at: '', user: 'u', action: 'query', ...x });
  test('说成一句话', () => {
    expect(logText(log({ action: 'open', board: 'b', title: '经营总览' }))).toBe('打开「经营总览」');
    expect(logText(log({ title: '经营总览', board: 'b', dataset: '资金' }))).toBe('查询「经营总览」，数据集「资金」');
    // 平台管理员看不到看板的名字，只有编号
    expect(logText(log({ action: 'export', board: 'b' }))).toBe('导出看板 b');
    expect(logText(log({ action: 'check', board: 'b', title: '经营总览', scope: '看的是小王（u）' }))).toBe('检查「经营总览」的权限，看的是小王（u）');
  });
  test('写明当时的范围和账号', () => {
    expect(logHow(log({ scope: '营业部：上海', account: 'space_main', cached: true }))).toBe('营业部：上海；账号 space_main；用了共用的结果');
    expect(logHow(log({ scope: '按大区过滤，你能看：华东' }))).toBe('按大区过滤，能看：华东');
    expect(logHow(log({ scope: '预览用你自己的 SR 账号，能看多少由 SR 决定' }))).toBe('预览用本人的 SR 账号，能看多少由 SR 决定');
    expect([{ rows: 60, ms: 23 }, { rows: 1200, ms: 1500 }, { rows: 3, ms: 900, cached: true }, {}].map(x => logRows(log(x)))).toEqual(['60 行，23 毫秒', '1,200 行，1.5 秒', '3 行', '—']);
    expect(logText(log({ action: 'check', board: 'b' }))).toBe('检查看板 b 的权限');
    expect(logHow(log({ action: 'share', scope: '经营总览，2026-01-31 到期' }))).toBe('');
  });
});

describe('权限检查', () => {
  test('标出加进去的条件，前面的空格不标，拼起来和原来一样', () => {
    const sql = "SELECT 1 FROM (SELECT * FROM t WHERE org IN ('31')) t", a = sql.indexOf(' WHERE org'), b = sql.indexOf(') t'), cut = cutSql(sql, [[a, b]]);
    expect(cut.filter(x => x.on).map(x => x.text)).toEqual(["WHERE org IN ('31')"]);
    expect(cut.map(x => x.text).join('')).toBe(sql);
    expect(cutSql(sql)).toEqual([{ text: sql, on: false }]);
  });
  test('权限来源：全部写一行，到期的也列出来，一个都没有的写明', () => {
    const v = (value: string, until?: string) => ({ value, label: `${value}营业部`, source: '用户角色', until });
    expect(sourceRows([{ table: 'a.t', title: '资金', dim: 'org', label: '营业部', values: [v('上海')], expired: [v('北京', '2026-01-01')] }]).map(r => [r.table, r.value, r.until, r.off])).toEqual([['资金', '上海营业部', '长期', false], ['资金', '北京营业部', '2026-01-01，已到期', true]]);
    expect(sourceRows([{ table: 'a.t', dim: 'org', label: '营业部', values: 'all' }]).map(r => r.value)).toEqual(['全部']);
    expect(sourceRows([{ table: 'a.t', dim: 'org', label: '营业部', values: [] }]).map(r => r.value)).toEqual(['没有']);
  });
});
