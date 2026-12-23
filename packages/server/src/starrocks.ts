// StarRocks 取数：给 createDataService 的 execute 用。
// 一次查询一条新连接，用完断开。用哪个账号由查询服务定：
//   本人的账号：服务账号登录 → 切换到这个人（不能切回） → 只启用允许的角色 → 设超时和行数上限 → 执行
//   空间账号、读权限表的账号：直接用它登录
// 把会让行列权限失效的几种用法挡在这里：
//   - 只用文本协议（query），不用 execute / PREPARE：预编译语句不会应用行过滤和脱敏（StarRocks #78176）
//   - 用完就断开，绝不放回连接池：切换过身份的连接不能给下一个人用（#81876）
//   - 切换身份失败就不查，绝不退回服务账号
// 不依赖具体驱动，connect 传 mysql2/promise 的 createConnection 即可。
import { DEFAULT_SETTINGS, type Row, type Settings, type User } from '@anbi/core';
import type { QueryCtx } from './data';
import { explainError, isLinkError, QueryError } from './query-error';

export interface StarRocksConnectOptions {
  host: string; port: number; user: string; password: string; connectTimeout: number;
  /** 日期按文字返回，不受服务器时区影响 */
  dateStrings: true;
  supportBigNumbers: true;
  charset: 'utf8mb4';
}
/** mysql2/promise 的 Connection 里用到的部分 */
export interface StarRocksConnection {
  query(sql: string): Promise<unknown>;
  /** 立即断开 */
  destroy(): void;
  /** 连接编号，取消查询时用 */
  threadId?: number | null;
}
interface StarRocksAccount { user: string; host?: string }
export interface StarRocksOptions {
  /** 全部 FE 的查询端口：['fe1:9030', 'fe2:9030'] */
  fe: string[];
  /** 建一个新连接：mysql2/promise 的 createConnection */
  connect(o: StarRocksConnectOptions): Promise<StarRocksConnection>;
  /** 服务账号：只用来登录和切换身份（要有 IMPERSONATE 权限），不用它查数 */
  service: { user: string; password: string };
  /** 空间账号：名字 → 密码。一个数据来源一个，空间设置里只写名字 */
  accounts?: Record<string, string>;
  /** 读权限表的账号，只给 rules() 用 */
  rules?: { user: string; password: string };
  /** 登录人对应的 StarRocks 账号，默认和用户 id 同名；没有账号返回空 */
  account?(user: User): StarRocksAccount | string | null | undefined;
  /** 允许启用的角色。不填时启用本人的全部业务角色，系统管理角色一律不启用。数据范围角色（scope_all、scope_all_*）总是启用 */
  roles?: string[];
  /** 一次最多返回多少行，默认 100000 */
  maxRows?: number;
  connectTimeout?: number;
  /** 最多多少个在排队，默认 200；最多排多久（毫秒），默认 30 秒 */
  maxQueue?: number;
  queueTimeout?: number;
  /** 现在生效的系统设置（repo.settings）。每次用时取，管理员改了马上生效 */
  settings?(): Settings;
}

const USER_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/, HOST_RE = /^[A-Za-z0-9_.%:-]{1,255}$/, ROLE_RE = /^[A-Za-z0-9_]{1,64}$/;
const ADMIN = new Set(['root', 'db_admin', 'cluster_admin', 'user_admin', 'security_admin']), isScope = (r: string) => /^scope_all(_\w+)?$/.test(r);
/** 连不上的 FE 过多久再优先用 */
const FE_REST = 30_000;

/** SQL 开头的注释：StarRocks 审计日志里据此认出是哪个看板、哪个图、哪个数据集查的 */
export const sqlTag = (c: Pick<QueryCtx, 'qid' | 'user' | 'purpose'> & Partial<QueryCtx>) => {
  const v = (x?: string) => (x ?? '').replace(/[^\w.:@-]/g, '_').slice(0, 64) || '-';
  return `/* anbi qid=${v(c.qid)} space=${v(c.space)} board=${v(c.board)} widget=${v(c.widget)} dataset=${v(c.dataset)} user=${v(c.user.id)} scope=${v(c.scope)} use=${c.purpose} */`;
};
/** SHOW GRANTS 里直接授予的角色：GRANT 'a', 'b' TO USER 'u'@'%'。带 ON 的是表权限，不是角色 */
const rolesIn = (rows: Row[]): string[] => rows.flatMap(r => {
  const m = /^\s*GRANT\s+(.+?)\s+TO\s/i.exec(String(r.Grants ?? r.grants ?? Object.values(r).at(-1) ?? ''));
  return m && !/\sON\s/i.test(m[1]) ? m[1].split(',').map(x => x.trim().replace(/^['"`]|['"`]$/g, '')).filter(x => ROLE_RE.test(x)) : [];
});

interface Waiter { who: string; go(): void }
interface Login { user: string; password: string }
/** 这次用谁的身份：login 登录用的账号，as 登录后切换到谁。who 写在报错里 */
interface Identity { who: string; self: boolean; login: Login; as?: Required<StarRocksAccount> }

export function createStarRocks(o: StarRocksOptions) {
  const fes = o.fe.map(x => { const [host, port = '9030'] = x.trim().split(':'); return { host, port: Number(port), badAt: 0, error: '' }; }).filter(x => x.host);
  if (!fes.length) throw new Error('没有配置 StarRocks 的 FE 地址');
  const conf = o.settings ?? (() => DEFAULT_SETTINGS), maxQueue = o.maxQueue ?? 200, queueMs = o.queueTimeout ?? 30_000, connectMs = o.connectTimeout ?? 5000, limit = o.maxRows ?? 100_000;
  const waiting: Waiter[] = [], mine = new Map<string, number>();
  let running = 0;

  // ———— 排队：总数和每个人都有上限，一个人开很多图不会占满全部名额 ————
  const free = (who: string) => running < conf().queryConcurrency && (mine.get(who) ?? 0) < conf().queryPerUser;
  const take = (who: string) => { running++; mine.set(who, (mine.get(who) ?? 0) + 1); };
  function release(who: string) {
    running--;
    const n = mine.get(who)! - 1;
    n ? mine.set(who, n) : mine.delete(who);
    // 按先来后到，跳过自己名额已满的人
    for (let i = 0; i < waiting.length && running < conf().queryConcurrency;) free(waiting[i].who) ? waiting.splice(i, 1)[0].go() : i++;
  }
  const enter = (who: string, signal?: AbortSignal) => new Promise<void>((ok, no) => {
    if (signal?.aborted) return no(cancelled());
    if (free(who)) { take(who); return ok(); }
    if (waiting.length >= maxQueue) return no(new QueryError('busy', '现在查数的人太多，请过一会儿再试'));
    const leave = (e: QueryError) => { const i = waiting.indexOf(w); if (i >= 0) waiting.splice(i, 1); done(); no(e); };
    const stop = () => leave(cancelled()), t = setTimeout(() => leave(new QueryError('busy', `排队超过 ${Math.round(queueMs / 1000)} 秒还没轮到，请过一会儿再试`)), queueMs), done = () => { clearTimeout(t); signal?.removeEventListener('abort', stop); };
    const w: Waiter = { who, go() { take(who); done(); ok(); } };
    waiting.push(w);
    signal?.addEventListener('abort', stop, { once: true });
  });

  // ———— 连接 ————
  /** FE 随机排，最近连不上的放最后 */
  const order = () => { const now = Date.now(); return fes.map(f => ({ f, k: (now - f.badAt < FE_REST ? 1 : 0) + Math.random() })).sort((a, b) => a.k - b.k).map(x => x.f); };
  const mark = (f: (typeof fes)[number], e?: unknown) => { f.badAt = e ? Date.now() : 0; f.error = e ? (e as Error).message : ''; };
  async function open(f: (typeof fes)[number], login: Login): Promise<StarRocksConnection> {
    const p = o.connect({ host: f.host, port: f.port, ...login, connectTimeout: connectMs, dateStrings: true, supportBigNumbers: true, charset: 'utf8mb4' });
    let t: ReturnType<typeof setTimeout>;
    const late = new Promise<never>((_, no) => { t = setTimeout(() => no(Object.assign(new Error(`连接 ${f.host} 超时`), { code: 'ETIMEDOUT' })), connectMs); });
    try { return await Promise.race([p, late]); }
    // 超时之后才连上的要断开，不能留着
    catch (e) { p.then(c => c.destroy(), () => {}); throw e; }
    finally { clearTimeout(t!); }
  }

  function identity(c: Pick<QueryCtx, 'user' | 'as' | 'account'>): Identity {
    if (c.as !== 'self') {
      const name = c.account ?? '';
      if (!o.accounts || !Object.hasOwn(o.accounts, name)) throw new QueryError('no_account', LOST);
      return { who: '空间账号', self: false, login: { user: name, password: o.accounts[name] } };
    }
    const a = o.account ? o.account(c.user) : c.user.id, user = typeof a === 'string' ? a : a?.user ?? '', host = (typeof a === 'string' ? undefined : a?.host) ?? '%';
    // 名字要拼进语句，只接受常见字符；和服务账号、空间账号同名也不行，那等于没有切换
    if (!USER_RE.test(user) || !HOST_RE.test(host) || user === o.service.user || user === o.rules?.user || (o.accounts && Object.hasOwn(o.accounts, user))) throw new QueryError('no_account', '你还没有 StarRocks 账号，不能查数。请联系数据平台开通');
    return { who: '你的 SR 账号', self: true, login: o.service, as: { user, host } };
  }
  async function session(c: StarRocksConnection, seconds: number, as?: Required<StarRocksAccount>) {
    if (as) {
      await c.query(`EXECUTE AS '${as.user}'@'${as.host}' WITH NO REVERT`);
      const grants = await rowsOf(c, 'SHOW GRANTS').catch(e => { if (isLinkError(e)) throw e; return null; });
      // 顺便核对身份：连着的必须是要切换到的这个人
      const now = grants?.map(r => String(r.UserIdentity ?? '')).find(Boolean);
      if (now && now.replace(/['"`]/g, '').split('@')[0] !== as.user) throw new QueryError('no_account', '切换到你的账号没有成功，已停止查询');
      const has = grants && rolesIn(grants), allow = new Set(o.roles?.filter(r => ROLE_RE.test(r)));
      const use = has ? [...new Set(has.filter(r => isScope(r) || (o.roles ? allow.has(r) : !ADMIN.has(r))))] : [...allow];
      if (use.length) await c.query(`SET ROLE ${use.map(r => `'${r}'`).join(', ')}`);
      else if (has) await c.query('SET ROLE NONE');
    }
    await c.query(`SET query_timeout = ${Math.floor(seconds)}`);
    await c.query(`SET sql_select_limit = ${Math.floor(limit)}`);
  }
  const rowsOf = async (c: StarRocksConnection, sql: string) => ((await c.query(sql)) as [Row[]])[0];
  /** 取消：光断开连接，StarRocks 不一定马上停，所以另开一条连接去停掉它。失败也没关系，还有 query_timeout */
  async function kill(f: (typeof fes)[number], login: Login, id: number) {
    const c = await open(f, login).catch(() => null);
    if (c) try { await c.query(`KILL QUERY ${id}`); } catch { /* 已经结束了 */ } finally { c.destroy(); }
  }

  /** 逐台 FE 试，能用的那台执行。cleanup 里是还在停的查询 */
  async function attempt(text: string, me: Identity, seconds: number, signal: AbortSignal | undefined, cleanup: Promise<unknown>[]): Promise<Row[]> {
    let last: unknown;
    for (const f of order()) {
      if (signal?.aborted) throw cancelled();
      let c: StarRocksConnection | undefined, off = () => {}, t: ReturnType<typeof setTimeout> | undefined, sent = false, dead = false;
      const live = async () => {
        c = await open(f, me.login).catch(e => { throw isLinkError(e) ? e : new QueryError('down', me.as ? 'ANBI 登录 StarRocks 失败，请联系平台管理员检查服务账号' : `${me.who}连不上，请联系平台管理员`); });
        await session(c, seconds, me.as);
        if (dead) throw cancelled();
        sent = true;
        return rowsOf(c, text);
      };
      // 页面关了、条件变了，或者 StarRocks 过了超时还不回应：不再等
      const giveUp = new Promise<never>((_, no) => {
        const stop = () => no(cancelled());
        signal?.addEventListener('abort', stop, { once: true });
        off = () => signal?.removeEventListener('abort', stop);
        t = setTimeout(() => no(explainError(new Error('timeout'), { ...me, seconds })), (seconds + 10) * 1000 + connectMs);
      });
      const work = live();
      try {
        const rows = await Promise.race([work, giveUp]);
        mark(f);
        return rows;
      } catch (e) {
        last = e;
        if (sent && c?.threadId && e instanceof QueryError) cleanup.push(kill(f, me.login, c.threadId));
        if (!isLinkError(e)) throw e;
        mark(f, e);
      } finally {
        off(); clearTimeout(t); dead = true;
        // 取消时连接可能还没建好，建好后也要断开
        if (c) c.destroy(); else work.catch(() => {}).finally(() => c?.destroy());
      }
    }
    throw last;
  }
  async function execute(sql: string, ctx: Pick<QueryCtx, 'user' | 'as'> & Partial<QueryCtx>): Promise<Row[]> {
    const me = identity(ctx), who = ctx.user.id, { queryTimeout: seconds, applyUrl } = conf(), cleanup: Promise<unknown>[] = [];
    await enter(who, ctx.signal);
    try { return await attempt(`${sqlTag({ qid: '', purpose: 'query', ...ctx })}\n${sql}`, me, seconds, ctx.signal, cleanup); }
    catch (e) { throw explainError(e, { ...me, applyUrl, seconds }); }
    // 名额等到 StarRocks 上真的停下来再让出去，否则反复切换条件会把集群压垮
    finally { cleanup.length ? void Promise.allSettled(cleanup).then(() => release(who)) : release(who); }
  }

  return {
    execute,
    /** 读权限表。不排队：查数的人再多，也要先知道他能看什么 */
    async rules(sql: string): Promise<Row[]> {
      if (!o.rules) throw new QueryError('no_account', '还没有配置读权限表的账号');
      return attempt(`/* anbi use=rules */\n${sql}`, { who: '读权限表的账号', self: false, login: o.rules }, 10, undefined, []);
    },
    /** 健康检查：随便一台 FE 能登录就算通 */
    async ping(): Promise<{ ok: boolean; ms: number; error?: string }> {
      const t = Date.now();
      let error = '';
      for (const f of order()) {
        let c: StarRocksConnection | undefined;
        try { c = await open(f, o.service); await c.query('SELECT 1'); mark(f); return { ok: true, ms: Date.now() - t }; }
        catch (e) { error = `${f.host}：${(e as Error).message}`; mark(f, e); }
        finally { c?.destroy(); }
      }
      return { ok: false, ms: Date.now() - t, error };
    },
    /** 正在执行、正在排队的数量和每台 FE 的状态，给监控用 */
    stats: () => ({ running, waiting: waiting.length, fe: fes.map(f => ({ host: f.host, ok: !f.badAt, ...(f.badAt && { error: f.error, at: new Date(f.badAt).toISOString() }) })) })
  };
}
const cancelled = () => new QueryError('cancelled', '查询已取消'), LOST = '空间账号连不上，请联系平台管理员';
export type StarRocks = ReturnType<typeof createStarRocks>;
