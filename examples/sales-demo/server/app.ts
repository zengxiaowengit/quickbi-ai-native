// 示例服务端：配置库（SQLite 文件）+ 模拟数仓 + 演示用户。开发时由 Vite 挂在 /api 下，打包后用 server/main.ts 启动。
// 生产接入时换掉四处，写法见 production.ts：数据库、取数（StarRocks、权限表、数据网关、平台字典）、管理控制台、登录。
// 可配置的环境变量见 .env.example（复制成 .env.local 即可生效）。
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApi, createAudit, createDataService, createGatewayMeta, createMetrics, createRepo, createRoles, createRules, memoryRoles, openSqlite, parseServiceTokens, type LlmProxy } from '@anbi/server';
import { createMockGateway } from './mock-gateway';
import { createMockExecute, mockDict } from './mock-warehouse';
import { ACCOUNTS, MAIN_SPACE, PEOPLE, ROLES, USERS } from './people';
import { setup } from './setup';

/** 数据平台推表、中台读血缘和访问记录用的令牌。只在演示里写死 */
export const DEMO_TOKEN = 'demo-platform-token-0123456789abcdef';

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
  return { protocol, upstream: url, apiKey: env.ANBI_LLM_KEY || undefined, model, fallbacks: env.ANBI_LLM_FALLBACKS !== 'off' };
}

export async function createDemoApp(o: { db?: string; latency?: number; llm?: LlmProxy | null } = {}) {
  const file = o.db ?? ':memory:';
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const onError = (e: unknown) => console.error('[anbi]', e), repo = await createRepo(openSqlite(file), { space: MAIN_SPACE, onError });
  await setup(repo);
  const execute = createMockExecute({ latency: o.latency }), meta = createGatewayMeta({ url: 'http://gateway.demo/mcp', token: u => u.id, fetch: createMockGateway() });
  const { settings } = repo, audit = createAudit({ db: repo.db, settings, onError }), metrics = createMetrics();
  // 发布时会把看板登记到管理控制台。初始内容是直接写进配置库的，这里补登记一次
  const roles = createRoles(repo, memoryRoles(ROLES, PEOPLE), { onError });
  await roles.reconcile();
  const data = createDataService(repo, {
    execute, meta, dict: mockDict, settings, roles, rules: createRules({ read: sql => execute(sql), onError }),
    onQuery: q => { audit.onQuery(q); metrics.onQuery(q); }, onAccess: n => { audit.onAccess(n); metrics.onAccess(n); }
  });
  const api = createApi({
    repo, data, audit, metrics, accounts: ACCOUNTS, admin: u => u.id === 'demo', services: parseServiceTokens(`platform=${DEMO_TOKEN}@/spaces,/lineage,/access-log`),
    llm: o.llm === null ? undefined : o.llm ?? llmFromEnv(), publicUrl: process.env.ANBI_PUBLIC_URL || undefined,
    auth: req => USERS[String(req.headers['x-anbi-user'] ?? '')] ?? USERS.demo,
    onError: (e, req, id) => console.error(`[anbi] ${id ?? ''} ${req?.method ?? ''} ${req?.url ?? ''}`, e)
  });
  return { api, repo, data, close: async () => { await api.close(); roles.close(); await audit.close(); await repo.close(); } };
}
