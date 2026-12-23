// 旧库升级：没有空间的库升上来，内容、历史、分享、偏好、访问记录都在；重复启动没有副作用；中途断了再启动能接着做完。
import { afterAll, describe, expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createRepo, mysqlDb, openSqlite, type SqlDb } from '../src';
import { admin, board, cleanTemp, conf, fakeMysql, li, tempDb, wang } from './fixtures';

afterAll(cleanTemp);
const WHO = 'user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL', BY = `${WHO}, actor VARCHAR(16) NOT NULL, at VARCHAR(32) NOT NULL`;
/** 上一版的表 */
const OLD: Record<string, string> = {
  doc: `kind VARCHAR(16) NOT NULL, id VARCHAR(64) NOT NULL, version INTEGER NOT NULL, body TEXT, ${BY}, PRIMARY KEY (kind, id)`,
  doc_version: `kind VARCHAR(16) NOT NULL, id VARCHAR(64) NOT NULL, version INTEGER NOT NULL, body TEXT, ${BY}, text VARCHAR(500) NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY (kind, id, version)`,
  commit: `revision INTEGER NOT NULL PRIMARY KEY, at VARCHAR(32) NOT NULL, ${WHO}, actor VARCHAR(16) NOT NULL, command VARCHAR(200) NOT NULL, text VARCHAR(500) NOT NULL, docs TEXT NOT NULL`,
  release: `id INTEGER NOT NULL PRIMARY KEY, name VARCHAR(40) NOT NULL, note VARCHAR(500) NOT NULL, ${WHO}, at VARCHAR(32) NOT NULL, docs TEXT NOT NULL`,
  pref: 'user_id VARCHAR(64) NOT NULL PRIMARY KEY, body TEXT NOT NULL, at VARCHAR(32) NOT NULL',
  share: `id VARCHAR(32) NOT NULL PRIMARY KEY, body TEXT NOT NULL, ${WHO}, at VARCHAR(32) NOT NULL, expires_at VARCHAR(32)`,
  state: 'k VARCHAR(64) NOT NULL PRIMARY KEY, v VARCHAR(500) NOT NULL',
  ai_session: 'id VARCHAR(160) NOT NULL PRIMARY KEY, user_id VARCHAR(64) NOT NULL, body TEXT NOT NULL, seq INTEGER NOT NULL, lock_id VARCHAR(36), lock_until VARCHAR(32), expires_at VARCHAR(32) NOT NULL',
  access_log: `id VARCHAR(32) NOT NULL PRIMARY KEY, at VARCHAR(32) NOT NULL, kind VARCHAR(16) NOT NULL, ${WHO}, channel VARCHAR(16), board VARCHAR(64), widget VARCHAR(64), dataset VARCHAR(64), purpose VARCHAR(16), account VARCHAR(16), run_as VARCHAR(64), format VARCHAR(16), n_rows INTEGER, ms INTEGER, ok INTEGER NOT NULL, cached INTEGER NOT NULL, error VARCHAR(500), scope VARCHAR(1000), qid VARCHAR(32), sql_text TEXT`,
  menu_item: 'board VARCHAR(64) NOT NULL PRIMARY KEY, owner VARCHAR(64) NOT NULL, sig VARCHAR(64) NOT NULL, state VARCHAR(16) NOT NULL, tries INTEGER NOT NULL, next_at VARCHAR(32) NOT NULL, done_at VARCHAR(32), error VARCHAR(500)'
};
/** 上一版的库：one 由小李建、管理员改过，用公共账号；two 用本人账号；c 没有看板用 */
function fill(db: DatabaseSync, prefix = 'anbi_', only = Object.keys(OLD)) {
  const at = '2026-01-01T00:00:00.000Z', c = conf(), put = (t: string, ...v: (string | number | null)[]) => { if (only.includes(t)) db.prepare(`INSERT INTO ${prefix}${t} VALUES (${v.map(() => '?').join(', ')})`).run(...v); };
  for (const t of only) db.exec(`CREATE TABLE ${prefix}${t} (${OLD[t]})`);
  const doc = (kind: string, id: string, ...vs: [object | null, { id: string; name: string }][]) => vs.forEach(([b, u], i) => {
    const body = b && JSON.stringify(b);
    put('doc_version', kind, id, i + 1, body, u.id, u.name, 'user', at, `第 ${i + 1} 版`, 1);
    if (i === vs.length - 1) put('doc', kind, id, i + 1, body, u.id, u.name, 'user', at);
  });
  const one = { ...board('一'), access: 'menu' }, mine = { ...board('二', { dataset: 'b' }), access: 'user' };
  doc('menu', 'main', [c.menu, li]);
  doc('dashboard', 'one', [{ ...one, title: '旧的一' }, li], [one, admin]);
  doc('dashboard', 'two', [mine, wang]);
  doc('dashboard', 'draft', [c.dashboards.draft, li]);
  doc('dashboard', 'gone', [board('删了的'), li], [null, admin]);
  doc('published', 'one', [one, admin]); doc('published', 'two', [mine, admin]);
  for (const k of ['a', 'b', 'c']) doc('dataset', k, [c.datasets[k], li]);
  doc('settings', 'main', [{ brand: '甲', shareDays: 0 }, admin]);
  put('commit', 1, at, 'li', '小李', 'user', 'edit', '建库', '["dashboard:one"]');
  put('release', 3, '上线', '', 'li', '小李', at, '{"dashboard:one":1}');
  put('pref', 'li', '{"favorites":["one"],"theme":"dark"}', at); put('pref', 'wang', '{"favorites":["two"]}', at);
  const share = JSON.stringify({ title: '分享', board: 'one', range: { from: '', to: '', preset: 'year' }, filters: [] });
  put('share', 'forever', share, 'li', '小李', at, null); put('share', 'dated', share, 'li', '小李', at, '2099-01-01T00:00:00.000Z');
  put('state', 'published', at);
  put('ai_session', 's1', 'li', '{"data":{"turn":1}}', 4, null, null, '2099-01-01T00:00:00.000Z');
  for (const [id, account] of [['l1', 'platform'], ['l2', 'self']]) put('access_log', id, at, 'query', 'wang', '小王', 'web', 'one', null, 'a', 'query', account, 'x', null, 1, 1, 1, 0, null, null, null, null);
  put('menu_item', 'one', 'li', 's', 'done', 0, at, null, null);
}
const dump = async (db: SqlDb) => Object.fromEntries(await Promise.all(['doc', 'doc_version', 'commit', 'release', 'pref', 'share', 'state', 'ai_session', 'access_log'].map(async t => [t, await db.all(`SELECT * FROM anbi_${t}`)] as const)));

/** 升完以后该是什么样 */
async function check(db: SqlDb) {
  const r = await createRepo(db, { poll: 0, space: { account: 'sr_main', members: [{ user: 'admin', name: '管理员', role: 'owner' }] } }), { config: c, meta } = await r.load();
  expect(c.space).toMatchObject({ title: '统一空间', account: 'sr_main', tables: [{ name: 'dw.a' }, { name: 'dw.b' }, { name: 'dw.c' }] });
  expect(Object.keys(c.dashboards).sort()).toEqual(['draft', 'one', 'two']);
  // 谁建的：第一版的保存人，不是最后改的人
  expect(['one', 'two'].map(k => [meta[`dashboard:${k}`].creator?.name, meta[`dashboard:${k}`].by])).toEqual([['小李', '管理员'], ['小王', '小王']]);
  // 看板上的 access 去掉，历史里的也去掉；用公共账号的看板，它的数据集改成“大家看一样的”
  expect(JSON.stringify([c.dashboards, c.published, await r.version('dashboard:one', 1), await r.version('dashboard:one', 2), await r.version('published:one', 1)])).not.toContain('access');
  expect(Object.values(c.datasets).map(d => [d.id, d.view, d.viewBy])).toEqual([['a', 'same', '系统升级'], ['b', undefined, undefined], ['c', undefined, undefined]]);
  expect(await r.version('dataset:a', 1)).toMatchObject({ view: 'same' });
  expect([(await r.history('dashboard:one')).map(v => [v.version, v.text, v.by]), (await r.deleted('dashboard')).map(d => [d.id, d.title])]).toEqual([[[2, '第 2 版', '管理员'], [1, '第 1 版', '小李']], [['gone', '删了的']]]);
  // 不认的设置换回默认值，别的留着
  expect(c.settings).toEqual({ brand: '甲' });
  expect([await r.getPrefs(li), await r.getPrefs(wang)]).toEqual([{ favorites: ['one'], theme: 'dark' }, { favorites: ['two'] }]);
  expect((await r.releases()).map(x => [x.id, x.name, x.docs])).toEqual([[3, '上线', { 'dashboard:one': 1 }]]);
  // 永久有效的分享给一年
  const days = (Date.parse((await r.getShare('forever'))!.expiresAt!) - Date.now()) / 86_400_000;
  expect([Math.round(days), (await r.getShare('dated'))?.space]).toEqual([365, 'main']);
  expect(await db.all('SELECT id, space, account FROM anbi_access_log ORDER BY id')).toEqual([{ id: 'l1', space: 'main', account: 'space' }, { id: 'l2', space: 'main', account: 'self' }]);
  expect(await db.all('SELECT id, space, seq FROM anbi_ai_session')).toEqual([{ id: 's1', space: null, seq: 4 }]);
  await expect(db.all('SELECT * FROM anbi_menu_item')).rejects.toThrow();
  // 主键里有空间：同一个 id 两个空间都能有
  await r.saveSpace(admin, 'hr', { title: '人事部', account: 'x', owners: [{ user: 'zhou', name: '小周' }] }, true);
  await r.in('hr').createRelease(li, '部门快照');
  expect((await r.commit(li, [{ kind: 'dashboard', id: 'one', body: board('接着改'), base: 2 }])).meta['dashboard:one'].version).toBe(3);
  return r;
}

describe('SQLite', () => {
  const old = (prefix?: string, only?: string[]) => { const file = tempDb(), db = new DatabaseSync(file); fill(db, prefix, only); db.close(); return file; };
  test('升到新结构；再启动什么也不变；几个副本一起启动也只升一次', async () => {
    const file = old(), repos = await Promise.all([0, 1, 2].map(() => createRepo(openSqlite(file), { poll: 0, space: { account: 'sr_main', members: [{ user: 'admin', name: '管理员', role: 'owner' }] } }))), before = await dump(repos[0].db);
    expect(before.doc.filter(x => x.kind === 'space')).toHaveLength(1);
    await Promise.all(repos.map(r => r.close()));
    const again = await createRepo(openSqlite(file), { poll: 0 });
    expect(await dump(again.db)).toEqual(before);
    await again.close();
    await (await check(openSqlite(file))).close();
  });
  test.each(['lb_', 'dcbi_'])('更早的表名 %s 一起改过来', async prefix => {
    const r = await createRepo(openSqlite(old(prefix, ['doc', 'doc_version', 'commit', 'release', 'pref', 'share'])), { poll: 0 });
    expect([(await r.load()).config.dashboards.one.title, (await r.getPrefs(li))?.theme, (await r.getShare('dated'))?.board, (await r.history('dashboard:one')).length, r.doc()?.on]).toEqual(['一', 'dark', 'one', 2, true]);
    await r.close();
  });
  test('用公共账号的看板和按各人权限看的看板共用一个数据集：不改成“大家看一样的”，原来看不到的还是看不到', async () => {
    const file = old(), db = new DatabaseSync(file);
    db.prepare("UPDATE anbi_doc SET body = ? WHERE kind = 'published' AND id = 'two'").run(JSON.stringify({ ...board('二'), access: 'user' })); db.close();
    const r = await createRepo(openSqlite(file), { poll: 0 });
    expect((await r.load()).config.datasets.a.view).toBeUndefined();
    await r.close();
  });
});

describe('MySQL', () => {
  test('改表语句一张表一条；结果和 SQLite 一样；再启动不再改表', async () => {
    const my = fakeMysql();
    fill(my.db);
    await check(mysqlDb(my.pool));
    expect(my.sqls.filter(s => /DROP PRIMARY KEY/.test(s))).toEqual([['doc_version', 'space, kind, id, version'], ['release', 'space, id'], ['pref', 'space, user_id'], ['doc', 'space, kind, id']].map(([t, key]) => `ALTER TABLE anbi_${t} ADD COLUMN space VARCHAR(32) DEFAULT 'main' NOT NULL FIRST, DROP PRIMARY KEY, ADD PRIMARY KEY (${key})`));
    my.sqls.length = 0;
    await createRepo(mysqlDb(my.pool), { poll: 0 });
    expect(my.sqls.filter(s => /^(ALTER|UPDATE|INSERT|DROP|RENAME)/.test(s))).toEqual([]);
  });
  test.each(['anbi_commit', 'anbi_doc_version', 'anbi_release', 'anbi_pref', 'anbi_doc'])('改 %s 时断了：再启动接着做完，内容不丢', async table => {
    let down = true;
    const my = fakeMysql(sql => (down && sql.startsWith(`ALTER TABLE ${table} ADD COLUMN space`) ? 'PROTOCOL_CONNECTION_LOST' : undefined));
    fill(my.db);
    await expect(createRepo(mysqlDb(my.pool), { poll: 0 })).rejects.toThrow();
    down = false;
    await check(mysqlDb(my.pool));
  });
});
