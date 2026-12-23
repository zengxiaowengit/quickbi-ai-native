// 分享：share 命令（看板、组件、问数结果页）、有效期、打开时按当前配置拼看板，以及分享页的只读引擎。
import { describe, expect, test } from 'vitest';
import { createEngine, createMemoryStore, builtinWidgets, SHARE_BOARD, shareConfig, type MemoryStore } from '@anbi/core';
import { seedConfig } from '../server/seed';
import { createMockSource } from '../server/mock-warehouse';

const source = createMockSource(seedConfig.datasets);
async function boot(dash = 'overview', now?: () => Date) {
  const store = createMemoryStore(seedConfig, { types: builtinWidgets, user: { id: 'u1', name: '张三' }, now });
  const e = await createEngine({ store, source, user: { id: 'u1', name: '张三' } }, dash);
  return { e, store: store as MemoryStore };
}

describe('分享', () => {
  test('分享当前看板：带上当前条件，打开时用看板的当前配置，跳转设置去掉', async () => {
    const { e, store } = await boot();
    await e.run('set_query', { range: { preset: 'month' }, filters: [{ field: 'area', values: ['华东'] }] });
    const r = await e.run('share', {}, 'user');
    expect(r).toMatchObject({ title: '经营总览', url: `?s=${r.id}`, expires_at: expect.any(String) });
    expect(r.embed).toBe(`<iframe src="?s=${r.id}&amp;embed=1" title="经营总览" style="width:100%;height:480px;border:0" allow="fullscreen"></iframe>`);
    const o = store.openShare(r.id);
    expect(o.share).toMatchObject({ board: 'overview', by: '张三', range: { preset: 'month' }, filters: [{ field: 'area', values: ['华东'] }] });
    expect(Object.keys(o.datasets)).toEqual(['sales']);
    expect(o.dashboard.widgets.map(w => w.id)).toEqual(seedConfig.dashboards.overview.widgets.map(w => w.id));
    expect(o.dashboard.widgets.some(w => w.jump)).toBe(false);
    // 看板改了并发布以后，分享页跟着变（引用看板，不是快照）
    await e.run('remove_widget', { widget: 'cross' });
    await e.whenSaved();
    expect(store.openShare(r.id).dashboard.widgets.map(w => w.id)).toContain('cross');
    await e.run('publish_dashboard', {});
    await e.whenSaved();
    expect(store.openShare(r.id).dashboard.widgets.map(w => w.id)).not.toContain('cross');
  });

  test('只分享一个组件：占满一行；组件删掉后链接打不开', async () => {
    const { e, store } = await boot('region');
    const r = await e.run('share', { widget: 'rank', expires_days: 7 }, 'ai');
    expect(r.title).toBe('销售排行');
    const o = store.openShare(r.id);
    expect(o.dashboard.widgets).toHaveLength(1);
    expect(o.dashboard.widgets[0]).toMatchObject({ id: 'rank', w: 12 });
    expect(o.dashboard.widgets[0].jump).toBeUndefined();
    await e.run('remove_widget', { widget: 'rank' });
    await e.run('publish_dashboard', {});
    await e.whenSaved();
    expect(() => store.openShare(r.id)).toThrow(/组件已经从「区域分析」里删除/);
    await expect(e.run('share', { widget: 'nope' })).rejects.toThrow(/没有组件 nope/);
  });

  test('问数结果页：结论加几个图，和 add_widget 同样校验；不进目录', async () => {
    const { e, store } = await boot();
    const before = JSON.stringify(e.conf);
    const r = await e.run('share', {
      title: '华东各省销售额', text: '浙江最高，占华东四成。', dataset: 'sales', range: { preset: 'year' }, filters: [{ field: 'area', values: ['华东'] }],
      charts: [{ type: 'bar', title: '各省销售额', dims: ['province'], measures: ['amount'] }, { type: 'trend', title: '月度走势', measures: ['amount'] }]
    }, 'ai');
    const o = store.openShare(r.id);
    expect(o.share.text).toBe('浙江最高，占华东四成。');
    expect(o.dashboard).toMatchObject({ title: '华东各省销售额', dataset: 'sales' });
    expect(o.dashboard.widgets.map(w => [w.id, w.type])).toEqual([['bar1', 'bar'], ['trend1', 'trend']]);
    expect(JSON.stringify(e.conf)).toBe(before);
    // 字段不对时和 add_widget 一样报出可用的字段
    await expect(e.run('share', { title: 'x', charts: [{ type: 'bar', title: 'x', dims: ['nope'], measures: ['amount'] }] })).rejects.toThrow(/nope/);
    await expect(e.run('share', { charts: [{ type: 'bar', title: 'x', dims: ['area'], measures: ['amount'] }] })).rejects.toThrow(/需要 title/);
    await expect(e.run('share', { title: 'x', widget: 'kpi', charts: [{ type: 'kpi', title: 'x', measures: ['amount'] }] })).rejects.toThrow(/二选一/);
    await expect(e.run('share', { title: 'x', filters: [{ field: 'area', values: ['火星'] }] })).rejects.toThrow(/没有取值 火星/);
  });

  test('有效期在分享时设置，不写按 30 天；过期后打不开', async () => {
    let t = Date.parse('2026-12-01T00:00:00Z');
    const { e, store } = await boot('overview', () => new Date(t));
    const a = await e.run('share', { expires_days: 1 }), b = await e.run('share', {});
    expect(a.expires_at).toBe('2026-12-02T00:00:00.000Z');
    t += 86_400_000 + 1;
    expect(() => store.openShare(a.id)).toThrow(/已过期/);
    expect(store.openShare(b.id).share.expiresAt).toBe('2026-12-31T00:00:00.000Z');
    await expect(e.run('share', { expires_days: 0 })).rejects.toThrow();
  });

  test('分享页：只有一个只读看板，条件按分享时的设置', async () => {
    const { e, store } = await boot();
    const r = await e.run('share', { widget: 'area', range: { from: '2026-03-01', to: '2026-03-31' }, filters: [{ field: 'type', values: ['办公用品'] }] });
    const o = store.openShare(r.id);
    const v = await createEngine({ config: shareConfig(o), source, role: 'viewer', live: false }, SHARE_BOARD);
    await v.run('set_query', { range: { from: o.share.range.from, to: o.share.range.to }, filters: o.share.filters });
    expect(v.board().widgets.map(w => w.id)).toEqual(['area']);
    expect(v.state.filters).toMatchObject([{ field: 'type', values: ['办公用品'] }]);
    expect(v.tools().some(t => t.name === 'add_widget')).toBe(false);
    const d = await v.widgetData(v.widget('area'));
    expect(d.rows.length).toBeGreaterThan(0);
    // 分享页里的跳转已去掉，下钻照常
    await v.run('drill_widget', { widget: 'area', value: '华东' });
    expect(v.vs('area').drill).toEqual([{ field: 'area', values: ['华东'] }]);
  });
});
