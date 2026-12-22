// 保存和同步：中间有别人的提交、目录被合并、服务端不接受时怎么办；分享页用哪个看板 id 查数；公共账号看板的权限。
import { describe, expect, test } from 'vitest';
import {
  BIError, builtinWidgets, createEngine, createMemoryStore, SHARE_BOARD, shareConfig,
  type BIConfig, type CommitResult, type ConfigStore, type Dashboard, type DataSource, type EngineOptions, type MemoryStore, type OpenedShare
} from '../src';

const board = (title: string, o: Partial<Dashboard> = {}): Dashboard => ({ title, dataset: 'a', widgets: [{ id: 'w1', type: 'bar', title: '图', w: 6, dims: ['area'], measures: ['fee'] }], ...o });
const conf = (): BIConfig => ({
  menu: [{ id: 'f1', title: '目录', items: ['one', 'two'] }], dashboards: { one: board('一'), two: board('二') }, published: {},
  datasets: { a: { id: 'a', title: '甲', table: 'dw.a', dateField: 'dt', dims: { area: { label: '区域', values: ['华东'] } }, measures: { fee: { label: '手续费', unit: '元' } } } }
});
const asked: { board?: string }[] = [];
const source: DataSource = {
  async dateRange(_d, board) { asked.push({ board }); return { from: '2025-01-01', to: '2026-03-31' }; },
  async values() { return ['华东']; }, async query() { return { rows: [] }; }, async detail() { return { rows: [], total: 0 }; }
};
const memory = () => createMemoryStore(conf(), { types: builtinWidgets, user: { id: 'me', name: '我' } });
const boot = (store: ConfigStore, o: Partial<EngineOptions> = {}, id = 'one') => createEngine({ store, source, ...o }, id);
const other = (s: MemoryStore) => s.as({ id: 'you', name: '别人' });
const settle = async (e: { whenSaved(): Promise<void>; sync(): Promise<void> }) => { await e.whenSaved(); await e.sync(); };

describe('保存', () => {
  test('提交时中间已经有别人的提交：存完再同步，不会漏掉别人的修改', async () => {
    const s = memory(), e = await boot(s, { live: false });
    const o = await boot(other(s), { live: false }, 'two');
    await o.run('update_dashboard', { title: '二改' });
    await o.whenSaved();
    await e.run('update_dashboard', { title: '一改' });
    await e.whenSaved();
    await e.sync();
    expect([e.conf.dashboards.one.title, e.conf.dashboards.two.title]).toEqual(['一改', '二改']);
    expect(e.revision).toBe(3);
  });

  test('目录和别人的合并过：同步成合并后的样子，涉及目录的撤销记录作废', async () => {
    const s = memory();
    // 模拟服务端：保存前别人先建了看板，目录合并后两边都在
    const merging: ConfigStore = {
      ...s,
      async commit(changes, meta): Promise<CommitResult> {
        const now = await s.load(), menu = structuredClone(now.config.menu);
        menu[0].items.push('three');
        await other(s).commit([{ kind: 'dashboard', id: 'three', body: board('三'), base: 0 }, { kind: 'menu', id: 'main', body: menu, base: now.meta['menu:main'].version }], { by: 'user', command: 'create_dashboard', text: '新建' });
        const r = await s.commit(changes.map(c => (c.kind === 'menu' ? { ...c, base: c.base + 1, body: (c.body as BIConfig['menu']).map(g => ({ ...g, items: [...g.items, 'three'] })) } : c)), meta);
        return { ...r, merged: true };
      }
    };
    const e = await boot(merging, { live: false });
    await e.run('create_dashboard', { title: '四', dataset: 'a' });
    await settle(e);
    expect(e.conf.menu[0].items).toEqual(['one', 'two', 'board1', 'three']);
    expect(e.undoStack).toHaveLength(0);
    expect(e.dirty()).toBe(false);
  });

  test('服务端不接受（没有权限、内容不合规）：恢复成服务端的内容并说明原因，不会一直空重试', async () => {
    const s = memory();
    let tries = 0;
    const e = await boot({ ...s, async commit() { tries++; throw new BIError('这个看板不能修改', 403); } }, { live: false }), errors: string[] = [];
    e.on((t, d) => { if (t === 'error') errors.push(String(d)); });
    await e.run('update_dashboard', { title: '改不了' });
    await e.whenSaved();
    expect([tries, e.saveState, e.conf.dashboards.one.title, e.dirty()]).toEqual([1, 'idle', '一', false]);
    expect(errors.join()).toMatch(/没有保存，已恢复.*这个看板不能修改/);
  });

  test('服务暂时连不上：改动留着，稍后重试', async () => {
    const s = memory();
    let down = true;
    const e = await boot({ ...s, commit: (c, m) => (down ? Promise.reject(new BIError('连不上服务', 503)) : s.commit(c, m)) }, { live: false });
    await e.run('update_dashboard', { title: '先留着' });
    await e.whenSaved();
    expect([e.saveState, e.dirty()]).toEqual(['error', true]);
    down = false;
    await e.retrySave();
    expect([e.saveState, (await s.load()).config.dashboards.one.title]).toEqual(['idle', '先留着']);
    e.dispose();
  });

  test('看不到全部看板的人新建看板：自动起的 id 不会撞上他看不到的看板', async () => {
    const s = memory(), e = await boot({ ...s, load: async () => ({ ...(await s.load()), partial: true }) }, { live: false });
    const r = await e.run('create_dashboard', { title: '新的', dataset: 'a' });
    expect(r.dashboard).toMatch(/^board_\w+_1$/);
    expect((await (await boot(memory())).run('create_dashboard', { title: '新的', dataset: 'a' })).dashboard).toBe('board1');
  });
  test('组件跳到他看不到的看板时照常能改；新写的跳转目标仍然要存在', async () => {
    const s = memory(), boss = await boot(s);
    await boss.run('update_widget', { widget: 'w1', patch: { jump: 'two' } });
    await boss.whenSaved();
    const load = async () => { const x = await s.load(), { one } = x.config.dashboards; return { ...x, partial: true, config: { ...x.config, dashboards: { one }, published: {}, menu: [{ id: 'f', title: '目录', items: ['one'] }] } }; };
    const e = await boot({ ...s, load, commit: async () => ({ revision: 9, meta: {} }) }, { live: false });
    await e.run('update_widget', { widget: 'w1', patch: { title: '改名' } });
    expect(e.board().widgets[0]).toMatchObject({ title: '改名', jump: 'two' });
    await expect(e.run('update_widget', { widget: 'w1', patch: { jump: 'three' } })).rejects.toThrow('jump 看板 three 不存在');
  });
});

describe('公共账号', () => {
  test('没有权限的人不能改成公共账号、不能发布这样的看板；复制出来的按打开人的权限查', async () => {
    const s = memory(), boss = await boot(s);
    await boss.run('update_dashboard', { access: 'menu' });
    await boss.whenSaved();
    const e = await boot(other(s), { canSharedAccount: false });
    await expect(e.run('update_dashboard', { dashboard: 'two', access: 'menu' })).rejects.toThrow(/公共账号查数.*不能把看板改成/);
    await expect(e.run('create_dashboard', { title: '新', dataset: 'a', access: 'menu' })).rejects.toThrow(/公共账号查数/);
    await expect(e.run('publish_dashboard', { dashboard: 'one' })).rejects.toThrow(/不能发布用公共账号查数的看板/);
    // 已经是公共账号的看板，改别的内容不受影响
    await e.run('update_dashboard', { dashboard: 'one', access: 'menu', title: '改名' });
    const { dashboard } = await e.run('copy_dashboard', { dashboard: 'one' });
    expect(e.conf.dashboards[dashboard].access).toBeUndefined();
  });
});

describe('分享页查数用的看板 id', () => {
  const opened = (o: Partial<OpenedShare['share']>, d: Partial<Dashboard> = {}): OpenedShare => ({ share: { id: 'AbC_123', title: '分享', range: { from: '', to: '', preset: 'year' }, filters: [], by: '我', at: '', expiresAt: null, ...o }, dashboard: board('分享', d), datasets: conf().datasets });
  test('分享的看板用原来的 id，公共账号的看板打开分享看到的也是公共账号的数', async () => {
    asked.length = 0;
    const e = await createEngine({ config: shareConfig(opened({ board: 'one' }, { access: 'menu' })), source, canEdit: false, live: false }, SHARE_BOARD);
    expect([e.state.dash, asked[0].board]).toEqual(['one', 'one']);
  });
  test('问数结果页带上分享 id，服务端据此放行', async () => {
    asked.length = 0;
    const e = await createEngine({ config: shareConfig(opened({ widgets: [] })), source, canEdit: false, live: false }, SHARE_BOARD);
    expect([e.state.dash, asked[0].board]).toEqual(['share-AbC_123', 'share-AbC_123']);
  });
});
