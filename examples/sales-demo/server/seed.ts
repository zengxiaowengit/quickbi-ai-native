// 示例的初始配置：配置库为空时（首次启动）写进数据库。之后的修改都在数据库里，带版本历史。
// 生产环境不需要它：数据集和看板由管理员、业务人员或 AI 在界面 / 接口上创建。
import type { BIConfig, Dataset } from '@anbi/core';

/** 销售订单日汇总表 */
export const sales: Dataset = {
  id: 'sales',
  title: '销售订单',
  desc: '销售订单日汇总，含区域、产品、渠道、客户等级维度',
  table: 'demo.ads_sales_order_d',
  dateField: 'stat_date',
  rowKey: { field: 'order_id', label: '订单编号' },
  dims: {
    area: { label: '区域', values: ['华东', '华南', '华北', '华中', '西南', '西北', '东北'] },
    province: { label: '省份' },
    city: { label: '城市' },
    type: { label: '产品类型', values: ['技术产品', '办公用品', '家具产品'] },
    sub: { label: '产品小类' },
    level: { label: '客户等级', values: ['高级', '中级', '低级', '其它'] },
    channel: { label: '销售渠道', values: ['线上商城', '直营门店', '经销商', '企业直购'] }
  },
  measures: {
    amount: { label: '订单金额', unit: '元', desc: '含税成交金额' },
    profit: { label: '利润金额', unit: '元' },
    qty: { label: '订单数量', unit: '件', decimals: 0 },
    cost: { label: '运输成本', column: 'ship_cost', unit: '元' },
    rate: { label: '利润率', ratio: ['profit', 'amount'], format: 'percent', desc: '利润金额 / 订单金额，先汇总再相除' },
    price: { label: '客单价', ratio: ['amount', 'qty'], unit: '元/件', desc: '订单金额 / 订单数量' }
  }
};

/** 营业部资金日汇总表：权益、保证金是时点值，活跃客户数是表里算好的去重数；营业部存编码，名称来自平台字典 */
export const fund: Dataset = {
  id: 'fund',
  title: '营业部资金',
  desc: '营业部每天的客户权益、保证金、成交额、手续费和客户数，按客户类型分',
  owner: '零售业务数据组',
  table: 'demo.ads_branch_fund_d',
  dateField: 'stat_date',
  grain: ['branch', 'client_type'],
  detail: ['day', 'company', 'branch', 'client_type', 'equity', 'margin', 'turnover', 'fee', 'net_deposit', 'active_clients'],
  dims: {
    company: { label: '分公司', column: 'company_id', dict: 'company' },
    branch: { label: '营业部', column: 'branch_id', dict: 'branch', parent: 'company' },
    client_type: { label: '客户类型', codes: { P: '自然人', G: '法人', S: '特殊法人' }, values: ['自然人', '法人', '特殊法人'] }
  },
  measures: {
    equity: { label: '客户权益', nature: 'stock', unit: '元', desc: '日终权益。看一段时间时取最后一个交易日' },
    equity_avg: { label: '日均权益', column: 'equity', nature: 'stock', time: 'avg', unit: '元', desc: '区间里每个交易日权益的平均' },
    margin: { label: '保证金占用', nature: 'stock', unit: '元' },
    risk: { label: '风险度', ratio: ['margin', 'equity'], format: 'percent', desc: '保证金占用 / 客户权益' },
    turnover: { label: '成交额', unit: '元' },
    fee: { label: '手续费收入', unit: '元' },
    fee_target: { label: '手续费目标', unit: '元', desc: '按交易日平摊的目标' },
    fee_rate: { label: '费率（万分之）', expr: 'fee / turnover * 10000', decimals: 3, desc: '手续费收入 / 成交额 × 10000' },
    net_deposit: { label: '净入金', unit: '元', desc: '入金减出金，可能为负' },
    new_clients: { label: '新开户数', unit: '户', decimals: 0 },
    active_clients: { label: '活跃客户数', additive: false, unit: '户', decimals: 0, desc: '当天有成交的客户，按营业部、客户类型去重算好，不能相加' }
  }
};
/** 公司合计：和营业部资金同一张表，但是“大家看一样的”，只留公司和分公司两层，看不到单个营业部 */
const fundCompany: Dataset = {
  id: 'fund_company', title: '公司合计', desc: '全公司和各分公司的权益、手续费和目标，能打开看板的人看到的都一样', owner: fund.owner, table: fund.table, dateField: fund.dateField, view: 'same', viewBy: '示例用户', viewAt: '2026-03-02',
  dims: { company: fund.dims.company, client_type: fund.dims.client_type },
  measures: Object.fromEntries(['equity', 'fee', 'fee_target', 'net_deposit', 'new_clients'].map(k => [k, fund.measures[k]]))
};
/** 客户成交明细：人数去重、比率都在底表上算，按哪个维度看、看多长时间都对 */
export const clients: Dataset = {
  id: 'clients', title: '客户成交', desc: '每个客户每天的成交额和手续费，看成交客户数、户均和费率用它', owner: '零售业务数据组', table: 'demo.dwd_client_trade_d', dateField: 'stat_date',
  detail: ['day', 'company', 'branch', 'client_type', 'sector', 'turnover', 'fee'],
  dims: {
    company: { label: '分公司', column: 'company_id', dict: 'company' },
    branch: { label: '营业部', column: 'branch_id', dict: 'branch', parent: 'company' },
    client_type: { label: '客户类型', codes: { P: '自然人', G: '法人', S: '特殊法人' }, values: ['自然人', '法人', '特殊法人'] },
    sector: { label: '品种板块', values: ['黑色', '能源化工', '农产品', '有色贵金属', '金融期货', '新能源'] }
  },
  measures: {
    clients: { label: '成交客户数', agg: 'distinct', column: 'client_id', unit: '户', decimals: 0, desc: '有成交的客户，按客户号去重' },
    turnover: { label: '成交额', unit: '元' }, fee: { label: '手续费收入', unit: '元' },
    fee_avg: { label: '户均手续费', ratio: ['fee', 'clients'], unit: '元/户', desc: '手续费收入 / 成交客户数' },
    fee_rate: { label: '费率（万分之）', expr: 'fee / turnover * 10000', decimals: 3, desc: '手续费收入 / 成交额 × 10000' }
  }
};
/** 客户月汇总：一月一行。活跃客户数、活跃率是表里算好的，只在营业部 × 客户类型上原样显示；要合并时用去重列重新算 */
const clientMonth: Dataset = {
  id: 'client_month', title: '客户月汇总', desc: '每月的客户总数、活跃客户数和活跃率', owner: '零售业务数据组', table: 'demo.ads_client_month_m', dateField: 'stat_month', timeGrain: 'month', grain: ['branch', 'client_type'],
  dims: { company: { label: '分公司', column: 'company_id', dict: 'company' }, branch: { label: '营业部', column: 'branch_id', dict: 'branch', parent: 'company' }, client_type: { label: '客户类型', codes: { P: '自然人', G: '法人', S: '特殊法人' }, values: ['自然人', '法人', '特殊法人'] } },
  measures: {
    total: { label: '客户总数', column: 'total_clients', nature: 'stock', unit: '户', decimals: 0, desc: '月末客户数' },
    active: { label: '活跃客户数', column: 'active_bm', agg: 'distinct', unit: '户', decimals: 0, desc: '当月有成交的客户，去重' },
    active_rate: { label: '活跃率', ratio: ['active', 'total'], format: 'percent', desc: '活跃客户数 / 客户总数' },
    active_done: { label: '活跃率（表里算好的）', column: 'active_rate', nature: 'rate', format: 'percent', desc: '只能按营业部 × 客户类型、逐月看，不能汇总' }
  }
};
/** 实时成交表：一分钟一批 */
export const trade: Dataset = {
  id: 'trade', title: '实时成交', desc: '全公司逐分钟成交，延迟约 1 分钟', table: 'demo.rt_trade_1m', dateField: 'stat_date', timeField: 'trade_time', realtime: true,
  dims: { sector: { label: '品种板块', values: ['黑色', '能源化工', '农产品', '有色贵金属', '金融期货', '新能源'] }, exchange: { label: '交易所' } },
  measures: { turnover: { label: '成交额', unit: '元' }, lots: { label: '成交手数', unit: '手', decimals: 0 }, fee: { label: '手续费', unit: '元' } }
};

const dashboards: BIConfig['dashboards'] = {
    overview: {
      title: '经营总览', dataset: 'sales',
      widgets: [
        { id: 'kpi', type: 'kpi', title: '核心指标', w: 12, measures: ['amount', 'profit', 'rate', 'qty', 'price', 'cost'], style: { note: '环比对比上一个等长区间，同比对比去年同期。' } },
        { id: 'trend', type: 'trend', title: '销售趋势', w: 8, h: 344,
          variants: [{ name: '订单金额', measures: ['amount'] }, { name: '利润金额', measures: ['profit'] }, { name: '订单数量', measures: ['qty'] }] },
        { id: 'mix', type: 'pie', title: '产品类型占比', w: 4, h: 344, dims: ['type'], measures: ['amount'], link: true },
        { id: 'area', type: 'bar', title: '区域订单销售情况', w: 6, h: 344, dims: ['area'], measures: ['amount', 'profit'], drill: ['area', 'province', 'city'], link: true, jump: 'detail', style: { ref: { value: 'avg' } } },
        { id: 'level', type: 'stack', title: '区域订单数量概览', w: 6, h: 344, dims: ['area'], series: 'level', measures: ['qty'], link: true, jump: 'detail' },
        { id: 'cross', type: 'cross', title: '产品销售详情', w: 12, dims: ['area', 'province', 'type'], measures: ['amount', 'profit', 'rate', 'qty', 'price', 'cost'], bar: 'amount', link: true,
          calc: [{ m: 'amount', fn: 'share' }, { m: 'amount', fn: 'yoy' }],
          style: { rules: [{ m: 'rate', op: '<', value: 0.1, tone: 'bad' }, { m: 'amount:yoy', op: '<', value: 0, tone: 'warn' }] } }
      ]
    },
    region: {
      title: '区域分析', dataset: 'sales',
      widgets: [
        { id: 'goal', type: 'goal', title: '区域目标完成率', w: 4, h: 376, dims: ['area'], measures: ['amount'], growth: 1.1, link: true },
        { id: 'quad', type: 'scatter', title: '省份四象限', w: 8, h: 376, dims: ['province'], measures: ['amount', 'rate'], link: true, jump: 'detail' },
        { id: 'heat', type: 'heat', title: '区域热力图', w: 7, h: 368, dims: ['area'], measures: ['amount'], link: true },
        { id: 'rank', type: 'rank', title: '销售排行', w: 5, h: 368, dims: ['province'], measures: ['amount'], top: 8, link: true, jump: 'detail', calc: [{ fn: 'yoy' }],
          variants: [{ name: '省份', dims: ['province'] }, { name: '城市', dims: ['city'] }] },
        { id: 'pivot', type: 'cross', title: '区域 × 产品类型', w: 12, dims: ['area', 'province'], cols: 'type', measures: ['amount', 'rate'], link: true }
      ]
    },
    product: {
      title: '产品分析', dataset: 'sales',
      widgets: [
        { id: 'ptrend', type: 'area', title: '产品类型销售走势', w: 8, h: 352, series: 'type', measures: ['amount'], style: { smooth: true } },
        { id: 'chan', type: 'bar', title: '渠道销售对比', w: 4, h: 352, dims: ['channel'], measures: ['amount'], link: true, jump: 'detail', style: { labels: true } },
        { id: 'subrank', type: 'rank', title: '产品小类排行', w: 5, h: 376, dims: ['sub'], measures: ['amount'], top: 8, other: true, link: true, jump: 'detail',
          variants: [{ name: '金额', measures: ['amount'] }, { name: '利润', measures: ['profit'] }, { name: '数量', measures: ['qty'] }] },
        { id: 'sublevel', type: 'stack', title: '小类客户等级构成', w: 7, h: 376, dims: ['sub'], series: 'level', measures: ['amount'], percent: true, horizontal: true, link: true },
        { id: 'pcross', type: 'cross', title: '产品渠道明细', w: 12, dims: ['type', 'sub', 'channel'], measures: ['amount', 'profit', 'rate', 'qty', 'price'], bar: 'amount', link: true }
      ]
    },
    detail: {
      title: '订单明细', dataset: 'sales',
      widgets: [
        { id: 'list', type: 'detail', title: '订单明细表', w: 12, dims: ['day', 'area', 'province', 'city', 'type', 'sub', 'channel', 'level'], measures: ['amount', 'profit', 'qty', 'cost'] }
      ]
    },
    branch: {
      title: '营业部经营', desc: '客户权益、手续费和客户情况，按分公司、营业部看', dataset: 'fund',
      controls: ['date', { id: 'org', kind: 'tree', label: '机构', levels: ['company', 'branch'] }, 'client_type'],
      tabs: [{ id: 'analysis', title: '分析' }, { id: 'list', title: '明细' }],
      widgets: [
        { id: 'banner', type: 'text', title: '通栏标题', w: 12, style: { look: 'banner' }, text: '# 手续费增长来自哪里，权益有没有跟上\n统计范围：{{日期}}' },
        { id: 'kpi', type: 'kpi', title: '核心指标', w: 12, measures: ['equity', 'risk', 'turnover', 'fee', 'net_deposit', 'new_clients'], calc: [{ m: 'fee', fn: 'ytd' }], style: { note: '权益、风险度取期末；其余为期间合计。' } },
        { id: 'brief', type: 'text', title: '本期小结', tab: 'analysis', w: 12, style: { look: 'note' }, text: '期末客户权益 **{{equity}}**，同比 :trend[{{equity:yoy}}]；手续费 **{{fee}}**，同比 :trend[{{fee:yoy}}]。\n\n- 权益、风险度取期末，成交额、手续费是期间合计\n- 点图里的分公司、营业部，其他图表会跟着筛选' },
        { id: 'eq', type: 'trend', title: '客户权益走势', tab: 'analysis', w: 8, measures: ['equity'], style: { smooth: true } },
        { id: 'type', type: 'pie', title: '权益构成', tab: 'analysis', w: 4, dims: ['client_type'], measures: ['equity'], link: true },
        { id: 'combo', type: 'combo', title: '成交额与费率', tab: 'analysis', w: 8, dims: ['month'], measures: ['turnover', 'fee_rate'], link: true },
        { id: 'goal', type: 'goal', title: '手续费目标完成率', tab: 'analysis', w: 4, dims: ['company'], measures: ['fee'], target: 'fee_target', link: true },
        { id: 'cash', type: 'waterfall', title: '各分公司净入金', tab: 'analysis', w: 6, dims: ['company'], measures: ['net_deposit'], style: { labels: true } },
        { id: 'rank', type: 'rank', title: '营业部手续费排行', tab: 'analysis', w: 6, dims: ['branch'], measures: ['fee'], top: 10, link: true, calc: [{ fn: 'yoy' }] },
        { id: 'sum', type: 'cross', title: '营业部汇总', tab: 'list', w: 12, dims: ['company', 'branch'], measures: ['equity', 'equity_avg', 'risk', 'turnover', 'fee', 'fee_rate', 'net_deposit'], subtotal: true, bar: 'equity' },
        { id: 'rows', type: 'detail', title: '每日明细', tab: 'list', w: 12, dims: ['day', 'company', 'branch', 'client_type'], measures: ['equity', 'margin', 'turnover', 'fee', 'net_deposit', 'active_clients'] }
      ]
    },
    clients: {
      title: '客户经营', desc: '成交客户、户均贡献和活跃率。两个数据集共用上面的查询条件', dataset: 'clients',
      controls: ['date', { id: 'org', kind: 'tree', label: '机构', levels: ['company', 'branch'] }, 'client_type'],
      widgets: [
        { id: 'kpi', type: 'kpi', title: '客户概况', w: 12, measures: ['clients', 'fee', 'fee_avg', 'fee_rate'], style: { note: '成交客户数按客户号去重，跨天、跨营业部不会重复计算。' } },
        { id: 'active', type: 'combo', title: '活跃客户与活跃率', dataset: 'client_month', w: 8, dims: ['month'], measures: ['active', 'active_rate'] },
        { id: 'sector', type: 'pie', title: '各板块手续费', w: 4, dims: ['sector'], measures: ['fee'], link: true },
        { id: 'rank', type: 'rank', title: '营业部户均手续费', w: 5, dims: ['branch'], measures: ['fee_avg'], top: 10, link: true },
        { id: 'month', type: 'cross', title: '分公司活跃情况', dataset: 'client_month', w: 7, dims: ['company', 'branch'], measures: ['total', 'active', 'active_rate'], subtotal: true }
      ]
    },
    company: {
      title: '公司日报', desc: '全公司口径，能打开的人看到的数都一样', dataset: 'fund_company', controls: ['date', 'client_type'],
      widgets: [
        { id: 'kpi', type: 'kpi', title: '公司总体', w: 12, measures: ['equity', 'fee', 'net_deposit', 'new_clients'], style: { note: '权益取期末；其余为期间合计。' } },
        { id: 'fee', type: 'trend', title: '手续费走势', w: 8, measures: ['fee'] },
        { id: 'goal', type: 'goal', title: '各分公司目标完成率', w: 4, dims: ['company'], measures: ['fee'], target: 'fee_target', link: true },
        { id: 'sum', type: 'cross', title: '分公司汇总', w: 12, dims: ['company'], measures: ['equity', 'fee', 'fee_target', 'net_deposit', 'new_clients'], bar: 'equity' }
      ]
    },
    live: {
      title: '实时成交', desc: '当天逐分钟成交，每 30 秒刷新', dataset: 'trade', controls: ['date', 'sector'], refresh: 30,
      widgets: [
        { id: 'kpi', type: 'kpi', title: '当日累计', w: 12, measures: ['turnover', 'lots', 'fee'] },
        { id: 'min', type: 'area', title: '分时成交额', w: 8, series: 'sector', measures: ['turnover'], grain: 'minute' },
        { id: 'mix', type: 'rank', title: '板块排行', w: 4, dims: ['sector'], measures: ['turnover'], link: true, calc: [{ fn: 'share' }] },
        { id: 'heat', type: 'heat', title: '板块 × 小时', w: 12, dims: ['sector'], measures: ['lots'], grain: 'hour', style: { labels: true } }
      ]
    },
    /** 除了“网页”，每种组件放一张：挑图时照着看，README 的截图也从这里来 */
    charts: {
      title: '图表一览', desc: '看板里能放的组件，每种一张', dataset: 'sales',
      widgets: [
        { id: 'text', type: 'text', title: '通栏标题', w: 12, style: { look: 'banner' }, text: '# 图表一览\n点图上的一块能联动、下钻，点“编辑”能换字段。统计范围：{{日期}}' },
        { id: 'kpi', type: 'kpi', title: '指标卡', w: 12, measures: ['amount', 'profit', 'rate', 'qty', 'price', 'cost'] },
        { id: 'trend', type: 'trend', title: '趋势图', w: 5, h: 320, measures: ['amount'] },
        { id: 'area', type: 'area', title: '面积图', w: 4, h: 320, series: 'type', measures: ['amount'], style: { smooth: true } },
        { id: 'gauge', type: 'gauge', title: '仪表盘', w: 3, h: 320, measures: ['amount'], growth: 1.15 },
        { id: 'bar', type: 'bar', title: '柱图', w: 4, h: 320, dims: ['area'], measures: ['amount'], drill: ['area', 'province', 'city'], link: true },
        { id: 'combo', type: 'combo', title: '组合图', w: 4, h: 320, dims: ['month'], measures: ['amount', 'rate'], lines: ['rate'], right: ['rate'] },
        { id: 'stack', type: 'stack', title: '堆积柱图', w: 4, h: 320, dims: ['area'], series: 'level', measures: ['qty'], link: true },
        { id: 'pie', type: 'pie', title: '环图', w: 3, h: 320, dims: ['type'], measures: ['amount'], link: true },
        { id: 'rose', type: 'pie', title: '玫瑰图', w: 4, h: 320, dims: ['area'], measures: ['amount'], rose: true, link: true },
        { id: 'treemap', type: 'treemap', title: '矩形树图', w: 5, h: 320, dims: ['area', 'province'], measures: ['amount'] },
        { id: 'radar', type: 'radar', title: '雷达图', w: 4, h: 340, dims: ['area'], series: 'type', measures: ['amount'] },
        { id: 'funnel', type: 'funnel', title: '漏斗图', w: 4, h: 340, dims: ['channel'], measures: ['amount'] },
        { id: 'scatter', type: 'scatter', title: '散点图', w: 4, h: 340, dims: ['province'], measures: ['amount', 'rate', 'qty'] },
        { id: 'sankey', type: 'sankey', title: '桑基图', w: 7, h: 380, dims: ['area', 'type', 'channel'], measures: ['amount'] },
        { id: 'waterfall', type: 'waterfall', title: '瀑布图', w: 5, h: 380, dims: ['area'], measures: ['profit'], style: { labels: true } },
        { id: 'heat', type: 'heat', title: '热力图', w: 6, h: 340, dims: ['area'], measures: ['amount'] },
        { id: 'rank', type: 'rank', title: '排行榜', w: 3, h: 340, dims: ['province'], measures: ['amount'], top: 7, calc: [{ fn: 'yoy' }] },
        { id: 'goal', type: 'goal', title: '目标完成率', w: 3, h: 340, dims: ['area'], measures: ['amount'], growth: 1.1 },
        { id: 'cross', type: 'cross', title: '交叉表', w: 12, dims: ['area', 'province'], cols: 'type', measures: ['amount', 'rate'], subtotal: true, bar: 'amount', style: { rules: [{ m: 'rate', op: '<', value: 0.1, tone: 'bad' }] } },
        { id: 'detail', type: 'detail', title: '明细表', w: 12, dims: ['day', 'area', 'province', 'city', 'type', 'channel'], measures: ['amount', 'profit', 'qty'] }
      ]
    }
};

/** 每个看板发布给哪些用户角色（people.ts） */
const TO: Record<string, string[]> = { charts: ['lead', 'area'], overview: ['lead', 'area'], region: ['lead', 'area', 'partner'], product: ['lead', 'area'], detail: ['lead', 'area'], company: ['lead', 'area', 'branch'], branch: ['lead', 'branch'], clients: ['lead', 'branch'], live: ['lead', 'branch'] };

export const seedConfig: BIConfig = {
  menu: [
    { id: 'charts', title: '组件示例', items: ['charts'] },
    { id: 'analysis', title: '经营分析', items: ['overview', 'region', 'product'] },
    { id: 'branch', title: '营业部', items: ['company', 'branch', 'clients', 'live'] },
    { id: 'query', title: '明细查询', items: ['detail'] }
  ],
  datasets: { sales, fund, fund_company: fundCompany, clients, client_month: clientMonth, trade },
  dashboards,
  published: Object.fromEntries(Object.entries(structuredClone(dashboards)).map(([id, d]) => [id, { ...d, roles: TO[id] }])),
  // 系统设置：只写和默认值不同的，上线后管理员在界面上改
  settings: {
    controls: ['date', 'area', 'type', 'channel', 'level'],
    aiNotes: '“销售额”指订单金额（amount），“毛利”指利润金额（profit），“毛利率”指利润率（rate）。'
  }
};
