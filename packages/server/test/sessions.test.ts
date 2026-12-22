// 多副本：两个 createApi 共用一个 SQLite 文件。AI 会话、撤销、问数的对话落到哪个副本都能接着做。
import { afterAll, afterEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { board, cleanTemp, replica, tempDb } from './fixtures';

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
    const [a] = await pair({ authorize: (_u, x) => x !== 'publish' });
    await expect(a.tool('li', 'publish_dashboard', { dashboard: 'draft' }, 's7')).rejects.toThrow(/发布权限/);
    const commit = a.repo.commit;
    a.repo.commit = async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.2.3.4:3306'), { code: 'ECONNREFUSED' }); };
    const e = await a.tool('li', 'update_dashboard', { dashboard: 'one', title: '存不进去' }, 's7').catch(e => e);
    expect(e.message).toMatch(/没有保存，这次修改不生效/);
    a.repo.commit = commit;
    expect((await a.tool('li', 'get_state', {}, 's7')).dashboard).toMatchObject({ id: 'one', title: '一' });
    await a.tool('li', 'update_dashboard', { dashboard: 'one', title: '这次行' }, 's7');
    expect((await a.repo.load()).config.dashboards.one.title).toBe('这次行');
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
