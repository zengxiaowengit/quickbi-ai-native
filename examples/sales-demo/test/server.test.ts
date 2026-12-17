// 服务端：配置库（SQLite）、HTTP 接口、实时推送、MCP 和命令接口。起一个真实的 HTTP 服务，用浏览器同款的适配器和 MCP 报文去调。
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BIError, ConflictError, clone, createEngine, createHttpSource, createHttpStore, type Engine } from '@litebi/core';
import { createApi, createDataService, createRepo, openSqlite, schemaSql } from '@litebi/server';
import { createDemoApp } from '../server/app';
import { seedConfig } from '../server/seed';

const U = { id: 'u1', name: '张三' };

describe('配置库（SQLite）', () => {
  let dir = '';
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'litebi-')); });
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
    await repo.commit(U, [{ kind: 'dashboard', id: 'product', body: null, base: 1 }, { kind: 'menu', id: 'main', body: menu, base: 1 }], { command: 'delete_dashboard', text: '删除产品' });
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
    expect(audit[0].docs).toEqual(['dashboard:product', 'menu:main']);
    expect((await repo.audit(10, 2)).map(a => a.revision)).toEqual([1]);
  });

  test('写进文件的配置重启后还在；并发提交串行执行、只有一个成功', async () => {
    const file = join(dir, 'litebi.db');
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

  test('建表语句（DBA 手工建表用）', () => {
    expect(schemaSql('mysql')).toMatch(/CREATE TABLE IF NOT EXISTS lb_doc_version[\s\S]+utf8mb4/);
    expect(schemaSql('sqlite')).toMatch(/lb_commit/);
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
      method, headers: { 'x-litebi-user': user, ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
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
    const headers = () => ({ 'x-litebi-user': user });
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
    expect((await call('POST', '/data/columns', { table: 'demo.ads_sales_order_d' }, 'viewer')).status).toBe(403);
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
    expect(init.rpc.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'litebi' }, capabilities: { tools: {} } });
    expect(init.rpc.result.instructions).toMatch(/list_datasets[\s\S]+check_dashboard/);
    const sid = init.headers.get('mcp-session-id')!;
    expect(sid).toMatch(/^[0-9a-f-]{36}$/);
    expect((await call('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, 'demo', { 'mcp-session-id': sid })).status).toBe(202);

    const list = (await rpc('tools/list', {}, { sid })).rpc.result.tools as { name: string; annotations: Record<string, boolean> }[];
    const names = list.map(t => t.name);
    expect(names).toEqual(expect.arrayContaining(['list_datasets', 'describe_data', 'create_folder', 'create_dashboard', 'add_widget', 'update_widget', 'check_dashboard', 'save_dataset', 'list_versions', 'restore_version', 'create_release']));
    expect(names.some(n => ['show_widget', 'export_widget', 'set_layout'].includes(n))).toBe(false);
    expect(list.find(t => t.name === 'query_data')!.annotations).toMatchObject({ readOnlyHint: true });
    expect(list.find(t => t.name === 'delete_dashboard')!.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });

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
    const q = await call('POST', '/tools/query_data', { dims: ['area'], measures: ['amount', 'rate'], sort: 'amount', limit: 3 }, 'demo', { 'x-litebi-session': 'job-1' });
    expect(q.status).toBe(200);
    expect(q.headers.get('x-litebi-session')).toBe('job-1');
    expect(q.body.result.rows).toHaveLength(3);
    expect((await call('POST', '/tools/open_dashboard', { dashboard: 'region' }, 'demo', { 'x-litebi-session': 'job-1' })).status).toBe(200);
    expect((await call('POST', '/tools/get_state', {}, 'demo', { 'x-litebi-session': 'job-1' })).body.result.dashboard.id).toBe('region');
    // 别人的会话不能用
    expect((await call('POST', '/tools/get_state', {}, 'analyst', { 'x-litebi-session': 'job-1' })).status).toBe(403);
    expect((await call('POST', '/tools/no_such', {})).status).toBe(404);
    expect((await call('POST', '/tools/query_data', { measures: ['nope'] })).body.message).toMatch(/nope/);
  });
});
