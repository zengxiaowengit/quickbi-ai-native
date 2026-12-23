// 第一次启动时准备的演示内容：统一空间的初始看板、搭建人自己建的看板、一个部门空间。已经有的不动。
import { docKey, MENU_KEY, SPACE_KEY, type Dashboard, type Dataset, type Published, type User } from '@anbi/core';
import type { Repo } from '@anbi/server';
import { CUSTOMER_TABLE, WECOM_TABLE } from './mock-warehouse';
import { ACCOUNTS, USERS } from './people';
import { sales, seedConfig } from './seed';

const PLACE = { area: sales.dims.area, province: sales.dims.province, city: sales.dims.city, level: sales.dims.level, channel: sales.dims.channel };

/** 搭建人的看板：渠道分析已经发布；企微私域是草稿，它的表没有登记过滤方式，发布时会被拦下来 */
const channel: Dashboard = {
  title: '渠道分析', desc: '四个渠道的销售额、利润和客单价', dataset: 'sales',
  widgets: [
    { id: 'kpi', type: 'kpi', title: '核心指标', w: 12, measures: ['amount', 'profit', 'rate', 'price'] },
    { id: 'trend', type: 'trend', title: '各渠道走势', w: 8, series: 'channel', measures: ['amount'] },
    { id: 'share', type: 'pie', title: '渠道占比', w: 4, dims: ['channel'], measures: ['amount'], link: true },
    { id: 'sum', type: 'cross', title: '渠道 × 产品类型', w: 12, dims: ['channel'], cols: 'type', measures: ['amount', 'rate'] }
  ]
};
const wecomData: Dataset = {
  id: 'wecom', title: '企微私域', desc: '会员、企微好友和好友成交', owner: '零售业务数据组', table: WECOM_TABLE, dateField: 'stat_date', dims: PLACE,
  measures: { friends: { label: '企微好友数', column: 'wecom_friends', nature: 'stock', unit: '人', decimals: 0 }, new_friends: { label: '新增好友数', unit: '人', decimals: 0 }, gmv: { label: '成交金额', unit: '元' }, wecom_gmv: { label: '好友成交金额', unit: '元' }, share: { label: '好友成交占比', ratio: ['wecom_gmv', 'gmv'], format: 'percent', desc: '好友成交金额 / 成交金额' } }
};
const wecom: Dashboard = {
  title: '企微私域', desc: '还在搭，没有发布', dataset: 'wecom',
  widgets: [
    { id: 'kpi', type: 'kpi', title: '核心指标', w: 12, measures: ['friends', 'new_friends', 'wecom_gmv', 'share'] },
    { id: 'trend', type: 'trend', title: '好友成交走势', w: 8, measures: ['wecom_gmv'] },
    { id: 'area', type: 'bar', title: '各区域好友数', w: 4, dims: ['area'], measures: ['friends'], link: true }
  ]
};

/** 部门空间 */
const segmentData: Dataset = {
  id: 'segment', title: '客群', desc: '成交客户数、新客数和成交金额，按年龄、性别、客户分层看', owner: '零售业务数据组', table: CUSTOMER_TABLE, dateField: 'stat_date',
  dims: { ...PLACE, age: { label: '年龄段', column: 'age_band' }, gender: { label: '性别', values: ['女', '男'] }, segment: { label: '客户分层', values: ['高价值', '潜力', '一般', '待唤醒'] } },
  measures: { gmv: { label: '成交金额', unit: '元' }, orders: { label: '订单数', unit: '单', decimals: 0 }, new_customers: { label: '新客数', unit: '人', decimals: 0 }, price: { label: '笔单价', ratio: ['gmv', 'orders'], unit: '元/单', desc: '成交金额 / 订单数' } }
};
const segment: Dashboard = {
  title: '客群分析', desc: '谁在买、买多少', dataset: 'segment', controls: ['date', 'area', 'segment'],
  widgets: [
    { id: 'kpi', type: 'kpi', title: '核心指标', w: 12, measures: ['gmv', 'orders', 'new_customers', 'price'] },
    { id: 'trend', type: 'area', title: '各分层成交走势', w: 8, series: 'segment', measures: ['gmv'] },
    { id: 'age', type: 'pie', title: '年龄构成', w: 4, dims: ['age'], measures: ['gmv'], link: true },
    { id: 'area', type: 'bar', title: '各区域新客', w: 6, dims: ['area'], measures: ['new_customers'], link: true },
    { id: 'sum', type: 'cross', title: '分层 × 性别', w: 6, dims: ['segment'], cols: 'gender', measures: ['gmv', 'price'] }
  ]
};

const add = (id: string, d: Dashboard, roles?: string[]) => [{ kind: 'dashboard' as const, id, body: d, base: 0 }, ...(roles ? [{ kind: 'published' as const, id, body: { ...d, roles } satisfies Published, base: 0 }] : [])];

export async function setup(repo: Repo) {
  const { demo, analyst, region } = USERS;
  if (await repo.seed(seedConfig, '示例初始配置', demo)) {
    const { config, meta } = await repo.load(), menu = [...config.menu, { id: 'channels', title: '渠道与私域', items: ['channels', 'wecom'] }];
    await repo.commit(analyst, [{ kind: 'dataset', id: 'wecom', body: wecomData, base: 0 }, ...add('channels', channel, ['lead']), ...add('wecom', wecom), { kind: 'menu', id: 'main', body: menu, base: meta[MENU_KEY].version }], { text: '新建看板：渠道分析、企微私域' });
  } else await keepOpen(repo, demo);
  if (!repo.spaces().some(([id]) => id === 'retail')) {
    await repo.saveSpace(demo, 'retail', { title: '零售业务部', kind: 'dept', desc: '零售业务部自己的看板', account: ACCOUNTS[1].name, owners: [{ user: region.id, name: region.name }] }, true);
    await repo.pushTables({ id: 'service:platform', name: '数据平台' }, 'retail', { add: [CUSTOMER_TABLE], note: '首批' });
    const dept = repo.in('retail'), { config, meta } = await dept.load(), s = config.space!;
    await dept.commit(region, [
      { kind: 'space', id: 'main', body: { ...s, members: [...s.members, { user: 'linxiao', name: '林晓', role: 'builder', tables: [CUSTOMER_TABLE] }] }, base: meta[SPACE_KEY].version },
      { kind: 'dataset', id: 'segment', body: segmentData, base: 0 }, ...add('segment', segment, ['retail', 'lead']), { kind: 'menu', id: 'main', body: [{ id: 'g1', title: '客户经营', items: ['segment'] }], base: meta[MENU_KEY].version }
    ], { text: '新建看板：客群分析' });
  }
}
/** 从旧版本升上来的演示库：已发布的看板还没有选用户角色，补上演示的，原来能看的人接着能看 */
async function keepOpen(repo: Repo, by: User) {
  const { config, meta } = await repo.load(), todo = Object.entries(config.published).filter(([, d]) => !d.roles);
  if (todo.length) await repo.commit(by, todo.map(([id, d]) => ({ kind: 'published', id, body: { ...d, roles: seedConfig.published[id]?.roles ?? ['lead'] }, base: meta[docKey('published', id)].version })), { by: 'system', text: '升级：给已发布的看板选上用户角色' });
}
