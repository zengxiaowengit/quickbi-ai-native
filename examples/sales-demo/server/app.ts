// 示例服务端：配置库（SQLite 文件）+ 模拟数仓 + 演示用户。开发时由 Vite 挂在 /api 下，生产用 server/main.ts 启动。
// 生产接入时换掉三处：数据库（mysqlDb）、取数（execute 以当前用户身份查 StarRocks）、认证（从登录态取用户）。
// 可配置的环境变量见 .env.example（复制成 .env.local 即可生效）。
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Settings, User } from '@litebi/core';
import { createApi, createDataService, createRepo, openSqlite, type LlmProxy } from '@litebi/server';
import { createMockSource } from './mock-warehouse';
import { seedConfig } from './seed';

/** 演示用户：请求头 x-litebi-user 选择身份（页面地址加 ?user=viewer 试只读）。生产环境从登录态获取 */
export const USERS: Record<string, User & { edit: boolean }> = {
  demo: { id: 'demo', name: '示例用户', edit: true },
  analyst: { id: 'analyst', name: '分析师小王', edit: true },
  viewer: { id: 'viewer', name: '只读访客', edit: false }
};
export const settings: Partial<Settings> = { controls: ['date', 'area', 'type', 'channel', 'level'], trendColor: 'cn', defaultRange: 'year' };

/** 从环境变量读模型转发的配置；没有设置 LITEBI_LLM_URL 时不启用 */
export function llmFromEnv(env: Record<string, string | undefined> = process.env): LlmProxy | undefined {
  if (!env.LITEBI_LLM_URL) return undefined;
  return { upstream: env.LITEBI_LLM_URL, apiKey: env.LITEBI_LLM_KEY || undefined, model: env.LITEBI_LLM_MODEL || undefined, fallbacks: env.LITEBI_LLM_FALLBACKS !== 'off' };
}

export async function createDemoApp(o: { db?: string; latency?: number; llm?: LlmProxy | null } = {}) {
  const file = o.db ?? ':memory:';
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const repo = await createRepo(openSqlite(file));
  await repo.seed(seedConfig, '示例初始配置');
  const data = createDataService(repo, { source: () => mock });
  const mock = createMockSource(id => data.dataset(id), { latency: o.latency });
  const userOf = (req: IncomingMessage) => USERS[String(req.headers['x-litebi-user'] ?? '')] ?? USERS.demo;
  const api = createApi({
    repo, data, settings,
    llm: o.llm === null ? undefined : o.llm ?? llmFromEnv(), publicUrl: process.env.LITEBI_PUBLIC_URL || undefined,
    auth: req => { const u = userOf(req); return { id: u.id, name: u.name }; },
    authorize: (u, action) => action === 'ai' || USERS[u.id]?.edit !== false,
    onError: (e, req) => console.error(`[litebi] ${req.method} ${req.url}`, e)
  });
  return { api, repo, data, close: () => { api.close(); return repo.db.close(); } };
}
