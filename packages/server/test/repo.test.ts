// 配置库：两个副本共用一个库、目录合并、按能看的看板过滤、谁能改公共账号的看板、库断开时的表现、MySQL 的写法。
import { afterAll, describe, expect, test, vi } from 'vitest';
import type { ConfigEvent, MenuGroup } from '@anbi/core';
import { createRepo, mysqlDb, openSqlite, schemaSql } from '../src';
import { mergeMenu } from '../src/menu-merge';
import { admin, board, cleanTemp, conf, fakeMysql, li, tempDb, wang } from './fixtures';

afterAll(cleanTemp);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const open = async (file = ':memory:', poll = 0) => { const r = await createRepo(openSqlite(file), { poll }); await r.seed(conf()); return r; };
const menuOf = async (r: Awaited<ReturnType<typeof open>>) => { const s = await r.load(); return { menu: structuredClone(s.config.menu), base: s.meta['menu:main'].version }; };
const only = (...ids: string[]) => ({ visible: new Set(ids) });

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

describe('只能看一部分看板的编辑者', () => {
  test('提交目录时看不到的看板放回原来的位置；他删掉还装着这种看板的目录会被拦住', async () => {
    const r = await open(), { base } = await menuOf(r);
    await r.commit(li, [{ kind: 'dashboard', id: 'mine', body: board('我的'), base: 0 }, { kind: 'menu', id: 'main', body: [{ id: 'f1', title: '经营', items: ['mine', 'two'] }, { id: 'f2', title: '草稿箱', items: [] }], base }], {}, only('two'));
    expect((await menuOf(r)).menu.map(g => g.items)).toEqual([['one', 'mine', 'two'], ['draft']]);
    await expect(r.commit(li, [{ kind: 'menu', id: 'main', body: [{ id: 'f1', title: '经营', items: ['mine', 'two'] }], base: base + 1 }], {}, only('two', 'mine'))).rejects.toThrow(/「草稿箱」里还有你看不到的看板/);
  });
  test('看不到的看板不能改、不能移动，报错不透露标题', async () => {
    const r = await open(), { menu, base } = await menuOf(r);
    const e = await r.commit(li, [{ kind: 'dashboard', id: 'one', body: board('偷改'), base: 1 }], {}, only('two')).catch(e => e);
    expect([e.status, e.message]).toEqual([403, expect.not.stringContaining('一')]);
    await expect(r.commit(li, [{ kind: 'dashboard', id: 'one', body: board('撞 id'), base: 0 }], {}, only('two'))).rejects.toMatchObject({ status: 403 });
    await expect(r.commit(li, [{ kind: 'menu', id: 'main', body: [menu[1], menu[0]], base }], {}, only('two'))).rejects.toMatchObject({ status: 403 });
  });
  test('改动影响到看不到的看板时拦住，但不说是哪个', async () => {
    const r = await open(), { a } = conf().datasets;
    await expect(r.commit(li, [{ kind: 'dataset', id: 'a', body: { ...a, dims: { city: { label: '城市' } } }, base: 1 }], {}, only('two'))).rejects.toThrow('这个改动会影响你看不到的看板，不能保存，请联系管理员');
  });
  test('历史、回收站、审计、发布标签都不透露看不到的看板', async () => {
    const r = await open(), v = new Set(['two']);
    await r.commit(admin, [{ kind: 'dashboard', id: 'one', body: board('机密看板'), base: 1 }], { text: '修改看板：机密看板' });
    await r.createRelease(admin, 'v1');
    await expect(r.history('dashboard:one', 50, v)).rejects.toMatchObject({ status: 403 });
    await expect(r.version('published:one', 1, v)).rejects.toMatchObject({ status: 403 });
    expect(await r.version('menu:main', 1, v)).toEqual([{ id: 'f1', title: '经营', items: ['two'] }, { id: 'f2', title: '草稿箱', items: [] }]);
    expect(JSON.stringify([await r.audit(50, undefined, v), await r.releases(v)])).not.toMatch(/机密|:one"/);
    const { menu, base } = await menuOf(r);
    await r.commit(admin, [{ kind: 'dashboard', id: 'draft', body: null, base: 1 }, { kind: 'menu', id: 'main', body: [menu[0]], base }]);
    expect(await r.deleted('dashboard', { user: li, visible: v })).toEqual([]);
    expect((await r.deleted('dashboard', { user: admin, visible: v })).map(d => d.id)).toEqual(['draft']);
  });
});

describe('发布和公共账号', () => {
  test('没有发布权限的人不能动已发布的内容', async () => {
    const r = await open();
    await expect(r.commit(li, [{ kind: 'published', id: 'draft', body: board('没发布的'), base: 0 }], {}, { publish: false })).rejects.toThrow(/没有发布权限/);
    await r.commit(li, [{ kind: 'dashboard', id: 'draft', body: board('改草稿'), base: 1 }], {}, { publish: false });
  });
  test('没有公共账号权限：不能改成公共账号、不能发布这样的看板、不能改它用的数据集查什么数', async () => {
    const r = await open(), no = { shared: false }, open2 = board('一', { access: 'menu' }), { a, c } = conf().datasets;
    await expect(r.commit(li, [{ kind: 'dashboard', id: 'one', body: open2, base: 1 }], {}, no)).rejects.toThrow(/公共账号/);
    await r.commit(admin, [{ kind: 'dashboard', id: 'one', body: open2, base: 1 }]);
    // 已经是公共账号的草稿，改别的内容可以；发布不行
    await r.commit(li, [{ kind: 'dashboard', id: 'one', body: { ...open2, desc: '说明' }, base: 2 }], {}, no);
    await expect(r.commit(li, [{ kind: 'published', id: 'one', body: open2, base: 1 }], {}, no)).rejects.toThrow(/请让有权限的人来发布/);
    await r.commit(admin, [{ kind: 'published', id: 'one', body: open2, base: 1 }]);
    await expect(r.commit(li, [{ kind: 'dataset', id: 'a', body: { ...a, table: 'dw.secret' }, base: 1 }], {}, no)).rejects.toThrow(/不能改它查什么数/);
    await r.commit(li, [{ kind: 'dataset', id: 'a', body: { ...a, title: '改个名' }, base: 1 }, { kind: 'dataset', id: 'c', body: { ...c, table: 'dw.c2' }, base: 1 }], {}, no);
  });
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
    const s = await r.createShare(li, { title: '分享', board: 'one', range: { from: '', to: '', preset: 'year' }, filters: [] }, 7);
    expect((await r.getShare(s.id))?.board).toBe('one');
    expect(my.state.released).toBeGreaterThan(3);
    await r.close();
    expect(my.state.ended).toBe(true);
  });
  test('旧表名自动改过来', async () => {
    const my = fakeMysql();
    my.db.exec('CREATE TABLE lb_pref (user_id TEXT PRIMARY KEY, body TEXT NOT NULL, at TEXT NOT NULL)');
    my.db.exec(`INSERT INTO lb_pref VALUES ('li', '{"favorites":["one"]}', '2026')`);
    const r = await createRepo(mysqlDb(my.pool), { poll: 0 });
    expect(my.sqls).toContain('RENAME TABLE lb_pref TO anbi_pref');
    expect(await r.getPrefs(li)).toEqual({ favorites: ['one'] });
  });
  test('应用账号没有建表权限：不建表，由 DBA 先执行导出的语句', async () => {
    const my = fakeMysql();
    for (const s of schemaSql('mysql').split(/;\s*(?:\n|$)/)) if (s.trim()) await my.pool.query(s);
    my.sqls.length = 0;
    const r = await createRepo(mysqlDb(my.pool), { poll: 0, migrate: false });
    await r.seed(conf());
    expect(my.sqls.some(s => /CREATE|ALTER|RENAME/.test(s))).toBe(false);
  });
});
