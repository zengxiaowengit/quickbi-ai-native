// 接口上的权限：看不到的看板哪条路都拿不到、分享链接、进哪个空间、看报表的人拿到的配置、变更推送的过滤。
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { BIConfig, ConfigEvent } from '@anbi/core';
import { addDept, admin, board, conf, li, live, query, replica, type Replica, type ReplicaOptions } from './fixtures';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); });
const open = async (o: ReplicaOptions = {}, edit?: (c: BIConfig) => void) => { const config = conf(); edit?.(config); const a = await replica({ config, ...o }); closers.push(a.close); return a; };
const NO = { message: '打不开这个看板：你没有它的权限，或者它已经被删除。需要看的话请联系管理员开通' };
const range = { from: '', to: '', preset: 'year' };

describe('看不到的看板', () => {
  test('每条路都拿不到，回答里没有标题；没有这个看板和没权限说法一样', async () => {
    const a = await open({}, c => { c.dashboards.one.title = c.published.one.title = '机密看板'; });
    for (const id of ['one', 'draft', 'nothing']) {
      expect(await a.call('sun', 'POST', '/data/query', query('a', { board: id }))).toMatchObject({ status: 404, body: NO });
      expect(await a.call('sun', 'POST', '/data/detail', { ...query('a', { board: id }), offset: 0, limit: 1 })).toMatchObject({ status: 404, body: NO });
      expect(await a.call('sun', 'POST', '/data/scope', { dataset: 'a', board: id })).toMatchObject({ status: 404, body: NO });
      expect(await a.call('sun', 'POST', '/track', { type: 'open', board: id })).toMatchObject({ status: 404, body: NO });
      expect((await a.call('sun', 'POST', '/shares', { body: { title: 'x', board: id, range, filters: [] } })).status).toBeGreaterThanOrEqual(400);
    }
    const all = await Promise.all(['/config', '/config/history?key=dashboard:one', '/config/version?key=dashboard:one&v=1', '/config/version?key=published:one&v=1', '/config/deleted', '/config/releases', '/config/audit', '/lineage', '/space/log', '/space/tables', '/spaces', '/tools', '/space/view-impact?dataset=a'].map(p => a.call('sun', 'GET', p)));
    expect(JSON.stringify(all.map(r => r.body))).not.toContain('机密');
    expect(all.slice(1, 7).map(r => r.status)).toEqual([403, 403, 403, 403, 403, 403]);
    expect(JSON.stringify([(await a.tool('sun', 'list_dashboards')), (await a.tool('sun', 'list_datasets'))])).not.toContain('机密');
    await expect(a.tool('sun', 'open_dashboard', { dashboard: 'one' })).rejects.not.toThrow('机密');
    expect((await a.call('sun', 'POST', '/config/commit', { changes: [{ kind: 'dashboard', id: 'one', body: null, base: 1 }] })).body.message).not.toContain('机密');
  });
  test('角色去掉、看板下线：马上打不开', async () => {
    const a = await open(), get = () => a.call('wang', 'POST', '/data/query', query('a', { board: 'one' }));
    expect((await get()).status).toBe(200);
    await a.call('admin', 'POST', '/config/commit', { changes: [{ kind: 'published', id: 'one', body: live(board('一'), 'hr'), base: 1 }] });
    expect(await get()).toMatchObject({ status: 404, body: NO });
    expect((await a.call('wang', 'POST', '/data/query', query('b', { board: 'two' }))).status).toBe(200);
    a.source!.of = async () => [];
    expect((await a.call('wang', 'POST', '/data/query', query('b', { board: 'two' }))).status).toBe(404);
  });
});

test('自己拼一份数据集定义发过来：谁都不收，查不到没有过滤的数据', async () => {
  const a = await open(), forged = { ...conf().datasets.a, view: 'same', viewBy: 'x', dims: { area: { label: '区域', column: 'phone' } } };
  for (const u of ['wang', 'li', 'admin']) {
    const got = await Promise.all([['date-range', {}], ['values', { field: 'area' }], ['tree', { levels: ['area'] }], ['query', query('a')], ['detail', { ...query('a'), offset: 0, limit: 5 }]].map(([p, b]) => a.call(u, 'POST', `/data/${p}`, { ...(b as object), dataset: forged })));
    expect([u, got.map(r => r.status), got[0].body.message]).toEqual([u, [400, 400, 400, 400, 400], 'dataset 应为数据集 id']);
  }
  expect((await a.call('wang', 'POST', '/data/scope', { dataset: forged })).status).toBe(404);
  // 看板 id 不是文字：当作没写，还是按他能打开的看板算
  expect((await a.call('sun', 'POST', '/data/values', { dataset: 'a', field: 'area', board: ['one'] })).status).toBe(403);
  expect(a.ran).toEqual([]);
});

describe('看报表的人拿到的配置', () => {
  test('只有能打开的已发布看板；数据集只留用到的字段；没有成员、表、账号、草稿、管理员名单', async () => {
    const a = await open({ settings: { admins: ['ops', 'boss'], brand: '甲' } }, c => {
      const jump = (d: ReturnType<typeof board>) => ({ ...d, widgets: [{ ...d.widgets[0], jump: 'two' }] });
      c.datasets.a.measures.salary = { label: '工资' }; c.datasets.a.dims.phone = { label: '手机号' }; c.datasets.a.detail = ['area'];
      c.dashboards.one = jump({ ...board('一'), desc: '草稿里改了' }); c.published.one = live(jump(board('一'))); c.published.two = live(c.published.two, 'hr'); c.space!.notes = '先看口径';
    });
    const { config: c, meta, admin: isAdmin } = (await a.call('wang', 'GET', '/config')).body;
    expect([c.menu, Object.keys(c.dashboards), Object.keys(c.datasets), c.published, isAdmin]).toEqual([[{ id: 'f1', title: '经营', items: ['one'] }], ['one'], ['a'], {}, false]);
    expect([Object.keys(c.datasets.a.dims), Object.keys(c.datasets.a.measures), c.dashboards.one.desc, c.dashboards.one.roles, c.dashboards.one.widgets[0].jump]).toEqual([['area'], ['fee'], undefined, undefined, undefined]);
    expect([c.space, c.settings, Object.keys(meta).sort()]).toEqual([{ title: '统一空间', kind: 'unified', account: '', on: true, members: [], tables: [], notes: '先看口径' }, { brand: '甲' }, ['dashboard:one', 'dataset:a', 'menu:main', 'settings:main', 'space:main']]);
    // 成员看到草稿；管理员名单只有平台管理员看得到
    const mine = (await a.call('li', 'GET', '/config')).body;
    expect([Object.keys(mine.config.dashboards).sort(), mine.config.space.members.length, mine.config.settings]).toEqual([['draft', 'one', 'two'], 3, { brand: '甲' }]);
    expect((await a.call('admin', 'GET', '/config')).body).toMatchObject({ admin: true, config: { settings: { admins: ['ops', 'boss'] } } });
    // 手机号、工资查不了
    expect((await a.call('wang', 'POST', '/data/query', query('a', { measures: ['salary'] }))).body.message).toBe('你能打开的看板里没有用到字段 salary，不能查询。能用的：area、fee');
    expect((await a.call('wang', 'POST', '/data/values', { dataset: 'a', field: 'phone' })).status).toBe(403);
    expect((await a.call('wang', 'POST', '/data/query', query('a', { filters: [{ field: 'phone', values: ['138'] }] }))).status).toBe(403);
  });
  test('看报表的人写任何改动都不收', async () => {
    const a = await open(), put = (kind: string, id: string, body: unknown, base = 1) => a.call('wang', 'POST', '/config/commit', { changes: [{ kind, id, body, base }] });
    expect(await Promise.all([put('dashboard', 'one', board('x')), put('published', 'one', live(board('x'))), put('dataset', 'a', conf().datasets.b), put('menu', 'main', []), put('space', 'main', conf().space), put('settings', 'main', {}, 0)].map(p => p.then(r => r.status)))).toEqual([403, 403, 403, 403, 403, 403]);
    expect((await a.call('wang', 'POST', '/config/releases', { name: 'x' })).status).toBe(403);
    expect((await a.call('li', 'POST', '/config/releases', { name: 'x' })).body.message).toBe('空间超管才能做这一步');
    expect((await a.call('admin', 'POST', '/config/releases', { name: 'x' })).status).toBe(200);
  });
});

describe('分享链接', () => {
  const share = async (a: Replica, user: string, body: object, q = '') => { const r = await a.call(user, 'POST', `/shares${q}`, { body: { title: '分享', range, filters: [], ...body } }); return r.body.id as string; };
  test('只用来定位：打开的人没有这个看板的权限就打不开；没发布的不能分享，分享后下线的打不开', async () => {
    const a = await open(), id = await share(a, 'li', { board: 'one' }), off = await share(a, 'li', { board: 'two' });
    expect(await share(a, 'li', { board: 'draft' })).toBeUndefined();
    await a.tool('li', 'unpublish_dashboard', { dashboard: 'two' });
    expect((await a.call('wang', 'GET', `/shares/${id}`)).body).toMatchObject({ space: 'main', share: { board: 'one' }, dashboard: { title: '分享', widgets: [{ id: 'w1' }] } });
    expect(await a.call('sun', 'GET', `/shares/${id}`)).toMatchObject({ status: 404, body: NO });
    expect(await a.call('wang', 'GET', `/shares/${off}`)).toMatchObject({ status: 404, body: NO });
    expect((await a.call('wang', 'GET', '/shares/none')).body.message).toBe('分享链接不存在');
  });
  test('分享一次问数的结果：用到的数据要在他能打开的看板里', async () => {
    const a = await open({}, c => { c.datasets.a.measures.salary = { label: '工资' }; }), w = (measures: string[]) => ({ dataset: 'a', widgets: [{ id: 'w1', type: 'bar', title: '图', w: 12, dims: ['area'], measures }] });
    const ok = await share(a, 'li', w(['fee'])), no = await share(a, 'li', w(['salary']));
    expect((await a.call('wang', 'GET', `/shares/${ok}`)).status).toBe(200);
    for (const [u, id] of [['wang', no], ['sun', ok]] as const) expect(await a.call(u, 'GET', `/shares/${id}`)).toMatchObject({ status: 403, body: { message: '这个结果页用到的数据，不在你能打开的看板里' } });
    // 打开了也按他自己的范围查
    await a.call('wang', 'POST', '/data/query', query('a', { board: `share-${ok}` }));
    expect(a.ran.at(-1)!.sql).toContain("WHERE area = '华东'");
  });
  test('别的空间的链接直接打开，不用先切过去；过期的说清楚', async () => {
    const a = await open();
    await addDept(a);
    const id = await share(a, 'zhou', { board: 'one' }, '?space=hr');
    expect((await a.call('sun', 'GET', `/shares/${id}`)).body).toMatchObject({ space: 'hr', share: { board: 'one' }, datasets: { a: { title: '部门数据' } } });
    expect((await a.call('wang', 'GET', `/shares/${id}`)).status).toBe(404);
    await a.repo.db.run('UPDATE anbi_share SET expires_at = ? WHERE id = ?', ['2020-01-01T00:00:00.000Z', id]);
    expect(await a.call('sun', 'GET', `/shares/${id}`)).toMatchObject({ status: 410, body: { message: '分享链接已过期，请联系分享人重新分享' } });
  });
});

describe('进哪个空间', () => {
  test('不写时：上次用的，再是能进的；没有这个空间 404；读配置时记住', async () => {
    const a = await open(), at = async (u: string, q = '') => { const r = await a.call(u, 'GET', `/config${q}`); return r.status === 200 ? r.body.space : r.status; };
    await addDept(a);
    // sun 只能进人事部，直接进去
    expect([await at('sun'), await at('wang'), await at('zhou'), await at('li', '?space=nope')]).toEqual(['hr', 'main', 'main', 404]);
    expect([await at('zhou', '?space=hr'), await at('zhou')]).toEqual(['hr', 'hr']);
    // 别的接口带 space 不改上次用的
    await a.call('zhou', 'GET', '/lineage?space=main');
    expect(await at('zhou')).toBe('hr');
    // 上次用的停用了：进别的
    await a.call('ops', 'PUT', '/spaces/hr', { patch: { on: false } });
    expect([await at('zhou'), await at('zhou', '?space=hr')]).toEqual(['main', 403]);
  });
  test('不是成员、又没有能打开的看板：配置是空的，什么都查不了', async () => {
    const a = await open();
    await addDept(a);
    const r = (await a.call('li', 'GET', '/config?space=hr')).body.config;
    expect([r.menu, r.dashboards, r.datasets, r.space.members]).toEqual([[], {}, {}, []]);
    // 名称和给 AI 的说明也不给；能打开看板的人才有
    expect([r.space.title, r.space.notes]).toEqual(['没有权限', undefined]);
    expect((await a.call('sun', 'GET', '/config?space=hr')).body.config.space.title).toBe('人事部');
    expect([(await a.call('li', 'POST', '/data/query?space=hr', query('a'))).status, (await a.call('li', 'POST', '/data/tables?space=hr', {})).status, (await a.call('li', 'GET', '/config/audit?space=hr')).status, (await a.call('li', 'POST', '/config/commit?space=hr', { changes: [{ kind: 'dashboard', id: 'one', body: null, base: 1 }] })).status]).toEqual([403, 403, 403, 403]);
    expect(a.ran).toEqual([]);
  });
});

describe('变更推送', () => {
  /** 打开事件流，返回收到的事件（第一条是招呼，不算） */
  async function listen(a: Replica, user: string, space = 'main') {
    const got: ConfigEvent[] = [], stop = new AbortController(), res = await fetch(`${a.base}/config/events?space=${space}`, { headers: { 'x-user': user }, signal: stop.signal });
    void (async () => { let buf = ''; for await (const c of res.body!) { buf += Buffer.from(c).toString(); const parts = buf.split('\n\n'); buf = parts.pop()!; for (const p of parts) { const d = /^data: (.*)$/m.exec(p); if (d) got.push(JSON.parse(d[1])); } } })().catch(() => {});
    closers.push(async () => stop.abort());
    await vi.waitFor(() => expect(got).toHaveLength(1));
    got.length = 0;
    return got;
  }
  test('看的人不知道草稿的改动，说明里不带标题；下线、换角色时通知目录变了；别的空间的收不到', async () => {
    const a = await open();
    await addDept(a);
    const wang = await listen(a, 'wang'), zhou = await listen(a, 'li'), hr = await listen(a, 'zhou', 'hr'), show = (es: ConfigEvent[]) => es.map(e => [e.keys, e.text]);
    await a.repo.commit(li, [{ kind: 'dashboard', id: 'one', body: board('改草稿'), base: 1 }], { text: '机密：改草稿' });
    await a.repo.commit(li, [{ kind: 'published', id: 'one', body: live(board('改草稿')), base: 1 }], { text: '机密：发布' });
    await a.repo.commit(admin, [{ kind: 'published', id: 'two', body: null, base: 1 }], { text: '机密：下线' });
    await a.repo.commit(admin, [{ kind: 'settings', id: 'main', body: { brand: '甲' }, base: 0 }], { text: '改设置' });
    await vi.waitFor(() => expect(wang).toHaveLength(3));
    expect(show(wang)).toEqual([[['dashboard:one'], ''], [['menu:main'], ''], [['settings:main'], '']]);
    await vi.waitFor(() => expect(zhou).toHaveLength(4));
    expect(show(zhou)[0]).toEqual([['dashboard:one'], '机密：改草稿']);
    expect(show(hr)).toEqual([[['settings:main'], '改设置']]);
  });
  test('停用的空间不能订阅；没有的空间 404', async () => {
    const a = await open();
    await a.call('ops', 'PUT', '/spaces/main', { patch: { on: false } });
    expect([(await a.call('li', 'GET', '/config/events?space=main')).status, (await a.call('li', 'GET', '/config/events?space=nope')).status]).toEqual([403, 404]);
  });
});

test('MCP：初始化时带上他进的空间的说明；命令按角色给', async () => {
  const a = await open({}, c => { c.space!.notes = '权益指期末权益'; });
  const rpc = async (u: string, method: string, params: object = {}) => (await a.call(u, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { accept: 'application/json' })).body.result;
  expect((await rpc('wang', 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } })).instructions).toContain('权益指期末权益');
  expect((await rpc('nobody', 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } })).instructions).not.toContain('权益指期末权益');
  const read = await rpc('wang', 'tools/call', { name: 'query_data', arguments: { dataset: 'a', dims: ['area'], measures: ['fee'] } });
  expect([read.isError, a.ran.at(-1)!.ctx.as]).toEqual([false, 'rules']);
  expect((await rpc('wang', 'tools/call', { name: 'update_dashboard', arguments: { dashboard: 'one', title: 'x' } })).isError).toBe(true);
});
