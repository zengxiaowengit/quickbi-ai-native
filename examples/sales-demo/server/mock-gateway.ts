// 模拟的数据网关（问数 MCP）：形状和 fetch 一样，说同样的协议（initialize → 会话 → tools/call），返回的字段和真网关一致。
// 生产换成真的地址和令牌即可，createGatewayMeta 一行不用改。令牌就是演示用户的 id。
import { randomUUID } from 'node:crypto';
import type { Column } from '@anbi/core';
import { CLIENT_TABLE, CONTACT_TABLE, CUSTOMER_TABLE, FUND_TABLE, MONTH_TABLE, TABLE, TABLES, TRADE_TABLE, WECOM_TABLE } from './mock-warehouse';

interface Info { title: string; desc: string; grain: string; owner: string; dept?: string; /** 敏感级别，默认 L2 */ level?: string; time?: string; freshness?: string; status?: 'authoritative' | 'deprecated'; words?: string; notes?: { type: string; column?: string; content: string; confirmed: boolean }[]; joins?: { from: string; to: string; on: string; description: string }[]; metrics?: string[] }
const full = (t: string) => `default_catalog.${t}`, toBranch = (t: string) => ({ from: full(t), to: full('demo.dim_branch'), on: 'branch_id = branch_id', description: '取营业部、分公司的名称' });
const INFO: Record<string, Info> = {
  [TABLE]: { title: '销售订单日汇总', desc: '每天各城市的订单金额、利润和件数，经营分析用这张表', grain: '每天每个城市每个产品类型一行', owner: '零售业务数据组', status: 'authoritative', words: '销售 订单 区域', freshness: '每天 6 点前更新到昨天' },
  [WECOM_TABLE]: { title: '企微私域运营日汇总', desc: '会员、企微好友、触达互动和好友成交', grain: '每天每个城市每个渠道一行', owner: '零售业务数据组', words: '企业微信 私域 好友' },
  [CUSTOMER_TABLE]: { title: '客群日汇总', desc: '成交客户数、新客数和成交金额，按年龄、性别、客户分层划分', grain: '每天每个城市每个客群一行', owner: '零售业务数据组', words: '客群 新客 年龄' },
  [FUND_TABLE]: {
    title: '营业部资金日汇总', desc: '客户权益、保证金、成交额、手续费、净入金和活跃客户数', grain: '每天每个营业部每种客户类型一行', owner: '零售业务数据组', status: 'authoritative', words: '权益 保证金 手续费 佣金 出入金', freshness: '每个交易日 6 点前更新到上一个交易日',
    notes: [{ type: '口径', column: 'active_clients', content: '当天去重算好的，不同营业部、不同日期不能相加；要看一段时间的活跃客户，用客户成交明细去重', confirmed: true }], joins: [toBranch(FUND_TABLE)], metrics: ['m_risk_degree', 'm_fee']
  },
  [CLIENT_TABLE]: { title: '客户成交明细', desc: '每个客户每天的成交额和手续费，去重人数、户均、费率从这里算', grain: '每天每个客户一行', owner: '零售业务数据组', status: 'authoritative', words: '客户 交易 成交人数', joins: [toBranch(CLIENT_TABLE)], metrics: ['m_clients', 'm_fee_rate'] },
  [MONTH_TABLE]: { title: '营业部客户月汇总', desc: '每月的客户总数、活跃客户数、活跃率、成交额和费率', grain: '每月每个营业部每种客户类型一行', owner: '零售业务数据组', time: 'stat_month', words: '月报 活跃率 费率', joins: [toBranch(MONTH_TABLE)], metrics: ['m_fee_rate'] },
  [TRADE_TABLE]: { title: '实时成交（分钟）', desc: '全公司逐分钟成交，延迟约 1 分钟', grain: '每分钟每个品种板块一行', owner: '交易数据组', dept: '交易部', level: 'L1', time: 'trade_time', freshness: '实时，延迟约 1 分钟', words: '盘中 实时 板块' },
  [CONTACT_TABLE]: { title: '客户联系方式', desc: '客户名称和手机号，敏感信息', grain: '每个客户一行', owner: '客户数据组', level: 'L4', time: '', words: '手机 电话' },
  'demo.dim_branch': { title: '营业部维表', desc: '营业部、分公司的编码和名称', grain: '每个营业部一行', owner: '零售业务数据组', level: 'L1', time: '', words: '机构 分公司' }
};
const METRICS: Record<string, { name: string; definition: string; reference_sql: string; unit?: string; consensus: string; table: string }> = {
  m_risk_degree: { name: '风险度', definition: '保证金占用 / 客户权益，取期末', reference_sql: `SELECT SUM(margin) / NULLIF(SUM(equity), 0) FROM ${full(FUND_TABLE)} WHERE stat_date = '{end_date}'`, consensus: 'agreed', table: FUND_TABLE },
  m_fee_rate: { name: '费率', definition: '手续费收入 / 成交额，先汇总再相除', reference_sql: `SELECT SUM(fee) / NULLIF(SUM(turnover), 0) FROM ${full(CLIENT_TABLE)} WHERE stat_date BETWEEN '{start_date}' AND '{end_date}'`, consensus: 'agreed', table: CLIENT_TABLE },
  m_fee: { name: '手续费收入', definition: '当天成交收取的手续费，不含交易所返还', reference_sql: `SELECT SUM(fee) FROM ${full(FUND_TABLE)} WHERE stat_date BETWEEN '{start_date}' AND '{end_date}'`, unit: '元', consensus: 'agreed', table: FUND_TABLE },
  m_clients: { name: '成交客户数', definition: '有成交的客户，按客户号去重', reference_sql: `SELECT COUNT(DISTINCT client_id) FROM ${full(CLIENT_TABLE)} WHERE stat_date BETWEEN '{start_date}' AND '{end_date}'`, unit: '户', consensus: 'agreed', table: CLIENT_TABLE }
};
const timeOf = (t: string) => INFO[t].time ?? 'stat_date';

export function createMockGateway(): typeof fetch {
  const sessions = new Set<string>(), requests = new Map<string, string>();
  const access = (t: string) => (t === CONTACT_TABLE ? 'requestable' : undefined), row = (t: string) => ({ type: 'table', key: full(t), title: INFO[t].title, table: full(t), governance_status: INFO[t].status ?? 'normal', description: INFO[t].desc, grain: INFO[t].grain, time_column: timeOf(t), owner: INFO[t].owner, dept: INFO[t].dept ?? '零售业务部', level: INFO[t].level ?? 'L2', access: access(t) });
  const column = (c: Column) => ({ name: c.name, type: c.type, display_name: c.label, meaning: c.comment, unit: c.unit, enum_values: c.values ?? [], synonyms: [], level: c.masked ? 'L4' : 'L1' });
  const known = (name: unknown) => { const t = String(name).replace(/^default_catalog\./, ''); if (!INFO[t]) throw new Error(`not_found：目录里还没有表 ${t}`); return t; };
  const tools: Record<string, (a: any, user: string) => unknown> = {
    list_assets: () => ({ tables: Object.keys(INFO).map(row) }),
    search_assets: ({ keywords }) => {
      const has = (s: string) => (keywords as string[]).some(k => s.toLowerCase().includes(k.toLowerCase()));
      return { results: [
        ...Object.keys(INFO).filter(t => has(`${t} ${INFO[t].title} ${INFO[t].desc} ${INFO[t].words ?? ''}`)).map(row),
        ...Object.keys(INFO).flatMap(t => TABLES[t].filter(c => has(`${c.name} ${c.label}`)).map(c => ({ ...row(t), type: 'column', key: `${full(t)}.${c.name}`, title: c.label, description: c.comment }))),
        ...Object.entries(METRICS).filter(([, m]) => has(`${m.name} ${m.definition}`)).map(([key, m]) => ({ ...row(m.table), type: 'metric', key, title: m.name, description: m.definition }))
      ] };
    },
    get_table_detail: ({ table }) => {
      const t = known(table), x = INFO[t];
      return { ...row(t), display_name: x.title, partition_columns: timeOf(t) ? [TABLES[t][0].name] : [], freshness: x.freshness, columns: TABLES[t].map(column), joins: x.joins ?? [], notes: x.notes ?? [], metrics: x.metrics ?? [], access: access(t) ?? 'granted' };
    },
    get_metric: ({ metric_id }) => METRICS[metric_id] ?? (() => { throw new Error(`没有口径 ${metric_id}`); })(),
    request_access: ({ kind, table }, user) => {
      const t = known(table), k = `${user}|${kind}|${t}`;
      if (kind === 'table' && !access(t)) return { status: 'not_needed', message: '你已经能查这张表，不用申请' };
      const old = requests.get(k), id = old ?? `REQ-${1001 + requests.size}`;
      requests.set(k, id);
      return { status: 'pending', request_id: id, approver_label: `${INFO[t].owner}负责人`, message: old ? '你之前提交的申请还在审批，不用重复提交' : `已提交，由${INFO[t].owner}负责人审批，通过后自动生效` };
    }
  };

  return async (_url, init) => {
    const h = new Headers(init?.headers), req = JSON.parse(String(init?.body)) as { id?: string; method: string; params?: { name: string; arguments?: unknown } }, sid = h.get('mcp-session-id') ?? '', user = /^Bearer (.+)$/.exec(h.get('authorization') ?? '')?.[1];
    if (!h.get('x-agent-id')) return new Response('缺少 X-Agent-Id', { status: 400 });
    if (!user) return new Response('没有登录', { status: 401 });
    const reply = (result: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), { headers: { 'content-type': 'application/json', ...headers } });
    if (req.method === 'initialize') { const s = randomUUID(); sessions.add(s); return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mock-gateway', version: '1' } }, { 'mcp-session-id': s }); }
    if (!sessions.has(sid)) return new Response('会话不存在', { status: 404 });
    if (req.method !== 'tools/call') return new Response(null, { status: 202 });
    try {
      const out = tools[req.params!.name](req.params!.arguments ?? {}, user);
      return reply({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out });
    } catch (e) { return reply({ isError: true, content: [{ type: 'text', text: (e as Error).message }] }); }
  };
}
