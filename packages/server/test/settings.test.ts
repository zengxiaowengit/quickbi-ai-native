// 系统设置在服务端：谁能改、改了不重启就生效、别的副本跟上、看的人也拿得到。
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import { cleanTemp, query, replica, tempDb } from './fixtures';

const closers: (() => Promise<unknown>)[] = [];
const open = async (o: Parameters<typeof replica>[0] = {}) => { const a = await replica(o); closers.push(a.close); return a; };
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); });
afterAll(cleanTemp);
const change = (body: object, base = 0) => ({ changes: [{ kind: 'settings', id: 'main', body, base }] });

describe('谁能改', () => {
  test('只有管理员；能编辑看板的人用提交接口、工具接口都改不了', async () => {
    const a = await open();
    expect(await a.call('li', 'POST', '/config/commit', change({ brand: '甲' }))).toMatchObject({ status: 403, body: { message: '平台管理员才能改系统设置' } });
    await expect(a.tool('li', 'update_settings', { brand: '甲' })).rejects.toThrow(/管理/);
    expect((await a.call('li', 'GET', '/tools')).body.tools.map((t: { name: string }) => t.name).filter((n: string) => n.endsWith('_settings'))).toEqual([]);
    expect(await a.tool('admin', 'update_settings', { brand: '甲' })).toMatchObject({ changed: ['产品名：ANBI → 甲'] });
    expect((await a.call('wang', 'GET', '/config')).body.config.settings).toEqual({ brand: '甲' });
  });
  test('不对的值、别的编号存不进去', async () => {
    const a = await open();
    expect(await a.call('admin', 'POST', '/config/commit', change({ exportLimit: 1e9 }))).toMatchObject({ status: 422 });
    expect((await a.call('admin', 'POST', '/config/commit', { changes: [{ kind: 'settings', id: 'x', body: {}, base: 0 }] })).status).toBeGreaterThanOrEqual(400);
    expect(a.repo.settings().exportLimit).toBe(50_000);
  });
});

describe('不用重启', () => {
  test('导出上限、分享期限、MCP 的名称和业务说明，改完下一次请求就是新的', async () => {
    const a = await open(), rows = () => a.call('li', 'POST', '/data/detail', { ...query('a', { board: 'one' }), offset: 500, limit: 20 });
    expect((await rows()).status).toBe(200);
    await a.tool('admin', 'update_settings', { exportLimit: 500, shareDays: 7, brand: '数据看板', aiNotes: '客户权益指期末权益' });
    expect((await rows()).body.message).toMatch(/最多导出前 500 行/);
    const hi = (await a.call('li', 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } }, { accept: 'application/json' })).body.result;
    expect([hi.serverInfo.title, hi.instructions.endsWith('客户权益指期末权益')]).toEqual(['数据看板', true]);
    const body = { title: 'x', board: 'one', range: { from: '', to: '', preset: 'year' }, filters: [] };
    expect(await a.call('li', 'POST', '/shares', { body, expiresDays: 30 })).toMatchObject({ status: 400, body: { message: '分享链接最长有效 7 天，请改短一些' } });
    expect(Date.parse((await a.call('li', 'POST', '/shares', { body })).body.expiresAt)).toBeLessThan(Date.now() + 7.1 * 86_400_000);
  });
  test('别的副本跟上；登录时长、缓存这些也按新的', async () => {
    const file = tempDb(), a = await open({ file }), b = await open({ file });
    await a.tool('admin', 'update_settings', { cacheMinutes: 30, rateLimit: 100 });
    await vi.waitFor(() => expect(b.repo.settings()).toMatchObject({ cacheMinutes: 30, rateLimit: 100 }));
    const codes = await Promise.all(Array.from({ length: 101 }, async () => (await b.call('wang', 'GET', '/prefs')).status));
    expect(codes.filter(x => x === 429)).toHaveLength(1);
  });
  test('重启后还在', async () => {
    const file = tempDb(), a = await replica({ file });
    await a.tool('admin', 'update_settings', { brand: '数据看板' });
    await a.close();
    expect((await open({ file })).repo.settings().brand).toBe('数据看板');
  });
});
