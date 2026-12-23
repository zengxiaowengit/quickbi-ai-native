// 用户角色：能打开哪些看板、短缓存、管理控制台断了时的表现、对账、HTTP 接口。
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { createRepo, createRoles, httpRoles, openSqlite, type RoleSource } from '../src';
import { admin, board, cleanTemp, conf, console0, li, live, sun, wang } from './fixtures';

afterAll(cleanTemp);
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-06-01T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });
const go = (s: number) => vi.setSystemTime(Date.now() + s * 1000);
/** 数得出问了几次、能断开的管理控制台 */
function flaky(src = console0()) {
  const st = { down: false, asked: [] as string[] };
  const source = Object.fromEntries(Object.entries(src).map(([k, f]) => [k, typeof f !== 'function' ? f : async (...a: unknown[]) => { st.asked.push(k); if (st.down) throw new Error('connect ECONNREFUSED 10.0.0.9'); return (f as (...a: unknown[]) => unknown)(...a); }])) as unknown as typeof src;
  return Object.assign(st, { source, src });
}
async function open(source?: RoleSource, o: object = {}) {
  const repo = await createRepo(openSqlite(':memory:'), { poll: 0 }), errors: unknown[] = [];
  await repo.seed({ ...conf(), published: { one: live(board('一')), two: live(board('二', { dataset: 'b' }), 'hr'), draft: board('没选角色') } });
  const roles = createRoles(repo, source, { onError: e => errors.push(e), ...o });
  return { repo, roles, errors, config: (await repo.load()).config };
}
const seen = async (x: Awaited<ReturnType<typeof open>>, u = wang) => [...(await x.roles.boards(x.config, u))].sort();

test('能打开的：发布了、并且选给了他的某个角色；没选角色的谁都打不开', async () => {
  const x = await open(console0());
  expect([await seen(x), await seen(x, sun), await seen(x, admin)]).toEqual([['one'], ['two'], []]);
  // 没有接管理控制台：登录的人都能看已发布的
  const y = await open();
  expect([y.roles.on, await seen(y), await y.roles.list(), await y.roles.count(['a'])]).toEqual([false, ['draft', 'one', 'two'], [], undefined]);
  expect(() => y.roles.people('王')).toThrow('还没有接管理控制台');
});

describe('缓存', () => {
  test('一分钟内不重复问，每个人分开；到时间再问，拿到新的', async () => {
    const f = flaky(), x = await open(f.source);
    await Promise.all([seen(x), seen(x), seen(x)]);
    expect(f.asked).toEqual(['of']);
    expect(await seen(x, sun)).toEqual(['two']);
    f.src.of = async () => ['hr'];
    go(59);
    f.source.of = f.src.of;
    expect(await seen(x)).toEqual(['one']);
    go(2);
    expect(await seen(x)).toEqual(['two']);
  });
  test('断了：5 分钟内用上一份；再久就提示稍后再试，不放行；没有上一份的马上提示；恢复后照常', async () => {
    const f = flaky(), x = await open(f.source), lost = { status: 503, message: '管理控制台暂时连不上，不能确认你能看哪些看板，请稍后再试' };
    await seen(x);
    f.down = true;
    go(299);
    expect(await seen(x)).toEqual(['one']);
    await expect(seen(x, sun)).rejects.toMatchObject(lost);
    // 刚失败过的几秒里不再去问
    const n = f.asked.length;
    await expect(seen(x, sun)).rejects.toMatchObject(lost);
    expect(f.asked.length).toBe(n);
    go(4);
    await expect(seen(x)).rejects.toMatchObject(lost);
    expect(x.errors.length).toBeGreaterThan(0);
    f.down = false;
    go(4);
    expect([await seen(x), await seen(x, sun)]).toEqual([['one'], ['two']]);
  });
  test('断了时：人数、名字读不到不挡操作；找人、登记要报错', async () => {
    const f = flaky(), { roles } = await open(f.source);
    expect([await roles.names(['sales', 'x']), await roles.count(['sales', 'hr']), await roles.count([])]).toEqual([['销售', '已删除的角色'], 3, 0]);
    f.down = true;
    go(400);
    expect([await roles.names(['sales']), await roles.count(['sales'])]).toEqual([['sales'], undefined]);
    await expect(roles.people('王')).rejects.toMatchObject({ status: 503 });
    await expect(roles.save({ space: 'main', id: 'one', title: '一', roles: [] })).rejects.toMatchObject({ status: 503, message: '管理控制台暂时连不上，看板没有发布' });
  });
});

test('对账：少的补上，多的、停用空间的去掉，角色不一样的改过来', async () => {
  const src = console0(), { repo, roles } = await open(src);
  await repo.saveSpace(admin, 'hr', { title: '人事部', account: 'x', owners: [{ user: 'li', name: '小李' }] }, true);
  const { meta } = await repo.in('hr').load();
  await repo.in('hr').commit(li, [{ kind: 'space', id: 'main', body: { ...repo.in('hr').doc()!, tables: [{ name: 'dw.a', at: '2026-01-01' }] }, base: 1 }, { kind: 'dataset', id: 'a', body: conf().datasets.a, base: 0 }, { kind: 'menu', id: 'main', body: [{ id: 'g', title: '组', items: ['one'] }], base: meta['menu:main'].version }, { kind: 'dashboard', id: 'one', body: board('部门的'), base: 0 }, { kind: 'published', id: 'one', body: live(board('部门的'), 'hr'), base: 0 }]);
  await src.save({ space: 'main', id: 'old', title: '下线了的', roles: ['sales'] });
  await src.save({ space: 'main', id: 'one', title: '旧名', roles: ['hr'] });
  await roles.reconcile();
  const now = () => [...src.saved].map(([k, b]) => [k, b.title, b.roles.join()]).sort();
  expect(now()).toEqual([['hr/one', '部门的', 'hr'], ['main/draft', '没选角色', ''], ['main/one', '一', 'sales'], ['main/two', '二', 'hr']]);
  await repo.saveSpace(admin, 'hr', { on: false });
  await roles.reconcile();
  expect(now().map(x => x[0])).toEqual(['main/draft', 'main/one', 'main/two']);
});

describe('HTTP 接口', () => {
  const http = (reply: (path: string, init: RequestInit) => unknown, status = 200) => {
    const calls: { method: string; path: string; body: unknown; headers: Record<string, string> }[] = [];
    const src = httpRoles({ url: 'https://console.example.com/anbi/', appCode: 'anbi', secret: 's', fetch: (async (u: URL, init: RequestInit) => { calls.push({ method: init.method!, path: u.pathname + u.search, body: init.body && JSON.parse(String(init.body)), headers: init.headers as Record<string, string> }); return new Response(JSON.stringify(reply(u.pathname, init)), { status }); }) as typeof fetch });
    return { src, calls };
  };
  test('地址、参数、签名', async () => {
    const { src, calls } = http(p => (/count/.test(p) ? { people: 7 } : /users\//.test(p) ? { roles: ['sales'] } : /users/.test(p) ? { users: [{ user: 'wang', name: '小王' }] } : /boards/.test(p) ? { boards: [] } : { roles: [{ id: 'sales', name: '销售', people: 3 }] }));
    expect([await src.list(), await src.of({ id: 'a/b', name: '' }), await src.count(['sales', 'h r']), await src.people('小 王'), await src.boards()]).toEqual([[{ id: 'sales', name: '销售', people: 3 }], ['sales'], 7, [{ user: 'wang', name: '小王' }], []]);
    await src.save({ space: 'main', id: 'one', title: '一', roles: ['sales'] });
    await src.remove('main', 'one');
    expect(calls.map(c => [c.method, c.path])).toEqual([['GET', '/anbi/roles'], ['GET', '/anbi/users/a%2Fb/roles'], ['GET', '/anbi/roles/count?ids=sales,h%20r'], ['GET', '/anbi/users?q=%E5%B0%8F%20%E7%8E%8B'], ['GET', '/anbi/boards'], ['POST', '/anbi/boards'], ['POST', '/anbi/boards/remove']]);
    const c = calls[5], sign = createHmac('sha256', 's').update(`POST/anbi/boards${c.headers['x-timestamp']}${JSON.stringify(c.body)}`).digest('hex');
    expect([c.headers['x-app-code'], c.headers['x-signature'], c.body]).toEqual(['anbi', sign, { space: 'main', id: 'one', title: '一', roles: ['sales'] }]);
  });
  test('返回的不是约定的样子、不是 200：按出错处理，看板一个也不给', async () => {
    for (const bad of [null, {}, { roles: null }, { roles: 'sales' }, { roles: [1] }, { roles: [''] }, { code: 0, data: ['sales'] }]) {
      const x = await open(http(() => bad).src);
      await expect(seen(x)).rejects.toMatchObject({ status: 503 });
    }
    await expect(seen(await open(http(() => ({ roles: ['sales'] }), 500).src))).rejects.toMatchObject({ status: 503 });
    await expect(http(() => ({ people: '7' })).src.count(['a'])).rejects.toThrow(/格式不对/);
  });
});
