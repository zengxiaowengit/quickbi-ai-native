// 示例的“数仓”：在服务端内存里模拟两张 StarRocks 表（固定随机种子，每次启动都一样）：
//   demo.ads_sales_order_d     销售订单日汇总
//   demo.ads_wecom_private_d   企微私域运营日汇总：和订单表同一批行（日 × 城市 × 渠道 × 客户等级），成交金额与订单表的 amount 一致；
//                              另有会员、企微好友、在群、新增 / 流失好友、群发触达、互动，以及好友带来的成交
//   demo.ads_customer_segment_d 客群日汇总：同一批行，另按年龄段、性别、客户分层（RFM）划分；成交客户、新客、订单数、成交金额
// 它按数据集定义里的 column 映射字段，所以在界面上或由 AI 基于这两张表新建的数据集也能直接查。
// 生产环境不用它：查询服务配置 execute(sql, user)，以当前用户身份在 StarRocks 上执行 toSql() 生成的 SQL。
import { isTime, toDetailSql, toSql, type Column, type DataSource, type Dataset, type Filter, type Range, type Row } from '@litebi/core';

export const TABLE = 'demo.ads_sales_order_d', WECOM_TABLE = 'demo.ads_wecom_private_d', CUSTOMER_TABLE = 'demo.ads_customer_segment_d';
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
/** 表结构：给 list_columns 用 */
export const COLUMNS: Column[] = [
  { name: 'stat_date', type: 'DATE', comment: '统计日期' }, { name: 'order_id', type: 'VARCHAR(32)', comment: '订单编号' },
  { name: 'area', type: 'VARCHAR(16)', comment: '大区' }, { name: 'province', type: 'VARCHAR(16)', comment: '省份' }, { name: 'city', type: 'VARCHAR(16)', comment: '城市' },
  { name: 'type', type: 'VARCHAR(16)', comment: '产品类型' }, { name: 'sub', type: 'VARCHAR(16)', comment: '产品小类' },
  { name: 'level', type: 'VARCHAR(8)', comment: '客户等级' }, { name: 'channel', type: 'VARCHAR(16)', comment: '销售渠道' },
  { name: 'amount', type: 'DECIMAL(18,2)', comment: '订单金额（含税）' }, { name: 'profit', type: 'DECIMAL(18,2)', comment: '利润金额' },
  { name: 'qty', type: 'BIGINT', comment: '件数' }, { name: 'ship_cost', type: 'DECIMAL(18,2)', comment: '运输成本' }
];
/** 存量列（会员、好友、在群）是当日快照：跨天相加没有意义，只用来做比率（相加后相除 = 期间平均覆盖率） */
export const WECOM_COLUMNS: Column[] = [
  ...COLUMNS.filter(c => ['stat_date', 'area', 'province', 'city', 'level', 'channel'].includes(c.name)),
  { name: 'members', type: 'BIGINT', comment: '会员数（当日存量）' },
  { name: 'wecom_friends', type: 'BIGINT', comment: '已加企微好友的会员数（当日存量）' },
  { name: 'group_members', type: 'BIGINT', comment: '已入企微群的好友数（当日存量）' },
  { name: 'new_friends', type: 'BIGINT', comment: '当日新增企微好友数' },
  { name: 'lost_friends', type: 'BIGINT', comment: '当日流失企微好友数（删除或被删）' },
  { name: 'reached', type: 'BIGINT', comment: '群发 / 朋友圈触达人数（当日去重）' },
  { name: 'engaged', type: 'BIGINT', comment: '互动人数：回复、点击、领券（当日去重）' },
  { name: 'buyers', type: 'BIGINT', comment: '成交客户数（当日去重）' },
  { name: 'wecom_buyers', type: 'BIGINT', comment: '成交客户中的企微好友数（当日去重）' },
  { name: 'gmv', type: 'DECIMAL(18,2)', comment: '成交金额（含税，与订单表 amount 一致）' },
  { name: 'wecom_gmv', type: 'DECIMAL(18,2)', comment: '企微好友的成交金额' }
];
/** 客群表：成交客户是当日去重，跨天相加为人次 */
export const CUSTOMER_COLUMNS: Column[] = [
  ...COLUMNS.filter(c => ['stat_date', 'area', 'province', 'city', 'level', 'channel'].includes(c.name)),
  { name: 'age_band', type: 'VARCHAR(8)', comment: '年龄段' }, { name: 'gender', type: 'VARCHAR(4)', comment: '性别' },
  { name: 'segment', type: 'VARCHAR(8)', comment: '客户分层（RFM：高价值 / 潜力 / 一般 / 待唤醒）' },
  { name: 'customers', type: 'BIGINT', comment: '成交客户数（当日去重）' },
  { name: 'new_customers', type: 'BIGINT', comment: '新客数：首次成交的客户' },
  { name: 'orders', type: 'BIGINT', comment: '订单数' },
  { name: 'gmv', type: 'DECIMAL(18,2)', comment: '成交金额（含税，与订单表 amount 一致）' }
];
const TABLES: Record<string, Column[]> = { [TABLE]: COLUMNS, [WECOM_TABLE]: WECOM_COLUMNS, [CUSTOMER_TABLE]: CUSTOMER_COLUMNS };

export interface MockOptions {
  /** 数据从哪天开始，默认 2023-12-01 */
  start?: Date;
  /** 数据截止日，默认昨天 */
  end?: Date;
  /** 模拟网络延迟毫秒 */
  latency?: number;
}
type Lookup = (id: string) => Dataset | Promise<Dataset>;

/** datasets：一个数据集，或按 id 查数据集定义的函数（服务端从配置库查） */
export function createMockSource(datasets: Dataset | Lookup, o: MockOptions = {}): DataSource {
  const lookup: Lookup = typeof datasets === 'function' ? datasets : id => (id === datasets.id ? datasets : Promise.reject(new Error(`没有数据集 ${id}`)));
  const dict: Record<string, string[]> = { area: AREAS, province: [], city: [], type: TYPES, sub: TYPES.flatMap(t => PROD[t]), level: LEVELS, channel: CHANNELS, age_band: AGES, gender: GENDERS, segment: SEGMENTS, day: [], week: [], month: [] };
  const cityProv: number[] = [], cityArea: number[] = [];
  AREAS.forEach((a, ai) => Object.entries(GEO[a]).forEach(([p, cs]) => {
    const pi = dict.province.push(p) - 1;
    cs.forEach(c => { dict.city.push(c); cityProv.push(pi); cityArea.push(ai); });
  }));

  const pad = (n: number) => String(n).padStart(2, '0'), iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const now = new Date(), start = o.start ?? new Date(2023, 11, 1), end = o.end ?? new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const dates: Date[] = [], dayIndex = new Map<string, number>(), dayWeek: number[] = [], dayMonth: number[] = [];
  const code = { week: new Map<string, number>(), month: new Map<string, number>() };
  const put = (k: 'week' | 'month', v: string) => { if (!code[k].has(v)) code[k].set(v, dict[k].push(v) - 1); return code[k].get(v)!; };
  for (let i = 0; ; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    if (d > end) break;
    const s = iso(d), mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
    dayIndex.set(s, i); dates.push(d); dict.day.push(s);
    dayWeek.push(put('week', iso(mon))); dayMonth.push(put('month', s.slice(0, 7)));
  }

  const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const rnd = rng(20231201);
  const nc = dict.city.length, per = nc * 3, n = dates.length * per;
  const F = { day: new Uint16Array(n), city: new Uint8Array(n), sub: new Uint8Array(n), level: new Uint8Array(n), channel: new Uint8Array(n) };
  const M: Record<string, Float64Array> = { amount: new Float64Array(n), profit: new Float64Array(n), qty: new Float64Array(n), ship_cost: new Float64Array(n) };
  const areaW = [1.5, 1.75, 1.2, 0.72, 0.8, 0.42, 0.55], areaR = [0.17, 0.145, 0.12, 0.1, 0.135, 0.075, 0.05], areaG = [0.1, 0.16, 0.05, 0.12, 0.2, 0.08, -0.04];
  const cityW = dict.city.map((_, i) => (i % 2 ? 0.62 : 1) * (0.7 + rnd() * 0.75)), cityR = dict.city.map(() => rnd() * 0.08 - 0.04);
  const typeW = [1.5, 0.82, 0.46], typeR = [0.03, 0.015, -0.07], typeP = [920, 165, 610];
  const season = [0.86, 0.72, 0.95, 0.97, 1.02, 1.12, 0.94, 0.96, 1.06, 1.04, 1.28, 1.16];
  const pick = (ws: number[]) => { let r = rnd(); for (let i = 0; i < ws.length; i++) if ((r -= ws[i]) < 0) return i; return ws.length - 1; };
  for (let d = 0, i = 0; d < dates.length; d++) {
    const dt = dates[d], s = season[dt.getMonth()] * (dt.getDay() % 6 ? 1.06 : 0.84), yr = d / 365;
    for (let c = 0; c < nc; c++) for (let t = 0; t < 3; t++, i++) {
      const a = cityArea[c], v = 21000 * areaW[a] * cityW[c] * typeW[t] * s * (1 + areaG[a] * yr) * (0.55 + rnd() * 0.9);
      F.day[i] = d; F.city[i] = c; F.sub[i] = t * 3 + pick([0.46, 0.33, 0.21]);
      F.level[i] = pick([0.24, 0.4, 0.22, 0.14]); F.channel[i] = pick([0.42, 0.24, 0.22, 0.12]);
      M.amount[i] = Math.round(v * 100) / 100;
      M.profit[i] = Math.round(v * (areaR[a] + cityR[c] + typeR[t] + (rnd() - 0.5) * 0.16) * 100) / 100;
      M.qty[i] = Math.max(1, Math.round(v / (typeP[t] * (0.85 + rnd() * 0.3))));
      M.ship_cost[i] = Math.round(v * (0.028 + rnd() * 0.03) * 100) / 100;
    }
  }
  // 企微私域运营表：同一批行，单独的随机种子（订单表的数据不受影响）。
  // 好友覆盖率按渠道（直营门店导购加好友最多，经销商最少）、客户等级、区域不同，并逐年提升；好友的成交占比高于覆盖率。
  const r2 = rng(20240618), noise = (a: number, b: number) => a + r2() * (b - a);
  for (const k of ['members', 'wecom_friends', 'group_members', 'new_friends', 'lost_friends', 'reached', 'engaged', 'buyers', 'wecom_buyers', 'wecom_gmv']) M[k] = new Float64Array(n);
  M.gmv = M.amount;
  const chF = [0.78, 1, 0.24, 0.46], lvF = [1.25, 1.05, 0.85, 0.6], areaF = [1.1, 1.15, 1, 0.92, 0.97, 0.75, 0.68], chG = [0.9, 1.15, 0.6, 0.7];
  for (let i = 0; i < n; i++) {
    const yr = F.day[i] / 365, a = cityArea[F.city[i]], ch = F.channel[i], lv = F.level[i], v = M.amount[i];
    const buyers = Math.max(1, Math.round(M.qty[i] / noise(1.7, 2.9))), members = Math.round(buyers * noise(16, 26));
    const cover = Math.min(0.92, chF[ch] * lvF[lv] * areaF[a] * (0.42 + 0.13 * yr) * noise(0.9, 1.1));
    const friends = Math.round(members * cover), group = Math.round(friends * Math.min(0.85, 0.36 * chG[ch] * (0.85 + 0.06 * yr) * noise(0.85, 1.15)));
    const reached = Math.round(friends * noise(0.1, 0.2)), share = Math.min(0.95, cover * noise(1.02, 1.22));
    M.members[i] = members; M.wecom_friends[i] = friends; M.group_members[i] = group;
    M.new_friends[i] = Math.round(friends * noise(0.003, 0.008) * (0.8 + 0.12 * yr));
    M.lost_friends[i] = Math.round(friends * noise(0.0012, 0.0032));
    M.reached[i] = reached; M.engaged[i] = Math.round(reached * noise(0.05, 0.11) * lvF[lv]);
    M.buyers[i] = buyers; M.wecom_buyers[i] = Math.min(buyers, Math.round(buyers * share));
    M.wecom_gmv[i] = Math.round(v * Math.min(0.97, share * noise(1.04, 1.18)) * 100) / 100;
  }

  // 客群表：同一批行，单独的随机种子。客户分层和客户等级相关；客单价按分层、年龄段、性别不同；年轻客群、线上渠道新客多
  const r3 = rng(20250306), n3 = (a: number, b: number) => a + r3() * (b - a);
  const pick3 = (ws: number[]) => { let r = r3(); for (let i = 0; i < ws.length; i++) if ((r -= ws[i]) < 0) return i; return ws.length - 1; };
  const C = { age: new Uint8Array(n), gender: new Uint8Array(n), seg: new Uint8Array(n) };
  for (const k of ['customers', 'new_customers', 'orders']) M[k] = new Float64Array(n);
  const segW = [[0.38, 0.28, 0.24, 0.1], [0.18, 0.32, 0.36, 0.14], [0.08, 0.26, 0.42, 0.24], [0.05, 0.18, 0.42, 0.35]];
  const segAov = [2.2, 1.25, 0.85, 0.62], ageC = [1.4, 1.05, 0.84, 0.9, 1.18], genC = [0.94, 1.08];
  const segNew = [0.03, 0.26, 0.17, 0.02], ageN = [1.7, 1.25, 0.9, 0.72, 0.55], chN = [1.35, 0.9, 0.75, 0.65], segFreq = [1.85, 1.32, 1.1, 1.02];
  for (let i = 0; i < n; i++) {
    const a = (C.age[i] = pick3([0.13, 0.33, 0.28, 0.16, 0.1])), g = (C.gender[i] = pick3([0.57, 0.43])), sg = (C.seg[i] = pick3(segW[F.level[i]]));
    const cu = Math.max(1, Math.round((M.buyers[i] * ageC[a] * genC[g] / segAov[sg]) * n3(0.9, 1.1)));
    M.customers[i] = cu;
    M.new_customers[i] = Math.round(cu * Math.min(0.8, segNew[sg] * ageN[a] * chN[F.channel[i]] * (1 - 0.06 * F.day[i] / 365) * n3(0.85, 1.15)));
    M.orders[i] = Math.max(cu, Math.round(cu * segFreq[sg] * n3(1, 1.15)));
  }

  /** 物理列 → 第 i 行的取值编号 */
  const get: Record<string, (i: number) => number> = {
    area: i => cityArea[F.city[i]], province: i => cityProv[F.city[i]], city: i => F.city[i], type: i => (F.sub[i] / 3) | 0, sub: i => F.sub[i],
    level: i => F.level[i], channel: i => F.channel[i], age_band: i => C.age[i], gender: i => C.gender[i], segment: i => C.seg[i], day: i => F.day[i], week: i => dayWeek[F.day[i]], month: i => dayMonth[F.day[i]]
  };

  /** 数据集字段 → 物理列，校验表名和列名 */
  async function table(id: string) {
    const ds = await lookup(id), cols = TABLES[ds.table];
    if (!cols) throw new Error(`示例数仓里只有表 ${Object.keys(TABLES).join('、')}，没有 ${ds.table}`);
    if (ds.dateField !== 'stat_date') throw new Error(`表 ${ds.table} 的日期列是 stat_date`);
    const has = new Set(cols.map(c => c.name));
    const dim = (k: string) => {
      if (isTime(k)) return k;
      const c = ds.dims[k]?.column ?? k;
      if (!get[c] || !has.has(c)) throw new Error(`表 ${ds.table} 没有维度列 ${c}`);
      return c;
    };
    const base = (k: string) => {
      const m = ds.measures[k], c = m.column ?? k;
      if (m.agg === 'count') return { k, count: true, c };
      if (!M[c] || !has.has(c)) throw new Error(`表 ${ds.table} 没有数值列 ${c}`);
      return { k, count: false, c };
    };
    return { ds, dim, base };
  }
  function scan(range: Range, filters: { col: string; values: string[] }[], fn: (i: number) => void) {
    const lo = Math.max(0, dayIndex.get(range.from) ?? (range.from < dict.day[0] ? 0 : dates.length));
    const hi = dayIndex.get(range.to) ?? (range.to < dict.day[0] ? -1 : dates.length - 1);
    const fs = filters.filter(f => f.values.length).map(f => {
      const ok = new Uint8Array(dict[f.col].length);
      f.values.forEach(v => { const k = dict[f.col].indexOf(v); if (k >= 0) ok[k] = 1; });
      return [get[f.col], ok] as const;
    });
    outer: for (let i = lo * per; i < (hi + 1) * per; i++) { for (const [g, ok] of fs) if (!ok[g(i)]) continue outer; fn(i); }
  }
  const wait = () => new Promise(r => setTimeout(r, o.latency ? o.latency * (0.6 + Math.random() * 0.8) : 0));
  const cols = (t: Awaited<ReturnType<typeof table>>, fs: Filter[]) => fs.map(f => ({ col: t.dim(f.field), values: f.values }));

  return {
    async dateRange(id) { await table(id); return { from: dict.day[0], to: dict.day.at(-1)! }; },
    async values(id, field) { const t = await table(id); await wait(); return dict[t.dim(field)].slice(); },
    async columns(name) { if (!TABLES[name]) throw new Error(`示例数仓里只有表 ${Object.keys(TABLES).join('、')}，没有 ${name}`); return TABLES[name]; },

    async query(req) {
      await wait();
      const t = await table(req.dataset), dims = req.dims, dc = dims.map(t.dim), gs = dc.map(c => get[c]), sz = dc.map(c => dict[c].length);
      const bases = req.measures.filter(m => !t.ds.measures[m].ratio).map(t.base), map = new Map<number, number[]>();
      scan(req.range, cols(t, req.filters), i => {
        let k = 0;
        for (let j = 0; j < gs.length; j++) k = k * sz[j] + gs[j](i);
        let r = map.get(k);
        if (!r) map.set(k, (r = new Array(bases.length).fill(0)));
        for (let j = 0; j < bases.length; j++) r[j] += bases[j].count ? 1 : M[bases[j].c][i];
      });
      let rows: Row[] = [...map.keys()].sort((a, b) => a - b).map(k => {
        const s = map.get(k)!, row: Row = {};
        let r = k;
        for (let j = dims.length - 1; j >= 0; j--) { row[dims[j]] = dict[dc[j]][r % sz[j]]; r = Math.floor(r / sz[j]); }
        bases.forEach((b, j) => { row[b.k] = s[j]; });
        for (const m of req.measures) { const def = t.ds.measures[m]; if (def.ratio) row[m] = row[def.ratio[1]] ? row[def.ratio[0]] / row[def.ratio[1]] : null; }
        return row;
      });
      const s = req.sort;
      if (s) rows.sort((a, b) => (s.desc ? b[s.key] - a[s.key] : a[s.key] - b[s.key]));
      if (req.limit) rows = rows.slice(0, req.limit);
      return { rows, sql: toSql(t.ds, req) };
    },

    async detail(req) {
      await wait();
      const t = await table(req.dataset), ids: number[] = [];
      scan(req.range, cols(t, req.filters), i => ids.push(i));
      const s = req.sort ?? { key: 'day', desc: true }, mc = t.ds.measures[s.key] ? t.base(s.key).c : null;
      const g = mc ? (i: number) => M[mc][i] : get[t.dim(s.key)];
      ids.sort((a, b) => (s.desc ? g(b) - g(a) : g(a) - g(b)) || a - b);
      const key = t.ds.rowKey?.field;
      return {
        total: ids.length,
        rows: ids.slice(req.offset, req.offset + req.limit).map(i => ({
          ...(key && { [key]: `SO${dict.day[F.day[i]].replace(/-/g, '')}${String(i % per).padStart(4, '0')}` }),
          ...Object.fromEntries(req.dims.map(f => [f, dict[t.dim(f)][get[t.dim(f)](i)]])),
          ...Object.fromEntries(req.measures.map(m => { const b = t.base(m); return [m, b.count ? 1 : M[b.c][i]]; }))
        })),
        sql: toDetailSql(t.ds, { ...req, sort: s })
      };
    }
  };
}
