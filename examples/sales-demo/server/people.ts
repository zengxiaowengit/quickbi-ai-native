// 演示用的身份、用户角色和空间。人名、部门都是编的。
// 生产环境里这些分别来自：登录态、管理控制台、配置库（平台管理员和空间超管在页面上设）。
import type { Person, SpaceAccount, SpaceDoc, User, UserRole } from '@anbi/core';
import { DEMO_USERS } from '../src/users';
import { CLIENT_TABLE, CONTACT_TABLE, FUND_TABLE, MONTH_TABLE, TABLE, TRADE_TABLE, WECOM_TABLE } from './mock-warehouse';

/** 演示身份：请求头 x-anbi-user 选择（页面地址加 ?user=viewer）。不写时是 demo */
export const USERS: Record<string, User> = Object.fromEntries(DEMO_USERS.map(({ id, name }) => [id, { id, name }]));

/** 其他同事：空间成员、用户角色里的人，找人时也能找到 */
const OTHERS: Person[] = [
  { user: 'chenbo', name: '陈博', dept: '数据平台部' }, { user: 'zhouning', name: '周宁', dept: '数据平台部' }, { user: 'liutong', name: '刘桐', dept: '总部' }, { user: 'hejing', name: '何静', dept: '总部' },
  { user: 'sunyue', name: '孙悦', dept: '华南大区' }, { user: 'wuhao', name: '吴昊', dept: '华北大区' }, { user: 'zhaolei', name: '赵磊', dept: '上海分公司' }, { user: 'qianfang', name: '钱芳', dept: '江苏分公司' }, { user: 'lixiang', name: '李想', dept: '广东分公司' },
  { user: 'linxiao', name: '林晓', dept: '零售业务部' }, { user: 'zhenghang', name: '郑航', dept: '零售业务部' }
];
const DEPT: Record<string, string> = { demo: '数据平台部', analyst: '数据平台部', viewer: '总部', east: '华东大区', newcomer: '上海分公司', region: '零售业务部', partner: '外部合作' };
export const PEOPLE: Person[] = [...Object.values(USERS).map(u => ({ user: u.id, name: u.name, dept: DEPT[u.id] })), ...OTHERS];

/** 用户角色：在管理控制台配，发布看板时选。members 是里面有谁 */
export const ROLES: (Omit<UserRole, 'people'> & { members: string[] })[] = [
  { id: 'lead', name: '管理层', sees: '全部大区和分公司', members: ['demo', 'viewer', 'liutong', 'hejing'] },
  { id: 'area', name: '大区负责人', sees: '自己的大区和分公司', members: ['east', 'newcomer', 'sunyue', 'wuhao'] },
  { id: 'branch', name: '分公司经理', sees: '自己的分公司', members: ['east', 'newcomer', 'zhaolei', 'qianfang', 'lixiang'] },
  { id: 'partner', name: '合作方', sees: '申请到的大区', members: ['partner'] },
  { id: 'retail', name: '零售业务部同事', dept: '零售业务部', sees: '全部大区', members: ['region', 'linxiao', 'zhenghang'] }
];

/** 空间账号：每个空间用一个账号查数，连着不同的库 */
export const ACCOUNTS: SpaceAccount[] = [{ name: 'anbi_space_main', source: '数据中台' }, { name: 'anbi_space_retail', source: '数据集市' }];

const at = '2026-03-02';
/** 统一空间。数据集已经用到的表会自动加上，这里另外写上搭报表时还能选的 */
export const MAIN_SPACE: Partial<SpaceDoc> = {
  title: '统一空间', desc: '数据团队建的公司级看板', account: ACCOUNTS[0].name,
  members: [
    { user: 'demo', name: USERS.demo.name, role: 'owner' }, { user: 'analyst', name: USERS.analyst.name, role: 'builder', tables: [TABLE, FUND_TABLE, WECOM_TABLE, 'demo.dim_branch'] },
    { user: 'chenbo', name: '陈博', role: 'builder', tables: [FUND_TABLE, CLIENT_TABLE, MONTH_TABLE, TRADE_TABLE, 'demo.dim_branch'] }
  ],
  tables: [TABLE, FUND_TABLE, CLIENT_TABLE, MONTH_TABLE, TRADE_TABLE, WECOM_TABLE, CONTACT_TABLE, 'demo.dim_branch'].map(name => ({ name, at })),
  notes: '“手续费”指手续费收入，不含交易所返还。'
};
