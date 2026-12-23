// 空间类命令：空间、成员、表、看数方式、发布前检查、权限检查。页面上的空间设置也是调这些命令。
import type { Engine } from '../engine';
import { A, B, I, O, S } from '../schema';
import { lostSets, MAX_SPACE_NOTES, memberOf, ROLE_NAMES, SPACE_ID, SPACE_KINDS, SPACE_RANGES, tableImpact, VIEW_NAMES } from '../space';
import { plainTable } from '../sql-check';
import type { LogQuery, Person, PresetKey, SpaceDoc, SpacePatch, SpaceService } from '../types';
import { fail, list, PRESETS } from '../util';
import { DID, title, type CommandDef } from './shared';

const svc = (e: Engine): SpaceService => e.store.spaces ?? fail('当前环境没有空间，不支持这个操作');
const here = (e: Engine): SpaceDoc => e.conf.space ?? fail('当前环境没有空间，不支持这个操作');
const PERSON = S('工号，用 search_people 按姓名找'), SPACE = S('空间 id，见 list_spaces');
const plain = (e: Engine, id?: string) => (id ? e.conf.datasets[id]?.title ?? id : '');

/** 工号对应的人。写了姓名就用写的，不然到管理控制台找 */
async function personOf(e: Engine, user: string, name?: string): Promise<Person> {
  const known = memberOf(e.conf.space, user);
  if (name?.trim() || known) return { user, name: name?.trim() || known!.name };
  return (await svc(e).people(user)).find(p => p.user === user) ?? fail(`找不到工号 ${user}，先用 search_people 按姓名找`);
}
const spaceOf = async (e: Engine, key: string) => { const all = await svc(e).list(); return all.find(s => s.id === key || s.title === key) ?? fail(`没有空间 ${key}。可用：${list(all.map(s => `${s.id}（${s.title}）`))}`); };

interface MemberArg { user: string; name?: string; role?: 'owner' | 'builder' | 'none'; tables?: string[] }
interface SpaceArg { title?: string; desc?: string; account?: string; on?: boolean; owners?: string[] }
const toPatch = async (e: Engine, a: SpaceArg & { kind?: SpaceDoc['kind'] }): Promise<SpacePatch> => ({
  ...(a.title != null && { title: a.title.trim() }), ...(a.kind && { kind: a.kind }), ...(a.desc != null && { desc: a.desc }), ...(a.account && { account: a.account }), ...(a.on != null && { on: a.on }),
  ...(a.owners && { owners: await Promise.all(a.owners.map(u => personOf(e, u))) })
});
const SPACE_FIELDS = { desc: S('说明'), account: S('空间账号，见 list_spaces 的 accounts'), owners: A(PERSON, '空间超管的工号') };

export const spaceCommands: Record<string, CommandDef> = {
  // ———————————————— 空间 ————————————————
  list_spaces: {
    kind: 'read', rare: true, board: false, title: '列出空间', desc: '能进的空间和你在里面的角色；平台管理员看到全部，和能选的空间账号。', params: O(),
    run: async (_a, e) => ({ current: e.space, spaces: await svc(e).list(), ...(e.canAdmin && { accounts: await svc(e).accounts() }) })
  },
  switch_space: {
    kind: 'view', rare: true, board: false, title: '切换空间', desc: '换到另一个空间，看板、数据集和表都跟着换。对话也留在新的空间里。', params: O({ space: SPACE }, ['space']),
    say: a => a.space,
    async run(a: { space: string }, e) {
      const s = await spaceOf(e, a.space);
      if (!s.role) fail(`你不是「${s.title}」的成员，请让它的空间超管把你加进去`);
      if (!s.on) fail(`「${s.title}」已经停用`);
      await e.stored();
      e.emit('space', s.id);
      return { space: s.id, title: s.title, role: ROLE_NAMES[s.role!] };
    }
  },
  create_space: {
    kind: 'edit', rare: true, who: 'admin', level: 'danger', board: false, undoable: false, title: '新建空间', desc: '建一个空间并指定超管。用户明确要求时才用。',
    params: O({ title: S('名称，1–20 字，不能重名'), id: S('英文短 id，用在地址里，可省略'), kind: S('dept 部门空间（默认）、unified 统一空间（全平台一个）', { enum: Object.keys(SPACE_KINDS) }), ...SPACE_FIELDS }, ['title', 'account', 'owners']),
    say: a => a.title,
    async run(a: SpaceArg & { title: string; id?: string; kind?: SpaceDoc['kind']; owners: string[] }, e) {
      if (!a.owners.length) fail('至少指定一个空间超管');
      const id = a.id ?? `s${Math.random().toString(36).slice(2, 8)}`;
      if (!SPACE_ID.test(id)) fail('空间 id 只能用小写字母开头的字母、数字、短横线，最长 32 位');
      return { page: 1, space: await svc(e).save(id, await toPatch(e, { kind: 'dept', ...a }), true) };
    }
  },
  update_space: {
    kind: 'edit', rare: true, who: 'admin', level: 'danger', board: false, undoable: false, title: '修改空间', desc: '改名称、说明、空间账号、超管，或停用、启用（on）。停用后成员进不来，看的人打不开，内容保留。用户明确要求时才用。',
    params: O({ space: SPACE, title: S('新名称'), on: B('false 停用，true 启用'), ...SPACE_FIELDS }, ['space']),
    say: a => `${a.space}${a.on === false ? ' 停用' : a.on ? ' 启用' : ''}`,
    async run(a: SpaceArg & { space: string }, e) {
      const s = await spaceOf(e, a.space), r = await svc(e).save(s.id, await toPatch(e, a));
      if (s.id === e.space) await e.sync();
      return { page: 1, space: r };
    }
  },

  // ———————————————— 成员和表 ————————————————
  set_members: {
    kind: 'edit', rare: true, who: 'owner', level: 'danger', board: false, title: '设置成员', desc: '加成员、改角色、分配表、移出。只写要改的人；tables 整体替换这个人能用的表。看报表的人不用加进来，发布时选用户角色。',
    params: O({ members: A(O({ user: PERSON, name: S('姓名，可省略'), role: S('owner 空间超管、builder 搭建人（默认）、none 移出', { enum: ['owner', 'builder', 'none'] }), tables: A(S('库名.表名'), '搭建人能用的表，见 list_space_tables') }, ['user'])) }, ['members']),
    say: (a, e) => a.members.map((m: MemberArg) => { const old = memberOf(e.conf.space, m.user), n = m.name ?? old?.name ?? m.user; return m.role === 'none' ? `移出${n}` : !old ? `加入${n}（${ROLE_NAMES[m.role ?? 'builder']}）` : [m.role && m.role !== old.role && `${n}改成${ROLE_NAMES[m.role]}`, m.tables && `${n}能用 ${m.tables.length} 张表`].filter(Boolean).join('，') || n; }).join('；'),
    async run(a: { members: MemberArg[] }, e) {
      const s = here(e), all = new Set(s.tables.map(t => plainTable(t.name))), people = await Promise.all(a.members.map(m => personOf(e, m.user, m.name)));
      for (const m of a.members) { const bad = (m.tables ?? []).filter(t => !all.has(plainTable(t))); if (bad.length) fail(`「${s.title}」里没有这些表：${bad.join('、')}`); }
      const lost = a.members.flatMap(m => (m.tables && memberOf(s, m.user)?.role === 'builder' ? lostSets(e.conf, m.user, m.tables) : [])).map(d => d.title);
      e.edit(c => {
        const x = c.space!;
        a.members.forEach((m, i) => {
          const at = x.members.findIndex(y => y.user === m.user), old = x.members[at];
          if (m.role === 'none') { if (old) x.members.splice(at, 1); return; }
          const role = m.role ?? old?.role ?? 'builder', next = { user: m.user, name: people[i].name, role, ...(role === 'builder' && { tables: [...new Set((m.tables ?? old?.tables ?? []).map(plainTable))].sort() }) };
          old ? (x.members[at] = next) : x.members.push(next);
        });
      });
      return { page: 1, members: e.conf.space?.members, ...(lost.length && { notes: `这些数据集他不能再用来搭报表：${[...new Set(lost)].join('、')}。已有的看板不受影响` }) };
    }
  },
  search_people: {
    kind: 'read', rare: true, board: false, title: '找人', desc: '按姓名、工号在管理控制台找人，加成员、权限检查时用。', params: O({ q: S('姓名或工号') }, ['q']),
    say: a => a.q,
    run: async (a: { q: string }, e) => ({ people: await svc(e).people(a.q.trim()) })
  },
  list_space_tables: {
    kind: 'read', rare: true, board: false, title: '列出空间里的表', desc: '你能用来搭报表的表：负责人、级别、怎么过滤、敏感字段个数、分给了谁。user 写某个成员时，还给出他自己的 SR 账号能不能查。表由数据平台推过来，这里不能加。', params: O({ user: PERSON }),
    async run(a: { user?: string }, e) {
      const { tables, asOf } = await svc(e).tables(a.user), s = here(e);
      return { tables: tables.map(t => ({ ...t, filter: t.filter === 'open' ? '不用过滤' : t.filter === 'none' ? '没有登记，“各看各的”查不出数' : `按${t.filter.map(f => f.label).join('、')}过滤`, ...(e.isOwner && { assigned: s.members.filter(m => m.tables?.map(plainTable).includes(plainTable(t.name))).map(m => m.name) }) })), ...(asOf && { asOf }) };
    }
  },
  remove_space_table: {
    kind: 'edit', rare: true, who: 'owner', level: 'danger', board: false, title: '移出表', desc: '把一张表移出空间，用到它的数据集马上查不出数。先看返回的影响；用户明确要求时才用。',
    params: O({ table: S('库名.表名') }, ['table']),
    say: a => a.table,
    run(a: { table: string }, e) {
      const s = here(e), t = plainTable(a.table), hit = tableImpact(e.conf, t);
      if (!s.tables.some(x => plainTable(x.name) === t)) fail(`「${s.title}」里没有表 ${a.table}`);
      e.edit(c => {
        c.space!.tables = c.space!.tables.filter(x => plainTable(x.name) !== t);
        for (const m of c.space!.members) if (m.tables) m.tables = m.tables.filter(x => plainTable(x) !== t);
      });
      return { page: 1, datasets: hit.datasets.map(d => d.title), boards: hit.boards.map(([, d]) => d.title) };
    }
  },
  update_space_notes: {
    kind: 'edit', rare: true, who: 'owner', board: false, title: '改空间说明', desc: '改这个空间给 AI 的说明（接在平台的业务说明后面），和新建看板的默认时间范围。不要写账号和真实数据。',
    params: O({ notes: S(`给 AI 的说明，最多 ${MAX_SPACE_NOTES} 字，空字符串清掉`), range: S('新建看板的默认时间范围', { enum: SPACE_RANGES }) }),
    say: a => [a.notes != null && '给 AI 的说明', a.range && `默认${PRESETS[a.range as PresetKey]}`].filter(Boolean).join('、'),
    run(a: { notes?: string; range?: PresetKey }, e) {
      here(e);
      e.edit(c => {
        const s = c.space!;
        if (a.notes != null) a.notes.trim() ? (s.notes = a.notes.trim()) : delete s.notes;
        if (a.range) s.defaults = { ...s.defaults, range: a.range };
      });
      return { page: 1, notes: e.conf.space?.notes ?? '', defaults: e.conf.space?.defaults };
    }
  },

  // ———————————————— 看数方式 ————————————————
  check_dataset_view: {
    kind: 'read', rare: true, board: false, title: '看改看数方式的影响', desc: '改看数方式之前先看：哪些表本来要过滤、马上影响哪些已发布的看板、多少人。', params: O({ dataset: S('数据集 id') }, ['dataset']),
    say: (a, e) => plain(e, a.dataset),
    run: async (a: { dataset: string }, e) => ({ view: e.dataset(a.dataset).view ?? 'each', ...(await svc(e).viewImpact(a.dataset)) })
  },
  set_dataset_view: {
    kind: 'edit', rare: true, who: 'owner', level: 'danger', board: false, title: '改看数方式', desc: 'each 各看各的：按每个人的权限过滤；same 大家看一样的：能打开看板的人都看到全部数据。马上对用它的已发布看板生效。先用 check_dataset_view 把影响告诉用户，他同意后才改。',
    params: O({ dataset: S('数据集 id'), view: S('看数方式', { enum: Object.keys(VIEW_NAMES) }) }, ['dataset', 'view']),
    say: (a, e) => `${plain(e, a.dataset)}：${VIEW_NAMES[a.view as 'each']}`,
    run(a: { dataset: string; view: 'each' | 'same' }, e) {
      e.dataset(a.dataset);
      e.edit(c => { const d = c.datasets[a.dataset]; if (a.view === 'same') d.view = 'same'; else { delete d.view; delete d.viewBy; delete d.viewAt; } });
      e.forget(a.dataset);
      return { page: 1, dataset: a.dataset, view: a.view };
    }
  },

  // ———————————————— 发布和检查 ————————————————
  list_user_roles: {
    kind: 'read', rare: true, board: false, who: 'member', title: '列出用户角色', desc: '看报表的人的角色和人数，在管理控制台配。发布看板时选给谁用。', params: O(),
    run: async (_a, e) => ({ roles: await svc(e).roles() })
  },
  check_publish: {
    kind: 'read', rare: true, who: 'member', title: '发布前检查', desc: '发布之前看：能不能发布（errors）、要提醒的（warnings）、选中的角色一共多少人。有 confirm 时把这句话告诉用户，他确认后发布时写 confirmed: true。',
    params: O({ dashboard: DID, roles: A(S('用户角色编号'), '打算发布给哪些用户角色，默认上次选的') }),
    say: (a, e) => title(e, a.dashboard ?? e.state.dash),
    async run(a: { dashboard?: string; roles?: string[] }, e) {
      const id = a.dashboard ?? e.state.dash;
      e.board(id);
      await e.stored();
      return { dashboard: id, ...(await svc(e).publishCheck(id, a.roles ?? e.conf.published[id]?.roles ?? [])) };
    }
  },
  check_access: {
    kind: 'read', rare: true, who: 'owner', title: '权限检查', desc: '某个人看某个看板时，按查数的七步走一遍：停在哪一步、为什么、实际加了什么条件。用来回答“他为什么看不到”“数不对”。只算，不查数。',
    params: O({ user: PERSON, dashboard: DID, dataset: S('数据集 id，默认看板的默认数据集') }, ['user']),
    say: (a, e) => `${a.user}，${title(e, a.dashboard ?? e.state.dash)}`,
    run(a: { user: string; dashboard?: string; dataset?: string }, e) { const id = a.dashboard ?? e.state.dash; e.board(id); return svc(e).accessCheck(a.user, id, a.dataset); }
  },
  list_access_log: {
    kind: 'read', rare: true, board: false, title: '查看访问记录', desc: '谁在什么时候打开、查询、导出、分享了什么，用哪个账号、当时能看多大范围。空间超管看本空间的，搭建人看自己的和自己建的看板的。平台管理员写 all 看全部空间的。before 写上一页最后一条的 id 往前翻。',
    params: O({ user: S('工号'), dashboard: DID, action: S('做了什么', { enum: ['open', 'query', 'export', 'share', 'check'] }), before: S('从哪条往前'), all: B('全部空间的，平台管理员才能用'), limit: I('条数，默认 50', 1, 200) }),
    say: (a, e) => [a.user, a.dashboard && title(e, a.dashboard)].filter(Boolean).join('，'),
    run: (a: Omit<LogQuery, 'board'> & { dashboard?: string }, e) => {
      if (!e.canEdit && !e.canAdmin) fail('空间的成员才能查看访问记录');
      if (a.all && !e.canAdmin) fail('平台管理员才能看全部空间的访问记录');
      const { dashboard, all, ...q } = a;
      return svc(e).log({ ...q, ...(dashboard && { board: dashboard }), ...((all || (e.canAdmin && !e.canEdit)) && { all: true }) });
    }
  },
  set_preview_scope: {
    kind: 'view', rare: true, who: 'owner', board: false, title: '切换预览范围', desc: '空间超管搭报表时看哪些数据：all 全部（默认）、mine 按自己的权限。只影响自己，不影响别人。',
    params: O({ scope: S('范围', { enum: ['all', 'mine'] }) }, ['scope']),
    say: a => (a.scope === 'mine' ? '按我的权限' : '全部数据'),
    async run(a: { scope: 'all' | 'mine' }, e) { await e.setMine(a.scope === 'mine'); return 'page'; }
  }
};
