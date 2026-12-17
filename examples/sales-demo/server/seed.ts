// 示例的初始配置：配置库为空时（首次启动）写进数据库。之后的修改都在数据库里，带版本历史。
// 生产环境不需要它：数据集和看板由管理员、业务人员或 AI 在界面 / 接口上创建。
import type { BIConfig, Dataset } from '@litebi/core';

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

export const seedConfig: BIConfig = {
  menu: [
    { id: 'analysis', title: '经营分析', items: ['overview', 'region', 'product'] },
    { id: 'query', title: '明细查询', items: ['detail'] }
  ],
  datasets: { sales },
  dashboards: {
    overview: {
      title: '经营总览', dataset: 'sales',
      widgets: [
        { id: 'kpi', type: 'kpi', title: '核心指标', w: 12, measures: ['amount', 'profit', 'rate', 'qty', 'price', 'cost'], style: { note: '环比对比上一个等长区间，同比对比去年同期。' } },
        { id: 'trend', type: 'trend', title: '销售趋势', w: 8, h: 300,
          variants: [{ name: '订单金额', measures: ['amount'] }, { name: '利润金额', measures: ['profit'] }, { name: '订单数量', measures: ['qty'] }] },
        { id: 'mix', type: 'pie', title: '产品类型占比', w: 4, h: 300, dims: ['type'], measures: ['amount'], link: true },
        { id: 'area', type: 'bar', title: '区域订单销售情况', w: 6, h: 300, dims: ['area'], measures: ['amount', 'profit'], drill: ['area', 'province', 'city'], link: true, jump: 'detail', style: { ref: { value: 'avg' } } },
        { id: 'level', type: 'stack', title: '区域订单数量概览', w: 6, h: 300, dims: ['area'], series: 'level', measures: ['qty'], link: true, jump: 'detail' },
        { id: 'cross', type: 'cross', title: '产品销售详情', w: 12, dims: ['area', 'province', 'type'], measures: ['amount', 'profit', 'rate', 'qty', 'price', 'cost'], bar: 'amount', link: true,
          calc: [{ m: 'amount', fn: 'share' }, { m: 'amount', fn: 'yoy' }],
          style: { rules: [{ m: 'rate', op: '<', value: 0.1, tone: 'bad' }, { m: 'amount:yoy', op: '<', value: 0, tone: 'warn' }] } }
      ]
    },
    region: {
      title: '区域分析', dataset: 'sales',
      widgets: [
        { id: 'goal', type: 'goal', title: '区域目标完成率', w: 4, h: 330, dims: ['area'], measures: ['amount'], growth: 1.1, link: true },
        { id: 'quad', type: 'scatter', title: '省份四象限', w: 8, h: 330, dims: ['province'], measures: ['amount', 'rate'], link: true, jump: 'detail' },
        { id: 'heat', type: 'heat', title: '区域月度热力图', w: 7, h: 320, dims: ['area'], measures: ['amount'], link: true },
        { id: 'rank', type: 'rank', title: '销售排行', w: 5, h: 320, dims: ['province'], measures: ['amount'], top: 8, link: true, jump: 'detail', calc: [{ fn: 'yoy' }],
          variants: [{ name: '省份', dims: ['province'] }, { name: '城市', dims: ['city'] }] },
        { id: 'pivot', type: 'cross', title: '区域 × 产品类型', w: 12, dims: ['area', 'province'], cols: 'type', measures: ['amount', 'rate'], link: true }
      ]
    },
    product: {
      title: '产品分析', dataset: 'sales',
      widgets: [
        { id: 'ptrend', type: 'area', title: '产品类型销售走势', w: 8, h: 310, series: 'type', measures: ['amount'], style: { smooth: true } },
        { id: 'chan', type: 'bar', title: '渠道销售对比', w: 4, h: 310, dims: ['channel'], measures: ['amount'], link: true, jump: 'detail', style: { labels: true } },
        { id: 'subrank', type: 'rank', title: '产品小类排行', w: 5, h: 330, dims: ['sub'], measures: ['amount'], top: 8, other: true, link: true, jump: 'detail',
          variants: [{ name: '金额', measures: ['amount'] }, { name: '利润', measures: ['profit'] }, { name: '数量', measures: ['qty'] }] },
        { id: 'sublevel', type: 'stack', title: '小类客户等级构成', w: 7, h: 330, dims: ['sub'], series: 'level', measures: ['amount'], percent: true, horizontal: true, link: true },
        { id: 'pcross', type: 'cross', title: '产品渠道明细', w: 12, dims: ['type', 'sub', 'channel'], measures: ['amount', 'profit', 'rate', 'qty', 'price'], bar: 'amount', link: true }
      ]
    },
    detail: {
      title: '订单明细', dataset: 'sales',
      widgets: [
        { id: 'list', type: 'detail', title: '订单明细表', w: 12, dims: ['day', 'area', 'province', 'city', 'type', 'sub', 'channel', 'level'], measures: ['amount', 'profit', 'qty', 'cost'] }
      ]
    }
  }
};
