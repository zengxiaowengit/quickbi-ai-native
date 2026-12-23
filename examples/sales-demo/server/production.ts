// 生产拼装：从环境变量接上 MySQL、StarRocks、数据网关、平台字典、公司 IAM、管理控制台、模型网关。变量说明见 deploy/env.example。
// 环境变量里只有地址、账号、密钥和部署方式。谁能做什么：平台角色在空间设置里，用户角色在管理控制台；超时、上限、品牌、AI 说明在系统设置里。都能随时改，不用重启。
import { join } from 'node:path';
import type { Settings, SpaceAccount } from '@anbi/core';
import {
  bearerAuth, combineAuth, createApi, createAudit, createDataService, createGatewayMeta, createHealth, createLoginSessions, createMetrics, createHttpDict, createOidc, createRepo, createRoles, createRules, createStarRocks, fileCopy, httpRoles, jwksKeys, mysqlDb, parseServiceTokens, pemKey, tokenOf,
  type DataServiceOptions, type MysqlPoolLike, type StarRocksConnection
} from '@anbi/server';
import { llmFromEnv } from './app';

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

/** 空间账号：每行（或用分号隔开）一个 账号=密码@数据来源。报错里不带原文，免得密码进日志 */
export function spaceAccounts(r: Reader): (SpaceAccount & { password: string })[] {
  const k = 'ANBI_SR_SPACE_ACCOUNTS', out: (SpaceAccount & { password: string })[] = [];
  const lines = r.must(k, '空间用来查数的账号，至少一个，写成 账号=密码@数据来源').split(/[;\n]/).map(x => x.trim()).filter(Boolean);
  lines.forEach((x, i) => {
    // 密码里可以有 = 和 @：账号取到第一个 =，数据来源取最后一个 @ 后面的
    const m = /^([A-Za-z0-9_][\w.-]{0,63})=(.+)@([^@]{1,40})$/.exec(x);
    if (!m) r.missing.push(`${k}：第 ${i + 1} 个写法不对，应为 账号=密码@数据来源`);
    else if (out.some(a => a.name === m[1])) r.missing.push(`${k}：第 ${i + 1} 个的账号和前面的重复`);
    else out.push({ name: m[1], password: m[2], source: m[3].trim() });
  });
  return out;
}

/** 取数：StarRocks、权限表、数据网关、平台字典。先读环境变量，全部变量都对了再调用 open 去建 */
export function warehouse(r: Reader, connect: Mysql2['createConnection']) {
  const fe = r.must('ANBI_SR_HOST', 'StarRocks 全部 FE 的地址，如 fe1.example.com:9030,fe2.example.com:9030').split(/[\s,，]+/), accounts = spaceAccounts(r), rulesUser = r.get('ANBI_SR_RULES_USER'), rulesBy = rulesUser ? { user: rulesUser, password: r.must('ANBI_SR_RULES_PASSWORD', '读权限表的账号的密码') } : undefined, roles = r.list('ANBI_SR_ROLES');
  const service = { user: r.must('ANBI_SR_SERVICE_USER', '用来切换到登录人身份的服务账号'), password: r.must('ANBI_SR_SERVICE_PASSWORD', '服务账号的密码') };
  const gateway = r.get('ANBI_GATEWAY_URL'), own = r.get('ANBI_GATEWAY_TOKEN'), dictUrl = r.get('ANBI_DICT_URL'), dictKey = dictUrl && { appCode: r.must('ANBI_DICT_APP_CODE', '调平台字典用的应用编号'), secret: r.must('ANBI_DICT_SECRET', '调平台字典的签名密钥') }, dir = r.get('ANBI_COPY_DIR') ?? '.data/copy';
  function open(settings: () => Settings, onError: (e: unknown) => void) {
    const sr = createStarRocks({ fe, connect, service, accounts: Object.fromEntries(accounts.map(a => [a.name, a.password])), ...(rulesBy && { rules: rulesBy }), ...(roles.length && { roles }), settings });
    const meta = gateway ? createGatewayMeta({ url: gateway, ...(own ? { as: 'service', token: () => own } : { token: tokenOf }), copy: fileCopy(join(dir, 'gateway')), onError }) : undefined;
    const dict = dictKey ? createHttpDict({ url: dictUrl!, ...dictKey, copy: fileCopy(join(dir, 'dict')), onError }) : undefined;
    if (!rulesBy) console.warn('没有配置读权限表的账号（ANBI_SR_RULES_USER）：“各看各的”的数据集，看报表的人查不出数');
    return { sr, source: { execute: sr.execute, meta, dict, settings, ...(rulesBy && { rules: createRules({ read: sr.rules, onError }) }) } satisfies DataServiceOptions };
  }
  return { accounts: accounts.map(({ name, source }): SpaceAccount => ({ name, source })), open };
}

export async function createProductionApp(env: Env = process.env, driver?: Mysql2) {
  const r = reader(env), url = publicUrls(r), name = 'mysql2/promise', mysql = driver ?? ((await import(/* @vite-ignore */ name).catch(() => { throw new Error('没有安装 mysql2：生产镜像里要带上它（见 deploy/Dockerfile）'); })) as Mysql2);
  const db = { host: r.must('ANBI_MYSQL_HOST', '配置库的地址'), port: r.num('ANBI_MYSQL_PORT', 3306), user: r.must('ANBI_MYSQL_USER', '配置库的账号'), password: r.must('ANBI_MYSQL_PASSWORD', '配置库的密码'), database: r.must('ANBI_MYSQL_DATABASE', '配置库的库名') };
  const iam = { issuer: r.must('ANBI_IAM_ISSUER', '公司 IAM 的地址'), clientId: r.must('ANBI_IAM_CLIENT_ID', '在 IAM 登记的应用编号') }, sources = warehouse(r, mysql.createConnection), admins = new Set(r.list('ANBI_ADMIN_USERS'));
  const jwt = r.get('ANBI_JWT_ISSUER') && { issuer: r.get('ANBI_JWT_ISSUER')!, audience: r.list('ANBI_JWT_AUDIENCE') }, consoleUrl = r.get('ANBI_CONSOLE_URL'), consoleKey = consoleUrl ? { appCode: r.must('ANBI_CONSOLE_APP_CODE', '调管理控制台用的应用编号'), secret: r.must('ANBI_CONSOLE_SECRET', '调管理控制台的签名密钥') } : null;
  if (!admins.size) r.missing.push('ANBI_ADMIN_USERS：平台管理员的用户名，用逗号隔开');
  if (jwt && !jwt.audience.length) r.missing.push('ANBI_JWT_AUDIENCE：接受发给谁的令牌');
  if (jwt && !r.get('ANBI_JWT_PUBLIC_KEY') && !r.get('ANBI_JWT_JWKS_URL')) r.missing.push('ANBI_JWT_PUBLIC_KEY 或 ANBI_JWT_JWKS_URL：校验令牌用的公钥');
  if (r.missing.length) throw new Error(`启动需要的环境变量不全或不对：\n${r.missing.map(x => `  ${x}`).join('\n')}\n每一项的说明见 deploy/env.example`);

  const log = (e: unknown, id = '', where = '') => console.error(JSON.stringify({ at: new Date().toISOString(), level: 'error', id, where, message: (e as Error)?.message, stack: (e as Error)?.stack })), onError = (e: unknown) => log(e);
  // 第一次启动时建好统一空间，用第一个空间账号；超管由平台管理员在页面上指定
  const { accounts } = sources, repo = await createRepo(mysqlDb(mysql.createPool({ ...db, charset: 'utf8mb4', connectionLimit: 10, connectTimeout: 5000, enableKeepAlive: true })), { migrate: env.ANBI_MIGRATE !== 'off', space: { account: accounts[0].name }, onError });
  await repo.seed({ menu: [{ id: 'g1', title: '看板', items: [] }], dashboards: {}, published: {}, datasets: {} }, '建好统一空间');
  for (const [, s] of repo.spaces()) if (!accounts.some(a => a.name === s.account)) console.warn(`「${s.title}」的空间账号 ${s.account} 不在 ANBI_SR_SPACE_ACCOUNTS 里，查不了数。请补上，或者由平台管理员换一个`);
  if (!consoleKey) console.warn('没有配置管理控制台（ANBI_CONSOLE_URL）：登录的人都能看到全部已发布的看板，也不能用“大家看一样的”');
  const { settings } = repo, wh = sources.open(settings, onError), metrics = createMetrics(), audit = createAudit({ db: repo.db, settings, onError }), roles = createRoles(repo, consoleKey ? httpRoles({ url: consoleUrl!, ...consoleKey }) : undefined, { onError });
  const data = createDataService(repo, { ...wh.source, roles, onQuery: q => { audit.onQuery(q); metrics.onQuery(q); }, onAccess: n => { audit.onAccess(n); metrics.onAccess(n); } });
  metrics.gauge('anbi_starrocks_running', '正在 StarRocks 上执行的查询数', () => wh.sr.stats().running);
  metrics.gauge('anbi_starrocks_waiting', '排队等着执行的查询数', () => wh.sr.stats().waiting);
  metrics.gauge('anbi_starrocks_fe_down', '最近连不上的 FE 数', () => wh.sr.stats().fe.filter(f => !f.ok).length);
  metrics.gauge('anbi_query_cache_entries', '查询结果缓存的条数', () => data.stats().entries);
  const cookie = { secure: url.page.startsWith('https:'), path: url.path }, sessions = createLoginSessions({ db: repo.db, cookie, settings, onError });
  const login = createOidc({ db: repo.db, sessions, cookie, ...iam, clientSecret: r.get('ANBI_IAM_CLIENT_SECRET'), pageUrl: url.page, apiUrl: url.api, username: r.get('ANBI_IAM_USERNAME_TEMPLATE'), logoutUrl: r.get('ANBI_IAM_LOGOUT_URL'), onLogin: audit.login, onError });
  const bearer = jwt && bearerAuth({ ...jwt, keys: r.get('ANBI_JWT_PUBLIC_KEY') ? pemKey(r.get('ANBI_JWT_PUBLIC_KEY')!) : jwksKeys({ url: r.get('ANBI_JWT_JWKS_URL')!, onError }), username: r.get('ANBI_JWT_USERNAME_TEMPLATE'), onError });
  const health = createHealth({
    onError,
    checks: [
      { id: 'db', title: '配置库', effect: '还能看，不能修改和登录', run: repo.ping },
      { id: 'starrocks', title: 'StarRocks', effect: '只能看缓存里的数据', run: async () => { const p = await wh.sr.ping(); if (!p.ok) throw new Error(p.error); } },
      ...(roles.on ? [{ id: 'console', title: '管理控制台', effect: '5 分钟内用过的人照常看，其他人暂时打不开看板；不能发布', run: roles.ping }] : [])
    ]
  });
  const api = createApi({
    repo, data, audit, metrics, health, login, accounts, admin: u => admins.has(u.id), trustProxy: true, services: parseServiceTokens(r.get('ANBI_SERVICE_TOKENS')),
    llm: llmFromEnv(env), publicUrl: url.api, pageUrl: url.page, auth: combineAuth(...(bearer ? [bearer] : []), sessions.user),
    onError: (e, req, id) => log(e, id, req ? `${req.method} ${req.url?.split('?')[0]}` : '')
  });
  return { api, repo, base: url.path, async close() { sessions.close(); await api.close(); roles.close(); await audit.close(); await repo.close(); } };
}
