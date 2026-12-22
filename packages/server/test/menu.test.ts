// 看板权限：每个入口都按菜单过滤；登记、重试、多副本分工；菜单服务连不上时的表现。
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { createMenuAccess, httpMenu, memoryMenu, type MenuSource } from '../src';
import { board, cleanTemp, conf, query, replica, tempDb } from './fixtures';

type App = Awaited<ReturnType<typeof replica>>;
const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); vi.useRealTimers(); });
afterAll(cleanTemp);
/** 菜单要用到配置库，配置库又在 replica 里建：先占个位置 */
async function withMenu(source: MenuSource, o: Parameters<typeof replica>[0] & { menu?: Parameters<typeof createMenuAccess>[2] } = {}) {
  let menu!: ReturnType<typeof createMenuAccess>;
  const app = await replica({ visible: u => menu.visible(u), ...o }), errors: string[] = [];
  menu = createMenuAccess(app.repo, source, { poll: 20, onError: e => errors.push((e as Error).message), ...o.menu });
  closers.push(async () => { await menu.close(); await app.close(); });
  return { ...app, menu, menuErrors: errors };
}
const readEvents = async (app: App, user: string, n: number, run: () => Promise<unknown>) => {
  const ctrl = new AbortController(), res = await fetch(`${app.base}/config/events`, { headers: { 'x-user': user }, signal: ctrl.signal }), reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = (await reader.read()).value ?? '';
  await run();
  const until = Date.now() + 1500;
  while (text.split('data:').length - 1 < n && Date.now() < until) { const r = await Promise.race([reader.read(), new Promise<null>(x => setTimeout(() => x(null), 300))]); if (!r) break; text += r.value ?? ''; }
  ctrl.abort();
  return text.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5)));
};

describe('每个入口都按能看的看板过滤', () => {
  // wang 只能看 two（用数据集 b）；li 能编辑，但也只看得到 two
  const open = () => withMenu(memoryMenu({ wang: ['two'], li: ['two'], admin: '*' }));

  test('配置：目录、看板、数据集、草稿都只有能看的', async () => {
    const app = await open(), { body } = await app.call('wang', 'GET', '/config');
    expect([Object.keys(body.config.dashboards), Object.keys(body.config.datasets), body.config.menu.flatMap((g: { items: string[] }) => g.items), body.partial]).toEqual([['two'], ['b'], ['two'], true]);
    const ed = (await app.call('li', 'GET', '/config')).body;
    expect([Object.keys(ed.config.dashboards), Object.keys(ed.config.published), Object.keys(ed.config.datasets)]).toEqual([['two'], ['two'], ['a', 'b', 'c']]);
    expect(Object.keys((await app.call('admin', 'GET', '/config')).body.config.dashboards)).toEqual(['one', 'two', 'draft']);
  });
  test('血缘：看不到的看板不出现；只能看的人只看得到已发布的', async () => {
    const app = await open(), seen = async (u: string) => { const t = JSON.stringify((await app.call(u, 'GET', '/lineage')).body); return ['one', 'two', 'draft'].filter(id => t.includes(`"${id}"`)); };
    expect([await seen('wang'), await seen('li'), await seen('admin')]).toEqual([['two'], ['two'], ['one', 'two', 'draft']]);
  });
  test('查数：看不到的看板不能用，不带看板时数据集要有能看的看板在用', async () => {
    const app = await open(), q = (user: string, b: object) => app.call(user, 'POST', '/data/query', b);
    expect((await q('wang', query('b', { board: 'two' }))).status).toBe(200);
    expect((await q('wang', query('b')))).toMatchObject({ status: 200 });
    const no = await q('wang', query('a', { board: 'one' }));
    expect([no.status, no.body.message]).toEqual([403, expect.stringContaining('你没有它的权限')]);
    expect((await q('wang', query('a'))).body.message).toMatch(/都没有用到数据集 a/);
    // 能编辑的人可以查任何数据集（建看板要用），但不能借看不到的看板查
    expect((await q('li', query('a'))).status).toBe(200);
    expect((await q('li', query('a', { board: 'one' }))).status).toBe(403);
    for (const [p, b] of Object.entries({ 'date-range': { dataset: 'a' }, values: { dataset: 'a', field: 'area' }, tree: { dataset: 'a', levels: ['area'] }, scope: { dataset: 'a' }, detail: { ...query('a'), offset: 0, limit: 10 } })) expect([p, (await app.call('wang', 'POST', `/data/${p}`, b)).status]).toEqual([p, 403]);
  });
  test('分享：看板的分享要有菜单权限，问数结果页登录了就能看，也只能查它用到的数据集', async () => {
    const app = await open(), share = async (body: object) => (await app.call('admin', 'POST', '/shares', { body: { title: '分享', range: { from: '', to: '', preset: 'year' }, filters: [], ...body } })).body.id;
    const no = await app.call('wang', 'GET', `/shares/${await share({ board: 'one' })}`);
    expect([no.status, JSON.stringify(no.body)]).toEqual([403, expect.not.stringContaining('分享')]);
    expect((await app.call('wang', 'GET', `/shares/${await share({ board: 'two' })}`)).status).toBe(200);
    const id = await share({ dataset: 'a', widgets: board('x').widgets });
    expect((await app.call('wang', 'GET', `/shares/${id}`)).status).toBe(200);
    expect((await app.call('wang', 'POST', '/data/query', query('a', { board: `share-${id}` }))).status).toBe(200);
    expect((await app.call('wang', 'POST', '/data/query', query('c', { board: `share-${id}` }))).status).toBe(403);
    expect((await app.call('wang', 'POST', '/data/query', query('a', { board: 'share-nope' }))).status).toBe(403);
    // 看不到的看板也不能由他来分享
    expect((await app.call('wang', 'POST', '/shares', { body: { title: 'x', board: 'one', range: { from: '', to: '', preset: 'year' }, filters: [] } })).status).toBe(400);
  });
  test('历史、回收站、审计、记录：看不到的看板都不出现', async () => {
    const app = await open();
    await app.call('admin', 'POST', '/config/commit', { changes: [{ kind: 'dashboard', id: 'one', body: board('机密'), base: 1 }], meta: { text: '改机密' } });
    expect((await app.call('li', 'GET', '/config/history?key=dashboard:one')).status).toBe(403);
    expect((await app.call('li', 'GET', '/config/version?key=dashboard:one&v=1')).status).toBe(403);
    expect((await app.call('wang', 'GET', '/config/history?key=dashboard:two')).status).toBe(403);
    expect(JSON.stringify((await app.call('li', 'GET', '/config/audit')).body)).not.toContain('机密');
    expect((await app.call('wang', 'POST', '/track', { type: 'open', board: 'one' })).status).toBe(403);
    await app.call('admin', 'POST', '/data/query', query('a', { board: 'one' }));
    await app.call('admin', 'POST', '/data/query', query('b', { board: 'two' }));
    const seen = (await app.call('li', 'GET', '/access-log')).body.items as { board: string; sql?: string }[];
    expect([seen.map(x => x.board), seen.some(x => 'sql' in x)]).toEqual([['two'], false]);
    expect((await app.call('wang', 'GET', '/access-log')).status).toBe(403);
    expect((await app.call('admin', 'GET', '/access-log?board=one')).body.items[0]).toMatchObject({ user: 'admin', sql: expect.stringContaining('SELECT') });
  });
  test('AI 接口和 MCP：列不出、打不开、改不了看不到的看板', async () => {
    const app = await open();
    expect(JSON.stringify(await app.tool('li', 'list_dashboards'))).not.toMatch(/"one"|"draft"/);
    await expect(app.tool('li', 'open_dashboard', { dashboard: 'one' })).rejects.toThrow(/没有看板 one/);
    const rpc = await app.call('li', 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_dashboard', arguments: { dashboard: 'one', title: '改' } } });
    expect(rpc.body.result).toMatchObject({ isError: true });
    // 只能看的人用 AI 也看不到草稿和历史
    await expect(app.tool('wang', 'list_versions', { kind: 'dashboard', id: 'two' })).rejects.toThrow();
  });
  test('变更推送：看不到的看板改了不通知，合在一起的提交不透露名称', async () => {
    const app = await open(), menu = conf().menu;
    const got = await readEvents(app, 'li', 3, async () => {
      await app.call('admin', 'POST', '/config/commit', { changes: [{ kind: 'dashboard', id: 'one', body: board('机密'), base: 1 }], meta: { text: '改机密' } });
      await app.call('admin', 'POST', '/config/commit', { changes: [{ kind: 'dashboard', id: 'draft', body: null, base: 1 }, { kind: 'menu', id: 'main', body: [menu[0]], base: 1 }], meta: { text: '删机密' } });
      await app.call('admin', 'POST', '/config/commit', { changes: [{ kind: 'dashboard', id: 'two', body: board('二改', { dataset: 'b' }), base: 1 }], meta: { text: '改二' } });
    });
    expect(got.slice(1).map(e => [e.keys, e.text])).toEqual([[['menu:main'], ''], [['dashboard:two'], '改二']]);
  });
});

describe('登记', () => {
  test('新建后马上能看到，后台登记；失败重试，不影响保存；改名、删除跟着更新', async () => {
    const m = memoryMenu({ li: ['two'], wang: ['two'] });
    let fails = 1;
    const app = await withMenu({ ...m, register: async b => { if (b.id === 'mine' && fails-- > 0) throw new Error('菜单服务 500'); return m.register(b); } });
    const r = await app.tool('li', 'create_dashboard', { id: 'mine', title: '我的看板', dataset: 'a', folder: 'f1' });
    expect(r.dashboard).toBe('mine');
    expect(Object.keys((await app.call('li', 'GET', '/config')).body.config.dashboards)).toEqual(['two', 'mine']);
    expect(Object.keys((await app.call('wang', 'GET', '/config')).body.config.dashboards)).toEqual(['two']);
    await vi.waitFor(() => expect(app.menuErrors.join()).toMatch(/mine 登记到菜单失败，稍后重试/));
    // 到点再试：把下次时间提前，不用真的等
    await app.repo.db.run("UPDATE anbi_menu_item SET next_at = '2020' WHERE board = 'mine'");
    await vi.waitFor(() => expect(m.boards.get('mine')).toMatchObject({ title: '我的看板', owner: 'li', folder: { id: 'f1', title: '经营' }, published: false }));
    expect(m.boards.size).toBe(4);
    await app.tool('li', 'update_dashboard', { dashboard: 'mine', title: '改了名' });
    await vi.waitFor(() => expect(m.boards.get('mine')?.title).toBe('改了名'));
    // 目录里别人的看板没被这次提交弄丢
    expect((await app.repo.load()).config.menu[0].items).toEqual(['one', 'two', 'mine']);
    await app.tool('li', 'delete_dashboard', { dashboard: 'mine' });
    await vi.waitFor(() => expect(m.boards.has('mine')).toBe(false));
  });
  test('两个副本不重复登记', async () => {
    const file = tempDb(), m = memoryMenu({}), times = new Map<string, number>(), source: MenuSource = { ...m, async register(b) { times.set(b.id, (times.get(b.id) ?? 0) + 1); await new Promise(r => setTimeout(r, 5)); return m.register(b); } };
    const [a, b] = [await withMenu(source, { file }), await withMenu(source, { file })];
    await Promise.all([a.menu.work(), b.menu.work()]);
    await vi.waitFor(() => expect(m.boards.size).toBe(3));
    expect([...times.values()]).toEqual([1, 1, 1]);
  });
  test('对账：菜单里少了的重新登记，多出来的去掉', async () => {
    const m = memoryMenu({}), app = await withMenu(m);
    await vi.waitFor(() => expect(m.boards.size).toBe(3));
    await app.menu.work();
    m.boards.delete('one');
    m.boards.set('old', { ...m.boards.get('two')!, id: 'old' });
    await app.menu.reconcile();
    await vi.waitFor(() => expect([...m.boards.keys()].sort()).toEqual(['draft', 'one', 'two']));
    expect(app.menuErrors.join()).toMatch(/1 个看板菜单里没有.*1 个菜单对应的看板已经删除/);
  });
});

test('菜单服务连不上：先用以前的结果，太久了就不放行，恢复后照常', async () => {
  let down = false, asked = 0;
  const m = memoryMenu({ wang: ['two'] }), app = await withMenu({ ...m, visible: async u => { asked++; if (down) throw new Error('ECONNREFUSED 10.1.1.1'); return m.visible(u); } });
  await app.call('wang', 'GET', '/config');
  await app.call('wang', 'GET', '/config');
  expect(asked).toBe(1);
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60_000 });
  down = true;
  expect(Object.keys((await app.call('wang', 'GET', '/config')).body.config.dashboards)).toEqual(['two']);
  expect(asked).toBe(2);
  vi.setSystemTime(Date.now() + 31 * 60_000);
  const no = await app.call('wang', 'GET', '/config');
  expect([no.status, no.body.message]).toEqual([503, '菜单服务暂时连不上，不能确认你能看哪些看板，请稍后再试']);
  down = false;
  vi.setSystemTime(Date.now() + 5000);
  expect((await app.call('wang', 'GET', '/config')).status).toBe(200);
});

test('管理控制台的接口：带应用签名，编码加前缀，返回的格式不对时不当成全部能看', async () => {
  const got: { url: string; init: RequestInit }[] = [];
  let reply: unknown = { menus: ['anbi:one', 'crm:x'] };
  const h = httpMenu({ url: 'https://menu.example.com/api', appCode: 'anbi', secret: 's3cret', fetch: async (url, init) => { got.push({ url: String(url), init: init! }); return new Response(JSON.stringify(reply)); } });
  expect([...(await h.visible({ id: 'li 1', name: '' }))!]).toEqual(['one']);
  await h.register({ id: 'one', title: '一', folder: { id: 'f', title: '目录' }, owner: 'li', published: true });
  for (const { url, init } of got) {
    const x = init.headers as Record<string, string>, u = new URL(url);
    expect(x['x-signature']).toBe(createHmac('sha256', 's3cret').update(`${init.method}${u.pathname}${u.search}${x['x-timestamp']}${init.body ?? ''}`).digest('hex'));
  }
  expect(JSON.parse(String(got[1].init.body))).toMatchObject({ id: 'anbi:one', owner: 'li' });
  reply = { data: 'ok' };
  await expect(h.visible({ id: 'li', name: '' })).rejects.toThrow(/格式不对/);
  reply = { menus: ['*'] };
  expect(await h.visible({ id: 'li', name: '' })).toBeNull();
});
