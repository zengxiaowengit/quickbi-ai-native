// 服务端：配置库（SQLite）、HTTP 接口、实时推送、MCP 和命令接口。起一个真实的 HTTP 服务，用浏览器同款的适配器和 MCP 报文去调。
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BIError, ConflictError, clone, createEngine, createHttpSource, createHttpStore, type Engine } from '@anbi/core';
import { createApi, createDataService, createRepo, openSqlite, schemaSql, starrocks } from '@anbi/server';
import { createDemoApp, llmFromEnv } from '../server/app';
import { seedConfig } from '../server/seed';

const U = { id: 'u1', name: '张三' };

describe('配置库（SQLite）', () => {
  let dir = '';
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'anbi-')); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('初始化、提交、乐观锁冲突、整体校验、历史版本', async () => {
    const repo = await createRepo(openSqlite(':memory:'));
    expect(await repo.seed(seedConfig)).toBe(true);
    expect(await repo.seed(seedConfig)).toBe(false);
    const s = await repo.load();
    expect(s.revision).toBe(1);
    expect(s.config).toEqual(seedConfig);
    expect(s.meta['dashboard:overview']).toMatchObject({ version: 1, by: '系统' });

    const body = { ...clone(seedConfig.dashboards.overview), title: '总览 v2' };
    const r = await repo.commit(U, [{ kind: 'dashboard', id: 'overview', body, base: 1 }], { by: 'ai', command: 'update_dashboard', text: '改标题' });
    expect(r).toMatchObject({ revision: 2, meta: { 'dashboard:overview': { version: 2, by: '张三', actor: 'ai' } } });

    // 拿着旧版本号再提交：冲突，并说明是谁改的
    const stale = repo.commit(U, [{ kind: 'dashboard', id: 'overview', body, base: 1 }], {});
    await expect(stale).rejects.toBeInstanceOf(ConflictError);
    await expect(stale).rejects.toMatchObject({ docs: [{ key: 'dashboard:overview', version: 2, by: '张三' }] });

    // 不合法的配置在服务端被拒（422），库里不变
    const bad = repo.commit(U, [{ kind: 'dashboard', id: 'overview', body: { ...body, widgets: [{ id: 'x', type: 'nope', title: 'x', w: 12, dims: [], measures: [] }] }, base: 2 }], {});
    await expect(bad).rejects.toMatchObject({ status: 422 });
    await expect(repo.commit(U, [{ kind: 'menu', id: 'other', body: [], base: 0 }], {})).rejects.toThrow(/main/);
    await expect(repo.commit(U, [{ kind: 'dashboard', id: 'ghost', body: null, base: 0 }], {})).rejects.toThrow(/不存在/);
    // 看板必须在目录里
    await expect(repo.commit(U, [{ kind: 'dashboard', id: 'lonely', body: { title: '孤儿', dataset: 'sales', widgets: [] }, base: 0 }], {})).rejects.toBeInstanceOf(BIError);
    expect(await repo.revision()).toBe(2);

    expect((await repo.history('dashboard:overview')).map(v => [v.version, v.by, v.text])).toEqual([[2, '张三', '改标题'], [1, '系统', '初始化']]);
    expect(await repo.version('dashboard:overview', 1)).toEqual(seedConfig.dashboards.overview);
    await expect(repo.version('dashboard:overview', 9)).rejects.toThrow(/没有版本 9/);
  });

  test('删除进回收站；发布标签记录所有文档的版本；偏好；审计', async () => {
    const repo = await createRepo(openSqlite(':memory:'));
    await repo.seed(seedConfig);
    const menu = clone(seedConfig.menu);
    menu[0].items = menu[0].items.filter(x => x !== 'product');
    // 别的看板还跳转到它时不能删（服务端整体校验）
    const jumpMenu = clone(seedConfig.menu);
    jumpMenu[1].items = [];
    await expect(repo.commit(U, [{ kind: 'dashboard', id: 'detail', body: null, base: 1 }, { kind: 'menu', id: 'main', body: jumpMenu, base: 1 }], {})).rejects.toThrow(/jump 看板 detail 不存在/);
    await repo.commit(U, [{ kind: 'dashboard', id: 'product', body: null, base: 1 }, { kind: 'published', id: 'product', body: null, base: 1 }, { kind: 'menu', id: 'main', body: menu, base: 1 }], { command: 'delete_dashboard', text: '删除产品' });
    expect(await repo.deleted('dashboard')).toMatchObject([{ id: 'product', title: seedConfig.dashboards.product.title, version: 2, by: '张三' }]);
    expect((await repo.load()).config.dashboards.product).toBeUndefined();
    expect((await repo.history('dashboard:product'))[0]).toMatchObject({ version: 2, deleted: true });

    const rel = await repo.createRelease(U, ' 月报 1.0 ', '首发');
    expect(rel).toMatchObject({ id: 1, name: '月报 1.0', note: '首发', by: '张三' });
    expect(rel.docs).toMatchObject({ 'menu:main': 2, 'dashboard:product': 2, 'dashboard:overview': 1, 'dataset:sales': 1 });
    expect(await repo.releases()).toHaveLength(1);
    await expect(repo.createRelease(U, '')).rejects.toThrow(/名称/);

    expect(await repo.getPrefs(U)).toBeNull();
    await repo.setPrefs(U, { favorites: ['overview'] });
    await repo.setPrefs(U, { favorites: ['region', 'overview'] });
    expect(await repo.getPrefs(U)).toEqual({ favorites: ['region', 'overview'] });
    await expect(repo.setPrefs(U, { favorites: 'x' } as never)).rejects.toThrow(/偏好/);
    await repo.setPrefs(U, { favorites: ['region'], theme: 'dark' });
    expect(await repo.getPrefs(U)).toEqual({ favorites: ['region'], theme: 'dark' });
    await expect(repo.setPrefs(U, { favorites: [], theme: 'blue' } as never)).rejects.toThrow(/auto、light、dark/);

    const audit = await repo.audit();
    expect(audit.map(a => [a.revision, a.user, a.command])).toEqual([[2, '张三', 'delete_dashboard'], [1, '系统', 'seed']]);
    expect(audit[0].docs).toEqual(['dashboard:product', 'published:product', 'menu:main']);
    expect((await repo.audit(10, 2)).map(a => a.revision)).toEqual([1]);
  });

  test('写进文件的配置重启后还在；并发提交串行执行、只有一个成功', async () => {
    const file = join(dir, 'anbi.db');
    const a = await createRepo(openSqlite(file));
    await a.seed(seedConfig);
    const body = (t: string) => ({ ...clone(seedConfig.dashboards.region), title: t });
    const rs = await Promise.allSettled([1, 2, 3].map(i => a.commit(U, [{ kind: 'dashboard', id: 'region', body: body(`区域 ${i}`), base: 1 }], {})));
    expect(rs.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(rs.filter(r => r.status === 'rejected' && r.reason instanceof ConflictError)).toHaveLength(2);
    await a.db.close();

    const b = await createRepo(openSqlite(file));
    expect(await b.seed(seedConfig)).toBe(false);
    const s = await b.load();
    expect(s.revision).toBe(2);
    expect(s.config.dashboards.region.title).toMatch(/^区域 [123]$/);
    await b.db.close();
  });

  test.each(['lb', 'dcbi'])('改名前的 %s_* 表启动时自动改成 anbi_*，数据还在', async old => {
    const file = join(dir, `old-${old}.db`);
    const a = await createRepo(openSqlite(file));
    await a.seed(seedConfig);
    for (const t of ['doc', 'doc_version', 'commit', 'release', 'pref']) await a.db.exec(`ALTER TABLE anbi_${t} RENAME TO ${old}_${t}`);
    await a.db.close();

    const b = await createRepo(openSqlite(file));
    expect(await b.seed(seedConfig)).toBe(false);
    expect((await b.load()).revision).toBe(1);
    expect(await b.db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? ESCAPE '\\'", [`${old}\\_%`])).toEqual([]);
    await b.db.close();
  });

  test('建表语句（DBA 手工建表用）', () => {
    expect(schemaSql('mysql')).toMatch(/CREATE TABLE IF NOT EXISTS anbi_doc_version[\s\S]+utf8mb4/);
    expect(schemaSql('sqlite')).toMatch(/anbi_commit/);
  });
});

test('没登录：只有健康检查能用，其他接口都是 401', async () => {
  const repo = await createRepo(openSqlite(':memory:'));
  await repo.seed(seedConfig);
  const api = createApi({ repo, data: createDataService(repo, { execute: async () => [] }), auth: () => null });
  const server = createServer((req, res) => void api(req, res, (req.url ?? '/').slice(4)));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  try {
    expect(await (await fetch(`${at}/health`)).json()).toMatchObject({ ok: true, revision: 1 });
    for (const [method, path] of [['GET', '/me'], ['GET', '/config'], ['GET', '/config/events'], ['POST', '/data/query'], ['POST', '/mcp'], ['POST', '/tools/list_datasets']]) {
      const res = await fetch(at + path, { method });
      expect([path, res.status]).toEqual([path, 401]);
      expect((await res.json()).message).toBe('请先登录');
    }
  } finally {
    api.close();
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    await repo.db.close();
  }
});

describe('HTTP 接口', () => {
  let server: Server, base = '', app: Awaited<ReturnType<typeof createDemoApp>>;
  const engines: Engine[] = [];
  beforeAll(async () => {
    app = await createDemoApp({ latency: 0 });
    server = createServer((req, res) => {
      const url = req.url ?? '/';
      if (url.startsWith('/api/')) return void app.api(req, res, url.slice(4));
      res.writeHead(404).end();
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  afterAll(async () => {
    engines.forEach(e => e.dispose());
    app.api.close();
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    await app.repo.db.close();
  });

  async function call(method: string, path: string, body?: unknown, user = 'demo', headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      method, headers: { 'x-anbi-user': user, ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  }
  let rpcId = 0;
  const rpc = async (method: string, params: unknown = {}, o: { user?: string; sid?: string; origin?: string } = {}) => {
    const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: ++rpcId, method, params }, o.user, { accept: 'application/json, text/event-stream', ...(o.sid && { 'mcp-session-id': o.sid }), ...(o.origin && { origin: o.origin }) });
    return { ...r, rpc: r.body };
  };
  const tool = async (name: string, args: unknown, o: { user?: string; sid?: string } = {}) => {
    const r = await rpc('tools/call', { name, arguments: args }, o);
    const c = r.rpc.result;
    return { isError: c.isError as boolean, text: c.content[0].text as string, json: () => JSON.parse(c.content[0].text) };
  };
  async function browser(user: string) {
    const headers = () => ({ 'x-anbi-user': user });
    const me = (await call('GET', '/me', undefined, user)).body;
    const e = await createEngine({ store: createHttpStore({ baseUrl: base, headers }), source: createHttpSource({ baseUrl: `${base}/data`, headers }), user: me.user, canEdit: me.canEdit, settings: me.settings });
    engines.push(e);
    return e;
  }
  const until = async (ok: () => boolean, ms = 3000) => {
    const t = Date.now();
    while (!ok()) { if (Date.now() - t > ms) throw new Error('等待超时'); await new Promise(r => setTimeout(r, 20)); }
  };

  test('健康检查、当前用户、错误码', async () => {
    expect((await call('GET', '/health')).body).toMatchObject({ ok: true, revision: 1 });
    expect((await call('GET', '/me', undefined, 'viewer')).body).toMatchObject({ user: { id: 'viewer' }, canEdit: false, canAi: true });
    expect((await call('GET', '/me', undefined, 'analyst')).body).toMatchObject({ canEdit: true, settings: { trendColor: 'cn' } });
    expect(await call('POST', '/config/commit', '{bad', 'demo')).toMatchObject({ status: 400, body: { message: /JSON/ } });
    expect((await call('GET', '/nope')).status).toBe(404);
    expect((await call('POST', '/config/commit', { changes: [{ kind: 'dashboard', id: 'x', body: null, base: 0 }] }, 'viewer')).status).toBe(403);
    expect((await call('POST', '/data/table', { name: 'demo.ads_sales_order_d' }, 'viewer')).status).toBe(403);
    expect((await call('POST', '/config/commit', 'x'.repeat(2.1 * 1024 * 1024))).status).toBe(413);
    // 只读用户能看、能查数、能存自己的收藏
    expect((await call('GET', '/config', undefined, 'viewer')).body.config.dashboards.overview.title).toBe('经营总览');
    expect((await call('POST', '/data/query', { dataset: 'sales', dims: ['area'], measures: ['amount'], filters: [], range: { from: '2025-01-01', to: '2025-12-31' } }, 'viewer')).body.rows).toHaveLength(7);
    expect((await call('POST', '/data/query', { dataset: 'sales', dims: ['area'], measures: ['amount'], filters: [] }, 'viewer'))).toMatchObject({ status: 400, body: { message: '日期区间不正确' } });
    expect((await call('PUT', '/prefs', { favorites: ['region'] }, 'viewer')).status).toBe(200);
    expect((await call('GET', '/prefs', undefined, 'viewer')).body).toEqual({ prefs: { favorites: ['region'] } });
    expect((await call('PUT', '/prefs', { favorites: ['region'], theme: 'dark' }, 'viewer')).status).toBe(200);
    expect((await call('GET', '/prefs', undefined, 'viewer')).body).toEqual({ prefs: { favorites: ['region'], theme: 'dark' } });
  });

  test('提交：冲突 409 带上是谁改的；不合法 422', async () => {
    const snap = (await call('GET', '/config')).body, base0 = snap.meta['dashboard:product'].version;
    const body = { ...snap.config.dashboards.product, title: '产品（小王）' };
    expect((await call('POST', '/config/commit', { changes: [{ kind: 'dashboard', id: 'product', body, base: base0 }], meta: { text: '改标题' } }, 'analyst')).status).toBe(200);
    const c = await call('POST', '/config/commit', { changes: [{ kind: 'dashboard', id: 'product', body, base: base0 }] });
    expect(c).toMatchObject({ status: 409, body: { docs: [{ key: 'dashboard:product', by: '分析师小王' }] } });
    const bad = await call('POST', '/config/commit', { changes: [{ kind: 'dashboard', id: 'product', body: { ...body, dataset: 'nope' }, base: base0 + 1 }] });
    expect(bad.status).toBe(422);
    expect((await call('GET', '/config/history?key=dashboard:product')).body.items[0]).toMatchObject({ by: '分析师小王', text: '改标题' });
  });

  test('两个浏览器：一边改，另一边通过推送实时看到', async () => {
    const a = await browser('demo'), b = await browser('analyst');
    await b.openBoard('region');
    await b.run('set_layout', { edit: true });
    const synced: unknown[] = [];
    b.on((t, d) => { if (t === 'synced') synced.push(d); });
    await a.openBoard('region');
    const w = a.board().widgets[0];
    await a.run('update_widget', { widget: w.id, patch: { title: '各区域销售额（实时）' } });
    await a.whenSaved();
    expect(a.saveState).toBe('idle');
    await until(() => b.widget(w.id).title === '各区域销售额（实时）');
    expect(synced.at(-1)).toMatchObject({ keys: ['dashboard:region'], by: ['示例用户'] });
    // 查数走服务端查询接口
    const x = await b.widgetData(b.widget(w.id));
    expect(x.rows.length).toBeGreaterThan(0);
    expect(x.sql).toMatch(/FROM demo\.ads_sales_order_d/);
    // 只读用户的界面：修改被拒绝
    const v = await browser('viewer');
    await expect(v.run('update_dashboard', { dashboard: 'region', title: 'x' })).rejects.toMatchObject({ status: 403 });
  });

  test('MCP：AI 连上服务，从零建目录、看板、组件，调试后浏览器里立刻看到', async () => {
    const watcher = await browser('analyst');
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.rpc.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'anbi' }, capabilities: { tools: {} } });
    expect(init.rpc.result.instructions).toMatch(/list_datasets[\s\S]+check_dashboard/);
    const sid = init.headers.get('mcp-session-id')!;
    expect(sid).toMatch(/^[0-9a-f-]{36}$/);
    expect((await call('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, 'demo', { 'mcp-session-id': sid })).status).toBe(202);

    const list = (await rpc('tools/list', {}, { sid })).rpc.result.tools as { name: string; annotations: Record<string, boolean> }[];
    const names = list.map(t => t.name);
    expect(names).toEqual(expect.arrayContaining(['list_datasets', 'describe_data', 'describe_widget', 'create_folder', 'create_dashboard', 'add_widget', 'update_widget', 'check_dashboard', 'fix_dashboard', 'reconcile', 'save_dataset', 'restore_version', 'run_command']));
    expect(names.some(n => ['show_widget', 'export_widget', 'set_layout'].includes(n))).toBe(false);
    expect(list.find(t => t.name === 'query_data')!.annotations).toMatchObject({ readOnlyHint: true });
    expect(list.find(t => t.name === 'publish_dashboard')!.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });

    expect((await tool('list_datasets', {}, { sid })).text).toMatch(/sales/);
    const f = await tool('create_folder', { id: 'ops', title: '运营专题' }, { sid });
    expect(f.isError).toBe(false);
    const d = await tool('create_dashboard', { id: 'channel', title: '渠道分析', dataset: 'sales', folder: 'ops', controls: ['date', 'channel'] }, { sid });
    expect(d.json()).toMatchObject({ dashboard: 'channel' });
    expect((await tool('add_widget', { widget: { id: 'kpi', type: 'kpi', title: '核心指标', w: 12, dims: [], measures: ['amount', 'profit', 'rate'] } }, { sid })).isError).toBe(false);
    expect((await tool('add_widget', { widget: { id: 'bych', type: 'bar', title: '各渠道销售额', w: 12, dims: ['channel'], measures: ['amount'] } }, { sid })).isError).toBe(false);
    expect((await tool('update_widget', { widget: 'bych', patch: { tips: ['profit', 'rate'] } }, { sid })).isError).toBe(false);
    // 不合法的修改：返回 isError 和原因，配置不变
    const bad = await tool('update_widget', { widget: 'bych', patch: { tips: ['amount'] } }, { sid });
    expect(bad).toMatchObject({ isError: true });
    expect(bad.text).toMatch(/提示|重复/);

    const check = (await tool('check_dashboard', {}, { sid })).json();
    expect(check.widgets).toMatchObject([{ id: 'kpi', ok: true }, { id: 'bych', ok: true, rows: 4 }]);
    expect(check.layout).toBeUndefined();

    // 浏览器里实时出现，不用发布
    await until(() => watcher.conf.dashboards.channel?.widgets.length === 2);
    expect(watcher.conf.menu.find(g => g.id === 'ops')?.items).toEqual(['channel']);
    expect(watcher.conf.dashboards.channel.widgets[1].tips).toEqual(['profit', 'rate']);
    const audit = (await call('GET', '/config/audit?limit=4')).body.items;
    expect(audit.map((x: { actor: string; command: string }) => [x.actor, x.command])).toEqual([['ai', 'update_widget'], ['ai', 'add_widget'], ['ai', 'add_widget'], ['ai', 'create_dashboard']]);

    // 历史与回滚
    const versions = (await tool('list_versions', { kind: 'dashboard', id: 'channel' }, { sid })).json();
    expect(JSON.stringify(versions)).toMatch(/提示信息|tips/);
    expect((await tool('restore_version', { kind: 'dashboard', id: 'channel', version: 2 }, { sid })).isError).toBe(false);
    await until(() => watcher.conf.dashboards.channel?.widgets.length === 1);

    expect((await rpc('nope/method', {}, { sid })).rpc.error).toMatchObject({ code: -32601 });
    expect((await rpc('tools/call', { name: 'no_such_tool', arguments: {} }, { sid })).rpc.error).toMatchObject({ code: -32602 });
    expect((await rpc('ping', {}, { sid })).rpc.result).toEqual({});
    expect((await rpc('tools/list', {}, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await call('DELETE', '/mcp', undefined, 'demo', { 'mcp-session-id': sid })).status).toBe(200);
  });

  test('MCP：只读用户只拿到查看类工具，调用修改类工具被拒绝', async () => {
    const list = (await rpc('tools/list', {}, { user: 'viewer' })).rpc.result.tools as { name: string }[];
    expect(list.some(t => t.name === 'create_dashboard')).toBe(false);
    expect(list.some(t => t.name === 'query_data')).toBe(true);
    const r = await tool('create_folder', { title: '偷偷建' }, { user: 'viewer' });
    expect(r).toMatchObject({ isError: true });
    expect(r.text).toMatch(/权限/);
  });

  test('命令接口：脚本用 REST 调同一批命令，会话可以续用', async () => {
    const tools = (await call('GET', '/tools')).body.tools as { name: string }[];
    expect(tools.length).toBeGreaterThan(30);
    const q = await call('POST', '/tools/query_data', { dims: ['area'], measures: ['amount', 'rate'], sort: 'amount', limit: 3 }, 'demo', { 'x-anbi-session': 'job-1' });
    expect(q.status).toBe(200);
    expect(q.headers.get('x-anbi-session')).toBe('job-1');
    expect(q.body.result.rows).toHaveLength(3);
    expect((await call('POST', '/tools/open_dashboard', { dashboard: 'region' }, 'demo', { 'x-anbi-session': 'job-1' })).status).toBe(200);
    expect((await call('POST', '/tools/get_state', {}, 'demo', { 'x-anbi-session': 'job-1' })).body.result.dashboard.id).toBe('region');
    // 别人的会话不能用
    expect((await call('POST', '/tools/get_state', {}, 'analyst', { 'x-anbi-session': 'job-1' })).status).toBe(403);
    expect((await call('POST', '/tools/no_such', {})).status).toBe(404);
    expect((await call('POST', '/tools/query_data', { measures: ['nope'] })).body.message).toMatch(/nope/);
  });

  test('工具接入：工具定义直接给出两家函数调用的格式；OpenAPI 文档可以一键导入 Agent 平台', async () => {
    const a = (await call('GET', '/tools?format=anthropic')).body.tools, o = (await call('GET', '/tools?format=openai')).body.tools;
    const qa = a.find((t: any) => t.name === 'query_data'), qo = o.find((t: any) => t.function.name === 'query_data');
    expect(qa.input_schema).toMatchObject({ type: 'object', properties: { measures: { type: 'array' } } });
    expect(qo).toMatchObject({ type: 'function', function: { parameters: qa.input_schema } });
    expect((await call('GET', '/tools?format=xml')).status).toBe(400);
    expect((await call('GET', '/tools')).body.guide).toMatch(/ANBI/);

    const doc = (await call('GET', '/openapi.json')).body;
    expect(doc.openapi).toBe('3.0.3');
    expect(doc.info.description).toContain('check_dashboard');
    expect(doc.servers[0].url).toBe(base);
    expect(doc.paths['/tools/query_data'].post).toMatchObject({ operationId: 'query_data', summary: '查询数据', requestBody: { content: { 'application/json': { schema: qa.input_schema } } } });
    expect(doc.paths['/tools/add_widget']).toBeTruthy();
    // 只读用户的文档里没有修改类命令；反向代理后的地址按转发头推算
    const v = (await call('GET', '/openapi.json', undefined, 'viewer', { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'bi.example.com' })).body;
    expect(v.paths['/tools/add_widget']).toBeUndefined();
    expect(v.servers[0].url).toBe('https://bi.example.com/api');
    // 按文档调一个命令
    const r = await fetch(`${doc.servers[0].url}/tools/list_datasets`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-anbi-user': 'viewer' }, body: '{}' });
    expect((await r.json()).result.map((d: any) => d.id)).toContain('sales');
    // 没配置模型时页面用演示助手，模型转发返回 404
    expect((await call('GET', '/me')).body.assistant).toBeNull();
    expect((await call('POST', '/llm/v1/messages', {})).status).toBe(404);
    // 没配置模型时也没有服务端问数
    expect((await rpc('tools/list')).rpc.result.tools.some((t: any) => t.name === 'ask')).toBe(false);
    expect((await call('POST', '/tools/ask', { question: 'x' })).status).toBe(404);
  });

  test('分享：浏览器和 AI 都能分享，链接是完整的页面地址；只读用户也能分享；过期 410，内容删了 404', async () => {
    const page = base.replace(/api$/, '');
    // 浏览器：页面上点“分享”，走 POST /shares
    const e = await browser('viewer');
    await e.run('set_query', { filters: [{ field: 'area', values: ['华南'] }] });
    const r = await e.run('share', { widget: 'trend', expires_days: 30 }, 'user');
    expect(r.url).toBe(`${page}?s=${r.id}`);
    expect(r.id).toMatch(/^[\w-]{16}$/);
    const o = await call('GET', `/shares/${r.id}`, undefined, 'analyst');
    expect(o.status).toBe(200);
    expect(o.body.share).toMatchObject({ board: 'overview', widget: 'trend', by: '只读访客', filters: [{ field: 'area', values: ['华南'] }] });
    expect(o.body.dashboard.widgets.map((w: any) => w.id)).toEqual(['trend']);
    expect(Object.keys(o.body.datasets)).toEqual(['sales']);
    expect(Date.parse(o.body.share.expiresAt) - Date.now()).toBeGreaterThan(29 * 86_400_000);
    // 服务端再校验一次，不信任客户端
    expect((await call('POST', '/shares', { body: { title: 'x', board: 'nope', range: { preset: 'year' }, filters: [] } })).status).toBe(400);
    expect((await call('POST', '/shares', { body: { title: 'x', board: 'overview', range: { preset: 'year' }, filters: [] }, expiresDays: 0 })).status).toBe(400);
    expect((await call('GET', '/shares/nope')).status).toBe(404);
    // AI（MCP）：反向代理后面也给出对外的页面地址
    const m = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'share', arguments: { title: '华东各省', dataset: 'sales', charts: [{ type: 'rank', title: '各省销售额', dims: ['province'], measures: ['amount'] }], filters: [{ field: 'area', values: ['华东'] }] } } },
      'demo', { accept: 'application/json, text/event-stream', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'bi.example.com' });
    const sr = JSON.parse(m.body.result.content[0].text);
    expect(sr.url).toBe(`https://bi.example.com/?s=${sr.id}`);
    expect(sr.embed).toContain(`src="https://bi.example.com/?s=${sr.id}&amp;embed=1"`);
    expect((await call('GET', `/shares/${sr.id}`)).body.dashboard.widgets[0]).toMatchObject({ type: 'rank', dims: ['province'] });
    // 过期
    await app.repo.db.run('UPDATE anbi_share SET expires_at = ? WHERE id = ?', ['2000-01-01T00:00:00.000Z', r.id]);
    const x = await call('GET', `/shares/${r.id}`);
    expect(x.status).toBe(410);
    expect(x.body.message).toMatch(/已过期/);
  });
});

describe('StarRocks 取数', () => {
  function fake(o: { fail?: string } = {}) {
    const log: string[] = [];
    let open = 0, peak = 0;
    const connect = async () => {
      peak = Math.max(peak, ++open);
      return {
        query: async (sql: string) => { log.push(sql); await new Promise(r => setTimeout(r, 2)); if (o.fail && sql.includes(o.fail)) throw new Error('SR 拒绝'); return [[{ amount: 1 }], []]; },
        destroy: () => { open--; }
      };
    };
    return { log, connect, open: () => open, peak: () => peak };
  }

  test('服务账号连接：先切换到当前用户再查，用完断开，不复用连接', async () => {
    const f = fake(), run = starrocks({ connect: f.connect, runAs: u => u.id });
    expect(await run('SELECT 1', { user: U })).toEqual([{ amount: 1 }]);
    expect(f.log).toEqual(["EXECUTE AS 'u1' WITH NO REVERT", 'SELECT 1']);
    expect(f.open()).toBe(0);
  });

  test('没有对应账号、账号带特殊字符、切换失败：都不会用服务账号的身份去查', async () => {
    const f = fake(), bad = (id: string) => starrocks({ connect: f.connect, runAs: () => id })('SELECT 1', { user: U });
    for (const id of ['', "a' WITH", 'a b']) await expect(bad(id)).rejects.toThrow(/没有对应的 StarRocks 账号/);
    expect(f.log).toEqual([]);
    const g = fake({ fail: 'EXECUTE AS' });
    await expect(starrocks({ connect: g.connect, runAs: u => u.id })('SELECT 1', { user: U })).rejects.toThrow('SR 拒绝');
    expect(g.log).toHaveLength(1);
    expect(g.open()).toBe(0);
  });

  test('同时执行的查询数有上限，出错后排队的查询继续执行', async () => {
    const f = fake({ fail: 'BAD' }), run = starrocks({ connect: f.connect, concurrency: 2 });
    const r = await Promise.allSettled(['SELECT 1', 'BAD', 'SELECT 2', 'BAD', 'SELECT 3', 'SELECT 4'].map(s => run(s, { user: U })));
    expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(4);
    expect(f.peak()).toBe(2);
    expect(f.open()).toBe(0);
  });
});

test('页面助手接模型：服务端转发到上游，真 Key 只在服务端，流式结果原样返回', async () => {
  const got: { url?: string; headers?: Record<string, unknown>; body?: string }[] = [];
  const upstream = createServer((req, res) => {
    let b = '';
    req.on('data', c => (b += c));
    req.on('end', () => {
      got.push({ url: req.url, headers: req.headers, body: b });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_1' });
      res.write('event: message_start\ndata: {"type":"message_start"}\n\n');
      setTimeout(() => res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n'), 20);
    });
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const app = await createDemoApp({ latency: 0, llm: { protocol: 'anthropic', upstream: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/`, apiKey: 'sk-server', model: 'claude-opus-5-5' } });
  const server = createServer((req, res) => void app.api(req, res, (req.url ?? '/').slice(4)));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  try {
    const me = await (await fetch(`${base}/me`)).json();
    expect(me.assistant).toEqual({ protocol: 'anthropic', path: '/llm', model: 'claude-opus-5-5', fallbacks: true });
    // 另一种格式的地址不转发
    expect((await fetch(`${base}/llm/chat/completions`, { method: 'POST', body: '{}' })).status).toBe(404);
    const body = JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 10, stream: true, messages: [{ role: 'user', content: '你好' }] });
    const res = await fetch(`${base}/llm/v1/messages?beta=true`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-api-key': 'via-gateway', 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('request-id')).toBe('req_1');
    expect(await res.text()).toBe('event: message_start\ndata: {"type":"message_start"}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
    expect(got[0]).toMatchObject({ url: '/v1/messages?beta=true', body, headers: { 'x-api-key': 'sk-server', 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' } });
    // 别的网站发来的请求不转发
    expect((await fetch(`${base}/llm/v1/messages`, { method: 'POST', body, headers: { origin: 'https://evil.example.com' } })).status).toBe(403);
    expect(got).toHaveLength(1);
    // 上游连不上：502，提示里说明是模型服务的问题
    await new Promise(r => { upstream.closeAllConnections(); upstream.close(r); });
    const down = await fetch(`${base}/llm/v1/messages`, { method: 'POST', body });
    expect(down.status).toBe(502);
    expect((await down.json()).message).toMatch(/连不上模型服务/);
  } finally {
    app.api.close();
    server.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise(r => server.close(r)), new Promise(r => upstream.close(r))]);
    await app.repo.db.close();
  }
});

test('页面助手接 OpenAI 兼容模型（通义、DeepSeek、GLM 等）：转发到 <上游>/chat/completions，Key 以 Bearer 发送', async () => {
  const got: { url?: string; headers?: Record<string, unknown>; body?: string }[] = [];
  const upstream = createServer((req, res) => {
    let b = '';
    req.on('data', c => (b += c));
    req.on('end', () => {
      got.push({ url: req.url, headers: req.headers, body: b });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': 'r-9' });
      res.write('data: {"choices":[{"index":0,"delta":{"content":"你好"}}]}\n\n');
      setTimeout(() => res.end('data: [DONE]\n\n'), 20);
    });
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const app = await createDemoApp({ latency: 0, llm: { protocol: 'openai', upstream: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/compatible-mode/v1/`, apiKey: 'sk-server', model: 'qwen-plus' } });
  const server = createServer((req, res) => void app.api(req, res, (req.url ?? '/').slice(4)));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  try {
    expect((await (await fetch(`${base}/me`)).json()).assistant).toEqual({ protocol: 'openai', path: '/llm', model: 'qwen-plus', fallbacks: false });
    const body = JSON.stringify({ model: 'qwen-plus', stream: true, messages: [{ role: 'user', content: '你好' }] });
    const res = await fetch(`${base}/llm/chat/completions`, { method: 'POST', body, headers: { 'content-type': 'application/json', authorization: 'Bearer from-browser' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('r-9');
    expect(await res.text()).toBe('data: {"choices":[{"index":0,"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n');
    // 浏览器带来的 Authorization 不转发，换成服务端的 Key
    expect(got[0]).toMatchObject({ url: '/compatible-mode/v1/chat/completions', body, headers: { authorization: 'Bearer sk-server' } });
    expect(got[0].headers!['x-api-key']).toBeUndefined();
    expect((await fetch(`${base}/llm/v1/messages`, { method: 'POST', body })).status).toBe(404);
    expect(got).toHaveLength(1);
  } finally {
    app.api.close();
    server.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise(r => server.close(r)), new Promise(r => upstream.close(r))]);
    await app.repo.db.close();
  }
});

test('环境变量配置模型：按地址判断接口格式，OpenAI 兼容必须写模型名', () => {
  expect(llmFromEnv({})).toBeUndefined();
  expect(llmFromEnv({ ANBI_LLM_URL: 'https://api.anthropic.com' })).toMatchObject({ protocol: 'anthropic', model: undefined, fallbacks: true });
  expect(llmFromEnv({ ANBI_LLM_URL: 'https://api.deepseek.com', ANBI_LLM_MODEL: 'deepseek-chat', ANBI_LLM_KEY: 'k' })).toMatchObject({ protocol: 'openai', model: 'deepseek-chat', apiKey: 'k' });
  expect(llmFromEnv({ ANBI_LLM_URL: 'https://gw.example.com', ANBI_LLM_PROTOCOL: 'anthropic', ANBI_LLM_FALLBACKS: 'off' })).toMatchObject({ protocol: 'anthropic', fallbacks: false });
  expect(() => llmFromEnv({ ANBI_LLM_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })).toThrow(/ANBI_LLM_MODEL/);
  expect(() => llmFromEnv({ ANBI_LLM_URL: 'https://gw.example.com', ANBI_LLM_PROTOCOL: 'gemini', ANBI_LLM_MODEL: 'x' })).toThrow(/openai 或 anthropic/);
});

test('服务端问数（MCP 的 ask）：我们的 AI 查数、生成结果页，返回结论和链接；只读；可以追问', async () => {
  // 假的 OpenAI 兼容模型：第一步查数，第二步生成结果页，第三步回答（带上结果页链接）
  const got: any[] = [];
  const sse = (res: import('node:http').ServerResponse, delta: object, finish: string) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`);
  };
  const call = (name: string, args: object) => ({ tool_calls: [{ index: 0, id: `c_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const upstream = createServer((req, res) => {
    let b = '';
    req.on('data', c => (b += c));
    req.on('end', () => {
      const body = JSON.parse(b), m = body.messages, last = m.at(-1);
      got.push({ auth: req.headers.authorization, body });
      if (last.role === 'user' && m.filter((x: any) => x.role === 'user').length > 1) return sse(res, { content: '华南今年 4,100 万左右。' }, 'stop');
      if (last.role === 'user') return sse(res, call('query_data', { dataset: 'sales', dims: ['province'], measures: ['amount'], filters: [{ field: 'area', values: ['华东'] }], sort: 'amount', limit: 5 }), 'tool_calls');
      if (m.at(-2).tool_calls[0].function.name === 'query_data')
        return sse(res, call('share', { title: '华东各省销售额', text: '浙江最高。', dataset: 'sales', filters: [{ field: 'area', values: ['华东'] }], charts: [{ type: 'rank', title: '各省销售额', dims: ['province'], measures: ['amount'] }] }), 'tool_calls');
      sse(res, { content: `浙江最高。\n查看图表：${JSON.parse(last.content).url}` }, 'stop');
    });
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
  const app = await createDemoApp({ latency: 0, llm: { protocol: 'openai', upstream: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`, apiKey: 'sk-server', model: 'qwen-plus', instructions: '销售额指 amount' } });
  const server = createServer((req, res) => void app.api(req, res, (req.url ?? '/').slice(4)));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const mcp = async (method: string, params: object, user = 'viewer') => (await (await fetch(`${base}/mcp`, {
    method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-anbi-user': user, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'bi.example.com' }
  })).json()).result;
  try {
    const tools = (await mcp('tools/list', {})).tools;
    expect(tools[0]).toMatchObject({ name: 'ask', title: '问数', annotations: { readOnlyHint: true } });

    const r = await mcp('tools/call', { name: 'ask', arguments: { question: '今年华东各省销售额怎么样', expires_days: 3 } });
    expect(r.isError).toBe(false);
    const s = r.structuredContent;
    expect(s.shares).toHaveLength(1);
    expect(s.shares[0]).toMatchObject({ title: '华东各省销售额', url: expect.stringMatching(/^https:\/\/bi\.example\.com\/\?s=[\w-]{16}$/) });
    expect(s.shares[0].embed).toContain('embed=1');
    expect(r.content[0].text).toBe(`浙江最高。\n查看图表：${s.shares[0].url}`);
    // 有效期由调用方指定（模型没传也按 3 天）
    expect(Date.parse(s.shares[0].expires_at) - Date.now()).toBeGreaterThan(2.9 * 86_400_000);
    const opened = await (await fetch(`${base}/shares/${s.shares[0].url.split('=')[1]}`, { headers: { 'x-anbi-user': 'analyst' } })).json();
    expect(opened.share).toMatchObject({ by: '只读访客', text: '浙江最高。', filters: [{ field: 'area', values: ['华东'] }] });

    // 发给模型的：服务端的 Key、问数用的提示词和业务口径、只读且没有界面专用的工具
    const first = got[0];
    expect(first.auth).toBe('Bearer sk-server');
    expect(first.body.model).toBe('qwen-plus');
    expect(first.body.messages[0].content).toContain('你在回答手机或其他系统里用户的数据问题');
    expect(first.body.messages[0].content).toContain('销售额指 amount');
    const names = first.body.tools.map((t: any) => t.function.name);
    expect(names).toEqual(expect.arrayContaining(['query_data', 'share', 'describe_data']));
    expect(names).not.toContain('add_widget');
    expect(names).not.toContain('export_widget');

    // 追问：同一个对话，历史还在；别人不能用这个对话
    const f = await mcp('tools/call', { name: 'ask', arguments: { question: '那华南呢', conversation: s.conversation } });
    expect(f.structuredContent).toMatchObject({ text: '华南今年 4,100 万左右。', conversation: s.conversation, shares: [] });
    expect(got.at(-1).body.messages.some((x: any) => x.role === 'user' && x.content.includes('今年华东各省销售额怎么样'))).toBe(true);
    const other = await mcp('tools/call', { name: 'ask', arguments: { question: '那华南呢', conversation: s.conversation } }, 'analyst');
    expect(other).toMatchObject({ isError: true, content: [{ text: '这个对话属于其他用户' }] });
    expect((await mcp('tools/call', { name: 'ask', arguments: {} })).isError).toBe(true);

    // REST 和 OpenAPI 也有 ask
    const doc = await (await fetch(`${base}/openapi.json`, { headers: { 'x-anbi-user': 'viewer' } })).json();
    expect(doc.paths['/tools/ask'].post.summary).toBe('问数');
    const rest = await (await fetch(`${base}/tools/ask`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-anbi-user': 'demo' }, body: JSON.stringify({ question: '今年华东各省销售额怎么样' }) })).json();
    expect(rest.result.shares[0].url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?s=/);
  } finally {
    app.api.close();
    server.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise(r => server.close(r)), new Promise(r => upstream.close(r))]);
    await app.repo.db.close();
  }
});
