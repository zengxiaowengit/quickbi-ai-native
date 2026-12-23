// 多副本：两个 createApi 共用一个 SQLite 文件。AI 会话、撤销、问数的对话落到哪个副本都能接着做。
import { afterAll, afterEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { addDept, board, cleanTemp, deptConf, replica, tempDb } from './fixtures';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); });
afterAll(cleanTemp);
const pair = async (o: Parameters<typeof replica>[0] = {}) => {
  const file = tempDb(), a = await replica({ file, ...o }), b = await replica({ file, ...o });
  closers.push(a.close, b.close);
  return [a, b] as const;
};

describe('AI 会话', () => {
  test('当前看板、条件、下钻在另一个副本上接着用；撤销也能在另一个副本上做', async () => {
    const [a, b] = await pair();
    await a.tool('li', 'open_dashboard', { dashboard: 'two' }, 's1');
    await a.tool('li', 'set_query', { filters: [{ field: 'area', values: ['华东'] }], range: { from: '2026-01-01', to: '2026-01-31' } }, 's1');
    const s = await b.tool('li', 'get_state', {}, 's1');
    expect([s.dashboard.id, s.filters, s.range]).toMatchObject(['two', [{ field: 'area', values: ['华东'] }], { from: '2026-01-01', to: '2026-01-31' }]);
    await b.tool('li', 'update_dashboard', { title: '改过' }, 's1');
    await a.tool('li', 'undo', {}, 's1');
    expect((await b.repo.load()).config.dashboards.two.title).toBe('二');
    expect((await a.repo.load()).config.dashboards.two.title).toBe('二');
  });
  test('撤销之前别人改过同一个看板：撤销作废，不会盖掉别人的修改', async () => {
    const [a, b] = await pair();
    await a.tool('li', 'update_dashboard', { dashboard: 'one', title: '小李改' }, 's2');
    await b.tool('admin', 'update_dashboard', { dashboard: 'one', desc: '管理员改' }, 's3');
    await expect(b.tool('li', 'undo', {}, 's2')).rejects.toThrow();
    expect((await a.repo.load()).config.dashboards.one).toMatchObject({ title: '小李改', desc: '管理员改' });
  });
  test('同一个会话同时发到两个副本：排队执行，谁的都不丢', async () => {
    const [a, b] = await pair();
    await Promise.all([a, b, a, b, a, b].map((x, i) => x.tool('li', 'add_widget', { widget: { type: 'bar', title: `图${i}`, w: 6, dims: ['area'], measures: ['fee'] } }, 's4')));
    expect((await a.repo.load()).config.dashboards.one.widgets.map(w => w.title).sort()).toEqual(['图', '图0', '图1', '图2', '图3', '图4', '图5']);
  });
  test('会话只属于一个人；结束后别人能用同一个编号重新开始', async () => {
    const [a, b] = await pair(), del = (user: string) => a.call(user, 'DELETE', '/mcp', undefined, { 'mcp-session-id': 's5' });
    await a.tool('li', 'open_dashboard', { dashboard: 'two' }, 's5');
    await expect(b.tool('admin', 'get_state', {}, 's5')).rejects.toMatchObject({ status: 403, message: '这个会话属于其他用户' });
    await del('admin');
    await expect(b.tool('admin', 'get_state', {}, 's5')).rejects.toMatchObject({ status: 403 });
    await del('li');
    expect((await b.tool('admin', 'get_state', {}, 's5')).dashboard.id).toBe('one');
  });
  test('占着会话的副本突然没了：到期后别的副本接着做', async () => {
    const [a, b] = await pair();
    await a.tool('li', 'open_dashboard', { dashboard: 'two' }, 's6');
    await a.repo.db.run("UPDATE anbi_ai_session SET lock_id = 'dead', lock_until = ? WHERE id = 's6'", [new Date(Date.now() + 400).toISOString()]);
    const t = Date.now();
    expect((await b.tool('li', 'get_state', {}, 's6')).dashboard.id).toBe('two');
    expect(Date.now() - t).toBeGreaterThan(300);
  });
  test('没存进去的修改不留在会话里，说清楚原因', async () => {
    const [a] = await pair(), space = a.repo.in('main'), commit = space.commit;
    await expect(a.tool('zhou', 'publish_dashboard', { dashboard: 'two', roles: ['sales'] }, 's7z')).rejects.toThrow('看板「二」是小李建的，请他或空间超管（管理员）来做');
    space.commit = async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.2.3.4:3306'), { code: 'ECONNREFUSED' }); };
    const e = await a.tool('li', 'update_dashboard', { dashboard: 'one', title: '存不进去' }, 's7').catch(e => e);
    expect(e.message).toMatch(/没有保存，这次修改不生效/);
    space.commit = commit;
    expect((await a.tool('li', 'get_state', {}, 's7')).dashboard).toMatchObject({ id: 'one', title: '一' });
    await a.tool('li', 'update_dashboard', { dashboard: 'one', title: '这次行' }, 's7');
    expect((await a.repo.load()).config.dashboards.one.title).toBe('这次行');
  });
});

describe('换空间', () => {
  const two = async (o: Parameters<typeof replica>[0] = {}, notes = '') => { const [a, b] = await pair(o), c = deptConf(); if (notes) c.space!.notes = notes; await addDept(a, c); await b.repo.refresh(); return [a, b] as const; };
  test('换过去以后：看板、数据集、查数、撤销都是新空间的；落到另一个副本也一样', async () => {
    const [a, b] = await two({}, '人事口径按月末在职');
    await a.tool('zhou', 'open_dashboard', { dashboard: 'two' }, 's');
    await a.tool('zhou', 'update_dashboard', { dashboard: 'two', desc: '改统一空间的' }, 's');
    expect(await a.tool('zhou', 'switch_space', { space: '人事部' }, 's')).toMatchObject({ space: 'hr', title: '人事部', role: '空间超管', notes: '人事口径按月末在职' });
    for (const x of [a, b]) expect((await x.tool('zhou', 'get_state', {}, 's')).dashboard).toMatchObject({ id: 'one', title: '部门的一' });
    expect((await b.tool('zhou', 'list_datasets', {}, 's')).map((d: { title: string }) => d.title)).toEqual(['部门数据']);
    // 上一个空间的修改不能在这里撤销
    await expect(b.tool('zhou', 'undo', {}, 's')).rejects.toThrow();
    b.ran.length = 0;
    await b.tool('zhou', 'query_data', { dataset: 'a', dims: ['area'], measures: ['fee'] }, 's');
    expect(b.ran.every(r => r.ctx.space === 'hr' && r.ctx.account === 'sr_hr' && r.sql.includes('mart.a'))).toBe(true);
    await b.tool('zhou', 'update_dashboard', { title: '在部门里改' }, 's');
    expect([(await a.repo.in('hr').load()).config.dashboards.one.title, (await a.repo.load()).config.dashboards.one.title, (await a.repo.load()).config.dashboards.two.desc]).toEqual(['在部门里改', '一', '改统一空间的']);
    await a.tool('zhou', 'undo', {}, 's');
    expect((await b.repo.in('hr').load()).config.dashboards.one.title).toBe('部门的一');
    // 换回来
    await a.tool('zhou', 'switch_space', { space: 'main' }, 's');
    expect((await b.tool('zhou', 'get_state', {}, 's')).dashboard.title).toBe('一');
    // 别的会话不受影响
    expect((await a.tool('zhou', 'list_spaces', {}, 's-other')).current).toBe('main');
    expect((await a.audit.list({ kind: 'query' })).length + (await b.audit.list({ kind: 'query', space: 'hr' })).length).toBeGreaterThan(0);
  });
  test('进不去的不能换：不是成员、停用、没有；换不成时还在原来的空间', async () => {
    const [a] = await two();
    for (const [u, s, why] of [['wang', 'hr', /没有空间|不是「人事部」的成员/], ['li', 'hr', /没有空间|不是「人事部」的成员/], ['ops', 'hr', /不是「人事部」的成员/], ['li', 'nope', /没有空间 nope/]] as const) await expect(a.tool(u, 'switch_space', { space: s }, `s-${u}`)).rejects.toThrow(why);
    expect((await a.tool('li', 'get_state', {}, 's-li')).dashboard.title).toBe('一');
    await a.tool('ops', 'update_space', { space: 'hr', on: false });
    await expect(a.tool('zhou', 'switch_space', { space: 'hr' }, 's-z')).rejects.toThrow('「人事部」已经停用');
  });
  test('会话所在的空间停用了、被移出了空间：马上不能用', async () => {
    const [a] = await two();
    await a.tool('zhou', 'switch_space', { space: 'hr' }, 's');
    await a.tool('ops', 'update_space', { space: 'hr', on: false });
    await expect(a.tool('zhou', 'get_state', {}, 's')).rejects.toMatchObject({ status: 403, message: '「人事部」已经停用' });
    await a.tool('li', 'open_dashboard', { dashboard: 'draft' }, 't');
    await a.tool('admin', 'set_members', { members: [{ user: 'li', role: 'none' }] });
    await expect(a.tool('li', 'update_dashboard', { dashboard: 'one', title: '还想改' }, 't')).rejects.toThrow();
    expect((await a.repo.load()).config.dashboards.one.title).toBe('一');
  });
  test('地址里写了 space：会话直接进那个空间，不带原来的看板和撤销', async () => {
    const [a] = await two(), run = (space: string, name: string, args = {}) => a.call('zhou', 'POST', `/tools/${name}?space=${space}`, args, { 'x-anbi-session': 'q' });
    await run('main', 'open_dashboard', { dashboard: 'two' });
    expect([(await run('hr', 'get_state')).body.result.dashboard.title, (await run('main', 'get_state')).body.result.dashboard.title, (await run('nope', 'get_state')).status]).toEqual(['部门的一', '一', 404]);
  });
  test('看报表的人的命令里没有修改类的；搭建人、超管按他在各空间里最高的角色给', async () => {
    const [a] = await two(), has = async (u: string) => { const all = (await a.call(u, 'GET', '/tools')).body.tools.map((t: { name: string }) => t.name) as string[]; return ['query_data', 'update_dashboard', 'set_members', 'create_space'].map(n => all.includes(n)); };
    expect([await has('wang'), await has('li'), await has('zhou'), await has('admin')]).toEqual([[true, false, false, false], [true, true, false, false], [true, true, true, false], [true, true, true, true]]);
    // 清单里有，在不是超管的空间里照样做不了
    await expect(a.tool('zhou', 'set_members', { members: [{ user: 'wang', name: '小王' }] }, 'm')).rejects.toThrow(/空间超管/);
  });
});

describe('服务端问数', () => {
  /** 假模型：把收到的对话条数说出来，第一次先查一次数再分享 */
  async function model() {
    const seen: { role: string; content: string | null }[][] = [];
    const server: Server = createServer(async (req, res) => {
      let b = '';
      for await (const c of req) b += c;
      const { messages } = JSON.parse(b);
      seen.push(messages);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: `第 ${messages.filter((m: { role: string }) => m.role === 'user').length} 问` }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    closers.push(() => new Promise(r => server.close(r)));
    return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  }
  test('追问落到另一个副本，前面的对话还在；别人不能接着问', async () => {
    const m = await model(), [a, b] = await pair({ llm: { protocol: 'openai', upstream: m.url, model: 'test' } });
    const r = await a.tool('wang', 'ask', { question: '手续费多少' });
    expect(r.text).toBe('第 1 问');
    const r2 = await b.tool('wang', 'ask', { question: '华东呢', conversation: r.conversation });
    expect([r2.text, r2.conversation]).toEqual(['第 2 问', r.conversation]);
    expect(m.seen[1].map(x => x.role)).toEqual(['system', 'user', 'assistant', 'user']);
    await expect(a.tool('li', 'ask', { question: '偷看', conversation: r.conversation })).rejects.toMatchObject({ status: 403, message: '这个对话属于其他用户' });
  });
  test('只读：看不到草稿，不能改、不能换空间，搭建人也一样', async () => {
    const [a] = await pair();
    await addDept(a);
    const { sessions } = a.api, zhou = { id: 'zhou', name: '小周' }, ro = { readonly: true };
    await sessions.use('ask:1', zhou, ro, async s => {
      expect([Object.keys(s.engine.conf.dashboards).sort(), s.engine.canEdit, s.engine.tools({ headless: true }).some(t => t.name === 'update_dashboard')]).toEqual([['one', 'two'], false, false]);
      await expect(s.run('switch_space', { space: 'hr' })).rejects.toThrow('问数时不能换空间，请先在页面上切换');
      await expect(s.run('update_dashboard', { dashboard: 'one', title: 'x' })).rejects.toThrow();
    });
    expect((await a.repo.load()).config.dashboards.one.title).toBe('一');
  });
});

test('配置库断开时会话还能接着看，恢复后不影响', async () => {
  const [a] = await pair();
  await a.tool('li', 'open_dashboard', { dashboard: 'two' }, 's8');
  const { db } = a.repo, run = db.run, all = db.all, tx = db.tx, down = () => Promise.reject(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }));
  Object.assign(db, { run: down, all: down, tx: down });
  expect((await a.tool('li', 'get_state', {}, 's8')).dashboard.id).toBe('two');
  await expect(a.tool('li', 'update_dashboard', { title: 'x' }, 's8')).rejects.toThrow(/没有保存/);
  Object.assign(db, { run, all, tx });
  expect((await a.tool('li', 'get_state', {}, 's8')).dashboard).toMatchObject({ id: 'two', title: board('二').title });
});
