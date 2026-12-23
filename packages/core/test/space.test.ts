// 空间和平台角色：谁能改什么、拦住时说找谁。页面、AI、服务端都走 checkRights，这里从命令测。
import { beforeEach, describe, expect, test } from 'vitest';
import {
  builtinWidgets, checkSpace, createEngine, createMemoryStore, DEFAULT_SETTINGS, lackOf, lostSets, roleIn, tableImpact, usedSets,
  type BIConfig, type Dashboard, type DataSource, type Dataset, type MemoryStore, type SpaceDoc, type SpaceService, type User
} from '../src';

const ds = (id: string, title: string, table: string, o: Partial<Dataset> = {}): Dataset => ({ id, title, table, dateField: 'dt', dims: { area: { label: '区域', values: ['华东', '华南'] } }, measures: { fee: { label: '手续费', unit: '元' } }, ...o });
const board = (title: string, dataset: string, o: Partial<Dashboard> = {}): Dashboard => ({ title, dataset, widgets: [{ id: 'w1', type: 'bar', title: '图', w: 6, dims: ['area'], measures: ['fee'] }], ...o });
const space = (o: Partial<SpaceDoc> = {}): SpaceDoc => ({
  title: '统一空间', kind: 'unified', account: 'bi_main', on: true, tables: ['dw.fund', 'dw.cust', 'dw.total'].map(name => ({ name, at: '2026-12-01' })),
  members: [{ user: 'chen', name: '陈默', role: 'owner' }, { user: 'lin', name: '林晓', role: 'builder', tables: ['dw.fund'] }], ...o
});
const conf = (o: Partial<SpaceDoc> = {}): BIConfig => ({
  menu: [{ id: 'f', title: '目录', items: ['fund', 'total'] }], published: { total: { ...board('公司总览', 'total'), roles: ['mgr'] } },
  datasets: { fund: ds('fund', '营业部资金', 'dw.fund'), cust: ds('cust', '客户', 'dw.cust'), total: ds('total', '公司合计', 'dw.total', { view: 'same', viewBy: '陈默', viewAt: '2026-12-02' }) },
  dashboards: { fund: board('营业部业绩', 'fund'), total: board('公司总览', 'total') }, space: space(o)
});
const source: DataSource = { dateRange: async () => ({ from: '2025-01-01', to: '2026-12-20' }), values: async () => ['华东'], query: async () => ({ rows: [] }), detail: async () => ({ rows: [], total: 0 }) };
const PEOPLE: Record<string, User> = { chen: { id: 'chen', name: '陈默' }, lin: { id: 'lin', name: '林晓' }, zhou: { id: 'zhou', name: '周宁' }, zhao: { id: 'zhao', name: '赵磊' } };

let store: MemoryStore, checked: { errors: { text: string; how: string }[]; confirm?: string };
const spaces = { people: async (q: string) => [{ user: 'zheng', name: '郑航', dept: '数据部' }].filter(p => [p.user, p.name].includes(q)), publishCheck: async () => ({ ...checked, warnings: [], people: 35 }) } as unknown as SpaceService;
const open = (who: string, id = 'fund') => createEngine({ store: store.as(PEOPLE[who]), user: PEOPLE[who], source }, id);
beforeEach(() => { checked = { errors: [] }; store = createMemoryStore(conf(), { types: builtinWidgets, admins: ['zhou'], creator: { id: 'chen', name: '陈默' }, spaces }); });

describe('空间设置', () => {
  test('名称、类型、成员、表都要写对，至少留一个超管', () => {
    expect(() => checkSpace(space())).not.toThrow();
    for (const [o, why] of [[{ title: '' }, '1–20 字'], [{ kind: 'x' as never }, '类型'], [{ members: [] }, '至少留一个超管'], [{ notes: '字'.repeat(2001) }, '最多 2,000 字'], [{ members: [...space().members, space().members[0]] }, '重复'], [{ defaults: { range: 'year' } }, '默认时间范围']] as [Partial<SpaceDoc>, string][]) expect(() => checkSpace(space(o)), why).toThrow(why);
  });
  test('角色按成员算；没有空间信息时什么都能做', () => {
    expect([roleIn(space(), 'chen'), roleIn(space(), 'lin'), roleIn(space(), 'zhao'), roleIn(undefined, 'zhao')]).toEqual(['owner', 'builder', 'viewer', 'owner']);
  });
  test('表不在空间里的，超管也不能用；带 default_catalog 的是同一张表', () => {
    expect(lackOf(space(), 'chen', { table: 'dw.other' })).toEqual(['dw.other']);
    expect(lackOf(space(), 'lin', { sql: 'SELECT a.dt, a.fee FROM default_catalog.dw.fund a JOIN dw.cust b ON a.id = b.id' })).toEqual(['dw.cust']);
  });
  test('移出一张表影响谁；去掉几张表后哪些数据集不能再用', () => {
    const c = conf();
    expect(tableImpact(c, 'dw.total').boards.map(([id]) => id)).toEqual(['total']);
    expect(lostSets(c, 'lin', []).map(d => d.title)).toEqual(['营业部资金']);
    expect(usedSets(c.dashboards.fund)).toEqual(['fund']);
  });
});

describe('搭建人', () => {
  test('只能用分到的表建数据集，报错写明是哪张表、找谁', async () => {
    const e = await open('lin');
    await expect(e.run('save_dataset', { dataset: ds('mine', '我的', 'dw.cust') })).rejects.toThrow('表 dw.cust 没有分给你，请联系空间超管（陈默）分配');
    await expect(e.run('save_dataset', { dataset: ds('mine', '我的', 'ods.x') })).rejects.toThrow('表 ods.x 不在「统一空间」里，表由数据平台推过来');
    await e.run('save_dataset', { dataset: ds('mine', '我的', 'dw.fund') }); await e.stored(true);
    expect((await e.run('list_datasets')).map((d: { id: string }) => d.id)).toEqual(['fund', 'mine']);
  });
  test('看板只能用自己能用的数据集，别人用了别的数据集的看板也不能改', async () => {
    const e = await open('lin');
    await expect(e.run('create_dashboard', { title: '客户', dataset: 'cust' })).rejects.toThrow('看板「客户」用到的数据集「客户」你不能用');
    await e.run('open_dashboard', { dashboard: 'total' });
    expect(e.notEditable()).toContain('公司合计');
    await expect(e.run('update_dashboard', { title: '改名' })).rejects.toThrow('你不能用');
  });
  test('不能改看数方式，也不能改“大家看一样的”数据集', async () => {
    store = createMemoryStore(conf({ members: [space().members[0], { user: 'lin', name: '林晓', role: 'builder', tables: ['dw.fund', 'dw.total'] }] }), { types: builtinWidgets, creator: { id: 'chen', name: '陈默' } });
    const e = await open('lin');
    await expect(e.run('set_dataset_view', { dataset: 'fund', view: 'same' })).rejects.toThrow('空间超管（陈默）才能改看数方式');
    await expect(e.run('save_dataset', { dataset: ds('total', '公司合计2', 'dw.total') })).rejects.toThrow('是“大家看一样的”，它的 SQL 和字段只有空间超管（陈默）才能改');
    // 绕过命令直接改也不行
    expect(() => e.edit(c => { c.datasets.fund.view = 'same'; })).toThrow('看数方式只有空间超管（陈默）才能改');
  });
  test('自己建的能发布、下线、删除；别人建的写明找谁', async () => {
    const e = await open('lin');
    await expect(e.run('publish_dashboard', { roles: ['mgr'] })).rejects.toThrow('看板「营业部业绩」是陈默建的，请他或空间超管（陈默）来做');
    await expect(e.run('delete_dashboard', { dashboard: 'fund' })).rejects.toThrow('是陈默建的，请他或空间超管（陈默）');
    const { dashboard } = await e.run('create_dashboard', { title: '手续费周报', dataset: 'fund', widgets: board('', 'fund').widgets });
    await e.run('publish_dashboard', { roles: ['mgr', 'mgr'] });
    expect(e.conf.published[dashboard].roles).toEqual(['mgr']);
    expect(e.publishState()).toBe('published');
    await e.run('unpublish_dashboard'); await e.run('delete_dashboard', { dashboard }); await e.stored(true);
  });
  test('不能绕过草稿直接发布别的内容，不能打开明细开关、存快照、换回以前发布的内容', async () => {
    const e = await open('lin'), { dashboard } = await e.run('create_dashboard', { title: '周报', dataset: 'fund', widgets: board('', 'fund').widgets });
    expect(() => e.edit(c => { c.published[dashboard] = board('别的', 'cust'); })).toThrow('只能把现在的草稿发布出去');
    await expect(e.run('update_dashboard', { detail: true })).rejects.toThrow('“允许看明细和导出”只有空间超管（陈默）才能改');
    await expect(e.run('create_release', { name: '改版前' })).rejects.toThrow('空间超管（陈默）才能存快照');
    await expect(e.run('restore_version', { kind: 'published', version: 1 })).rejects.toThrow('只有空间超管能直接换回以前发布的内容');
  });
  test('改不了成员和空间说明；命令清单里没有不能用的', async () => {
    const e = await open('lin'), names = e.tools().map(t => t.name);
    await expect(e.run('set_members', { members: [{ user: 'lin', role: 'owner' }] })).rejects.toThrow('空间超管（陈默）才能设置成员');
    expect(() => e.edit(c => { c.space!.members[1].tables = ['dw.cust']; })).toThrow('成员只有空间超管（陈默）才能改');
    expect(() => e.edit(c => { c.space!.notes = 'x'; })).toThrow('给 AI 的说明');
    for (const n of ['set_members', 'set_dataset_view', 'check_access', 'create_space', 'update_settings']) expect(names).not.toContain(n);
    expect(names).toContain('publish_dashboard');
  });
});

describe('空间超管', () => {
  test('加搭建人、分配表、改角色；搭建人马上能进来', async () => {
    const e = await open('chen'), r = await e.run('set_members', { members: [{ user: 'zheng', name: '', tables: ['dw.cust'] }].map(({ name: _n, ...m }) => m) });
    expect(r.members.at(-1)).toEqual({ user: 'zheng', name: '郑航', role: 'builder', tables: ['dw.cust'] });
    await e.stored(true);
    const z = await createEngine({ store: store.as({ id: 'zheng', name: '郑航' }), user: { id: 'zheng', name: '郑航' }, source });
    expect([z.role, (await z.run('list_datasets')).map((d: { id: string }) => d.id)]).toEqual(['builder', ['cust']]);
    await expect(e.run('set_members', { members: [{ user: 'nobody' }] })).rejects.toThrow('找不到工号 nobody');
    await expect(e.run('set_members', { members: [{ user: 'lin', tables: ['dw.none'] }] })).rejects.toThrow('没有这些表：dw.none');
  });
  test('去掉表时说出哪些数据集不能再用；至少留一个超管', async () => {
    const e = await open('chen');
    expect((await e.run('set_members', { members: [{ user: 'lin', tables: [] }] })).notes).toContain('营业部资金');
    await expect(e.run('set_members', { members: [{ user: 'chen', role: 'none' }] })).rejects.toThrow('至少留一个超管');
    await expect(e.run('set_members', { members: [{ user: 'chen', role: 'builder' }] })).rejects.toThrow('至少留一个超管');
  });
  test('看数方式记下谁、哪天改的；撤销也要重新记', async () => {
    const e = await open('chen');
    await e.run('set_dataset_view', { dataset: 'fund', view: 'same' });
    expect(e.conf.datasets.fund).toMatchObject({ view: 'same', viewBy: '陈默', viewAt: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
    // 改别的内容不动看数方式
    await e.run('save_dataset', { dataset: ds('fund', '营业部资金2', 'dw.fund', { view: 'each' }) });
    expect(e.conf.datasets.fund).toMatchObject({ title: '营业部资金2', view: 'same' });
    await e.run('set_dataset_view', { dataset: 'fund', view: 'each' });
    expect('viewBy' in e.conf.datasets.fund).toBe(false);
  });
  test('移出表：说明影响，搭建人分到的也去掉；不能自己加表、不能改名称', async () => {
    const e = await open('chen');
    expect(await e.run('remove_space_table', { table: 'dw.fund' })).toMatchObject({ datasets: ['营业部资金'], boards: [] });
    expect(e.conf.space!.members[1].tables).toEqual([]);
    expect(() => e.edit(c => { c.space!.tables.push({ name: 'dw.new', at: '2026-12-20' }); })).toThrow('由数据平台推过来');
    expect(() => e.edit(c => { c.space!.title = '新名字'; })).toThrow('平台管理员才能改空间的名称');
    await expect(e.run('update_settings', { brand: '星图' })).rejects.toThrow('平台管理员才能改系统设置');
  });
  test('发布前检查有错误就拦住；要确认的先确认', async () => {
    const e = await open('chen');
    checked = { errors: [{ text: '渠道费用月表没有登记要不要按行过滤', how: '请数仓登记。' }] };
    await expect(e.run('publish_dashboard', { roles: ['mgr'] })).rejects.toThrow('不能发布：渠道费用月表没有登记');
    checked = { errors: [], confirm: '选中的 35 人会看到公司合计的全部数据' };
    await expect(e.run('publish_dashboard', { roles: ['mgr'] })).rejects.toThrow('发布前要确认：选中的 35 人会看到公司合计的全部数据');
    expect(await e.run('publish_dashboard', { roles: ['mgr'], confirmed: true })).toMatchObject({ published: true, people: 35 });
    // 内容没变、只换角色也要能发布
    expect((await e.run('publish_dashboard', { roles: ['mgr', 'all'], confirmed: true })).changes).toBe('发布给哪些用户角色');
  });
  test('预览范围只影响自己，查数时带上', async () => {
    const asked: unknown[] = [], e = await createEngine({ store: store.as(PEOPLE.chen), user: PEOPLE.chen, source: { ...source, dateRange: async (_d, via) => { asked.push(via); return { from: '2025-01-01', to: '2026-12-20' }; } } }, 'fund');
    await e.run('set_preview_scope', { scope: 'mine' });
    expect(asked).toEqual([{ board: 'fund' }, { board: 'fund', mine: true }]);
    // 数据集不在当前看板里时不写看板
    expect(e.via('cust')).toEqual({ mine: true });
  });
  test('新建看板用空间的默认时间范围，没设过按最近 30 天；看板自己写了的不动', async () => {
    const e = await open('chen'), first = (id: string) => e.conf.dashboards[id].controls?.[0];
    const a = await e.run('create_dashboard', { title: '甲', dataset: 'fund' });
    expect(first(a.dashboard)).toMatchObject({ kind: 'date', default: { preset: 'last30' } });
    await e.run('update_space_notes', { notes: '规模指管理规模', range: 'month' });
    const b = await e.run('create_dashboard', { title: '乙', dataset: 'fund', controls: ['area', 'date'] });
    expect(e.conf.dashboards[b.dashboard].controls).toEqual(['area', { id: 'date', kind: 'date', default: { preset: 'month' } }]);
    expect(DEFAULT_SETTINGS.defaultRange).toBe('year');
  });
});

describe('平台管理员和看报表的人', () => {
  test('平台管理员不是成员：改系统设置、换超管可以，看板和说明不能改', async () => {
    const e = await open('zhou');
    expect([e.role, e.canAdmin, e.canEdit]).toEqual(['viewer', true, false]);
    await e.run('update_settings', { brand: '星图' }); await e.run('undo'); await e.stored(true);
    await expect(e.run('update_dashboard', { title: 'x' })).rejects.toThrow('空间的成员才能修改看板');
    e.edit(c => { c.space!.members.unshift({ user: 'gao', name: '高洁', role: 'owner' }); }); await e.stored(true);
    expect(() => e.edit(c => { c.space!.notes = 'x'; })).toThrow('给 AI 的说明');
    expect(() => e.edit(c => { c.space!.members.at(-1)!.tables = ['dw.cust']; })).toThrow('成员');
  });
  test('看报表的人不能改；“大家看一样的”默认不能看明细、不能导出，超管打开后可以', async () => {
    const viewer = async (d: Partial<Dashboard> = {}) => createEngine({ config: { ...conf(), dashboards: { fund: board('营业部业绩', 'fund'), total: board('公司总览', 'total', d) }, published: {} }, source, user: PEOPLE.zhao, role: 'viewer', admin: false }, 'total');
    const e = await viewer();
    await expect(e.run('update_widget', { widget: 'w1', patch: { title: 'x' } })).rejects.toThrow('空间的成员才能修改组件');
    await expect(e.run('query_detail', { dataset: 'total' })).rejects.toThrow('这个看板没有打开明细和导出');
    await expect(e.run('export_dashboard', { format: 'xlsx' })).rejects.toThrow('这个看板没有打开明细和导出');
    expect([e.noRows('fund', 'fund'), (await viewer({ detail: true })).noRows()]).toEqual(['', '']);
  });
});

test('启动时自动打开的看板，显示出来才记一次；之后每次打开都记', async () => {
  const seen: string[] = [], mine = store.as(PEOPLE.chen), e = await createEngine({ store: { ...mine, track: x => { seen.push(`${x.type} ${x.board}`); } }, user: PEOPLE.chen, source }, 'fund');
  // 页面停在空间设置里：没有看到看板
  expect(seen).toEqual([]);
  e.shown(); e.shown();
  expect(seen).toEqual(['open fund']);
  await e.run('open_dashboard', { dashboard: 'total' });
  e.shown();
  expect(seen).toEqual(['open fund', 'open total']);
});
