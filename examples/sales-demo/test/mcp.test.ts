// MCP 连接器：工具清单的大小和分层、草稿链接、报错带下一步、prompts、resources、分页、协议版本、清单变化通知；问数的依据、超时和取消。
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { AI_PROMPTS, forModel } from '@anbi/core';
import { createDemoApp } from '../server/app';

let server: Server, base = '', app: Awaited<ReturnType<typeof createDemoApp>>, id = 0;
const start = async (o: Parameters<typeof createDemoApp>[0] = {}) => {
  const a = await createDemoApp({ latency: 0, ...o }), s = createServer((req, res) => void a.api(req, res, (req.url ?? '/').slice(4)));
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  return { app: a, server: s, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}/api` };
};
const stop = async (a: typeof app, s: Server) => { a.api.close(); s.closeAllConnections(); await new Promise(r => s.close(r)); await a.repo.db.close(); };
beforeAll(async () => { ({ app, server, base } = await start()); });
afterAll(() => stop(app, server));

const post = (body: object, h: Record<string, string> = {}, at = base) => fetch(`${at}/mcp`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', ...body }), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-anbi-user': 'demo', ...h } });
const rpc = async (method: string, params: object = {}, h: Record<string, string> = {}, at = base): Promise<any> => (await post({ id: ++id, method, params }, h, at)).json();
const tool = async (name: string, args: object = {}, h: Record<string, string> = {}, at = base) => { const r = (await rpc('tools/call', { name, arguments: args }, h, at)).result; return { ...r, text: r.content[0].text as string, json: () => JSON.parse(r.content[0].text) }; };
/** 粗略估算 token：汉字按 1 个，其余每 3.6 个字符 1 个 */
const tokens = (s: string) => { const cjk = (s.match(/[　-鿿＀-￯]/g) ?? []).length; return Math.round(cjk + (s.length - cjk) / 3.6); };

describe('工具清单', () => {
  test('比精简前（无界面 59 个工具约 4.35 万字符、1.73 万 token）少一半以上；每个工具标明只读、修改还是危险', async () => {
    const list = (await rpc('tools/list')).result.tools as any[], sent = JSON.stringify(list.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })));
    expect(sent.length).toBeLessThan(43_527 / 2);
    expect(tokens(sent)).toBeLessThan(17_349 / 2);
    for (const t of list) expect(t.annotations.title, t.name).toMatch(/（(只读|修改|危险)）$/);
    expect(list.find(t => t.name === 'publish_dashboard').description).toMatch(/危险操作/);
  });
  test('用得少的命令通过 run_command 调用：先看说明，再执行；按原名直接调用也行', async () => {
    const names = (await rpc('tools/list')).result.tools.map((t: any) => t.name);
    expect(names).toContain('run_command');
    expect(names).not.toContain('list_versions');
    expect((await tool('run_command', { command: 'list_versions', help: true })).json()).toMatchObject({ command: 'list_versions', args: expect.stringContaining('limit') });
    const a = await tool('run_command', { command: 'list_versions', args: { limit: 1 } }), b = await tool('list_versions', { limit: 1 });
    expect(a.isError).toBe(false);
    expect(a.text).toBe(b.text);
    expect(await tool('run_command', { command: 'nope' })).toMatchObject({ isError: true });
  });
  test('看报表的人看不到修改类工具；撤销只撤自己做过的，谁都有', async () => {
    const h = { 'x-anbi-user': 'viewer' }, list = (await rpc('tools/list', {}, h)).result.tools as any[];
    expect(list.filter(t => !t.annotations.readOnlyHint && t.name !== 'run_command').map(t => t.name)).toEqual(['undo']);
    expect(list.find(t => t.name === 'run_command').description).not.toMatch(/delete_/);
    expect((await tool('run_command', { command: 'delete_dashboard', args: { dashboard: 'overview' } }, h)).text).toMatch(/空间的成员才能删除看板.*直接告诉用户/);
  });
});

test('建看板后返回草稿链接和状态；发布后换成正式链接', async () => {
  const h = { 'mcp-session-id': 'links' }, r = (await tool('create_dashboard', { id: 'mcp1', title: '连接器建的', dataset: 'sales', template: 'overview' }, h)).json();
  expect(r.board).toMatchObject({ id: 'mcp1', status: expect.stringContaining('还没发布'), url: expect.stringMatching(/\?draft=1#mcp1$/) });
  expect((await tool('publish_dashboard', {}, h)).json().board).toMatchObject({ status: expect.stringContaining('已发布'), url: expect.stringMatching(/\/#mcp1$/) });
  expect((await tool('update_widget', { widget: 'kpi', patch: { title: '指标' } }, h)).json().board).toMatchObject({ status: '草稿有没发布的修改', url: expect.stringContaining('draft=1') });
  // 改的不是打开着的那个看板时，链接是被改的那个；删掉的没有链接
  expect((await tool('update_dashboard', { dashboard: 'product', desc: '按产品看' }, h)).json().board).toMatchObject({ id: 'product', status: '草稿有没发布的修改' });
  expect((await tool('run_command', { command: 'delete_dashboard', args: { dashboard: 'product' } }, h)).json().board).toBeUndefined();
});

test('报错说明下一步：缺参数列出参数，写错组件指向 describe_widget', async () => {
  expect((await tool('update_widget', { widget: 'kpi' })).text).toMatch(/缺少参数 patch。update_widget 的参数：widget\*/);
  expect((await tool('add_widget', { widget: { type: 'combo', title: 'x', w: 6, dims: ['area'], measures: ['amount'] } })).text).toMatch(/describe_widget \{ types: \["combo"\] \}/);
  expect((await tool('add_widget', { widget: { type: 'trend', title: 'x', w: 6, dims: ['month'], measures: ['amount'] } })).text).toMatch(/不用写 dims，横轴就是时间；要按月看写 grain: month/);
});

test('结果省 token：行写成表格，字段名只出现一次；太长时截断并说明怎么取剩下的', async () => {
  const r = (await tool('query_data', { dataset: 'sales', dims: ['province'], measures: ['amount'], limit: 20 })).json();
  expect(r.rows.cols).toEqual(['province', 'amount']);
  expect(r.rows.rows[0]).toHaveLength(2);
  const long = JSON.parse(forModel('query_detail', { total: 5000, rows: Array.from({ length: 3000 }, (_, i) => ({ a: `第 ${i} 行`, b: i })) }, 5000));
  expect(long.truncated).toMatch(/共 3000 项，只给了前 \d+ 项。要剩下的：用 offset/);
  expect(JSON.stringify(long).length).toBeLessThanOrEqual(5000);
});

test('prompts：列出流程，填好参数返回步骤；缺参数时说明', async () => {
  const list = (await rpc('prompts/list')).result.prompts;
  expect(list.map((p: any) => p.name)).toEqual(AI_PROMPTS.map(p => p.name));
  expect(list[0].arguments[0]).toMatchObject({ name: 'topic', required: true });
  expect((await rpc('prompts/get', { name: 'build_report', arguments: { topic: '各营业部佣金' } })).result.messages[0].content.text).toMatch(/各营业部佣金[\s\S]+create_dashboard[\s\S]+check_dashboard[\s\S]+reconcile[\s\S]+不要发布/);
  expect((await rpc('prompts/get', { name: 'build_report' })).error).toMatchObject({ code: -32602, message: expect.stringContaining('topic') });
});

test('resources：数据集说明、看板定义、组件写法；分页的游标不对时报错', async () => {
  const uris = (await rpc('resources/list')).result.resources.map((r: any) => r.uri);
  expect(uris).toEqual(expect.arrayContaining(['anbi://widgets', 'anbi://dataset/sales', 'anbi://dashboard/overview']));
  const read = async (uri: string) => JSON.parse((await rpc('resources/read', { uri })).result.contents[0].text);
  expect(Object.keys((await read('anbi://dataset/sales')).measures)).toContain('amount');
  expect(await read('anbi://dashboard/overview')).toMatchObject({ id: 'overview', title: '经营总览', widgets: expect.any(Array) });
  expect((await rpc('resources/read', { uri: 'anbi://dataset/nope' })).error).toMatchObject({ code: -32002 });
  expect((await rpc('resources/templates/list')).result.resourceTemplates).toHaveLength(2);
  expect((await rpc('tools/list', { cursor: 'x' })).error).toMatchObject({ code: -32602 });
});

test('协议版本：认识的按客户端要的，不认识的回最新的；后续请求头写错版本时拒绝', async () => {
  expect((await rpc('initialize', { protocolVersion: '2025-03-26' })).result).toMatchObject({ protocolVersion: '2025-03-26', serverInfo: { title: 'ANBI' }, capabilities: { tools: { listChanged: true }, prompts: {}, resources: {} } });
  expect((await rpc('initialize', { protocolVersion: '2020-01-01' })).result.protocolVersion).toBe('2025-11-25');
  expect((await post({ id: 1, method: 'ping' }, { 'mcp-protocol-version': '2020-01-01' })).status).toBe(400);
  expect((await post({ id: 1, method: 'ping' }, { 'mcp-protocol-version': '2025-06-18' })).status).toBe(200);
});

test('GET 打开事件流：看板增减时通知资源清单变了', async () => {
  expect((await fetch(`${base}/mcp`, { headers: { 'x-anbi-user': 'demo' } })).status).toBe(405);
  const stop = new AbortController(), res = await fetch(`${base}/mcp`, { headers: { accept: 'text/event-stream', 'x-anbi-user': 'demo' }, signal: stop.signal }), reader = res.body!.getReader(), dec = new TextDecoder();
  let got = dec.decode((await reader.read()).value);
  await tool('create_folder', { title: '新目录' });
  while (!got.includes('list_changed')) got += dec.decode((await reader.read()).value);
  expect(got).toContain('notifications/resources/list_changed');
  stop.abort();
});

describe('问数', () => {
  const sse = (res: ServerResponse, delta: object, finish: string) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`); };
  /** 假模型：问题里有“慢”时一直不回；否则先查一次再回答 */
  let hit = 0, closed = 0;
  const model = createServer((req, res) => {
    let b = '';
    req.on('data', c => (b += c)).on('end', () => {
      const m = JSON.parse(b).messages, last = m.at(-1);
      hit++;
      if (last.role === 'user' && last.content.includes('慢')) { res.on('close', () => closed++); return; }
      if (last.role === 'user') return sse(res, { tool_calls: [{ index: 0, id: 'c1', function: { name: 'query_data', arguments: JSON.stringify({ dataset: 'sales', dims: ['province'], measures: ['amount'], filters: [{ field: 'area', values: ['华东'] }], range: { from: '2026-01-01', to: '2026-03-31' } }) } }] }, 'tool_calls');
      sse(res, { content: '浙江最高。' }, 'stop');
    });
  });
  let s: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => { await new Promise<void>(r => model.listen(0, '127.0.0.1', r)); s = await start({ llm: { protocol: 'openai', upstream: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`, apiKey: 'k', model: 'm' } }); });
  afterAll(async () => { await stop(s.app, s.server); model.closeAllConnections(); await new Promise(r => model.close(r)); });

  test('返回结构固定：结论、依据、第几轮；和 outputSchema 一致', async () => {
    const r = await tool('ask', { question: '华东哪个省最高' }, {}, s.base), x = r.structuredContent;
    expect(x).toMatchObject({ text: '浙江最高。', turn: 1, shares: [], basis: [{ dataset: 'sales', from: '2026-01-01', to: '2026-03-31', filters: ['区域=华东'], dims: ['省份'], measures: ['订单金额'], rows: expect.any(Number) }] });
    const schema = (await rpc('tools/list', {}, {}, s.base)).result.tools.find((t: any) => t.name === 'ask').outputSchema;
    expect(Object.keys(x).sort()).toEqual([...schema.required].sort());
    expect(Object.keys(x.basis[0])).toEqual(expect.arrayContaining(schema.properties.basis.items.required));
    expect((await tool('ask', { question: '再看看', conversation: x.conversation }, {}, s.base)).structuredContent).toMatchObject({ turn: 2, conversation: x.conversation });
  });
  test('客户端发来取消、或断开连接时，停止调用模型', async () => {
    const at = hit, h = { 'mcp-session-id': 'cancel' }, wait = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise(r => setTimeout(r, 10)); expect(f()).toBe(true); };
    const p = post({ id: 'q1', method: 'tools/call', params: { name: 'ask', arguments: { question: '慢慢算' } } }, h, s.base);
    await wait(() => hit > at);
    expect((await post({ method: 'notifications/cancelled', params: { requestId: 'q1' } }, h, s.base)).status).toBe(202);
    expect((await (await p).json()).result).toMatchObject({ isError: true, content: [{ text: '已取消' }] });
    await wait(() => closed === 1);
    const stop = new AbortController(), q = fetch(`${s.base}/tools/ask`, { method: 'POST', body: JSON.stringify({ question: '慢慢算' }), headers: { 'content-type': 'application/json', 'x-anbi-user': 'demo' }, signal: stop.signal }).catch(() => null);
    await wait(() => hit > at + 1);
    stop.abort();
    await q;
    await wait(() => closed === 2);
  });
  test('参数不对时说明范围', async () => {
    expect((await tool('ask', { question: 'x', timeout_seconds: 1 }, {}, s.base)).text).toMatch(/timeout_seconds 应为 10–600/);
  });
});
