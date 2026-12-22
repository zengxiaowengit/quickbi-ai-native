// 示例服务端：配置库（SQLite 文件）+ 模拟数仓 + 演示用户。开发时由 Vite 挂在 /api 下，生产用 server/main.ts 启动。
// 生产接入时换掉三处：数据库（mysqlDb）、取数（createStarRocks、数据网关、平台字典，写法见 docs/GETTING-STARTED.md）、认证（从登录态取用户）。
// 可配置的环境变量见 .env.example（复制成 .env.local 即可生效）。
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Settings, User } from '@anbi/core';
import { createApi, createAudit, createDataService, createGatewayMeta, createMenuAccess, createMetrics, createRepo, createScopeSource, memoryMenu, openSqlite, type LlmProxy } from '@anbi/server';
import { createMockGateway } from './mock-gateway';
import { createMockExecute, mockDict } from './mock-warehouse';
import { seedConfig } from './seed';
import { INSTRUCTIONS } from '../src/instructions';

/** 演示用户：请求头 x-anbi-user 选择身份（页面地址加 ?user=viewer 试只读）。生产环境从登录态获取 */
export const USERS: Record<string, User & { edit: boolean }> = {
  demo: { id: 'demo', name: '示例用户', edit: true },
  analyst: { id: 'analyst', name: '分析师小王', edit: true },
  viewer: { id: 'viewer', name: '只读访客', edit: false },
  /** 只能看华东大区和上海、江苏、浙江三个分公司 */
  east: { id: 'east', name: '华东负责人', edit: false },
  /** 还没有分配任何数据范围：查出来是 0 行 */
  newcomer: { id: 'newcomer', name: '新同事', edit: false },
  /** 只有一部分看板的菜单权限 */
  region: { id: 'region', name: '区域运营', edit: true },
  partner: { id: 'partner', name: '合作方', edit: false }
};
/** 按菜单控制能看哪些看板（生产环境来自公司的管理控制台）。没列出的人能看全部 */
const grants = () => ({ region: ['region'], partner: ['region'] });
export const settings: Partial<Settings> = { controls: ['date', 'area', 'type', 'channel', 'level'], trendColor: 'cn', defaultRange: 'year' };

/**
 * 从环境变量读模型转发的配置；没有设置 ANBI_LLM_URL 时不启用。
 * 接口格式不写时按地址判断：api.anthropic.com 用 anthropic，其余按 OpenAI 兼容（通义、DeepSeek、GLM、公司网关等）。
 */
export function llmFromEnv(env: Record<string, string | undefined> = process.env): LlmProxy | undefined {
  const url = env.ANBI_LLM_URL, p = env.ANBI_LLM_PROTOCOL, model = env.ANBI_LLM_MODEL || undefined;
  if (!url) return undefined;
  if (p && p !== 'openai' && p !== 'anthropic') throw new Error(`ANBI_LLM_PROTOCOL 只能是 openai 或 anthropic，现在是 ${p}`);
  const protocol: LlmProxy['protocol'] = p === 'openai' || p === 'anthropic' ? p : /anthropic\.com/.test(url) ? 'anthropic' : 'openai';
  if (protocol === 'openai' && !model) throw new Error('OpenAI 兼容接口要写模型名：设置 ANBI_LLM_MODEL，如 qwen-plus、deepseek-chat、glm-4.6');
  return { protocol, upstream: url, apiKey: env.ANBI_LLM_KEY || undefined, model, fallbacks: env.ANBI_LLM_FALLBACKS !== 'off', instructions: INSTRUCTIONS };
}

export async function createDemoApp(o: { db?: string; latency?: number; llm?: LlmProxy | null } = {}) {
  const file = o.db ?? ':memory:';
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const repo = await createRepo(openSqlite(file));
  await repo.seed(seedConfig, '示例初始配置');
  const onError = (e: unknown) => console.error('[anbi]', e), audit = createAudit({ db: repo.db, sharedAccount: 'anbi_public', onError, scope: (u, ds, board) => data.forUser(u).scope(ds, board) }), metrics = createMetrics(), menu = createMenuAccess(repo, memoryMenu(grants()), { onError });
  const execute = createMockExecute({ latency: o.latency }), meta = createGatewayMeta({ url: 'http://gateway.demo/mcp', token: u => u.id, fetch: createMockGateway() });
  const data = createDataService(repo, { execute, meta, dict: mockDict, scope: createScopeSource({ execute, meta }), onQuery: q => { audit.onQuery(q); metrics.onQuery(q); } });
  const userOf = (req: IncomingMessage) => USERS[String(req.headers['x-anbi-user'] ?? '')] ?? USERS.demo;
  const api = createApi({
    repo, data, settings, audit, metrics, visible: menu.visible,
    llm: o.llm === null ? undefined : o.llm ?? llmFromEnv(), publicUrl: process.env.ANBI_PUBLIC_URL || undefined,
    auth: req => { const u = userOf(req); return { id: u.id, name: u.name }; },
    // 合作方不能导出；其余没有单独规定的按默认：能编辑的人能发布、能设公共账号
    authorize: (u, action) => (action === 'ai' ? true : action === 'export' ? u.id !== 'partner' : action === 'edit' || action === 'admin' ? USERS[u.id]?.edit !== false : undefined),
    onError: (e, req, id) => console.error(`[anbi] ${id ?? ''} ${req?.method ?? ''} ${req?.url ?? ''}`, e)
  });
  return { api, repo, data, close: async () => { await api.close(); await menu.close(); await audit.close(); await repo.close(); } };
}
