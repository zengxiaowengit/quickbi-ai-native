// 演示身份：地址加 ?user=viewer 选择，不写时是 demo。页面上的换身份和服务端（server/people.ts）用同一份。
export const DEMO_USERS = [
  { id: 'demo', name: '示例用户', note: '平台管理员' },
  /** 统一空间的搭建人：分到四张表，有自己建的看板 */
  { id: 'analyst', name: '分析师小王', note: '搭建人' },
  /** 看报表的人，全部数据都能看 */
  { id: 'viewer', name: '只读访客', note: '看全部数据' },
  /** 只能看华东大区和上海、江苏、浙江三个分公司 */
  { id: 'east', name: '华东负责人', note: '只看华东' },
  /** 能打开看板，还没有任何数据范围：查出来是 0 行 */
  { id: 'newcomer', name: '新同事', note: '还没有数据权限' },
  /** 部门空间的超管 */
  { id: 'region', name: '区域运营', note: '部门空间超管' },
  /** 只有一个看板 */
  { id: 'partner', name: '合作方', note: '只有一个看板' }
];
