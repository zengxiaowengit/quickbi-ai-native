// StarRocks 执行层：用假的 FE 连接测顺序、换 FE、排队、取消、错误翻译，以及绝不用错身份。
import { describe, expect, test } from 'vitest';
import { resolveSettings } from '@anbi/core';
import { sqlTag } from '../src/starrocks';
import { createStarRocks, QueryError, type StarRocksConnectOptions, type StarRocksOptions } from '../src';

const U = { id: 'zhangsan01', name: '张三' }, wait = (ms: number) => new Promise(r => setTimeout(r, ms));
interface Log { fe: string; login: string; sql: string }
function cluster(o: { on?(sql: string, c: { fe: string; login: string; as: string }): unknown; down?: string[]; ms?: number; hang?: string[]; grants?: string[] } = {}) {
  const log: Log[] = [], ran: { sql: string; as: string }[] = [];
  let open = 0, peak = 0, busy = 0, n = 0;
  const connect = async (x: StarRocksConnectOptions) => {
    if (o.hang?.includes(x.host)) await wait(80);
    if (o.down?.includes(x.host)) throw Object.assign(new Error(`connect ECONNREFUSED ${x.host}`), { code: 'ECONNREFUSED', errno: 2003 });
    open++;
    let dead = false, as = x.user;
    return {
      threadId: ++n,
      async query(sql: string) {
        if (dead) throw new Error('连接已经断开还在用');
        log.push({ fe: x.host, login: x.user, sql });
        const m = /^EXECUTE AS '([^']+)'/.exec(sql);
        const r = o.on?.(sql, { fe: x.host, login: x.user, as });
        if (r instanceof Error) throw r;
        if (m) as = m[1];
        if (sql === 'SHOW GRANTS') return [(o.grants ?? ["GRANT 'reader', 'scope_all_branch', 'db_admin' TO USER 'zhangsan01'@'%'", "GRANT SELECT ON TABLE ads.a TO USER 'zhangsan01'@'%'"]).map(g => ({ UserIdentity: `'${as}'@'%'`, Grants: g })), []];
        if (sql.startsWith('/* anbi')) { ran.push({ sql, as }); peak = Math.max(peak, ++busy); await wait(o.ms ?? 1); busy--; return [r ?? [{ v: 1 }], []]; }
        return [r ?? [], []];
      },
      destroy() { if (!dead) open--; dead = true; }
    };
  };
  const make = (x: Partial<StarRocksOptions> = {}) => createStarRocks({ fe: ['fe1:9030', 'fe2', 'fe3:9031'], connect, service: { user: 'svc_anbi', password: 'x' }, ...x });
  return { log, ran, make, open: () => open, peak: () => peak };
}
const kind = (p: Promise<unknown>) => p.then(() => '成功', e => (e instanceof QueryError ? e.kind : `不是 QueryError：${e}`));
const err = (message: string, x: object = {}) => Object.assign(new Error(message), x);

describe('身份', () => {
  test('登录 → 切换到本人 → 只启用允许的角色 → 设超时和行数 → 带注释执行 → 断开', async () => {
    const c = cluster(), sr = c.make();
    expect(await sr.execute('SELECT 1', { user: U, as: 'self', qid: 'q1', space: 'main', board: 'sales', widget: 'w1', dataset: 'fund', purpose: 'query' })).toEqual([{ v: 1 }]);
    expect(c.log.map(x => x.sql)).toEqual([
      "EXECUTE AS 'zhangsan01'@'%' WITH NO REVERT", 'SHOW GRANTS', "SET ROLE 'reader', 'scope_all_branch'", 'SET query_timeout = 60', 'SET sql_select_limit = 100000',
      '/* anbi qid=q1 space=main board=sales widget=w1 dataset=fund user=zhangsan01 scope=- use=query */\nSELECT 1'
    ]);
    expect(c.log.every(x => x.login === 'svc_anbi')).toBe(true);
    expect(c.ran[0].as).toBe('zhangsan01');
    expect(c.open()).toBe(0);
  });
  test('配了角色白名单：只启用名单里的和数据范围角色；读不到角色时只用名单', async () => {
    const c = cluster({ grants: ["GRANT 'a', 'b', 'scope_all' TO 'zhangsan01'@'%'"] });
    await c.make({ roles: ['a', 'z'] }).execute('SELECT 1', { user: U, as: 'self' });
    expect(c.log[2].sql).toBe("SET ROLE 'a', 'scope_all'");
    const d = cluster({ on: s => (s === 'SHOW GRANTS' ? err('no') : undefined) });
    await d.make({ roles: ['a'] }).execute('SELECT 1', { user: U, as: 'self' });
    expect(d.log[2].sql).toBe("SET ROLE 'a'");
    const e = cluster({ grants: [] });
    await e.make().execute('SELECT 1', { user: U, as: 'self' });
    expect(e.log[2].sql).toBe('SET ROLE NONE');
  });
  test('没有账号、名字带特殊字符、和服务账号同名：不连接，不查', async () => {
    for (const id of ['', "a' WITH", 'a b', 'svc_anbi', "a'--"]) { const c = cluster(); expect(await kind(c.make({ account: () => id }).execute('SELECT 1', { user: U, as: 'self' }))).toBe('no_account'); expect(c.log).toEqual([]); }
    const c = cluster(); expect(await kind(c.make({ account: () => ({ user: 'ok', host: "%' x" }) }).execute('SELECT 1', { user: U, as: 'self' }))).toBe('no_account'); expect(c.log).toEqual([]);
  });
  test('切换失败、切换后身份不对：查询语句绝不发出去', async () => {
    const c = cluster({ on: s => (s.startsWith('EXECUTE AS') ? err("Access denied; you need (at least one of) the IMPERSONATE privilege(s) on USER") : undefined) });
    expect(await kind(c.make().execute('SELECT 1', { user: U, as: 'self' }))).toBe('no_account');
    expect(c.ran).toEqual([]);
    const sent: string[] = [], sr = cluster().make({ connect: async () => ({ destroy() {}, query: async (q: string) => { sent.push(q); return [q === 'SHOW GRANTS' ? [{ UserIdentity: "'svc_anbi'@'%'", Grants: '' }] : [], []]; } }) });
    expect(await kind(sr.execute('SELECT 1', { user: U, as: 'self' }))).toBe('no_account');
    expect(sent.some(q => q.includes('SELECT 1'))).toBe(false);
  });
  test('空间账号直接登录，不切换身份、不改角色；没配置这个账号就报错，不会改用别的账号', async () => {
    const accounts = { sr_main: 'p1', sr_hr: 'p2' }, c = cluster(), sr = c.make({ accounts });
    await sr.execute('SELECT 1', { user: U, as: 'rules', account: 'sr_main', scope: 'ab12', space: 'main', qid: 'q', purpose: 'query' });
    expect(c.log.map(x => [x.login, x.sql])).toEqual([['sr_main', 'SET query_timeout = 60'], ['sr_main', 'SET sql_select_limit = 100000'], ['sr_main', '/* anbi qid=q space=main board=- widget=- dataset=- user=zhangsan01 scope=ab12 use=query */\nSELECT 1']]);
    await sr.execute('SELECT 2', { user: U, as: 'space', account: 'sr_hr' });
    expect(c.ran.at(-1)!.as).toBe('sr_hr');
    for (const account of [undefined, '', 'nope', 'svc_anbi', 'constructor']) for (const as of ['space', 'rules'] as const) {
      const e = cluster();
      await expect(e.make({ accounts }).execute('SELECT 1', { user: U, as, account })).rejects.toMatchObject({ kind: 'no_account', message: '空间账号连不上，请联系平台管理员' });
      expect(e.log).toEqual([]);
    }
    const f = cluster();
    expect(await kind(f.make().execute('SELECT 1', { user: U, as: 'space', account: 'sr_main' }))).toBe('no_account');
  });
  test('本人的账号和空间账号、读权限表的账号同名：不查', async () => {
    for (const id of ['sr_main', 'reader']) { const c = cluster(); expect(await kind(c.make({ accounts: { sr_main: 'p' }, rules: { user: 'reader', password: 'p' } }).execute('SELECT 1', { user: { id, name: id }, as: 'self' }))).toBe('no_account'); expect(c.log).toEqual([]); }
  });
  test('读权限表：用单独的账号，不排队；没有配置就报错；连不上时换 FE', async () => {
    const c = cluster({ ms: 40, down: ['fe1'] }), sr = c.make({ rules: { user: 'reader', password: 'p' }, settings: () => resolveSettings({ queryConcurrency: 1 }) }), busy = sr.execute('SELECT 1', { user: U, as: 'self' }), t = Date.now();
    expect(await sr.rules('SELECT * FROM authz_rule.v_row_rule')).toEqual([{ v: 1 }]);
    expect(Date.now() - t).toBeLessThan(75);
    expect(c.log.filter(x => x.login === 'reader').map(x => x.sql).at(-1)).toBe('/* anbi use=rules */\nSELECT * FROM authz_rule.v_row_rule');
    await busy;
    expect(c.open()).toBe(0);
    await expect(cluster().make().rules('SELECT 1')).rejects.toThrow('还没有配置读权限表的账号');
  });
});

describe('换 FE', () => {
  test('连不上、连接超时、查到一半断开：换下一台；都不行才报错', async () => {
    const c = cluster({ down: ['fe1'], hang: ['fe2'] }), sr = c.make({ connectTimeout: 20 });
    for (let i = 0; i < 6; i++) await sr.execute('SELECT 1', { user: U, as: 'self' });
    expect(new Set(c.log.map(x => x.fe))).toEqual(new Set(['fe3']));
    await wait(100);
    expect(c.open()).toBe(0);
    let n = 0;
    const d = cluster({ on: s => (s.endsWith('SELECT 1') && !n++ ? err('lost', { code: 'PROTOCOL_CONNECTION_LOST', errno: 2013 }) : undefined) });
    expect(await d.make().execute('SELECT 1', { user: U, as: 'self' })).toEqual([{ v: 1 }]);
    expect(n).toBe(2);
    expect(await kind(cluster({ down: ['fe1', 'fe2', 'fe3'] }).make().execute('SELECT 1', { user: U, as: 'self' }))).toBe('down');
  });
  test('连不上的 FE 之后排到最后；健康检查和状态', async () => {
    const c = cluster({ down: ['fe1'] }), sr = c.make();
    for (let i = 0; i < 20; i++) await sr.execute('SELECT 1', { user: U, as: 'self' });
    expect(sr.stats().fe.find(f => f.host === 'fe1')!.ok).toBe(false);
    expect(await sr.ping()).toMatchObject({ ok: true });
    expect((await cluster({ down: ['fe1', 'fe2', 'fe3'] }).make().ping()).ok).toBe(false);
    expect(sr.stats()).toMatchObject({ running: 0, waiting: 0 });
  });
  test('查询本身出错不换 FE 重跑', async () => {
    const c = cluster({ on: s => (s.endsWith('SELECT 1') ? err("Column 'x' cannot be resolved") : undefined) });
    expect(await kind(c.make().execute('SELECT 1', { user: U, as: 'self' }))).toBe('no_column');
    expect(c.log.filter(x => x.sql.endsWith('SELECT 1'))).toHaveLength(1);
    expect(c.open()).toBe(0);
  });
});

describe('排队和取消', () => {
  const one = () => resolveSettings({ queryConcurrency: 1 });
  test('总数和每人都有上限；一个人占满自己的名额，不挡别人', async () => {
    const c = cluster({ ms: 15 }), sr = c.make({ settings: () => resolveSettings({ queryConcurrency: 3, queryPerUser: 2 }) }), done: string[] = [];
    await Promise.all([...Array(4).fill('a'), 'b'].map((id, i) => sr.execute(`SELECT ${i}`, { user: { id, name: id }, as: 'self' }).then(() => done.push(id))));
    expect(c.peak()).toBeLessThanOrEqual(3);
    expect(done.indexOf('b')).toBeLessThan(3);
    expect(sr.stats()).toMatchObject({ running: 0, waiting: 0 });
  });
  test('排队满了、排太久：给出“过一会儿再试”；出错后后面的继续', async () => {
    const c = cluster({ ms: 60 }), sr = c.make({ settings: one, maxQueue: 1, queueTimeout: 20 }), a = sr.execute('SELECT 1', { user: U, as: 'self' }), b = kind(sr.execute('SELECT 2', { user: U, as: 'self' })), d = kind(sr.execute('SELECT 3', { user: U, as: 'self' }));
    expect(await d).toBe('busy'); expect(await b).toBe('busy'); await a;
    let i = 0;
    const e = cluster({ on: s => (s.startsWith('/*') && i++ % 2 ? err('坏了') : undefined) }), sr2 = e.make({ settings: one });
    const r = await Promise.allSettled([1, 2, 3, 4].map(n => sr2.execute(`SELECT ${n}`, { user: U, as: 'self' })));
    expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(2);
    expect(e.open()).toBe(0);
  });
  test('取消：排队的直接走，执行中的另开连接停掉，名额还回来', async () => {
    const c = cluster({ ms: 200 }), sr = c.make({ settings: one }), x = new AbortController(), y = new AbortController();
    const a = kind(sr.execute('SELECT 1', { user: U, as: 'self', signal: x.signal })), b = kind(sr.execute('SELECT 2', { user: U, as: 'self', signal: y.signal }));
    await wait(30); y.abort(); expect(await b).toBe('cancelled');
    x.abort(); expect(await a).toBe('cancelled');
    await wait(20);
    const k = c.log.find(l => l.sql.startsWith('KILL QUERY'))!;
    expect(k.login).toBe('svc_anbi');
    expect(k.fe).toBe(c.log.find(l => l.sql.endsWith('SELECT 1'))!.fe);
    expect(c.open()).toBe(0);
    expect(sr.stats()).toMatchObject({ running: 0, waiting: 0 });
    expect(c.ran.map(r => r.sql.split('\n')[1])).toEqual(['SELECT 1']);
    expect(await kind(sr.execute('SELECT 3', { user: U, as: 'self', signal: AbortSignal.abort() }))).toBe('cancelled');
  });
});

test('报错换成人话：说清哪张表、去哪申请，不透出内部角色名', async () => {
  const say = async (e: Error) => { const c = cluster({ on: s => (s.endsWith('SELECT 1') ? e : undefined) }); return c.make({ settings: () => resolveSettings({ applyUrl: 'http://apply' }) }).execute('SELECT 1', { user: U, as: 'self' }).then(() => null, (x: QueryError) => x); };
  const a = (await say(err("Access denied; you need (at least one of) the SELECT privilege(s) on TABLE ads_fund_d for this operation. Please ask the admin to grant permission(s) or try activating existing roles using <set [default] role>. Current role(s): secret_role.", { errno: 5203 })))!;
  expect(a).toMatchObject({ kind: 'no_access', status: 403, at: { table: 'ads_fund_d' } });
  expect(a.message).toBe('你的 SR 账号还没有 ads_fund_d 的权限，请到数据平台申请：http://apply');
  // 空间账号没权限不是他自己能申请的
  const sp = cluster({ on: s => (s.endsWith('SELECT 1') ? err('Access denied; you need (at least one of) the SELECT privilege(s) on TABLE ads_fund_d for this operation', { errno: 5203 }) : undefined) });
  await expect(sp.make({ accounts: { sr_main: 'p' }, settings: () => resolveSettings({ applyUrl: 'http://apply' }) }).execute('SELECT 1', { user: U, as: 'rules', account: 'sr_main' })).rejects.toThrow(/^空间账号还没有 ads_fund_d 的权限，请联系平台管理员$/);
  expect(await say(err('Getting analyzing error. Detail message: Unknown table \'ads.x_d\'.'))).toMatchObject({ kind: 'no_table', at: { table: 'ads.x_d' } });
  expect(await say(err("Getting analyzing error at line 2, column 5. Detail message: Column '`t`.`turnover`' cannot be resolved."))).toMatchObject({ kind: 'no_column', at: { column: 'turnover' } });
  expect((await say(err('Query exceeded time limit of 60 seconds')))!.kind).toBe('timeout');
  expect((await say(err('Memory of process exceed limit. try consume')))!.kind).toBe('too_big');
  expect((await say(err('exceed big query scan_rows limit')))!.kind).toBe('too_big');
  expect((await say(err('some odd error. Current role(s): secret_role')))!.message).toBe('查询失败：some odd error.');
  const sr = createStarRocks({ fe: ['fe1'], service: { user: 's', password: 'x' }, connect: async () => { throw err("Access denied for user 's' (using password: YES)", { errno: 1045 }); } });
  await expect(sr.execute('SELECT 1', { user: U, as: 'self' })).rejects.toThrow('ANBI 登录 StarRocks 失败，请联系平台管理员检查服务账号');
});
test('注释里的取值不能提前结束注释', () => {
  expect(sqlTag({ qid: 'q', user: { id: 'a*/ DROP', name: '' }, purpose: 'query', board: '中文 id' })).toBe('/* anbi qid=q space=- board=___id widget=- dataset=- user=a___DROP scope=- use=query */');
});
