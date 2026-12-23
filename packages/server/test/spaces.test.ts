// 空间里的事：发布检查和登记、看数方式的影响、权限检查和真实查询结论一致、访问记录谁能看多少、空间列表和新建。
import { afterEach, describe, expect, test, vi } from 'vitest';
import { BIError, type AccessCheck, type BIConfig, type PublishCheck, type SpaceInfo } from '@anbi/core';
import { addDept, board, conf, console0, live, permits, query, replica, type Replica, type ReplicaOptions } from './fixtures';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); });
const open = async (o: ReplicaOptions = {}, edit?: (c: BIConfig) => void) => { const config = conf(); edit?.(config); const a = await replica({ config, ...o }); closers.push(a.close); return a; };
const same = { view: 'same' as const, viewBy: '管理员', viewAt: '2026-05-01' };
const saved = (a: Replica) => [...(a.source as ReturnType<typeof console0>).saved].map(([k, b]) => [k, b.title, b.roles.join()]);

describe('发布前检查', () => {
  const check = async (a: Replica, id: string, roles = ['sales'], user = 'admin') => (await a.call(user, 'POST', '/space/publish-check', { board: id, roles })).body as PublishCheck;
  const texts = (r: PublishCheck) => [r.errors.map(x => x.text), r.warnings.map(x => x.text)];
  test('没问题的：给出人数；没选角色只提醒', async () => {
    const a = await open();
    expect(await check(a, 'one')).toEqual({ errors: [], warnings: [], people: 2 });
    expect(texts(await check(a, 'one', []))).toEqual([[], ['没有选用户角色']]);
  });
  test('拦住：表没登记、权限表读不到、角色不存在', async () => {
    const a = await open({}, c => { c.dashboards.draft = board('没发布的', { dataset: 'c' }); });
    expect(texts(await check(a, 'draft'))).toEqual([['dw.c没有登记要不要按行过滤，“数据集c”查不出数'], []]);
    expect(texts(await check(a, 'one', ['sales', 'nope']))[0]).toEqual(['不能选用户角色 nope']);
    a.sr!.down = true; a.data.rules!.clear();
    expect(texts(await check(a, 'one'))[0]).toEqual(['暂时读不到 SR 的权限表，请过几分钟再试，“数据集a”是“各看各的”，查不出数']);
  });
  test('提醒：大家看一样的但表要过滤（要点确认）、同时按两个字段过滤、AI 改过、表没有负责人', async () => {
    const sr = permits({ rules: [{ table: 'dw.a', dim: 'area', col: 'area' }, { table: 'dw.b', dim: 'area', col: 'area' }, { table: 'dw.b', dim: 'branch', col: 'branch' }] });
    const a = await open({ permits: sr, meta: { table: async (name: string) => ({ name, title: name === 'dw.a' ? '手续费表' : '客户表', columns: [], ...(name === 'dw.b' && { owner: '小钱' }) }) } as never }, c => { Object.assign(c.datasets.a, same); });
    const one = await check(a, 'one');
    expect(texts(one)).toEqual([[], ['“数据集a”是“大家看一样的”，但它的表登记了要按区域过滤', '手续费表没有登记负责人']]);
    expect([one.confirm, one.warnings[0].how]).toEqual(['我知道：选中的 2 人会看到“数据集a”的全部数据', '能打开的人都会看到全部区域。管理员 2026-05-01 设的。']);
    expect(texts(await check(a, 'two'))).toEqual([[], ['“数据集b”同时按区域和营业部过滤']]);
    await a.tool('li', 'update_dashboard', { dashboard: 'two', desc: '改一下' });
    expect(texts(await check(a, 'two'))[1]).toContain('AI 改过，发布前请看一遍');
  });
  test('部门空间只能选本部门的角色；没接管理控制台时不能有“大家看一样的”', async () => {
    const src = console0(), list = src.list;
    src.list = async () => (await list()).map(r => ({ ...r, dept: r.id === 'hr' ? '人事部' : '销售部' }));
    const a = await open({ roles: src });
    await addDept(a);
    const r = (await a.call('zhou', 'POST', '/space/publish-check?space=hr', { board: 'one', roles: ['sales'] })).body as PublishCheck;
    expect([r.errors.map(e => e.text), (await a.call('zhou', 'GET', '/space/roles?space=hr')).body.roles.map((x: { id: string }) => x.id), (await a.call('zhou', 'GET', '/space/roles?space=main')).body.roles.length]).toEqual([['不能选用户角色 sales'], ['hr'], 2]);
    const b = await open({ roles: null }, c => { Object.assign(c.datasets.a, same); });
    expect(texts(await check(b, 'one', []))[0]).toEqual(['“数据集a”是“大家看一样的”，但还没有接管理控制台，登录的人都能打开']);
    const c = await open({ roles: null });
    await expect(c.tool('admin', 'set_dataset_view', { dataset: 'b', view: 'same' })).rejects.toThrow('先不能设成“大家看一样的”');
  });
});

describe('发布', () => {
  const publish = (a: Replica, id = 'draft', o: object = {}) => a.tool('li', 'publish_dashboard', { dashboard: id, roles: ['sales'], ...o });
  const at = async (a: Replica, id = 'draft') => (await a.repo.load()).config.published[id];
  test('先登记到管理控制台，再算发布；下线马上生效，控制台断着也能下线', async () => {
    const a = await open();
    await publish(a);
    expect([(await at(a)).roles, saved(a)]).toEqual([['sales'], [['main/draft', '没发布的', 'sales']]]);
    await a.tool('li', 'unpublish_dashboard', { dashboard: 'draft' });
    expect([await at(a), saved(a)]).toEqual([undefined, []]);
    await publish(a);
    a.source!.remove = async () => { throw new Error('断了'); };
    await a.tool('li', 'unpublish_dashboard', { dashboard: 'draft' });
    expect([await at(a), saved(a).length]).toEqual([undefined, 1]);
    expect((await a.call('wang', 'GET', '/config')).body.config.dashboards).not.toHaveProperty('draft');
    // 没去掉的，对账时补上
    delete (a.source as { remove?: unknown }).remove;
    (a.source as ReturnType<typeof console0>).remove = async (s, id) => { (a.source as ReturnType<typeof console0>).saved.delete(`${s}/${id}`); };
    await a.roles.reconcile();
    expect(saved(a).map(x => x[0])).toEqual(['main/one', 'main/two']);
  });
  test('检查没通过、没权限、版本冲突：不登记也不发布', async () => {
    const a = await open({}, c => { c.dashboards.draft = board('没发布的', { dataset: 'c' }); }), post = (user: string, body: object, base = 0) => a.call(user, 'POST', '/config/commit', { changes: [{ kind: 'published', id: 'draft', body, base }] });
    const r = await post('li', live(board('没发布的', { dataset: 'c' })));
    expect([r.status, r.body.message]).toEqual([422, '「没发布的」不能发布：dw.c没有登记要不要按行过滤，“数据集c”查不出数。请数仓登记过滤字段，或者写明不用过滤。登记好以后再发布。']);
    expect((await post('zhou', live(board('没发布的', { dataset: 'c' })))).status).toBe(403);
    expect((await post('wang', live(board('没发布的', { dataset: 'c' })))).status).toBe(403);
    expect((await post('li', live(board('没发布的', { dataset: 'c' })), 5)).status).toBe(409);
    expect([await at(a), saved(a)]).toEqual([undefined, []]);
  });
  test('登记不上：没有发布；登记上了但没存进去：登记改回原来的', async () => {
    const a = await open(), src = a.source as ReturnType<typeof console0>, save = src.save, space = a.repo.in('main'), commit = space.commit;
    await a.roles.reconcile();
    src.save = async () => { throw new Error('断了'); };
    await expect(publish(a)).rejects.toThrow('管理控制台暂时连不上，看板没有发布');
    expect([await at(a), saved(a).length]).toEqual([undefined, 2]);
    src.save = save;
    space.commit = (async (u, c, m, who) => { if (!who?.dry) throw new BIError('配置库暂时连不上', 503); return commit(u, c, m, who); }) as typeof commit;
    await expect(publish(a)).rejects.toThrow(/没有保存|连不上/);
    await expect(publish(a, 'one', { roles: ['hr'] })).rejects.toThrow(/没有保存|连不上/);
    space.commit = commit;
    expect([await at(a), (await at(a, 'one')).roles, saved(a).sort()]).toEqual([undefined, ['sales'], [['main/one', '一', 'sales'], ['main/two', '二', 'sales']]]);
  });
});

test('改看数方式的影响：哪些表本来要过滤、影响哪些看板、多少人', async () => {
  const a = await open(), get = async (d: string, u = 'admin') => a.call(u, 'GET', `/space/view-impact?dataset=${d}`);
  expect((await get('a')).body).toEqual({ filtered: [{ table: 'dw.a', labels: ['区域'] }], unregistered: [], boards: [{ id: 'one', title: '一', roles: ['销售'] }], people: 2 });
  expect((await get('c')).body).toEqual({ filtered: [], unregistered: ['dw.c'], boards: [], people: 0 });
  expect([(await get('nope')).status, (await get('a', 'wang')).status]).toEqual([400, 403]);
  // 改完马上生效
  expect((await a.tool('admin', 'set_dataset_view', { dataset: 'a', view: 'same' }))).toMatchObject({ view: 'same' });
  await a.call('wang', 'POST', '/data/query', query('a', { board: 'one' }));
  expect(a.ran.at(-1)).toMatchObject({ ctx: { as: 'space' }, sql: expect.not.stringContaining('(SELECT * FROM') });
  await expect(a.tool('li', 'set_dataset_view', { dataset: 'b', view: 'same' })).rejects.toThrow(/空间超管/);
});

describe('权限检查', () => {
  test('结论和他真的去查一样：加的条件、停下的原因都对得上', async () => {
    const a = await open({}, c => { c.dashboards.draft = board('没发布的', { dataset: 'c' }); c.published.draft = live(c.dashboards.draft); });
    a.sr!.grants.zhao = [];
    a.source!.people = async q => [{ user: q, name: `人${q}` }];
    a.source!.of = async u => (u.id === 'sun' ? ['hr'] : ['sales']);
    for (const [user, id, ds, result] of [['wang', 'one', 'a', 'yes'], ['wang', 'two', 'b', 'yes'], ['sun', 'one', 'a', 'no'], ['zhao', 'one', 'a', 'zero'], ['wang', 'draft', 'c', 'no'], ['li', 'one', 'a', 'yes'], ['admin', 'one', 'a', 'yes']] as const) {
      const c = (await a.call('admin', 'POST', '/space/access-check', { user, board: id })).body as AccessCheck;
      a.ran.length = 0;
      const real = await a.call(user, 'POST', '/data/query', query(ds, { board: id }));
      expect([user, id, c.result]).toEqual([user, id, result]);
      expect([user, id, real.status === 200]).toEqual([user, id, result !== 'no']);
      if (result === 'no') { expect([real.body.message, a.ran.length]).toEqual([c.said, 0]); continue; }
      const cond = (s: string) => /\(SELECT \* FROM dw\.\w+ WHERE .*?\) \w+/.exec(s)?.[0], sent = a.ran.find(r => r.ctx.purpose === 'query')!;
      expect(cond(c.sql!)).toBe(cond(sent.sql));
      expect([c.account, c.marks!.map(([x, y]) => c.sql!.slice(x, y))]).toEqual([sent.ctx.account ?? '本人的 SR 账号', cond(sent.sql) ? [/ WHERE [^)]+/.exec(cond(sent.sql)!)![0]] : []]);
    }
  });
  test('只有空间超管能查；查了留记录；找不到的人说清楚；他还能打开哪些', async () => {
    const a = await open(), ask = (u: string, user: string, id = 'one') => a.call(u, 'POST', '/space/access-check', { user, board: id });
    for (const u of ['li', 'wang', 'ops']) expect((await ask(u, 'wang')).status).toBe(403);
    expect((await ask('admin', 'nobody')).body.message).toBe('找不到工号 nobody，请先按姓名找');
    expect((await ask('admin', 'wang')).body).toMatchObject({ person: { user: 'wang', name: '小王' }, said: '按区域过滤，你能看：华东大区', boards: [{ id: 'one', title: '一', roles: ['销售'] }, { id: 'two', title: '二', roles: ['销售'] }] });
    expect((await a.audit.list({ kind: 'check' })).map(x => [x.user, x.board, x.scope])).toEqual([['admin', 'one', '看的是小王（wang）']]);
    expect(a.ran).toEqual([]);
  });
});

describe('访问记录', () => {
  test('搭建人只看自己的和自己建的看板的；空间超管看全部；平台管理员看不到标题；看报表的人不能看', async () => {
    const a = await open();
    // zhou 自己建一个看板，发布给销售
    await a.tool('zhou', 'create_dashboard', { id: 'zz', title: '小周的', dataset: 'b', widgets: [{ type: 'bar', title: '图', dims: ['area'], measures: ['fee'] }] });
    await a.call('zhou', 'POST', '/config/commit', { changes: [{ kind: 'published', id: 'zz', body: live((await a.repo.load()).config.dashboards.zz), base: 0 }] });
    await a.audit.flush();
    await a.repo.db.run('DELETE FROM anbi_access_log');
    for (const [u, b] of [['wang', 'one'], ['wang', 'zz'], ['zhou', 'one'], ['li', 'two']]) expect((await a.call(u, 'POST', '/track', { type: 'open', board: b })).status).toBe(200);
    const get = async (u: string, q = '') => { const r = await a.call(u, 'GET', `/space/log?${q}`); return r.status === 200 ? (r.body.items as { user: string; board: string; title?: string }[]).map(x => `${x.user} ${x.board} ${x.title ?? '-'}`) : r.status; };
    expect(await get('admin')).toEqual(['li two 二', 'zhou one 一', 'wang zz 小周的', 'wang one 一']);
    expect(await get('zhou')).toEqual(['zhou one 一', 'wang zz 小周的']);
    expect([await get('zhou', 'user=wang'), await get('zhou', 'board=one')]).toEqual([['wang zz 小周的'], ['zhou one 一']]);
    expect(await get('ops', 'all=true')).toEqual(['li two -', 'zhou one -', 'wang zz -', 'wang one -']);
    expect([await get('wang'), await get('li', 'all=true'), await get('zhou', 'all=true')]).toEqual([403, 403, 403]);
    // 翻页
    const p1 = (await a.call('admin', 'GET', '/space/log?limit=3')).body, p2 = (await a.call('admin', 'GET', `/space/log?limit=3&before=${p1.items.at(-1).id}`)).body;
    expect([p1.items.length, p1.more, p2.items.length, p2.more]).toEqual([3, true, 1, false]);
  });
  test('别的空间的记录看不到', async () => {
    const a = await open();
    await addDept(a);
    await a.call('sun', 'POST', '/track?space=hr', { type: 'open', board: 'one' });
    expect([(await a.call('admin', 'GET', '/space/log?space=main')).body.items.length, (await a.call('li', 'GET', '/space/log?space=hr')).status, (await a.call('zhou', 'GET', '/space/log?space=hr&action=open')).body.items]).toEqual([0, 403, [expect.objectContaining({ user: 'sun', title: '部门的一', space: '人事部' })]]);
  });
});

describe('空间列表和新建', () => {
  const spaces = async (a: Replica, u: string) => (await a.call(u, 'GET', '/spaces')).body as { spaces: SpaceInfo[]; accounts?: object[] };
  test('各人只看到能进的；平台管理员看到全部和账号，但看不到看板内容', async () => {
    const a = await open({ accounts: [{ name: 'sr_main', source: '数据中台' }, { name: 'sr_hr', source: '数据集市' }] });
    await addDept(a);
    const roles = async (u: string) => (await spaces(a, u)).spaces.map(s => [s.id, s.role]);
    expect([await roles('admin'), await roles('zhou'), await roles('li'), await roles('wang'), await roles('sun'), await roles('ops')]).toEqual([[['main', 'owner'], ['hr', undefined]], [['main', 'builder'], ['hr', 'owner']], [['main', 'builder']], [['main', 'viewer']], [['hr', 'viewer']], [['main', undefined], ['hr', undefined]]]);
    expect((await spaces(a, 'li'))).toEqual({ spaces: [{ id: 'main', title: '统一空间', kind: 'unified', on: true, role: 'builder' }] });
    const o = await spaces(a, 'ops');
    expect([o.accounts, o.spaces[1]]).toEqual([[{ name: 'sr_main', source: '数据中台' }, { name: 'sr_hr', source: '数据集市' }], { id: 'hr', title: '人事部', kind: 'dept', on: true, account: 'sr_hr', source: '数据集市', owners: [{ user: 'zhou', name: '小周' }], members: 1, boards: 1, published: 1 }]);
    const c = (await a.call('ops', 'GET', '/config?space=hr')).body.config;
    expect([Object.keys(c.dashboards), Object.keys(c.datasets), c.menu, c.space.members, c.space.account]).toEqual([[], [], [], [], '']);
    expect((await a.call('ops', 'POST', '/data/query?space=hr', query('a'))).status).toBe(403);
  });
  test('新建、改空间只有平台管理员能做；账号要在配好的里面、要连得上', async () => {
    let bad = false;
    const a = await open({ accounts: [{ name: 'sr_main', source: '中台' }, { name: 'sr_x', source: '集市' }], execute: async (_s, c) => { if (bad) throw new Error('Access denied for user sr_x@10.0.0.1'); expect(c.account).toBe('sr_x'); return [{ 1: 1 }]; } });
    const post = (u: string, patch: object, id = 'fin') => a.call(u, 'POST', '/spaces', { id, patch }), ok = { title: '财务部', account: 'sr_x', owners: [{ user: 'li', name: '小李' }] };
    expect((await post('admin', { ...ok, account: 'sr_no' })).body.message).toBe('没有空间账号 sr_no。可用：sr_main、sr_x');
    bad = true;
    expect((await post('admin', ok)).body).toEqual({ message: '空间账号连不上，请联系平台管理员' });
    bad = false;
    for (const u of ['li', 'wang']) expect((await post(u, ok)).status).toBe(403);
    expect((await post('ops', ok)).body).toMatchObject({ id: 'fin', title: '财务部', owners: [{ user: 'li', name: '小李' }], source: '集市' });
    expect((await a.call('li', 'PUT', '/spaces/fin', { patch: { title: 'x' } })).status).toBe(403);
    expect((await a.call('ops', 'PUT', '/spaces/fin', { patch: { on: false } })).body).toMatchObject({ on: false });
    // 不是成员的人看不到名称
    expect([(await a.call('li', 'GET', '/config?space=fin')).body.message, (await a.call('wang', 'GET', '/config?space=fin')).body.message]).toEqual(['「财务部」已经停用', '这个空间已经停用']);
    expect((await a.call('ops', 'PUT', '/spaces/nope', { patch: { on: false } })).status).toBe(404);
  });
  test('空间里的表：搭建人只看到分给他的；怎么过滤、负责人、某个人的账号能不能查', async () => {
    const a = await open({ meta: { table: async (name: string) => ({ name, title: '表', owner: '小钱', columns: [{ name: 'x', type: 'int', masked: true }] }) } as never, execute: async (s, c) => { if (c.user.id === 'li' && s.includes('dw.b')) throw new (await import('../src')).QueryError('no_access', '没权限'); return []; } });
    const get = async (u: string, q = '') => (await a.call(u, 'GET', `/space/tables?${q}`)).body.tables;
    expect((await get('admin')).map((t: { name: string; filter: unknown }) => [t.name, t.filter])).toEqual([['dw.a', [{ by: 'area', label: '区域' }]], ['dw.b', 'open'], ['dw.c', 'none']]);
    expect(await get('zhou')).toEqual([{ name: 'dw.b', at: '2026-01-01', title: '表', owner: '小钱', filter: 'open', sensitive: 1 }]);
    expect((await get('admin', 'user=li')).map((t: { name: string; usable: boolean }) => [t.name, t.usable])).toEqual([['dw.a', true], ['dw.b', false], ['dw.c', true]]);
    expect((await a.call('wang', 'GET', '/space/tables')).status).toBe(403);
  });
  test('权限表读不到：列表显示上一次读到的和时间，不说成没有登记；查数仍然最多用 5 分钟；从来没读到过的报错', async () => {
    const start = '2026-06-01T02:00:00.000Z', lost = { status: 503, body: { message: '暂时读不到 SR 的权限表，请过几分钟再试' } };
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(start) });
    try {
      const a = await open(), get = (u = 'admin') => a.call(u, 'GET', '/space/tables'), ask = async () => (await a.call('wang', 'POST', '/data/query', query('a', { board: 'one' }))).status, filters = [['dw.a', [{ by: 'area', label: '区域' }]], ['dw.b', 'open'], ['dw.c', 'none']];
      const show = (r: Awaited<ReturnType<typeof get>>) => [r.body.tables.map((t: { name: string; filter: unknown }) => [t.name, t.filter]), r.body.asOf];
      expect([show(await get()), await ask()]).toEqual([[filters, undefined], 200]);
      a.sr!.down = true;
      vi.setSystemTime(Date.parse(start) + 6 * 60_000);
      expect([show(await get()), await ask()]).toEqual([[filters, start], 503]);
      expect(show(await get('zhou'))).toEqual([[['dw.b', 'open']], start]);
      // 断着的时候新推来的表：不知道要不要过滤，不能写没有登记
      await a.repo.pushTables({ id: 'service:dp', name: '数据平台' }, 'main', { add: ['dw.d'] });
      expect(await get()).toMatchObject(lost);
      a.sr!.down = false;
      vi.setSystemTime(Date.now() + 5000);
      expect(show(await get())).toEqual([[...filters, ['dw.d', 'none']], undefined]);
      const b = await open();
      b.sr!.down = true;
      expect(await b.call('admin', 'GET', '/space/tables')).toMatchObject(lost);
    } finally { vi.useRealTimers(); }
  });
});
