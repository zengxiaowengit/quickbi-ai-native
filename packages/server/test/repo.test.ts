// 配置库：几个空间互不影响、两个副本共用一个库、目录合并、推表、停用、库断开时的表现、MySQL 的写法。
import { afterAll, describe, expect, test, vi } from 'vitest';
import type { ConfigEvent, DocChange, MenuGroup } from '@anbi/core';
import { createRepo, mysqlDb, openSqlite, schemaSql } from '../src';
import { mergeMenu } from '../src/menu-merge';
import { admin, board, cleanTemp, conf, deptConf, fakeMysql, li, live, spaceDoc, sun, tempDb, wang, zhou } from './fixtures';

afterAll(cleanTemp);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const open = async (file = ':memory:', poll = 0) => { const r = await createRepo(openSqlite(file), { poll }); await r.seed(conf()); return r; };
const menuOf = async (r: Awaited<ReturnType<typeof open>>) => { const s = await r.load(); return { menu: structuredClone(s.config.menu), base: s.meta['menu:main'].version }; };
/** 再加一个部门空间 hr，里面有同名的看板和数据集 */
const two = async (file?: string, poll?: number) => { const r = await open(file, poll); await r.saveSpace(admin, 'hr', { title: '人事部', account: 'sr_hr', owners: [{ user: 'zhou', name: '小周' }] }, true); const { config: c, meta } = await r.in('hr').load(), d = deptConf(); await r.in('hr').commit(zhou, [{ kind: 'space', id: 'main', body: d.space!, base: meta['space:main'].version }, { kind: 'menu', id: 'main', body: d.menu, base: 1 }, { kind: 'dataset', id: 'a', body: d.datasets.a, base: 0 }, { kind: 'dashboard', id: 'one', body: d.dashboards.one, base: 0 }, { kind: 'published', id: 'one', body: d.published.one, base: 0 }]); expect(c.menu).toEqual([{ id: 'g1', title: '看板', items: [] }]); return r; };

describe('两个副本', () => {
  test('同时首次启动只写一份初始配置；一边提交，另一边两秒内推给自己的订阅者', async () => {
    const file = tempDb(), [a, b] = await Promise.all([open(file, 20), open(file, 20)]), got: ConfigEvent[] = [];
    await b.refresh();
    b.subscribe(e => got.push(e));
    expect((await a.load()).revision).toBe((await b.load()).revision);
    await a.commit(li, [{ kind: 'dashboard', id: 'one', body: board('改过'), base: 1 }], { text: '改标题' });
    await a.commit(li, [{ kind: 'dashboard', id: 'two', body: board('也改过', { dataset: 'b' }), base: 1 }], { text: '再改' });
    await vi.waitFor(() => expect(got.map(e => [e.text, e.by])).toEqual([['改标题', '小李'], ['再改', '小李']]));
    expect((await b.load()).config.dashboards.one.title).toBe('改过');
    await Promise.all([a.close(), b.close()]);
  });

  test('同时改不同的看板都成功，修订号连续；改同一个看板只有一个成功', async () => {
    const file = tempDb(), a = await open(file), b = await open(file), r0 = await a.revision();
    const ok = await Promise.all([a, b, a, b].map((r, i) => r.commit(li, [{ kind: 'dashboard', id: `n${i}`, body: board(`新${i}`), base: 0 }, { kind: 'menu', id: 'main', body: [...conf().menu.map((g, k) => (k ? g : { ...g, items: [...g.items, `n${i}`] }))], base: 1 }])));
    expect(ok.map(r => r.revision).sort()).toEqual([1, 2, 3, 4].map(i => r0 + i));
    expect((await b.load()).config.menu[0].items.sort()).toEqual(['n0', 'n1', 'n2', 'n3', 'one', 'two']);
    const same = await Promise.allSettled([a, b].map(r => r.commit(li, [{ kind: 'dashboard', id: 'one', body: board('抢'), base: 1 }])));
    expect(same.map(x => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(String((same.find(x => x.status === 'rejected') as PromiseRejectedResult).reason.message)).toMatch(/已被 小李 修改/);
    await Promise.all([a.close(), b.close()]);
  });

  test('通知按修订号的顺序，不重复、不遗漏', async () => {
    const file = tempDb(), a = await open(file, 5), b = await open(file, 5), seen: number[][] = [[], []];
    await Promise.all([a.refresh(), b.refresh()]);
    [a, b].forEach((r, i) => r.subscribe(e => seen[i].push(e.revision)));
    const from = await a.revision();
    for (let i = 0; i < 6; i++) await Promise.all([a.commit(li, [{ kind: 'dashboard', id: `x${i}`, body: null, base: 0 }]).catch(() => null), (i % 2 ? a : b).commit(li, [{ kind: 'dataset', id: 'c', body: { ...conf().datasets.c, desc: `第 ${i} 次` }, base: i + 1 }])]);
    await vi.waitFor(() => expect(seen).toEqual([0, 1].map(() => [1, 2, 3, 4, 5, 6].map(i => from + i))));
    await Promise.all([a.close(), b.close()]);
  });
});

describe('目录合并', () => {
  const m = (o: Record<string, string>): MenuGroup[] => Object.entries(o).map(([id, v]) => { const [title, items = ''] = v.split(':'); return { id, title, items: items.split(',').filter(Boolean) }; });
  const show = (x: MenuGroup[] | null) => x && Object.fromEntries(x.map(g => [g.id, `${g.title}:${g.items.join(',')}`]));
  const base = m({ a: '甲:1,2,3', b: '乙:4' });
  test.each([
    ['各建各的看板', { a: '甲:1,2,3,x', b: '乙:4' }, { a: '甲:1,2,3', b: '乙:4,y' }, { a: '甲:1,2,3,x', b: '乙:4,y' }],
    ['一边改名，一边移动', { a: '甲甲:1,2,3', b: '乙:4' }, { a: '甲:1,3', b: '乙:4,2' }, { a: '甲甲:1,3', b: '乙:4,2' }],
    ['一边调顺序，一边新建目录', { a: '甲:3,2,1', b: '乙:4' }, { a: '甲:1,2,3', b: '乙:4', c: '丙:' }, { a: '甲:3,2,1', b: '乙:4', c: '丙:' }],
    ['两边删了同一个看板', { a: '甲:1,3', b: '乙:4' }, { a: '甲:1,3', b: '乙:4' }, { a: '甲:1,3', b: '乙:4' }],
    ['一边删目录，另一边给它改名', { a: '甲:1,2,3,4' }, { a: '甲:1,2,3', b: '乙乙:4' }, null],
    ['把同一个看板移到不同的目录', { a: '甲:1,3', b: '乙:4,2' }, { a: '甲:1,3', b: '乙:4', c: '丙:2' }, null],
    ['改了同一个目录的名称', { a: '甲一:1,2,3', b: '乙:4' }, { a: '甲二:1,2,3', b: '乙:4' }, null],
    ['都调了同一个目录的顺序', { a: '甲:3,2,1', b: '乙:4' }, { a: '甲:2,1,3', b: '乙:4' }, null]
  ] as [string, Record<string, string>, Record<string, string>, Record<string, string> | null][])('%s', (_n, theirs, mine, want) => {
    expect(show(mergeMenu(base, m(theirs), m(mine)))).toEqual(want);
  });
  test('过时的目录合并后提交，返回 merged；改到同一处仍然是冲突', async () => {
    const r = await open(), { menu, base: v } = await menuOf(r), mine = structuredClone(menu), clash = structuredClone(menu);
    menu[0].title = '经营分析';
    await r.commit(li, [{ kind: 'menu', id: 'main', body: menu, base: v }]);
    mine[1].items.unshift('two'); mine[0].items = ['one'];
    expect(await r.commit(wang, [{ kind: 'menu', id: 'main', body: mine, base: v }])).toMatchObject({ merged: true, meta: { 'menu:main': { version: v + 2 } } });
    expect((await menuOf(r)).menu).toEqual([{ id: 'f1', title: '经营分析', items: ['one'] }, { id: 'f2', title: '草稿箱', items: ['two', 'draft'] }]);
    clash[0].title = '别的名字';
    await expect(r.commit(wang, [{ kind: 'menu', id: 'main', body: clash, base: v }])).rejects.toMatchObject({ status: 409 });
  });
});

describe('几个空间', () => {
  const edit = (id: string, title: string, base = 1): DocChange => ({ kind: 'dashboard', id, body: board(title), base });
  test('同一个 id 在两个空间是两份：内容、历史、审计、快照、回收站、收藏、分享都分开', async () => {
    const r = await two(), hr = r.in('hr');
    await r.commit(li, [edit('one', '统一的改了')], { text: '改统一的' });
    expect([(await r.load()).config.dashboards.one.title, (await hr.load()).config.dashboards.one.title]).toEqual(['统一的改了', '部门的一']);
    expect([(await r.load()).space, (await hr.load()).space]).toEqual(['main', 'hr']);
    expect(Object.keys((await hr.load()).config.datasets)).toEqual(['a']);
    expect([(await r.history('dashboard:one')).length, (await hr.history('dashboard:one')).length]).toEqual([2, 1]);
    expect(await hr.version('dashboard:one', 1)).toMatchObject({ title: '部门的一' });
    expect((await hr.audit()).map(x => x.text)).not.toContain('改统一的');
    await hr.createRelease(zhou, '部门快照');
    expect([(await r.releases()).length, (await hr.releases()).map(x => [x.id, Object.keys(x.docs).sort()])]).toEqual([0, [[1, ['dashboard:one', 'dataset:a', 'menu:main', 'published:one']]]]);
    await hr.commit(zhou, [{ kind: 'dashboard', id: 'one', body: null, base: 1 }, { kind: 'published', id: 'one', body: null, base: 1 }, { kind: 'menu', id: 'main', body: [], base: 2 }]);
    expect([(await r.deleted('dashboard')).length, (await hr.deleted('dashboard')).map(x => x.title), Object.keys((await r.load()).config.dashboards).sort()]).toEqual([0, ['部门的一'], ['draft', 'one', 'two']]);
    await r.setPrefs(li, { favorites: ['one'], theme: 'dark' });
    expect([await r.getPrefs(li), await hr.getPrefs(li)]).toEqual([{ favorites: ['one'], theme: 'dark' }, { favorites: [], theme: 'dark' }]);
    const s = await r.createShare(li, { title: '分享', board: 'one', range: { from: '', to: '', preset: 'year' }, filters: [] }, 7);
    expect(await r.getShare(s.id)).toMatchObject({ space: 'main', board: 'one' });
    await expect((async () => r.in('no').load())()).rejects.toMatchObject({ status: 404 });
  });
  test('改一个空间，另一个空间的订阅者收不到、也不重新读；系统设置大家都收到', async () => {
    const r = await two(), hr = r.in('hr'), got: [string, ConfigEvent][] = [], all: string[] = [];
    r.subscribe(e => got.push(['main', e])); hr.subscribe(e => got.push(['hr', e])); r.watch(e => all.push(e.text));
    const before = (await hr.load()).config;
    await r.commit(li, [edit('one', '改了')], { text: '改看板' });
    expect(got.map(([k, e]) => [k, e.text])).toEqual([['main', '改看板']]);
    expect((await hr.load()).config).toBe(before);
    await r.commit(admin, [{ kind: 'settings', id: 'main', body: { brand: '甲' }, base: 0 }], { text: '改设置' });
    expect(got.slice(1).map(([k, e]) => [k, e.text]).sort()).toEqual([['hr', '改设置'], ['main', '改设置']]);
    expect([(await hr.load()).config.settings, all]).toEqual([{ brand: '甲' }, ['改看板', '改设置']]);
    // 在别的空间里改系统设置，改的也是同一份
    await hr.commit(admin, [{ kind: 'settings', id: 'main', body: { brand: '乙' }, base: 1 }]);
    expect([(await r.load()).config.settings, (await r.history('settings:main')).length, r.settings().brand]).toEqual([{ brand: '乙' }, 2, '乙']);
  });
  test('名称不能重复，统一空间只有一个；至少一个超管；没有变化时不提交', async () => {
    const r = await two(), make = (id: string, o: object = {}) => r.saveSpace(admin, id, { title: '新的', account: 'x', owners: [{ user: 'li', name: '小李' }], ...o }, true);
    await expect(make('n1', { title: '人事部' })).rejects.toMatchObject({ status: 409, message: '已经有同名的空间' });
    await expect(make('n1', { kind: 'unified' })).rejects.toMatchObject({ status: 409, message: '统一空间全平台只有一个，已经有「统一空间」' });
    await expect(make('hr')).rejects.toMatchObject({ status: 409 });
    await expect(make('N1')).rejects.toThrow(/空间 id/);
    await expect(make('n1', { owners: [] })).rejects.toThrow('至少指定一个空间超管');
    await expect(r.saveSpace(admin, 'hr', { title: '统一空间' })).rejects.toMatchObject({ status: 409 });
    const at = await r.revision();
    expect(await r.saveSpace(admin, 'hr', { title: '人事部' })).toBeNull();
    expect(await r.revision()).toBe(at);
    expect(r.spaces().map(([id]) => id)).toEqual(['main', 'hr']);
    // 换超管：原来的超管不再是成员，搭建人不受影响
    await r.saveSpace(admin, 'main', { owners: [{ user: 'zhou', name: '小周' }] });
    expect(r.doc()!.members).toEqual([{ user: 'zhou', name: '小周', role: 'owner' }, spaceDoc().members[1]]);
    expect((await r.audit(1))[0]).toMatchObject({ user: '管理员', text: '统一空间：超管：管理员 → 小周' });
  });
  test('停用后成员不能改；平台管理员能重新启用', async () => {
    const r = await two(), no = r.in('hr').commit.bind(null, zhou, [edit('one', 'x')], {}, { admin: false });
    await r.saveSpace(admin, 'hr', { on: false });
    await expect(no()).rejects.toMatchObject({ status: 403, message: '「人事部」已经停用，不能修改' });
    await r.saveSpace(admin, 'hr', { on: true });
    await expect(no()).resolves.toMatchObject({ meta: { 'dashboard:one': { version: 2 } } });
  });
  test('谁建的记在库里：搭建人只能发布、删除自己建的；看报表的人、别的空间的成员都不能改', async () => {
    const r = await two(), as = { admin: false };
    await r.commit(li, [edit('mine', '小李的', 0), { kind: 'menu', id: 'main', body: [...conf().menu, { id: 'f3', title: '小李的', items: ['mine'] }], base: 1 }], {}, as);
    expect((await r.load()).meta['dashboard:mine'].creator).toEqual({ id: 'li', name: '小李' });
    await r.commit(li, [{ kind: 'published', id: 'mine', body: live(board('小李的')), base: 0 }], {}, as);
    await expect(r.commit(li, [{ kind: 'published', id: 'one', body: live(board('一')), base: 1 }], {}, as)).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/是系统建的，请他或空间超管（管理员）发布/) });
    // 管理员改了内容，创建人还是小李
    await r.commit(admin, [edit('mine', '改过', 1)], {}, { admin: true });
    expect((await r.load()).meta['dashboard:mine']).toMatchObject({ by: '管理员', creator: { id: 'li' } });
    for (const u of [wang, sun]) await expect(r.commit(u, [edit('mine', 'x', 2)], {}, as)).rejects.toMatchObject({ status: 403 });
    await expect(r.in('hr').commit(li, [edit('one', 'x')], {}, as)).rejects.toMatchObject({ status: 403, message: '你不是这个空间的成员，不能改这里的内容' });
  });
  test('dry 只检查：不写库、不通知；该拦的照样拦', async () => {
    const r = await two(), got: ConfigEvent[] = [], at = await r.revision(), dry = { admin: false, dry: true };
    r.subscribe(e => got.push(e));
    expect(await r.commit(li, [edit('one', 'x')], {}, dry)).toEqual({ meta: {}, revision: 0 });
    expect([await r.revision(), (await r.load()).config.dashboards.one.title, (await r.history('dashboard:one')).length, got]).toEqual([at, '一', 1, []]);
    await expect(r.commit(li, [edit('one', 'x', 7)], {}, dry)).rejects.toMatchObject({ status: 409 });
    await expect(r.commit(wang, [edit('one', 'x')], {}, dry)).rejects.toMatchObject({ status: 403 });
    await r.commit(admin, [{ kind: 'settings', id: 'main', body: { brand: '甲' }, base: 0 }], {}, { admin: true, dry: true });
    expect(r.settings().brand).toBe('ANBI');
  });
  test('另一个副本建的空间、改的成员、推的表，这边都跟上', async () => {
    const file = tempDb(), a = await two(file, 20), b = await open(file, 20), got: string[] = [];
    b.in('hr').subscribe(e => got.push(e.text));
    await a.pushTables(admin, 'hr', { add: ['mart.b'] });
    await a.saveSpace(admin, 'fin', { title: '财务部', account: 'x', owners: [{ user: 'li', name: '小李' }] }, true);
    await vi.waitFor(() => expect(b.spaces().map(([id]) => id)).toEqual(['main', 'fin', 'hr']));
    expect([b.in('hr').doc()!.tables.map(t => t.name), got]).toEqual([['mart.a', 'mart.b'], ['推来 1 张表：mart.b']]);
    await expect(b.saveSpace(admin, 'x1', { title: '财务部', account: 'x', owners: [{ user: 'li', name: '小李' }] }, true)).rejects.toMatchObject({ status: 409 });
    await Promise.all([a.close(), b.close()]);
  });
  test('上次用的空间和主题放在一起，互不覆盖；和别的空间的收藏也不混', async () => {
    const r = await two();
    expect(await r.lastSpace(li)).toBeUndefined();
    await r.setPrefs(li, { favorites: [], theme: 'dark' });
    await r.setLastSpace(li, 'hr');
    await r.in('hr').setPrefs(li, { favorites: ['one'], theme: 'light' });
    expect([await r.lastSpace(li), await r.getPrefs(li), await r.lastSpace(wang)]).toEqual(['hr', { favorites: [], theme: 'light' }, undefined]);
  });
});

describe('推表', () => {
  test('加、移出、重复推；移出时从成员能用的表里去掉，并返回受影响的已发布看板', async () => {
    const r = await two(), push = (p: object, id = 'main') => r.pushTables({ id: 'service:dp', name: '数据平台' }, id, p);
    expect(await push({ add: ['dw.a', 'dw.d', 'default_catalog.dw.d'], remove: ['dw.b', 'dw.x'], note: '六月调整' })).toEqual({ added: ['dw.d'], existing: ['dw.a'], removed: ['dw.b'], unknown: ['dw.x'], boards: [{ id: 'two', title: '二' }] });
    expect([r.doc()!.tables.map(t => t.name), r.doc()!.members.map(m => m.tables)]).toEqual([['dw.a', 'dw.c', 'dw.d'], [undefined, ['dw.a', 'dw.c'], []]]);
    expect((await r.audit(1))[0]).toMatchObject({ user: '数据平台', command: 'push_tables', text: '推来 1 张表：dw.d；移出 1 张表：dw.b（六月调整）' });
    const at = await r.revision();
    expect(await push({ add: ['dw.d'] })).toMatchObject({ added: [], existing: ['dw.d'], removed: [] });
    expect([await r.revision(), r.in('hr').doc()!.tables.map(t => t.name)]).toEqual([at, ['mart.a']]);
    await expect(push({ add: ['dw.d'] }, 'no')).rejects.toMatchObject({ status: 404, message: expect.stringContaining('main（统一空间）') });
    for (const p of [{}, { add: ['没有库名'] }, { add: 'dw.a' }, { add: ["dw.a'; DROP"] }]) await expect(push(p)).rejects.toMatchObject({ status: 400 });
  });
  test('超管同时在改成员：两边都算数', async () => {
    const file = tempDb(), a = await open(file), b = await open(file), { meta, config } = await a.load();
    await b.load();
    await a.commit(admin, [{ kind: 'space', id: 'main', body: { ...config.space!, notes: '先看口径' }, base: meta['space:main'].version }], {}, { admin: false });
    await b.pushTables(admin, 'main', { add: ['dw.d'] });
    expect((await a.load()).config.space).toMatchObject({ notes: '先看口径', tables: expect.arrayContaining([expect.objectContaining({ name: 'dw.d' })]) });
    await Promise.all([a.close(), b.close()]);
  });
});

test('没有空间设置的旧库：自动归到统一空间，数据集在用的表都算推过来了；已经有的不动', async () => {
  const file = tempDb(), { space: _s, ...old } = conf(), a = await createRepo(openSqlite(file), { poll: 0, space: { account: 'sr_x', members: [{ user: 'li', name: '小李', role: 'owner' }] } });
  await a.commit(li, [...Object.entries(old.dashboards).map(([id, body]) => ({ kind: 'dashboard' as const, id, body, base: 0 })), ...Object.entries(old.datasets).map(([id, body]) => ({ kind: 'dataset' as const, id, body, base: 0 })), { kind: 'menu', id: 'main', body: old.menu, base: 0 }]);
  expect(a.doc()).toBeUndefined();
  await a.close();
  for (const account of ['sr_x', 'sr_y']) {
    const b = await createRepo(openSqlite(file), { poll: 0, space: { account, members: [{ user: 'li', name: '小李', role: 'owner' }] } });
    expect(b.doc()).toMatchObject({ title: '统一空间', kind: 'unified', account: 'sr_x', on: true, members: [{ user: 'li' }], tables: [{ name: 'dw.a' }, { name: 'dw.b' }, { name: 'dw.c' }] });
    await b.close();
  }
});

describe('库断开', () => {
  test('连不上时用手里的配置继续展示，保存提示稍后再试；恢复后照常', async () => {
    const db = openSqlite(':memory:'), errors: unknown[] = [];
    let down = false;
    const gate = <A extends unknown[], T>(f: (...a: A) => Promise<T>) => (...a: A) => (down ? Promise.reject(Object.assign(new Error('connect ECONNREFUSED 10.0.0.8:3306'), { code: 'ECONNREFUSED' })) : f(...a));
    const r = await createRepo({ ...db, all: gate(db.all) as typeof db.all, run: gate(db.run), tx: gate(db.tx) as typeof db.tx }, { poll: 0, onError: e => errors.push(e) });
    await r.seed(conf());
    const before = await r.load();
    down = true;
    expect((await r.load()).config).toBe(before.config);
    await expect(r.commit(li, [{ kind: 'dashboard', id: 'one', body: board('x'), base: 1 }])).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/现在只能看、不能修改/) });
    expect([r.status().down, errors.length > 0]).toEqual([true, true]);
    down = false;
    await sleep(2050);
    await r.refresh();
    expect(r.status().down).toBe(false);
    await r.commit(li, [{ kind: 'dashboard', id: 'one', body: board('好了'), base: 1 }]);
    expect((await r.load()).config.dashboards.one.title).toBe('好了');
  });
});

describe('MySQL', () => {
  test('建表、写初始配置、提交、冲突重做都能走通，语句逐条执行', async () => {
    let dead = 0;
    const my = fakeMysql(sql => (dead > 0 && /INSERT INTO anbi_commit/.test(sql) ? (dead--, 'ER_LOCK_DEADLOCK') : undefined));
    const r = await createRepo(mysqlDb(my.pool), { poll: 0 });
    await r.seed(conf());
    expect(my.sqls.find(s => s.includes('CREATE TABLE IF NOT EXISTS anbi_access_log'))).toMatch(/MEDIUMTEXT[\s\S]+INDEX anbi_access_log_at \(at\)[\s\S]+utf8mb4_bin/);
    dead = 2;
    const { revision } = await r.commit(li, [{ kind: 'dashboard', id: 'one', body: board('死锁后重做'), base: 1 }]);
    expect((await r.load()).config.dashboards.one.title).toBe('死锁后重做');
    expect(revision).toBe(await r.revision());
    await r.setPrefs(li, { favorites: ['one'] });
    expect(await r.getPrefs(li)).toEqual({ favorites: ['one'] });
    await r.setLastSpace(li, 'main');
    expect(await r.lastSpace(li)).toBe('main');
    const s = await r.createShare(li, { title: '分享', board: 'one', range: { from: '', to: '', preset: 'year' }, filters: [] }, 7);
    expect((await r.getShare(s.id))?.board).toBe('one');
    expect(my.state.released).toBeGreaterThan(3);
    await r.close();
    expect(my.state.ended).toBe(true);
  });
  test('应用账号没有建表权限：不建表，由 DBA 先执行导出的语句', async () => {
    const my = fakeMysql();
    for (const s of schemaSql('mysql').split(/;\s*(?:\n|$)/)) if (s.trim()) await my.pool.query(s);
    my.sqls.length = 0;
    const r = await createRepo(mysqlDb(my.pool), { poll: 0, migrate: false });
    await r.seed(conf());
    await r.saveSpace(admin, 'hr', { title: '人事部', account: 'x', owners: [{ user: 'zhou', name: '小周' }] }, true);
    await r.pushTables(admin, 'hr', { add: ['mart.a'] });
    expect([my.sqls.some(s => /CREATE|ALTER|RENAME/.test(s)), r.in('hr').doc()!.tables.length]).toEqual([false, 1]);
  });
});
