// 示例的“数仓”：内存里的 SQLite，装几张模拟的 StarRocks 表（固定随机种子，每次启动都一样）。
// 查询走和生产完全一样的路：数据集 → toSql() 生成 SQL → execute(sql, ctx)。只在最后一步把几个 StarRocks 函数换成 SQLite 的写法。
//   demo.ads_sales_order_d       销售订单日汇总：日 × 城市 × 产品小类 × 客户等级 × 渠道
//   demo.ads_wecom_private_d     企微私域运营日汇总：和订单表同一批行，成交金额与订单表的 amount 一致
//   demo.ads_customer_segment_d  客群日汇总：同一批行，另按年龄段、性别、客户分层划分
//   demo.ads_branch_fund_d       营业部资金日汇总：日 × 营业部 × 客户类型。权益、保证金是时点值；活跃客户数是算好的去重数；营业部和客户类型存的是编码
//   demo.dwd_client_trade_d      客户成交明细（底表）：日 × 客户 × 品种板块，成交额和手续费加起来等于营业部资金表的。去重人数、比率从这张表算
//   demo.ads_client_month_m      营业部客户月汇总：一月一行。活跃率、费率、活跃客户数是算好的，另带去重用的 BITMAP 列
//   demo.dim_client_contact      客户联系方式：敏感表，本人的账号默认没有权限，用来演示申请
//   demo.rt_trade_1m             实时成交（分钟）：最近两天，当天的数据到当前这一分钟
//   demo.dim_branch              营业部维表
//   authz_rule、authz_scope      权限表：哪张表按什么过滤、谁能看哪些值，结构和问数用的一样
import { DatabaseSync } from 'node:sqlite';
import { fail, iso, type BIConfig, type Column, type DataSource, type Dataset, type Row, type SpaceDoc, type User } from '@anbi/core';
import { createDataService, QueryError, type DataServiceOptions, type DictSource, type QueryCtx, type Repo } from '@anbi/server';

export const TABLE = 'demo.ads_sales_order_d', WECOM_TABLE = 'demo.ads_wecom_private_d', CUSTOMER_TABLE = 'demo.ads_customer_segment_d', FUND_TABLE = 'demo.ads_branch_fund_d', TRADE_TABLE = 'demo.rt_trade_1m', CLIENT_TABLE = 'demo.dwd_client_trade_d', MONTH_TABLE = 'demo.ads_client_month_m', CONTACT_TABLE = 'demo.dim_client_contact';
const GEO: Record<string, Record<string, string[]>> = {
  华东: { 浙江: ['杭州', '宁波'], 江苏: ['南京', '苏州'], 山东: ['济南', '青岛'] },
  华南: { 广东: ['广州', '深圳'], 广西: ['南宁', '柳州'], 福建: ['福州', '厦门'] },
  华北: { 北京: ['海淀', '朝阳'], 河北: ['石家庄', '唐山'], 山西: ['太原', '大同'] },
  华中: { 湖北: ['武汉', '宜昌'], 湖南: ['长沙', '株洲'], 河南: ['郑州', '洛阳'] },
  西南: { 四川: ['成都', '绵阳'], 重庆: ['渝中', '江北'], 云南: ['昆明', '大理'] },
  西北: { 陕西: ['西安', '宝鸡'], 甘肃: ['兰州', '天水'] },
  东北: { 辽宁: ['沈阳', '大连'], 吉林: ['长春', '吉林市'], 黑龙江: ['哈尔滨', '大庆'] }
};
const AREAS = ['华东', '华南', '华北', '华中', '西南', '西北', '东北'], TYPES = ['技术产品', '办公用品', '家具产品'];
const PROD: Record<string, string[]> = { 技术产品: ['手机通信', '办公设备', '电脑配件'], 办公用品: ['纸张本册', '收纳用品', '文具耗材'], 家具产品: ['办公桌椅', '书柜书架', '灯具装饰'] };
const LEVELS = ['高级', '中级', '低级', '其它'], CHANNELS = ['线上商城', '直营门店', '经销商', '企业直购'];
const AGES = ['18-24岁', '25-34岁', '35-44岁', '45-54岁', '55岁以上'], GENDERS = ['女', '男'], SEGMENTS = ['高价值', '潜力', '一般', '待唤醒'];
/** 营业部：分公司编码、分公司、营业部编码、营业部 */
const BRANCHES: [string, string, string, string][] = [
  ['31', '上海分公司', '3101', '上海浦东营业部'], ['31', '上海分公司', '3102', '上海静安营业部'], ['31', '上海分公司', '3103', '上海徐汇营业部'],
  ['32', '江苏分公司', '3201', '南京营业部'], ['32', '江苏分公司', '3202', '苏州营业部'], ['32', '江苏分公司', '3203', '无锡营业部'],
  ['33', '浙江分公司', '3301', '杭州营业部'], ['33', '浙江分公司', '3302', '宁波营业部'],
  ['44', '广东分公司', '4401', '广州营业部'], ['44', '广东分公司', '4402', '深圳营业部'], ['44', '广东分公司', '4403', '佛山营业部'],
  ['11', '北京分公司', '1101', '北京建国门营业部'], ['11', '北京分公司', '1102', '北京中关村营业部'],
  ['21', '辽宁分公司', '2101', '大连营业部'], ['37', '山东分公司', '3701', '青岛营业部'], ['37', '山东分公司', '3702', '济南营业部']
];
/** 平台字典：码表在标签指标平台维护，这里是它的副本。3701 已停用：下拉里不出现，历史数据仍显示名称 */
const DICTS: Record<string, Awaited<ReturnType<DictSource>>> = {
  branch: BRANCHES.map(([p, , code, name]) => ({ code, name, parent: p, ...(code === '3701' && { disabled: true }) })),
  company: [...new Map(BRANCHES.map(([c, n]) => [c, n]))].map(([code, name]) => ({ code, name })),
  client_type: [{ code: 'P', name: '自然人' }, { code: 'G', name: '法人' }, { code: 'S', name: '特殊法人' }]
};
export const mockDict: DictSource = async code => DICTS[code] ?? fail(`平台上没有字典 ${code}`);

const C = (name: string, type: string, comment: string, x: Partial<Column> = {}): Column => ({ name, type, comment, label: comment.split(/[（：]/)[0], ...x });
const DAY = C('stat_date', 'DATE', '统计日期'), TEXT = 'VARCHAR(16)', MONEY = 'DECIMAL(18,2)', SHARED = [DAY, C('area', TEXT, '大区'), C('province', TEXT, '省份'), C('city', TEXT, '城市'), C('level', TEXT, '客户等级'), C('channel', TEXT, '销售渠道')];
const CLIENT_TYPE = C('client_type', 'VARCHAR(2)', '客户类型：P 自然人 G 法人 S 特殊法人', { label: '客户类型', values: DICTS.client_type.map(x => ({ value: x.code, label: x.name })) });
/** 每张表的字段 */
export const TABLES: Record<string, Column[]> = {
  [TABLE]: [DAY, C('order_id', 'VARCHAR(32)', '订单编号'), ...SHARED.slice(1), C('type', TEXT, '产品类型'), C('sub', TEXT, '产品小类'), C('amount', MONEY, '订单金额（含税）', { unit: '元' }), C('profit', MONEY, '利润金额', { unit: '元' }), C('qty', 'BIGINT', '件数', { unit: '件' }), C('ship_cost', MONEY, '运输成本', { unit: '元' })],
  [WECOM_TABLE]: [
    ...SHARED, C('members', 'BIGINT', '会员数（当日存量）'), C('wecom_friends', 'BIGINT', '已加企微好友的会员数（当日存量）'), C('group_members', 'BIGINT', '已入企微群的好友数（当日存量）'),
    C('new_friends', 'BIGINT', '当日新增企微好友数'), C('lost_friends', 'BIGINT', '当日流失企微好友数（删除或被删）'), C('reached', 'BIGINT', '群发 / 朋友圈触达人数（当日去重）'), C('engaged', 'BIGINT', '互动人数：回复、点击、领券（当日去重）'),
    C('buyers', 'BIGINT', '成交客户数（当日去重）'), C('wecom_buyers', 'BIGINT', '成交客户中的企微好友数（当日去重）'), C('gmv', MONEY, '成交金额（含税，与订单表 amount 一致）', { unit: '元' }), C('wecom_gmv', MONEY, '企微好友的成交金额', { unit: '元' })
  ],
  [CUSTOMER_TABLE]: [
    ...SHARED, C('age_band', TEXT, '年龄段'), C('gender', 'VARCHAR(4)', '性别'), C('segment', TEXT, '客户分层（RFM：高价值 / 潜力 / 一般 / 待唤醒）'), C('customers', 'BIGINT', '成交客户数（当日去重）'),
    C('new_customers', 'BIGINT', '新客数：首次成交的客户'), C('orders', 'BIGINT', '订单数'), C('gmv', MONEY, '成交金额（含税，与订单表 amount 一致）', { unit: '元' })
  ],
  [FUND_TABLE]: [
    DAY, C('company_id', 'VARCHAR(8)', '分公司编码'), C('branch_id', 'VARCHAR(8)', '营业部编码'), CLIENT_TYPE,
    C('equity', MONEY, '客户权益（日终）', { unit: '元' }), C('margin', MONEY, '保证金占用（日终）', { unit: '元' }), C('turnover', MONEY, '成交额', { unit: '元' }), C('fee', MONEY, '手续费收入', { unit: '元' }),
    C('fee_target', MONEY, '手续费目标（按交易日平摊）', { unit: '元' }), C('net_deposit', MONEY, '净入金（可能为负）', { unit: '元' }), C('new_clients', 'BIGINT', '新开户数', { unit: '户' }), C('active_clients', 'BIGINT', '活跃客户数（当日去重，已算好）', { unit: '户' })
  ],
  [TRADE_TABLE]: [C('stat_date', 'DATE', '交易日'), C('trade_time', 'DATETIME', '成交时间（到分钟）'), C('sector', TEXT, '品种板块'), C('exchange', TEXT, '交易所'), C('lots', 'BIGINT', '成交手数', { unit: '手' }), C('turnover', MONEY, '成交额', { unit: '元' }), C('fee', MONEY, '手续费', { unit: '元' })],
  [CLIENT_TABLE]: [DAY, C('client_id', 'VARCHAR(16)', '客户号'), C('company_id', 'VARCHAR(8)', '分公司编码'), C('branch_id', 'VARCHAR(8)', '营业部编码'), CLIENT_TYPE, C('sector', TEXT, '品种板块'), C('turnover', MONEY, '成交额', { unit: '元' }), C('fee', MONEY, '手续费收入', { unit: '元' })],
  [MONTH_TABLE]: [
    C('stat_month', 'DATE', '统计月份（当月 1 日）'), C('company_id', 'VARCHAR(8)', '分公司编码'), C('branch_id', 'VARCHAR(8)', '营业部编码'), CLIENT_TYPE, C('total_clients', 'BIGINT', '客户总数（月末）', { unit: '户' }), C('active_clients', 'BIGINT', '活跃客户数（当月去重，已算好）', { unit: '户' }),
    C('active_rate', 'DECIMAL(10,4)', '活跃率（活跃客户数 / 客户总数）'), C('active_bm', 'BITMAP', '活跃客户（去重用）'), C('turnover', MONEY, '成交额', { unit: '元' }), C('fee', MONEY, '手续费收入', { unit: '元' }), C('fee_rate', 'DECIMAL(12,8)', '费率（手续费收入 / 成交额）')
  ],
  [CONTACT_TABLE]: [C('client_id', 'VARCHAR(16)', '客户号'), C('client_name', 'VARCHAR(40)', '客户名称', { masked: true }), C('phone', 'VARCHAR(20)', '手机号', { masked: true }), C('branch_id', 'VARCHAR(8)', '营业部编码')],
  'demo.dim_branch': [C('branch_id', 'VARCHAR(8)', '营业部编码'), C('branch_name', 'VARCHAR(40)', '营业部名称'), C('company_id', 'VARCHAR(8)', '分公司编码'), C('company_name', 'VARCHAR(40)', '分公司名称')]
};

interface MockOptions {
  /** 数据从哪天开始，默认 2023-12-01 */
  start?: Date;
  /** 数据截止日，默认昨天 */
  end?: Date;
  /** 模拟网络延迟毫秒 */
  latency?: number;
}

/** 一个空的内存库（库名 demo），补上 SQLite 没有的几个 StarRocks 函数。BITMAP、HLL 列存成 JSON 数组 */
export function openDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec("ATTACH ':memory:' AS demo; ATTACH ':memory:' AS authz_scope; ATTACH ':memory:' AS authz_rule; PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;");
  const fn = (name: string, f: (...a: any[]) => any) => db.function(name, { deterministic: true, varargs: true }, f), agg = (name: string, x: { start(): any; step(...a: any[]): any; result(s: any): any }) => db.aggregate(name, x as never);
  fn('concat', (...a) => (a.some(x => x == null) ? null : a.join('')));
  fn('year', d => (d == null ? null : +String(d).slice(0, 4)));
  fn('month', d => (d == null ? null : +String(d).slice(5, 7)));
  fn('quarter', d => (d == null ? null : Math.ceil(+String(d).slice(5, 7) / 3)));
  fn('if', (c, a, b) => (c ? a : b));
  fn('date_trunc', (g: string, d: string) => { if (d == null) return null; const s = String(d).slice(0, 10); if (g === 'month') return `${s.slice(0, 7)}-01`; if (g === 'year') return `${s.slice(0, 4)}-01-01`; if (g !== 'week') return s; const x = new Date(`${s}T00:00:00`); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return iso(x); });
  // 取时间最晚、最早那一行的值
  for (const [name, d] of [['max_by', 1], ['min_by', -1]] as const) agg(name, { start: () => '', step: (s: string, v, t) => { const o = s ? JSON.parse(s) : null; return t != null && v != null && (!o || (String(t) > o.t ? 1 : -1) === d) ? JSON.stringify({ v, t: String(t) }) : s; }, result: (s: string) => (s ? JSON.parse(s).v : null) });
  for (const name of ['bitmap_union_count', 'hll_union_agg']) agg(name, { start: () => '[]', step: (s: string, v) => (v == null ? s : JSON.stringify([...new Set([...JSON.parse(s), ...JSON.parse(v)])])), result: (s: string) => JSON.parse(s).length });
  for (const name of ['bitmap_count', 'hll_cardinality']) fn(name, v => (v == null ? 0 : JSON.parse(v).length));
  fn('now', () => `${iso(new Date())} 00:00:00`);
  fn('regexp_extract', (s: string, re: string, i: number) => new RegExp(re).exec(s)?.[i] ?? '');
  return db;
}

/** 生成数据。同样的起止日期只生成一次，同一个进程里共用（只读） */
const built = new Map<string, DatabaseSync>();
function warehouse(o: MockOptions): DatabaseSync {
  const now = new Date(), start = o.start ?? new Date(2023, 11, 1), end = o.end ?? new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1), key = `${iso(start)}~${iso(end)}`, hit = built.get(key);
  if (hit) return hit;
  const db = openDb();
  built.set(key, db);
  const NUM = /^(DECIMAL|BIGINT)/;
  for (const [t, cols] of Object.entries(TABLES)) db.exec(`CREATE TABLE ${t} (${cols.map(c => `"${c.name}" ${NUM.test(c.type) ? 'NUMERIC' : 'TEXT'}`).join(', ')})`);
  const put = (t: string) => { const s = db.prepare(`INSERT INTO ${t} VALUES (${TABLES[t].map(() => '?').join(', ')})`); return (...v: (string | number | null)[]) => { s.run(...v); }; };
  const days: Date[] = [];
  for (let i = 0; ; i++) { const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i); if (d > end) break; days.push(d); }
  const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r1 = rng(20231201), r2 = rng(20240618), r3 = rng(20250306), between = (r: () => number, a: number, b: number) => a + r() * (b - a), cent = (v: number) => Math.round(v * 100) / 100;
  const pick = (r: () => number, ws: number[]) => { let x = r(); for (let i = 0; i < ws.length; i++) if ((x -= ws[i]) < 0) return i; return ws.length - 1; };

  db.exec('BEGIN');
  // ———— 销售、企微私域、客群：同一批行，各用各的随机种子 ————
  const cities = AREAS.flatMap((a, ai) => Object.entries(GEO[a]).flatMap(([p, cs]) => cs.map(c => ({ a, ai, p, c }))));
  const areaW = [1.5, 1.75, 1.2, 0.72, 0.8, 0.42, 0.55], areaR = [0.17, 0.145, 0.12, 0.1, 0.135, 0.075, 0.05], areaG = [0.1, 0.16, 0.05, 0.12, 0.2, 0.08, -0.04];
  const cityW = cities.map((_, i) => (i % 2 ? 0.62 : 1) * (0.7 + r1() * 0.75)), cityR = cities.map(() => r1() * 0.08 - 0.04), typeW = [1.5, 0.82, 0.46], typeR = [0.03, 0.015, -0.07], typeP = [920, 165, 610];
  const season = [0.86, 0.72, 0.95, 0.97, 1.02, 1.12, 0.94, 0.96, 1.06, 1.04, 1.28, 1.16];
  // 好友覆盖率按渠道、客户等级、区域不同，并逐年提升；好友的成交占比高于覆盖率
  const chF = [0.78, 1, 0.24, 0.46], lvF = [1.25, 1.05, 0.85, 0.6], areaF = [1.1, 1.15, 1, 0.92, 0.97, 0.75, 0.68], chG = [0.9, 1.15, 0.6, 0.7];
  const segW = [[0.38, 0.28, 0.24, 0.1], [0.18, 0.32, 0.36, 0.14], [0.08, 0.26, 0.42, 0.24], [0.05, 0.18, 0.42, 0.35]], segAov = [2.2, 1.25, 0.85, 0.62], ageC = [1.4, 1.05, 0.84, 0.9, 1.18], genC = [0.94, 1.08];
  const segNew = [0.03, 0.26, 0.17, 0.02], ageN = [1.7, 1.25, 0.9, 0.72, 0.55], chN = [1.35, 0.9, 0.75, 0.65], segFreq = [1.85, 1.32, 1.1, 1.02];
  const order = put(TABLE), wecom = put(WECOM_TABLE), customer = put(CUSTOMER_TABLE);
  days.forEach((dt, d) => {
    const day = iso(dt), s = season[dt.getMonth()] * (dt.getDay() % 6 ? 1.06 : 0.84), yr = d / 365, no = day.replace(/-/g, '');
    cities.forEach(({ a, ai, p, c }, ci) => TYPES.forEach((type, t) => {
      const v = 21000 * areaW[ai] * cityW[ci] * typeW[t] * s * (1 + areaG[ai] * yr) * (0.55 + r1() * 0.9), sub = PROD[type][pick(r1, [0.46, 0.33, 0.21])], lv = pick(r1, [0.24, 0.4, 0.22, 0.14]), ch = pick(r1, [0.42, 0.24, 0.22, 0.12]);
      const amount = cent(v), profit = cent(v * (areaR[ai] + cityR[ci] + typeR[t] + (r1() - 0.5) * 0.16)), qty = Math.max(1, Math.round(v / (typeP[t] * (0.85 + r1() * 0.3)))), ship = cent(v * (0.028 + r1() * 0.03));
      order(day, `SO${no}${String(ci * 3 + t).padStart(4, '0')}`, a, p, c, LEVELS[lv], CHANNELS[ch], type, sub, amount, profit, qty, ship);
      const buyers = Math.max(1, Math.round(qty / between(r2, 1.7, 2.9))), members = Math.round(buyers * between(r2, 16, 26)), cover = Math.min(0.92, chF[ch] * lvF[lv] * areaF[ai] * (0.42 + 0.13 * yr) * between(r2, 0.9, 1.1));
      const friends = Math.round(members * cover), group = Math.round(friends * Math.min(0.85, 0.36 * chG[ch] * (0.85 + 0.06 * yr) * between(r2, 0.85, 1.15))), reached = Math.round(friends * between(r2, 0.1, 0.2)), share = Math.min(0.95, cover * between(r2, 1.02, 1.22));
      wecom(day, a, p, c, LEVELS[lv], CHANNELS[ch], members, friends, group, Math.round(friends * between(r2, 0.003, 0.008) * (0.8 + 0.12 * yr)), Math.round(friends * between(r2, 0.0012, 0.0032)), reached, Math.round(reached * between(r2, 0.05, 0.11) * lvF[lv]), buyers, Math.min(buyers, Math.round(buyers * share)), amount, cent(v * Math.min(0.97, share * between(r2, 1.04, 1.18))));
      const ag = pick(r3, [0.13, 0.33, 0.28, 0.16, 0.1]), g = pick(r3, [0.57, 0.43]), sg = pick(r3, segW[lv]), cu = Math.max(1, Math.round(((buyers * ageC[ag] * genC[g]) / segAov[sg]) * between(r3, 0.9, 1.1)));
      customer(day, a, p, c, LEVELS[lv], CHANNELS[ch], AGES[ag], GENDERS[g], SEGMENTS[sg], cu, Math.round(cu * Math.min(0.8, segNew[sg] * ageN[ag] * chN[ch] * (1 - 0.06 * yr) * between(r3, 0.85, 1.15))), Math.max(cu, Math.round(cu * segFreq[sg] * between(r3, 1, 1.15))), amount);
    }));
  });

  // ———— 营业部资金：只有交易日（周一到周五）有数据；权益逐日滚动，等于昨天的加上净入金和盈亏 ————
  const r4 = rng(20250808), r6 = rng(20260303), fund = put(FUND_TABLE), branch = put('demo.dim_branch'), client = put(CLIENT_TABLE), months = new Map<string, { seen: Set<number>; turn: number; fee: number }>(), SECTOR = ['黑色', '能源化工', '农产品', '有色贵金属', '金融期货', '新能源'];
  BRANCHES.forEach(([ci, cn, bi, bn]) => branch(bi, bn, ci, cn));
  const book = BRANCHES.flatMap(([ci, , bi], i) => ['P', 'G', 'S'].map((ty, k) => ({ ci, bi, ty, k, eq: (3.2 - i * 0.13) * [1.6e8, 2.6e8, 1.9e8][k] * between(r4, 0.7, 1.25), no: +bi * 1000 + k * 100, n: Math.round([20, 8, 3][k] * between(r4, 0.6, 1.4)) })));
  days.forEach((dt, d) => {
    if (dt.getDay() % 6 === 0) return;
    const day = iso(dt), mi = dt.getFullYear() * 12 + dt.getMonth(), mood = 1 + 0.18 * Math.sin(d / 23) + 0.1 * Math.sin(d / 7);
    for (const b of book) {
      // 3701 从 2025 年 7 月起停业
      if (b.bi === '3701' && day >= '2025-07-01') continue;
      const dep = b.eq * (between(r4, -0.006, 0.0068) + (b.k === 2 ? 0.0002 : 0)), pl = b.eq * between(r4, -0.0075, 0.0078);
      b.eq = Math.max(2e6, b.eq + dep + pl);
      const turn = b.eq * between(r4, 0.35, 0.8) * mood * [1.9, 1.1, 0.7][b.k], fee = turn * [6.4e-5, 3.1e-5, 1.5e-5][b.k] * between(r4, 0.92, 1.08), used = cent(b.eq * between(r4, 0.28, 0.46)), opened = Math.round([1.6, 0.25, 0.04][b.k] * between(r4, 0, 2.2)), on = Math.min(b.n, Math.max(1, Math.round(b.n * between(r4, 0.32, 0.55) * mood)));
      fund(day, b.ci, b.bi, b.ty, cent(b.eq), used, cent(turn), cent(fee), cent(b.eq * [7.3e-5, 2e-5, 6e-6][b.k]), cent(dep), opened, on);
      // 拆到当天成交的客户头上，加起来和上面这一行一致。有一部分客户整年都不做交易
      const ws = Array.from({ length: on }, () => between(r6, 0.2, 1.8)), sum = ws.reduce((x, y) => x + y, 0), pool = Math.min(b.n, Math.max(on, Math.ceil(b.n * (0.55 + 0.15 * Math.sin(mi * 0.9 + b.no))))), from = Math.floor(r6() * pool), k = `${day.slice(0, 7)}-01|${b.ci}|${b.bi}|${b.ty}|${b.n}`, m = months.get(k) ?? { seen: new Set<number>(), turn: 0, fee: 0 };
      let t0 = cent(turn), f0 = cent(fee);
      ws.forEach((w, i) => {
        const id = b.no + ((Math.floor(mi / 5) + ((from + i) % pool)) % b.n), last = i === on - 1, t = last ? t0 : cent((turn * w) / sum), f = last ? f0 : cent((fee * w) / sum);
        t0 = cent(t0 - t); f0 = cent(f0 - f); m.seen.add(id);
        client(day, `C${id}`, b.ci, b.bi, b.ty, SECTOR[Math.floor(r6() * 6)], t, f);
      });
      m.turn += cent(turn); m.fee += cent(fee); months.set(k, m);
    }
  });
  const month = put(MONTH_TABLE);
  for (const [k, m] of months) { const [mon, ci, bi, ty, n] = k.split('|'); month(mon, ci, bi, ty, +n, m.seen.size, +(m.seen.size / +n).toFixed(4), JSON.stringify([...m.seen]), cent(m.turn), cent(m.fee), +(m.fee / m.turn).toFixed(8)); }

  // ———— 权限表：过滤规则、过滤字段的中文名、每个人能看的值 ————
  db.exec(`CREATE TABLE authz_rule.v_row_rule (table_name TEXT, dim TEXT, col_name TEXT, map_table TEXT, map_key_col TEXT, map_dim_col TEXT); CREATE TABLE authz_rule.v_row_dim (code TEXT, label TEXT, dim_values TEXT); CREATE TABLE authz_scope.v_bi_scope (user_key TEXT, dim TEXT, dim_value TEXT, source TEXT, expire_at TEXT)`);
  const full = (t?: string) => (t ? `default_catalog.${t}` : null), rule = db.prepare('INSERT INTO authz_rule.v_row_rule VALUES (?, ?, ?, ?, ?, ?)'), scope = db.prepare('INSERT INTO authz_scope.v_bi_scope VALUES (?, ?, ?, ?, ?)');
  for (const r of ROW_RULES) rule.run(full(r.table), r.dim, r.col ?? null, full(r.via), r.via ? 'branch_id' : null, r.via ? 'company_id' : null);
  for (const [code, label, vs] of [['region', '大区', AREAS.map(v => ({ value: v, label: v }))], ['org', '分公司', DICTS.company.map(x => ({ value: x.code, label: x.name }))]] as const) db.prepare('INSERT INTO authz_rule.v_row_dim VALUES (?, ?, ?)').run(code, label, JSON.stringify(vs));
  for (const [user, gs] of Object.entries(SCOPES)) for (const g of gs) scope.run(user, g.dim, g.value, g.source, g.days == null ? null : `${endOf(g.days)} 00:00:00`);

  // ———— 实时成交：今天和昨天，日盘 9:00–15:00、夜盘 21:00–23:00，一分钟一批 ————
  const r5 = rng(20260101), trade = put(TRADE_TABLE), SECTORS: [string, string, number][] = [['黑色', '上期所', 1.4], ['能源化工', '郑商所', 1.2], ['农产品', '大商所', 1], ['有色贵金属', '上期所', 1.5], ['金融期货', '中金所', 1.8], ['新能源', '广期所', 0.8]];
  const pad = (n: number) => String(n).padStart(2, '0'), today = o.end ? end : now, live = o.end ? 15 * 60 : now.getHours() * 60 + now.getMinutes();
  for (const back of [1, 0]) {
    const day = iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() - back)), stop = back ? 24 * 60 : Math.max(live, 9 * 60 + 40);
    for (let m = 0; m < stop; m++) {
      const h = m / 60, on = (h >= 9 && h < 11.5) || (h >= 13.5 && h < 15) || (h >= 21 && h < 23);
      if (!on) continue;
      const hot = h < 9.5 || (h >= 21 && h < 21.5) ? 2.1 : h >= 14.5 && h < 15 ? 1.6 : 1;
      for (const [sector, ex, w] of SECTORS) { const lots = Math.round(420 * w * hot * between(r5, 0.6, 1.5)), amt = lots * between(r5, 42000, 78000) * (0.8 + w * 0.3); trade(day, `${day} ${pad(Math.floor(h))}:${pad(m % 60)}:00`, sector, ex, lots, cent(amt), cent(amt * 4.2e-5)); }
    }
  }
  db.exec('COMMIT');
  for (const [t, c] of [[TABLE, 'stat_date'], [WECOM_TABLE, 'stat_date'], [CUSTOMER_TABLE, 'stat_date'], [FUND_TABLE, 'stat_date'], [CLIENT_TABLE, 'stat_date'], [TRADE_TABLE, 'trade_time']]) db.exec(`CREATE INDEX demo.${t.slice(5)}_i ON ${t.slice(5)} (${c})`);
  return db;
}
/** StarRocks 的写法换成 SQLite 的：日期存成文字，取前几位就是格式化 */
const LEN: Record<string, number> = { '%Y-%m-%d': 10, '%Y-%m': 7, '%Y': 4, '%Y-%m-%d %H:%i': 16 };
const translate = (sql: string) => sql
  .replace(/DATE_FORMAT\(DATE_TRUNC\('week', ([\w.`]+)\), '%Y-%m-%d'\)/gi, "date($1, 'weekday 0', '-6 days')")
  .replace(/DATE_FORMAT\(((?:MIN|MAX)\([\w.`]+\)|[\w.`]+), '([^']+)'\)/gi, (all, x: string, f: string) => (f === '%Y-%m-%d %H:00' ? `(substr(${x}, 1, 13) || ':00')` : f === '%H:%i' ? `substr(${x}, 12, 5)` : LEN[f] ? `substr(${x}, 1, ${LEN[f]})` : all));

/** 执行一条 StarRocks 写法的查询 */
export const runOn = (db: DatabaseSync, sql: string): Row[] => db.prepare(translate(sql)).all().map(r => ({ ...r }));

/** 每张表怎么过滤。open 是登记为不用过滤；via 是表上没有这个字段，经营业部维表换算。企微私域表没有登记，用来演示发布时被拦下来 */
const ROW_RULES: { table: string; dim: 'region' | 'org' | 'open'; col?: string; via?: string }[] = [
  ...[TABLE, CUSTOMER_TABLE].map(table => ({ table, dim: 'region' as const, col: 'area' })), ...[FUND_TABLE, CLIENT_TABLE, MONTH_TABLE].map(table => ({ table, dim: 'org' as const, col: 'company_id' })),
  { table: CONTACT_TABLE, dim: 'org', col: 'branch_id', via: 'demo.dim_branch' }, { table: TRADE_TABLE, dim: 'open' }, { table: 'demo.dim_branch', dim: 'open' }
];
/** 演示用户能看哪些值。* 是全部；days 是离到期还有几天，负数是已经到期 */
const SCOPES: Record<string, { dim: 'region' | 'org'; value: string; source: string; days?: number }[]> = {
  demo: [{ dim: 'region', value: '*', source: '用户角色：管理层' }, { dim: 'org', value: '*', source: '用户角色：管理层' }],
  analyst: [{ dim: 'region', value: '*', source: '审批 A-0312' }, ...['31', '32', '33', '44'].map(value => ({ dim: 'org' as const, value, source: '审批 A-0988' }))],
  viewer: [{ dim: 'region', value: '*', source: '用户角色：管理层' }, { dim: 'org', value: '*', source: '用户角色：管理层' }],
  east: [{ dim: 'region', value: '华东', source: '用户角色：大区负责人' }, ...['31', '32', '33'].map(value => ({ dim: 'org' as const, value, source: '用户角色：大区负责人' })), { dim: 'org', value: '44', source: '审批 A-1102', days: -10 }],
  newcomer: [],
  region: [{ dim: 'region', value: '*', source: '用户角色：零售业务部同事' }],
  partner: [{ dim: 'region', value: '华南', source: '审批 A-1207', days: 60 }]
};
const endOf = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return iso(d); };
/** 用本人的账号查时，数据库按行策略只给他能看的行。不在名单里的人（测试里随手写的）能看全部 */
function own(sql: string, user: string): string {
  const mine = SCOPES[user]?.filter(g => (g.days ?? 1) > 0);
  if (!mine) return sql;
  for (const { table: t, dim, col, via } of ROW_RULES) {
    const vs = mine.filter(g => g.dim === dim).map(g => g.value);
    if (dim !== 'open' && !via && !vs.includes('*')) sql = sql.replace(new RegExp(`(?<!')\\b${t}\\b`, 'g'), `(SELECT * FROM ${t} WHERE ${col} IN (${vs.map(v => `'${v}'`).join(', ')}))`);
  }
  return sql;
}

/**
 * 在模拟数仓上执行 SQL。出错的种类和真的 StarRocks 一样，页面上看到的说明也一样。
 * ctx.as 是 self 时按本人的范围过滤；space、rules 用空间账号，看全部行；不带 ctx 是读权限表的账号
 */
export function createMockExecute(o: MockOptions = {}) {
  let db: DatabaseSync | undefined;
  return async (sql: string, ctx?: Pick<QueryCtx, 'user' | 'as'>): Promise<Row[]> => {
    db ??= warehouse(o);
    if (o.latency) await new Promise(r => setTimeout(r, o.latency! * (0.6 + Math.random() * 0.8)));
    const none = (t: string) => new QueryError('no_table', `示例数仓里没有表 ${t}`, { table: t }), show = /^\s*SHOW FULL COLUMNS FROM ([\w.`]+)/i.exec(sql)?.[1].replace(/`/g, '');
    if (show) { if (!TABLES[show]) throw none(show); return TABLES[show].map(c => ({ Field: c.name, Type: c.type, Comment: c.comment })); }
    const secret = ctx && (/\bauthz_\w+\.\w+/.exec(sql)?.[0] ?? (ctx.as === 'self' && sql.includes(CONTACT_TABLE) ? CONTACT_TABLE : undefined));
    if (secret) throw new QueryError('no_access', ctx.as === 'self' ? `你的 SR 账号还没有 ${secret} 的权限，可以先申请` : `空间账号没有 ${secret} 的权限`, { table: secret });
    // 三段表名去掉 catalog
    const plain = sql.replace(/(?<!')\bdefault_catalog\./g, ''), q = ctx?.as === 'self' ? own(plain, ctx.user.id) : plain;
    try { return runOn(db, q); }
    catch (e) {
      const m = (e as Error).message, t = /no such table: ?(\S+)/.exec(m)?.[1], c = /no such column: ?(\S+)/.exec(m)?.[1].split('.').at(-1);
      throw t ? none(t) : c ? new QueryError('no_column', `表里没有列 ${c}`, { column: c }) : new QueryError('other', `查询失败：${m}（示例数仓用 SQLite 模拟，只支持常见写法）`);
    }
  };
}
type Lookup = (id: string) => Dataset | undefined;
/** 直接给引擎用的取数层（测试、图表画廊）：和服务端同一套代码，只是不经过 HTTP。这个人算空间的搭建人，用自己的账号查 */
export function createMockSource(datasets: Dataset | Record<string, Dataset> | Lookup, o: MockOptions & Partial<DataServiceOptions> & { user?: User } = {}): Required<DataSource> {
  const map = typeof datasets === 'function' ? new Proxy({}, { get: (_t, k) => datasets(String(k)), getOwnPropertyDescriptor: (_t, k) => { const v = datasets(String(k)); return v && { value: v, enumerable: true, configurable: true }; } }) : 'id' in datasets && typeof datasets.id === 'string' ? { [datasets.id]: datasets as Dataset } : (datasets as Record<string, Dataset>);
  const user = o.user ?? { id: 'demo', name: '示例用户' }, tables = Object.keys(TABLES);
  const config: BIConfig = { menu: [], dashboards: {}, published: {}, datasets: map as Record<string, Dataset>, space: ownSpace(user, tables) };
  return createDataService(fixedRepo(config), { execute: createMockExecute(o), dict: mockDict, ...o }).forUser(user, { space: 'main' });
}
/** 只有一个搭建人的空间，这些表他都能用 */
export const ownSpace = (user: User, tables: string[]): SpaceDoc => ({ title: '示例空间', kind: 'unified', account: '', on: true, members: [{ user: user.id, name: user.name, role: 'builder', tables }], tables: tables.map(name => ({ name, at: '' })) });
/** 内容固定的配置库，只够查数用 */
export const fixedRepo = (config: BIConfig) => ({ in: () => ({ load: async () => ({ config, meta: {}, revision: 1 }) }) }) as unknown as Repo;
