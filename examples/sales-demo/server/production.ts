// 生产拼装：从环境变量接上 MySQL、StarRocks、数据网关、平台字典、公司 IAM、菜单、模型网关。变量说明见 deploy/env.example。
import { join } from 'node:path';
import type { Settings, User } from '@anbi/core';
import {
  bearerAuth, combineAuth, createApi, createAudit, createDataService, createGatewayMeta, createHealth, createLoginSessions, createMenuAccess, createMetrics, createHttpDict, createOidc, createRepo, createScopeSource, createStarRocks, fileCopy, httpMenu, jwksKeys, mysqlDb, parseServiceTokens, pemKey, tokenOf,
  type Action, type DataServiceOptions, type MysqlPoolLike, type StarRocksConnection
} from '@anbi/server';
import { llmFromEnv, settings as base } from './app';

type Env = Record<string, string | undefined>;
/** mysql2 只在生产镜像里安装，所以按名字动态加载。StarRocks 和配置库都用它连 */
interface Mysql2 { createPool(o: object): MysqlPoolLike; createConnection(o: object): Promise<StarRocksConnection> }

/** 读环境变量，缺的攒在一起报，不用改一个启动一次 */
export function reader(env: Env) {
  const missing: string[] = [], get = (k: string) => env[k]?.trim() || undefined;
  return {
    get, missing,
    must: (k: string, why: string) => get(k) ?? (missing.push(`${k}：${why}`), ''),
    list: (k: string) => (get(k) ?? '').split(/[\s,，]+/).filter(Boolean),
    num: (k: string, or: number) => { const v = get(k); if (v === undefined) return or; if (!/^\d+$/.test(v)) { missing.push(`${k}：应为数字，现在是 ${v}`); return or; } return Number(v); }
  };
}
type Reader = ReturnType<typeof reader>;

/** 页面地址和接口地址。ANBI_PUBLIC_URL 写页面地址（…/anbi/）或接口地址（…/anbi/api）都行 */
export function publicUrls(r: Reader) {
  const text = r.must('ANBI_PUBLIC_URL', '用户打开的地址，如 https://bi.example.com/anbi/');
  if (!text) return { page: 'https://localhost/', api: 'https://localhost/api', path: '/' };
  let u: URL;
  try { u = new URL(text); } catch { r.missing.push('ANBI_PUBLIC_URL：不是合法的地址'); u = new URL('https://localhost/'); }
  // 登录 Cookie 只在 https 下发送
  if (u.protocol !== 'https:' && u.hostname !== 'localhost') r.missing.push('ANBI_PUBLIC_URL：要用 https，登录信息不能明文传');
  const path = `${u.pathname.replace(/\/+$/, '').replace(/\/api$/, '')}/`;
  return { page: u.origin + path, api: `${u.origin}${path}api`, path };
}

/** 谁能做什么，按名单。* 表示所有登录的人 */
export function rolesFrom(r: Reader) {
  const on = (k: string) => { const xs = r.list(k); return xs.length ? (u: User) => xs.includes('*') || xs.includes(u.id) : undefined; };
  const admin = on('ANBI_ADMIN_USERS') ?? (() => false), edit = on('ANBI_EDITOR_USERS'), rules: Partial<Record<Action, ReturnType<typeof on>>> = { edit, publish: on('ANBI_PUBLISHER_USERS'), export: on('ANBI_EXPORT_USERS'), 'shared-account': on('ANBI_SHARED_ACCOUNT_USERS') };
  return { admin, authorize: (u: User, a: Action) => admin(u) || (a === 'admin' ? false : a === 'ai' ? true : a === 'edit' ? edit?.(u) ?? false : rules[a]?.(u)) };
}

/** 取数：StarRocks、数据网关、平台字典。先读环境变量，全部变量都对了再调用返回的函数去建 */
export function warehouse(r: Reader, connect: Mysql2['createConnection']) {
  const fe = r.must('ANBI_SR_HOST', 'StarRocks 全部 FE 的地址，如 fe1.example.com:9030,fe2.example.com:9030').split(/[\s,，]+/), shared = r.get('ANBI_SR_PUBLIC_USER'), applyUrl = r.get('ANBI_APPLY_URL'), roles = r.list('ANBI_SR_ROLES');
  const service = { user: r.must('ANBI_SR_SERVICE_USER', '用来切换到登录人身份的服务账号'), password: r.must('ANBI_SR_SERVICE_PASSWORD', '服务账号的密码') };
  const limits = { timeout: r.num('ANBI_SR_TIMEOUT', 60), concurrency: r.num('ANBI_SR_CONCURRENCY', 16), perUser: r.num('ANBI_SR_PER_USER', 4) };
  const gateway = r.get('ANBI_GATEWAY_URL'), own = r.get('ANBI_GATEWAY_TOKEN'), dictUrl = r.get('ANBI_DICT_URL'), dictKey = dictUrl && { appCode: r.must('ANBI_DICT_APP_CODE', '调平台字典用的应用编号'), secret: r.must('ANBI_DICT_SECRET', '调平台字典的签名密钥') }, dir = r.get('ANBI_COPY_DIR') ?? '.data/copy';
  return (onError: (e: unknown) => void) => {
    const sr = createStarRocks({ fe, connect, service, ...(shared && { platform: { user: shared, password: r.get('ANBI_SR_PUBLIC_PASSWORD') } }), ...(roles.length && { roles }), ...limits, applyUrl });
    const meta = gateway ? createGatewayMeta({ url: gateway, ...(own ? { as: 'service', token: () => own } : { token: tokenOf }), copy: fileCopy(join(dir, 'gateway')), onError }) : undefined;
    const dict = dictKey ? createHttpDict({ url: dictUrl!, ...dictKey, copy: fileCopy(join(dir, 'dict')), onError }) : undefined;
    return { sr, sharedAccount: shared, source: { execute: sr.execute, meta, dict, scope: createScopeSource({ execute: sr.execute, meta, applyUrl }) } satisfies DataServiceOptions };
  };
}

export async function createProductionApp(env: Env = process.env, driver?: Mysql2) {
  const r = reader(env), url = publicUrls(r), name = 'mysql2/promise', mysql = driver ?? ((await import(/* @vite-ignore */ name).catch(() => { throw new Error('没有安装 mysql2：生产镜像里要带上它（见 deploy/Dockerfile）'); })) as Mysql2);
  const db = { host: r.must('ANBI_MYSQL_HOST', '配置库的地址'), port: r.num('ANBI_MYSQL_PORT', 3306), user: r.must('ANBI_MYSQL_USER', '配置库的账号'), password: r.must('ANBI_MYSQL_PASSWORD', '配置库的密码'), database: r.must('ANBI_MYSQL_DATABASE', '配置库的库名') };
  const iam = { issuer: r.must('ANBI_IAM_ISSUER', '公司 IAM 的地址'), clientId: r.must('ANBI_IAM_CLIENT_ID', '在 IAM 登记的应用编号') }, openWarehouse = warehouse(r, mysql.createConnection), roles = rolesFrom(r);
  const jwt = r.get('ANBI_JWT_ISSUER') && { issuer: r.get('ANBI_JWT_ISSUER')!, audience: r.list('ANBI_JWT_AUDIENCE') }, menuUrl = r.get('ANBI_MENU_URL'), menuKey = menuUrl ? { appCode: r.must('ANBI_MENU_APP_CODE', '调菜单接口用的应用编号'), secret: r.must('ANBI_MENU_SECRET', '调菜单接口的签名密钥') } : null;
  if (!r.get('ANBI_ADMIN_USERS')) r.missing.push('ANBI_ADMIN_USERS：管理员的用户名，用逗号隔开');
  if (jwt && !jwt.audience.length) r.missing.push('ANBI_JWT_AUDIENCE：接受发给谁的令牌');
  if (jwt && !r.get('ANBI_JWT_PUBLIC_KEY') && !r.get('ANBI_JWT_JWKS_URL')) r.missing.push('ANBI_JWT_PUBLIC_KEY 或 ANBI_JWT_JWKS_URL：校验令牌用的公钥');
  const keepDays = r.num('ANBI_LOG_DAYS', 180), exportLimit = r.num('ANBI_EXPORT_LIMIT', 50_000), rateLimit = r.num('ANBI_RATE_LIMIT', 600), hours = r.num('ANBI_SESSION_HOURS', 12);
  if (r.missing.length) throw new Error(`启动需要的环境变量不全或不对：\n${r.missing.map(x => `  ${x}`).join('\n')}\n每一项的说明见 deploy/env.example`);

  const log = (e: unknown, id = '', where = '') => console.error(JSON.stringify({ at: new Date().toISOString(), level: 'error', id, where, message: (e as Error)?.message, stack: (e as Error)?.stack })), onError = (e: unknown) => log(e);
  const repo = await createRepo(mysqlDb(mysql.createPool({ ...db, charset: 'utf8mb4', connectionLimit: 10, connectTimeout: 5000, enableKeepAlive: true })), { migrate: env.ANBI_MIGRATE !== 'off', onError });
  const wh = openWarehouse(onError), metrics = createMetrics(), settings: Partial<Settings> = { ...base, embedHosts: r.list('ANBI_EMBED_HOSTS') };
  const audit = createAudit({ db: repo.db, keepDays, sharedAccount: wh.sharedAccount, onError, scope: (u, ds, board) => data.forUser(u).scope(ds, board) });
  const data = createDataService(repo, { ...wh.source, onQuery: q => { audit.onQuery(q); metrics.onQuery(q); } });
  metrics.gauge('anbi_starrocks_running', '正在 StarRocks 上执行的查询数', () => wh.sr.stats().running);
  metrics.gauge('anbi_starrocks_waiting', '排队等着执行的查询数', () => wh.sr.stats().waiting);
  metrics.gauge('anbi_starrocks_fe_down', '最近连不上的 FE 数', () => wh.sr.stats().fe.filter(f => !f.ok).length);
  metrics.gauge('anbi_query_cache_entries', '查询结果缓存的条数', () => data.stats().entries);
  if (!menuKey) console.warn('没有配置菜单服务（ANBI_MENU_URL）：登录的人都能看到全部已发布的看板');
  const menu = menuKey && createMenuAccess(repo, httpMenu({ url: menuUrl!, ...menuKey }), { all: roles.admin, onError });
  if (menu) metrics.gauge('anbi_menu_pending', '等着登记到菜单的看板数', menu.pending);
  const cookie = { secure: url.page.startsWith('https:'), path: url.path }, sessions = createLoginSessions({ db: repo.db, cookie, ttl: hours * 3_600_000, onError });
  const login = createOidc({ db: repo.db, sessions, cookie, ...iam, clientSecret: r.get('ANBI_IAM_CLIENT_SECRET'), pageUrl: url.page, apiUrl: url.api, username: r.get('ANBI_IAM_USERNAME_TEMPLATE'), logoutUrl: r.get('ANBI_IAM_LOGOUT_URL'), onLogin: audit.login, onError });
  const bearer = jwt && bearerAuth({ ...jwt, keys: r.get('ANBI_JWT_PUBLIC_KEY') ? pemKey(r.get('ANBI_JWT_PUBLIC_KEY')!) : jwksKeys({ url: r.get('ANBI_JWT_JWKS_URL')!, onError }), username: r.get('ANBI_JWT_USERNAME_TEMPLATE'), onError });
  const health = createHealth({
    onError,
    checks: [
      { id: 'db', title: '配置库', effect: '还能看，不能修改和登录', run: repo.ping },
      { id: 'starrocks', title: 'StarRocks', effect: '只能看缓存里的数据', run: async () => { const p = await wh.sr.ping(); if (!p.ok) throw new Error(p.error); } },
      ...(menu ? [{ id: 'menu', title: '菜单服务', effect: '半小时内看过的人照常用，其他人暂时打不开看板', run: menu.ping }] : [])
    ]
  });
  const api = createApi({
    repo, data, settings, audit, metrics, health, login, exportLimit, rateLimit, trustProxy: true, services: parseServiceTokens(r.get('ANBI_SERVICE_TOKENS')),
    llm: llmFromEnv(env), publicUrl: url.api, pageUrl: url.page, auth: combineAuth(...(bearer ? [bearer] : []), sessions.user), authorize: roles.authorize, ...(menu && { visible: menu.visible }),
    onError: (e, req, id) => log(e, id, req ? `${req.method} ${req.url?.split('?')[0]}` : '')
  });
  return { api, repo, base: url.path, embedHosts: settings.embedHosts!, async close() { sessions.close(); await api.close(); await menu?.close(); await audit.close(); await repo.close(); } };
}
