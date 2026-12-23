// 正式运行的入口：静态页面、安全头、挂在子路径下、退出时不丢请求。
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { request } from 'node:http';
import { resolveSettings } from '@anbi/core';
import { createApi, createDataService, createHealth, createRepo, openSqlite, serve } from '../src';
import { cleanTemp, conf, execute, query, roles, tempDb } from './fixtures';

let root = '';
const closers: (() => Promise<unknown>)[] = [];
beforeAll(() => {
  const dir = dirname(tempDb());
  root = join(dir, 'dist');
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'index.html'), `<!DOCTYPE html><title>ANBI</title>${'<!-- 内容 -->'.repeat(100)}`);
  writeFileSync(join(root, 'assets/app-1a2b.js'), `console.log(1);${'//'.repeat(1000)}`);
  writeFileSync(join(root, 'logo.png'), 'png');
  writeFileSync(join(dir, 'secret.txt'), '不能读到');
});
afterEach(async () => { for (const f of closers.splice(0).reverse()) await f(); });
afterAll(cleanTemp);

async function start(o: Partial<Parameters<typeof serve>[0]> & { run?: typeof execute } = {}) {
  const repo = await createRepo(openSqlite(':memory:')), logs: string[] = [];
  await repo.seed(conf());
  const data = createDataService(repo, { execute: o.run ?? execute });
  const api = createApi({ repo, data, authorize: roles, health: createHealth({ checks: [{ id: 'db', title: '配置库', run: repo.ping }] }), auth: () => ({ id: 'li', name: 'li' }) });
  const s = await serve({ api, root, port: 0, drain: 0, log: m => logs.push(m), ...o }), at = `http://127.0.0.1:${s.port}`;
  closers.push(async () => { await s.stop(); await api.close(); await repo.close(); });
  return { ...s, at, logs, get: (path: string, init?: RequestInit) => fetch(at + path, { redirect: 'manual', ...init }) };
}
/** 不让客户端替我们整理地址里的 .. */
const raw = (port: number, path: string) => new Promise<number>((ok, no) => { request({ host: '127.0.0.1', port, path }, r => { r.resume(); ok(r.statusCode!); }).on('error', no).end(); });

describe('页面文件', () => {
  test('首页、带哈希的文件、没有的文件', async () => {
    const s = await start(), home = await s.get('/'), js = await s.get('/assets/app-1a2b.js');
    expect([home.status, home.headers.get('content-type'), home.headers.get('cache-control')]).toEqual([200, 'text/html; charset=utf-8', 'no-cache']);
    expect([js.headers.get('content-type'), js.headers.get('cache-control'), js.headers.get('content-encoding'), js.headers.get('vary')]).toEqual(['text/javascript; charset=utf-8', 'public, max-age=31536000, immutable', 'gzip', 'accept-encoding']);
    expect(await js.text()).toMatch(/^console\.log\(1\);/);
    expect((await s.get('/assets/app-1a2b.js', { headers: { 'accept-encoding': 'identity' } })).headers.get('content-encoding')).toBeNull();
    expect([(await s.get('/logo.png')).headers.get('content-type'), (await s.get('/assets/old-9f.js')).status, (await s.get('/board/one')).headers.get('content-type')]).toEqual(['image/png', 404, 'text/html; charset=utf-8']);
    const head = await s.get('/', { method: 'HEAD' });
    expect([head.status, Number(head.headers.get('content-length')) > 0, await head.text()]).toEqual([200, true, '']);
    expect([(await s.get('/', { method: 'POST' })).status, await raw(s.port, '/%zz')]).toEqual([405, 400]);
  });
  test('读不到页面目录外面的文件', async () => {
    const s = await start();
    for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/..%2fsecret.txt']) expect([403, 404]).toContain(await raw(s.port, p));
  });
  test('安全头：脚本只认自己的，能嵌的外部网页和能嵌本页的站点按配置来', async () => {
    const s = await start({ settings: () => resolveSettings({ embedHosts: ['wiki.example.com'], frameHosts: ['oa.example.com'] }) }), csp = (await s.get('/')).headers.get('content-security-policy')!;
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("frame-src 'self' blob: https://wiki.example.com http://wiki.example.com;");
    expect(csp).toContain("frame-ancestors 'self' https://oa.example.com");
    expect((await s.get('/')).headers.get('x-content-type-options')).toBe('nosniff');
    expect((await (await start()).get('/')).headers.get('content-security-policy')).toMatch(/frame-ancestors 'self'$/);
  });
  test('挂在子路径下：页面和接口都在这个路径里，外面的一律没有', async () => {
    const s = await start({ base: '/anbi/' }), go = await s.get('/anbi');
    expect([go.status, go.headers.get('location')]).toEqual([301, '/anbi/']);
    expect([(await s.get('/anbi/')).status, (await s.get('/anbi/assets/app-1a2b.js')).status, (await s.get('/anbi/api/health')).status]).toEqual([200, 200, 200]);
    expect([(await s.get('/')).status, (await s.get('/api/health')).status, (await s.get('/anbix/')).status]).toEqual([404, 404, 404]);
    // 探针除外：直接连副本，不用知道路径
    expect([(await s.get('/health')).status, (await (await s.get('/ready')).json()).status]).toEqual([200, 'ok']);
  });
});

describe('退出', () => {
  test('先让 /ready 不可用，再停收；在途的查询做完才算退出；实时推送马上断开', async () => {
    let finish: (() => void) | undefined;
    const s = await start({ drain: 60, run: async sql => { if (/SUM|GROUP/i.test(sql)) await new Promise<void>(r => { finish = r; }); return execute(sql); } });
    const live = await s.get('/api/config/events'), running = s.get('/api/data/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(query('a')) });
    await expect.poll(() => !!finish).toBe(true);
    expect((await s.get('/api/ready')).status).toBe(200);
    let stopped = false;
    const stop = s.stop().then(() => { stopped = true; });
    // 还没停收：照常回答，只是说自己要退出了
    expect((await s.get('/api/ready')).status).toBe(503);
    await expect(live.text()).resolves.toEqual(expect.any(String));
    await expect(s.get('/api/health')).rejects.toThrow();
    expect(stopped).toBe(false);
    finish!();
    expect([(await running).status, await stop, stopped]).toEqual([200, undefined, true]);
  });
  test('有请求一直不结束时，到点就断开', async () => {
    const s = await start({ grace: 50, run: async sql => (/SUM|GROUP/i.test(sql) ? new Promise(() => {}) : execute(sql)) });
    const stuck = s.get('/api/data/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(query('a')) }).then(() => 'ok', () => '断开');
    await new Promise(r => setTimeout(r, 30));
    await s.stop();
    expect([await stuck, s.logs.at(-1)]).toEqual(['断开', '还有请求没做完，不等了']);
  });
});
