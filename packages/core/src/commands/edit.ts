// 修改类命令：改目录、看板、组件、数据集。改的都是草稿，发布后看的人才能看到；都能撤销，每一步都有历史版本。
import { checkBoard, type Problem } from '../check';
import { RULES } from '../check-rules';
import { PALETTE_NAMES } from '../color';
import { expandControl } from '../controls';
import { docKey, DOC_NAMES, isSingle, MENU_KEY, parseKey, putDoc } from '../docs';
import type { Engine } from '../engine';
import { areaWidgets, autoLayout, defaultHeight, fitGap, layoutHeight, layoutRects, moveRects, type Rect } from '../layout';
import { patchWidget } from '../patch';
import { changeDefault, swapDataset } from '../remap';
import { A, B, I, N, O, S, type Schema } from '../schema';
import { changeSettings, SETTING_KEYS, settingNotes, SETTINGS, settingsDiff } from '../settings';
import { boardOf } from '../space';
import { fromTemplate, TEMPLATES, type TemplateId } from '../templates';
import type { BIConfig, BoardTab, Control, Dashboard, Dataset, DocKey, DocKind, PaletteKey, Settings, WidgetDef } from '../types';
import { clone, fail, list } from '../util';
import { checkDataset, ID_RE, MAX_WIDGETS } from '../validate';
import { boardDiff, boardsUsing, CONTROL, CONTROLS, DATASET, DID, FID, fieldNames, folder, ftitle, keyOf, KIND, layoutOf, newId, putInMenu, randomId, reconcileMenu, removeFromMenu, TAB, title, WID, WIDGET, WIDGETS, WIDS, type CommandDef } from './shared';

/** 当前看板的草稿。修改类命令都改草稿，和页面上正在看草稿还是已发布的内容无关 */
const draft = (e: Engine, c: BIConfig = e.conf): Dashboard => c.dashboards[e.state.dash];
const find = (e: Engine, id: string): WidgetDef => draft(e).widgets.find(w => w.id === id) ?? fail(`当前看板没有组件 ${id}。可用：${list(draft(e).widgets.map(w => w.id))}`);
const names = (e: Engine, ids: string[]) => ids.map(id => draft(e).widgets.find(w => w.id === id)?.title ?? id).join('、');
const pick = (a: { widget?: string; widgets?: string[] }): string[] => { const ids = [...new Set([...(a.widget ? [a.widget] : []), ...(a.widgets ?? [])])]; return ids.length ? ids : fail('请给 widget 或 widgets'); };
const tabOf = (d: Dashboard, id: string): BoardTab => d.tabs?.find(t => t.id === id) ?? fail(`没有页签 ${id}。可用：${d.tabs?.map(t => `${t.id}（${t.title}）`).join('、') || '（看板没有页签，先用 add_tab 新建）'}`);
/** 命令里的页签参数：空字符串是页签上方的公共区 */
const place = (d: Dashboard, w: WidgetDef, tab: string | undefined) => { if (tab) { tabOf(d, tab); w.tab = tab; } else delete w.tab; };
const TAB_ARG = S('页签 id，空字符串是页签上方的公共区');
const PALETTE = S(`图表配色：default 跟随系统设置，${Object.entries(PALETTE_NAMES).map(([k, t]) => `${k} ${t}`).join('，')}`, { enum: ['default', ...Object.keys(PALETTE_NAMES)] });
/** 看板存的配色；跟随系统设置时不存 */
const paletteOf = (e: Engine, v: PaletteKey | 'default' | undefined): PaletteKey | undefined => (v === 'custom' && !e.settings.colors.length ? fail('公司配色还没有填，请管理员在系统设置里填，或者换一套') : v === 'default' ? undefined : v);
const DETAIL = B('允许看报表的人看明细、导出。只影响“大家看一样的”数据集，它默认不允许；空间超管才能改');
/** 新看板的日期条件：空间设了默认时间范围的用它，没设过按最近 30 天。实时数据照旧看当天 */
function firstControls(e: Engine, ds: Dataset, cs: (string | Control)[] | undefined): (string | Control)[] | undefined {
  if (!e.conf.space || ds.realtime) return cs;
  const list = cs ?? e.controls(null).map(({ tab: _t, ...c }) => (c.kind === 'date' && c.id === 'date' && !c.default ? 'date' : c.field === c.id && c.kind === 'select' ? c.id : c));
  return list.map(c => (c === 'date' ? { id: 'date', kind: 'date', default: { preset: e.conf.space!.defaults?.range ?? 'last30' } } : c));
}
/** 控件所在的列表：看板自己的，或者某个页签的。看板没有写 controls 时先按默认值补上 */
function controlList(e: Engine, d: Dashboard, tab: string | null): (string | Control)[] {
  if (tab) return (tabOf(d, tab).controls ??= []);
  return (d.controls ??= e.controls(null).map(({ tab: _t, ...c }) => (c.kind === 'date' && c.id === 'date' ? 'date' : c.field === c.id && c.kind === 'select' ? c.id : c)));
}
function findControl(e: Engine, d: Dashboard, id: string) {
  for (const tab of [null, ...(d.tabs ?? []).map(t => t.id)]) {
    const l = controlList(e, d, tab), i = l.findIndex(c => expandControl(c, tab).id === id);
    if (i >= 0) return { list: l, i, tab };
  }
  return fail(`没有查询控件 ${id}。可用：${list(e.allControls().map(c => c.id))}`);
}
const RECT: Schema = O({ widget: WID, x: N('左边位置（0–12 栅格，0.5 的倍数）'), y: I('上边位置（像素，8 的倍数）', 0, 100000), w: N('宽度（栅格）'), h: I('高度（像素，含标题）', 48, 4000), tab: S('移到哪个页签；空字符串表示页签上方的公共区，不写表示不换') }, ['widget']);
const setRects = (d: Dashboard, rs: Map<string, Rect>) => d.widgets.forEach(w => { const r = rs.get(w.id); if (r) Object.assign(w, r); });
const areaOf = (d: Dashboard, w: WidgetDef) => (d.tabs?.length ? w.tab ?? null : null);
const rectsOf = (e: Engine, d: Dashboard, tab: string | null) => layoutRects(areaWidgets(d, tab), e.types, d.canvas);
/** 把写了 x、y 的新组件放到指定位置：原来的组件先固定住现在的位置，再让开。没写位置的不管，自动排在最后 */
function insertAt(e: Engine, d: Dashboard, ids: string[]) {
  const added = d.widgets.filter(w => ids.includes(w.id) && w.x != null && w.y != null);
  for (const tab of new Set(added.map(w => areaOf(d, w)))) {
    const mine = added.filter(w => areaOf(d, w) === tab), rs = layoutRects(areaWidgets(d, tab).filter(w => !mine.includes(w)), e.types, d.canvas);
    setRects(d, moveRects(rs, new Map(mine.map(w => [w.id, { x: w.x!, y: w.y!, w: w.w, h: w.h ?? defaultHeight(w, e.types) }])), d.canvas));
  }
}

export const editCommands: Record<string, CommandDef> = {
  // ———————————————— 目录 ————————————————
  create_folder: {
    kind: 'edit', board: false, title: '新建目录', desc: '在目录里新建文件夹。', params: O({ title: S('名称，1–20 字'), id: S('英文短 id，可省略'), index: I('位置', 0, 100) }, ['title']),
    say: a => a.title,
    run(a: { title: string; id?: string; index?: number }, e) {
      const id = e.edit(c => {
        const id = a.id ?? randomId('folder', Object.fromEntries(c.menu.map(g => [g.id, 1])));
        if (!ID_RE.test(id)) fail('目录 id 只能用字母开头的英文、数字、下划线、短横线');
        if (c.menu.some(g => g.id === id)) fail(`目录 id ${id} 已存在`);
        if (c.menu.some(g => g.title === a.title.trim())) fail(`已经有名为「${a.title.trim()}」的目录`);
        c.menu.splice(a.index ?? c.menu.length, 0, { id, title: a.title.trim(), items: [] });
        return id;
      });
      return { page: 1, folder: id };
    }
  },
  update_folder: {
    kind: 'edit', rare: true, board: false, title: '修改目录', desc: '给文件夹改名，或调整顺序。', params: O({ folder: FID, title: S('新名称'), index: I('新位置', 0, 100) }, ['folder']),
    say: (a, e) => `${ftitle(e, a.folder)}${a.title ? ` → ${a.title}` : ''}`,
    run(a: { folder: string; title?: string; index?: number }, e) {
      e.edit(c => {
        const g = folder(c, a.folder);
        if (a.title != null) {
          if (c.menu.some(x => x !== g && x.title === a.title!.trim())) fail(`已经有名为「${a.title.trim()}」的目录`);
          g.title = a.title.trim();
        }
        if (a.index != null) { c.menu.splice(c.menu.indexOf(g), 1); c.menu.splice(a.index, 0, g); }
      });
      return 'chrome';
    }
  },
  delete_folder: {
    kind: 'edit', rare: true, level: 'danger', board: false, title: '删除目录', desc: '删除文件夹。里面有看板时用 moveTo 写移到哪个。用户明确要求时才用。', params: O({ folder: FID, moveTo: S('看板移到哪个目录') }, ['folder']),
    say: (a, e) => ftitle(e, a.folder),
    run(a: { folder: string; moveTo?: string }, e) {
      e.edit(c => {
        const g = folder(c, a.folder);
        if (g.items.length) {
          if (!a.moveTo) fail(`目录「${g.title}」里还有 ${g.items.length} 个看板，请用 moveTo 指定移到哪个目录`);
          if (a.moveTo === a.folder) fail('moveTo 不能是要删除的目录');
          folder(c, a.moveTo!).items.push(...g.items);
        }
        c.menu = c.menu.filter(x => x !== g);
      });
      return 'chrome';
    }
  },

  // ———————————————— 看板 ————————————————
  create_dashboard: {
    kind: 'edit', board: false, title: '新建看板',
    desc: '新建看板草稿并打开。template 按数据集自动生成一个能用的再改：overview 总览、topic 专题（分析、明细两个页签）、detail 明细查询；或用 widgets 一次给全；或先建空的再 add_widget。',
    params: O({ id: S('英文短 id，可省略'), title: S('标题，1–30 字'), desc: S('说明'), dataset: S('默认数据集 id'), folder: FID, template: S('模板', { enum: Object.keys(TEMPLATES) }), controls: CONTROLS, tabs: A(TAB, '页签'), widgets: WIDGETS, refresh: I('自动刷新间隔（秒）', 5, 86400), canvas: S('grid 自动对齐（默认）、free 自由摆放', { enum: ['grid', 'free'] }), palette: PALETTE }, ['title']),
    say: a => a.title,
    async run(a: { id?: string; title: string; dataset?: string; folder?: string; template?: TemplateId; widgets?: WidgetDef[]; tabs?: BoardTab[]; palette?: PaletteKey | 'default' } & Partial<Pick<Dashboard, 'desc' | 'controls' | 'refresh' | 'canvas'>>, e) {
      const ds = e.dataset(a.dataset ?? (e.hasBoard() ? e.board().dataset : fail(`请指定 dataset。可用：${list(Object.keys(e.conf.datasets))}`)));
      if (a.template && a.widgets?.length) fail('template 和 widgets 只能用一个');
      const t = a.template ? fromTemplate(a.template, ds) : null, palette = paletteOf(e, a.palette);
      const id = e.edit(c => {
        const id = a.id ?? randomId('board', c.dashboards);
        if (!ID_RE.test(id)) fail('id 只能用字母开头的英文、数字、下划线、短横线');
        if (Object.hasOwn(c.dashboards, id)) fail(`看板 id ${id} 已存在`);
        if (!c.menu.length) c.menu.push({ id: 'f1', title: '我的看板', items: [] });
        const fid = a.folder ?? e.folderOf(e.state.dash)?.id ?? c.menu[0].id, tabs = (a.tabs ?? t?.tabs)?.map((x, i) => ({ ...x, id: x.id || `t${i + 1}` })), controls = firstControls(e, ds, a.controls ?? t?.controls);
        const d: Dashboard = c.dashboards[id] = { title: a.title.trim(), ...(a.desc && { desc: a.desc }), dataset: ds.id, ...(controls && { controls }), ...(tabs?.length && { tabs }), ...(a.canvas && { canvas: a.canvas }), ...(palette && { palette }), ...((a.refresh ?? t?.refresh) && { refresh: a.refresh ?? t?.refresh }), widgets: [] };
        putInMenu(c, id, fid);
        (a.widgets ?? t?.widgets ?? []).forEach(w => e.addWidget(d.widgets, w, c, ds.id));
        return id;
      });
      e.state.back = null;
      await e.openBoard(id);
      return { page: 1, dashboard: id, ...layoutOf(e) };
    }
  },
  update_dashboard: {
    kind: 'edit', title: '修改看板', desc: '改看板的标题、说明、目录位置、配色、自动刷新、画布、手机显示、能不能看明细和导出。dataset 只换默认数据集，现有组件不变；要一起换用 swap_dataset。',
    params: O({
      dashboard: DID, title: S('新标题'), desc: S('说明'), folder: FID, index: I('在目录里的位置', 0, 200), dataset: S('默认数据集 id'), controls: CONTROLS, refresh: I('自动刷新间隔（秒），0 表示关闭', 0, 86400),
      detail: DETAIL, canvas: S('grid 自动对齐、free 自由摆放', { enum: ['grid', 'free'] }), palette: PALETTE,
      mobile: { ...O({ order: A(S('组件 id'), '手机上的组件顺序'), hidden: A(S('组件 id'), '手机上不显示的组件') }), brief: { type: 'object', description: '手机显示 { order?: 组件 id 顺序, hidden?: 不显示的组件 id }' } }
    }),
    say: (a, e) => `${title(e, a.dashboard ?? e.state.dash)}：${[a.title && '标题', a.desc != null && '说明', a.controls && '查询控件', (a.folder || a.index != null) && '位置', a.dataset && '默认数据集', a.refresh != null && '自动刷新', a.detail != null && (a.detail ? '允许看明细和导出' : '不允许看明细和导出'), a.canvas && '画布方式', a.palette && `配色「${a.palette === 'default' ? '跟随系统' : PALETTE_NAMES[a.palette as PaletteKey]}」`, a.mobile && '手机显示'].filter(Boolean).join('、')}`,
    run(x: { dashboard?: string; folder?: string; index?: number; palette?: PaletteKey | 'default' } & Partial<Omit<Dashboard, 'palette'>>, e) {
      const a = { ...x, dashboard: x.dashboard ?? e.state.dash }, palette = paletteOf(e, a.palette);
      e.board(a.dashboard);
      e.edit(c => {
        if (a.dataset) c.dashboards[a.dashboard] = changeDefault(c.dashboards[a.dashboard], e.dataset(a.dataset).id);
        const d = c.dashboards[a.dashboard];
        if (a.title != null) d.title = a.title.trim();
        if (a.desc != null) a.desc ? (d.desc = a.desc) : delete d.desc;
        if (a.controls) d.controls = a.controls;
        if (a.refresh != null) a.refresh ? (d.refresh = a.refresh) : delete d.refresh;
        if (a.detail != null) a.detail ? (d.detail = true) : delete d.detail;
        if (a.palette) palette ? (d.palette = palette) : delete d.palette;
        // 换成自由摆放时，把现在的位置固定下来，画面不变
        if (a.canvas && a.canvas !== (d.canvas ?? 'grid')) {
          for (const t of [null, ...(d.tabs ?? []).map(t => t.id)]) setRects(d, layoutRects(areaWidgets(d, t), e.types, d.canvas));
          a.canvas === 'free' ? (d.canvas = 'free') : delete d.canvas;
        }
        if (a.mobile) (a.mobile.order?.length || a.mobile.hidden?.length) ? (d.mobile = a.mobile) : delete d.mobile;
        if (a.folder || a.index != null) {
          const fid = a.folder ?? e.folderOf(a.dashboard)!.id;
          folder(c, fid);
          removeFromMenu(c, a.dashboard);
          putInMenu(c, a.dashboard, fid, a.index);
        }
      });
      return a.dashboard === e.state.dash && Object.keys(a).some(k => !['dashboard', 'title', 'desc', 'folder', 'index', 'palette'].includes(k)) ? 'page' : 'chrome';
    }
  },
  copy_dashboard: {
    kind: 'edit', rare: true, title: '复制看板', desc: '复制看板并打开副本。', params: O({ dashboard: DID, title: S('副本标题，默认“原标题 副本”'), folder: FID }, ['dashboard']),
    say: (a, e) => title(e, a.dashboard),
    async run(a: { dashboard: string; title?: string; folder?: string }, e) {
      const src = e.board(a.dashboard);
      const id = e.edit(c => {
        const id = randomId('board', c.dashboards), copy: Dashboard = { ...boardOf(clone(src)), title: (a.title ?? `${src.title} 副本`).slice(0, 30) };
        // 能不能看明细由空间超管定，搭建人复制出来的按默认
        if (!e.isOwner) delete copy.detail;
        // 组件跳转到原看板自身的，副本里也跳到副本
        copy.widgets.forEach(w => { if (w.jump === a.dashboard) w.jump = id; });
        c.dashboards[id] = copy;
        const fid = a.folder ?? e.folderOf(a.dashboard)!.id, g = folder(c, fid);
        putInMenu(c, id, fid, g.items.includes(a.dashboard) ? g.items.indexOf(a.dashboard) + 1 : undefined);
        return id;
      });
      await e.openBoard(id);
      return { page: 1, dashboard: id };
    }
  },
  delete_dashboard: {
    kind: 'edit', rare: true, level: 'danger', title: '删除看板', desc: '删除看板，已发布的一起下线。能用 undo 或 restore_version 找回。用户明确要求时才用。', params: O({ dashboard: DID }, ['dashboard']),
    say: (a, e) => title(e, a.dashboard),
    async run(a: { dashboard: string }, e) {
      e.board(a.dashboard);
      const used = [e.conf.dashboards, e.conf.published].flatMap(t => Object.entries(t).filter(([id]) => id !== a.dashboard).flatMap(([, d]) => d.widgets.filter(w => w.jump === a.dashboard).map(w => `${d.title} / ${w.title}`)));
      if (used.length) fail(`这些组件会跳转到它，请先修改并发布：${[...new Set(used)].join('、')}`);
      e.edit(c => { delete c.dashboards[a.dashboard]; delete c.published[a.dashboard]; removeFromMenu(c, a.dashboard); });
      e.state.back = null;
      e.state.favorites = e.state.favorites.filter(x => x !== a.dashboard);
      await e.ensureOpen();
      return 'page';
    }
  },
  publish_dashboard: {
    kind: 'edit', level: 'danger', title: '发布看板', desc: '把草稿发布给选中的用户角色，他们马上看到。先用 check_dashboard、check_publish 检查，角色见 list_user_roles；用户看过草稿、定了给谁看才调用。只能发布自己建的，空间超管都能。',
    params: O({ dashboard: DID, roles: A(S('用户角色编号'), '发布给哪些用户角色，不写沿用上次的'), confirmed: B('check_publish 返回了 confirm、用户也确认了，写 true'), note: S('这次改了什么') }),
    say: (a, e) => `${title(e, a.dashboard ?? e.state.dash)}${a.note ? `（${a.note}）` : ''}`,
    async run(a: { dashboard?: string; roles?: string[]; confirmed?: boolean; note?: string }, e) {
      const id = a.dashboard ?? e.state.dash, key = docKey('dashboard', id);
      e.board(id);
      if (e.notMine(key)) fail(e.notMine(key));
      if (!e.conf.dashboards[id].widgets.length) fail('看板还没有组件，不能发布');
      const old = e.conf.published[id], roles = [...new Set(a.roles ?? old?.roles ?? [])], diff = boardDiff(old ?? null, { ...e.conf.dashboards[id], roles });
      if (e.publishState(id) === 'published' && JSON.stringify(roles) === JSON.stringify(old?.roles ?? [])) return { dashboard: id, published: true, changes: '草稿和线上一致，不用重新发布' };
      // 检查的是存进配置库的草稿，先等保存完
      await e.stored();
      const check = await e.store.spaces?.publishCheck(id, roles);
      if (check?.errors.length) fail(`不能发布：${check.errors.map(x => `${x.text}。${x.how}`).join('')}`);
      if (check?.confirm && !a.confirmed) fail(`发布前要确认：${check.confirm}。确认后写 confirmed: true 再发布`);
      e.edit(c => { c.published[id] = { ...clone(c.dashboards[id]), ...(roles.length && { roles }) }; });
      await e.stored(true);
      return { page: 1, dashboard: id, published: true, changes: diff, ...(check?.people != null && { people: check.people }), ...(check?.warnings.length && { warnings: check.warnings.map(x => x.text) }) };
    }
  },
  unpublish_dashboard: {
    kind: 'edit', rare: true, level: 'danger', title: '下线看板', desc: '下线，看的人不能再看到，草稿保留。用户明确要求时才用。', params: O({ dashboard: DID }),
    say: (a, e) => title(e, a.dashboard ?? e.state.dash),
    async run(a: { dashboard?: string }, e) {
      const id = a.dashboard ?? e.state.dash;
      if (!e.conf.published[id]) fail('这个看板还没有发布');
      e.edit(c => { delete c.published[id]; });
      await e.stored(true);
      return { page: 1, dashboard: id };
    }
  },
  discard_draft: {
    kind: 'edit', rare: true, level: 'danger', title: '放弃草稿', desc: '丢掉没发布的修改，草稿恢复成线上的样子。', params: O({ dashboard: DID }),
    say: (a, e) => title(e, a.dashboard ?? e.state.dash),
    run(a: { dashboard?: string }, e) {
      const id = a.dashboard ?? e.state.dash;
      if (!e.conf.published[id]) fail('这个看板还没有发布过，没有可以恢复的线上版本');
      e.edit(c => { c.dashboards[id] = boardOf(clone(c.published[id])); });
      return { page: 1, dashboard: id };
    }
  },
  swap_dataset: {
    kind: 'edit', title: '更换数据集', desc: '把看板里用到某个数据集的组件和条件换成另一个数据集。字段按同名对应，名字不同的写 map。对不上时整体不生效，并列出缺哪些。',
    params: O({ from: S('原来的数据集 id，默认是看板的默认数据集'), to: S('新数据集 id'), map: { type: 'object', description: '字段对应：{ 旧字段: 新字段 }' } }, ['to']),
    say: (a, e) => `${e.conf.datasets[a.from ?? draft(e).dataset]?.title} → ${e.conf.datasets[a.to]?.title ?? a.to}`,
    run(a: { from?: string; to: string; map?: Record<string, string> }, e) {
      const from = e.dataset(a.from ?? draft(e).dataset).id, to = e.dataset(a.to).id;
      if (from === to) fail('新旧数据集相同');
      e.edit(c => { c.dashboards[e.state.dash] = swapDataset(draft(e, c), from, to, a.map); });
      return { page: 1, ...layoutOf(e) };
    }
  },

  // ———————————————— 查询控件、页签 ————————————————
  add_control: {
    kind: 'edit', title: '添加查询控件', desc: '给看板加一个查询条件。写 field 就是多选下拉，其他写 kind。只管一个页签的写 tab。', params: O({ control: { ...CONTROL, required: [] }, tab: S('页签 id，不写时加在整个看板上'), index: I('位置', 0, 20) }, ['control']),
    say: (a, e) => a.control.label ?? (a.control.kind === 'date' ? '日期' : e.label(a.control.field ?? a.control.levels?.[0] ?? '')),
    run(a: { control: Partial<Control>; tab?: string; index?: number }, e) {
      const id = e.edit(c => {
        const d = draft(e, c), l = controlList(e, d, a.tab || null), all = new Set([null, ...(d.tabs ?? []).map(t => t.id)].flatMap(t => controlList(e, d, t).map(x => expandControl(x, t).id)));
        const kind = a.control.kind ?? 'select', base = (a.tab ? `${a.tab}.` : '') + (kind === 'date' ? 'date' : a.control.field ?? a.control.levels?.[0] ?? kind);
        const x = { ...a.control, kind, id: a.control.id ?? (all.has(base) ? newId(`${base}_`, y => all.has(y)) : base) } as Control;
        l.splice(a.index ?? l.length, 0, x);
        return x.id;
      });
      e.applyDefaults();
      return { page: 1, control: id };
    }
  },
  update_control: {
    kind: 'edit', rare: true, title: '修改查询控件', desc: '改查询条件，只传要改的属性，null 表示去掉。', params: O({ control: S('控件 id，见 get_state'), patch: { type: 'object', description: '要改的属性，同 add_control 的 control' }, index: I('新位置', 0, 20), tab: S('移到哪个页签，空字符串是整个看板') }, ['control']),
    say: a => a.control,
    run(a: { control: string; patch?: Record<string, unknown>; index?: number; tab?: string }, e) {
      e.edit(c => {
        const d = draft(e, c), { list: l, i, tab } = findControl(e, d, a.control), { tab: _t, ...old } = expandControl(l[i], tab);
        if (a.patch && 'id' in a.patch && a.patch.id !== old.id) fail('不能修改控件 id');
        const next = a.patch || (a.tab != null && a.tab !== (tab ?? '')) ? (patchWidget(old, a.patch ?? {}) as Control) : l[i], to = a.tab == null ? l : controlList(e, d, a.tab || null);
        l.splice(i, 1);
        to.splice(a.index ?? (to === l ? i : to.length), 0, next);
      });
      // 只改名称、顺序、作用范围、对应字段时，正在用的条件不变；换了字段、类型或默认值才按新的默认重来
      if (Object.keys(a.patch ?? {}).some(k => !['label', 'only', 'map', 'parent'].includes(k))) {
        e.state.filters = e.state.filters.filter(f => f.control !== a.control);
        delete e.state.ranges[a.control];
        if (e.control(a.control).kind === 'date') e.resetRange(a.control);
        e.applyDefaults();
      }
      return { page: 1, control: a.control };
    }
  },
  remove_control: {
    kind: 'edit', rare: true, title: '移除查询控件', desc: '移除一个查询条件。', params: O({ control: S('控件 id') }, ['control']),
    say: a => a.control,
    run(a: { control: string }, e) {
      e.edit(c => {
        const d = draft(e, c), { list: l, i } = findControl(e, d, a.control);
        l.splice(i, 1);
        for (const t of [null, ...(d.tabs ?? []).map(t => t.id)]) for (const x of controlList(e, d, t)) if (typeof x !== 'string' && x.parent === a.control) delete x.parent;
      });
      e.state.filters = e.state.filters.filter(f => f.control !== a.control);
      delete e.state.ranges[a.control];
      return { page: 1 };
    }
  },
  add_tab: {
    kind: 'edit', title: '添加页签', desc: '加页签。第一次加时现有组件都放进来；widgets 指定只移哪些。没进页签的组件在页签上方一直显示（适合指标卡）。',
    params: O({ title: S('名称，1–20 字'), id: S('英文短 id，可省略'), index: I('位置', 0, 11), widgets: WIDS, controls: CONTROLS }, ['title']),
    say: a => a.title,
    run(a: { title: string; id?: string; index?: number; widgets?: string[]; controls?: (string | Control)[] }, e) {
      a.widgets?.forEach(id => find(e, id));
      const id = e.edit(c => {
        const d = draft(e, c), first = !d.tabs?.length, ts = (d.tabs ??= []), id = a.id ?? newId('t', x => ts.some(t => t.id === x));
        ts.splice(a.index ?? ts.length, 0, { id, title: a.title.trim(), ...(a.controls && { controls: a.controls }) });
        const move = new Set(a.widgets ?? (first ? d.widgets.map(w => w.id) : []));
        for (const w of d.widgets) if (move.has(w.id)) { w.tab = id; if (a.widgets) { delete w.x; delete w.y; } }
        return id;
      });
      e.state.tab = id;
      return { page: 1, tab: id };
    }
  },
  update_tab: {
    kind: 'edit', rare: true, title: '修改页签', desc: '页签改名、排序，或设置它自己的查询条件。', params: O({ tab: S('页签 id'), title: S('新名称'), index: I('新位置', 0, 11), controls: CONTROLS }, ['tab']),
    say: (a, e) => `${draft(e).tabs?.find(t => t.id === a.tab)?.title ?? a.tab}${a.title ? ` → ${a.title}` : ''}`,
    run(a: { tab: string; title?: string; index?: number; controls?: (string | Control)[] }, e) {
      e.edit(c => {
        const d = draft(e, c), t = tabOf(d, a.tab);
        if (a.title != null) t.title = a.title.trim();
        if (a.controls) a.controls.length ? (t.controls = a.controls) : delete t.controls;
        if (a.index != null) { d.tabs!.splice(d.tabs!.indexOf(t), 1); d.tabs!.splice(a.index, 0, t); }
      });
      return { page: 1 };
    }
  },
  remove_tab: {
    kind: 'edit', rare: true, level: 'danger', title: '移除页签', desc: '移除页签，里面的组件一起删；写 moveTo 则移过去。', params: O({ tab: S('页签 id'), moveTo: TAB_ARG }, ['tab']),
    say: (a, e) => draft(e).tabs?.find(t => t.id === a.tab)?.title ?? a.tab,
    run(a: { tab: string; moveTo?: string }, e) {
      if (a.moveTo === a.tab) fail('moveTo 不能是要移除的页签');
      e.edit(c => {
        const d = draft(e, c); tabOf(d, a.tab);
        d.tabs = d.tabs!.filter(t => t.id !== a.tab);
        if (!d.tabs.length) delete d.tabs;
        if (a.moveTo == null && d.tabs) d.widgets = d.widgets.filter(w => w.tab !== a.tab);
        else for (const w of d.widgets) if (w.tab === a.tab) { place(d, w, a.moveTo); if (d.tabs) { delete w.x; delete w.y; } }
        dropRefs(d);
      });
      return { page: 1 };
    }
  },

  // ———————————————— 组件 ————————————————
  add_widget: {
    kind: 'edit', title: '添加组件', desc: '在当前看板加一个组件。字段用 describe_data 的 key。默认放进当前页签的最后，不写 w 时最后一行有空位就补满；写了 x、y 就放到那里，别的让开。', params: O({ widget: WIDGET, after: S('组件 id') }, ['widget']),
    say: a => a.widget?.title,
    run(a: { widget: WidgetDef; after?: string }, e) {
      const id = e.edit(c => {
        const d = draft(e, c), l = d.widgets, i = a.after ? l.findIndex(w => w.id === a.after) : l.length - 1, w = clone(a.widget);
        if (i < 0 && a.after) fail(`没有组件 ${a.after}`);
        place(d, w, w.tab ?? (a.after ? l[i].tab : e.tab() ?? undefined));
        const id = e.addWidget(l, w, c, d.dataset, i + 1), n = l[i + 1];
        if (n.x == null) {
          const rs = layoutRects(areaWidgets(d, areaOf(d, n)).filter(x => x !== n), e.types, d.canvas);
          // 接在谁后面：指定的那个，或者最下面一行最右边的
          const p = a.after ? l[i] : l.filter(x => rs.has(x.id)).reduce<WidgetDef | null>((m, x) => { const o = rs.get(x.id)!, q = m && rs.get(m.id)!; return !q || o.y > q.y || (o.y === q.y && o.x > q.x) ? x : m; }, null), r = p && rs.get(p.id);
          // 没写宽度：那一行右边还空着就补满
          const gap = r && a.widget.w == null && n.w < 12 ? fitGap(rs, { x: r.x + r.w, y: r.y }, { w: n.w, h: n.h ?? defaultHeight(n, e.types) }) : null;
          if (gap) n.w = gap.w;
          // 那一个有固定位置时也写上位置：右边的空位，或者它正下方
          if (r && p?.x != null && (gap || a.after)) Object.assign(n, gap ? { x: gap.x, y: gap.y, h: n.h ?? gap.h } : { x: Math.min(r.x, 12 - n.w), y: r.y + r.h });
        }
        insertAt(e, d, [id]);
        return id;
      });
      return { page: 1, focus: id, widget: id, ...layoutOf(e) };
    }
  },
  add_widgets: {
    kind: 'edit', rare: true, title: '粘贴组件', desc: '一次添加多个组件，算一步撤销，等于在看板上粘贴。id 重复的自动换一个。',
    params: O({ widgets: WIDGETS, tab: TAB_ARG }, ['widgets']),
    say: a => `${a.widgets.length} 个（${a.widgets.map((w: WidgetDef) => w.title).join('、')}）`.slice(0, 200),
    run(a: { widgets: WidgetDef[]; tab?: string }, e) {
      if (!a.widgets.length) fail('widgets 不能为空');
      const ids = e.edit(c => {
        const d = draft(e, c);
        if (d.widgets.length + a.widgets.length > MAX_WIDGETS) fail(`一个看板最多 ${MAX_WIDGETS} 个组件`);
        const ids = a.widgets.map(x => {
          const { id, ...rest } = clone(x), w = rest as WidgetDef;
          place(d, w, a.tab ?? e.tab() ?? undefined);
          // 从别的看板带来的跳转目标可能已经不在了
          if (w.jump && !Object.hasOwn(c.dashboards, w.jump)) delete w.jump;
          if (id && !d.widgets.some(y => y.id === id)) w.id = id;
          return e.addWidget(d.widgets, w, c, d.dataset);
        });
        insertAt(e, d, ids);
        return ids;
      });
      return { page: 1, focus: ids[0], added: ids, ...layoutOf(e) };
    }
  },
  update_widget: {
    kind: 'edit', title: '修改组件', desc: '改组件，只传要改的属性，null 表示删除该属性。style 里的各项也只传要改的；数组（dims、measures、calc、filters、tips、rules）整体替换，要追加先用 get_state 读出原来的。返回改后的值。',
    params: O({ widget: WID, patch: { type: 'object', description: '要改的属性，写法同 add_widget 的 widget' } }, ['widget', 'patch']),
    say: (a, e) => `${find(e, a.widget).title}：${fieldNames(Object.keys(a.patch ?? {}))}`,
    run(a: { widget: string; patch: Record<string, unknown> }, e) {
      const n = patchAll(e, [{ widget: a.widget, patch: a.patch }])[0] as unknown as Record<string, unknown>;
      return { page: 1, focus: a.widget, widget: a.widget, updated: Object.fromEntries(Object.keys(a.patch).map(k => [k, n[k] ?? null])), ...layoutOf(e) };
    }
  },
  update_widgets: {
    kind: 'edit', title: '批量修改组件', desc: '一次改多个组件，算一步。改法一样用 widgets + patch，不一样用 items。patch 规则同 update_widget。', params: O({ widgets: WIDS, patch: { type: 'object', description: '同样的修改' }, items: { ...A(O({ widget: WID, patch: { type: 'object', description: '这个组件的修改' } }, ['widget', 'patch'])), brief: { type: 'array', items: { type: 'object' }, description: '[{ widget, patch }]' } } }),
    say: (a, e) => { const ids = a.items?.map((x: { widget: string }) => x.widget) ?? a.widgets ?? []; return `${ids.length} 个（${names(e, ids)}）`; },
    run(a: { widgets?: string[]; patch?: Record<string, unknown>; items?: { widget: string; patch: Record<string, unknown> }[] }, e) {
      const items = a.items ?? (a.widgets?.length && a.patch ? a.widgets.map(widget => ({ widget, patch: a.patch! })) : fail('请给 widgets 和 patch，或 items'));
      patchAll(e, items);
      return { page: 1, widgets: items.map(x => x.widget), ...layoutOf(e) };
    }
  },
  copy_widget: {
    kind: 'edit', rare: true, title: '复制组件', desc: '复制组件，可以放到别的页签或别的看板。', params: O({ widget: WID, widgets: WIDS, tab: TAB_ARG, dashboard: S('目标看板 id，默认当前看板') }),
    say: (a, e) => `${names(e, pick(a))}${a.dashboard ? ` 到 ${title(e, a.dashboard)}` : ''}`,
    run(a: { widget?: string; widgets?: string[]; tab?: string; dashboard?: string }, e) {
      const src = pick(a).map(id => find(e, id)), from = draft(e).dataset, other = a.dashboard != null && a.dashboard !== e.state.dash;
      if (other) e.board(a.dashboard);
      const ids = e.edit(c => {
        const d = other ? c.dashboards[a.dashboard!] : draft(e, c);
        if (d.widgets.length + src.length > MAX_WIDGETS) fail(`一个看板最多 ${MAX_WIDGETS} 个组件`);
        // 手工摆过位置的，副本放在原组件下面（自由摆放时往右下错开一点），不跑到看板最后
        const near = !other && a.tab == null && (d.canvas === 'free' || src.every(s => s.x != null)) && new Set(src.map(s => areaOf(d, s))).size === 1 ? rectsOf(e, d, areaOf(d, src[0])) : null;
        const rs = src.map(s => near?.get(s.id)), down = near ? Math.max(...rs.map(r => r!.y + r!.h)) - Math.min(...rs.map(r => r!.y)) : 0;
        const ids = src.map((s, i) => {
          const { id: _id, x: _x, y: _y, ...rest } = clone(s), r = rs[i], at = r && (d.canvas === 'free' ? { x: Math.min(r.x + 0.5, 12 - r.w), y: r.y + 24, h: r.h } : { x: r.x, y: r.y + down, h: r.h }), w = { ...rest, title: other ? s.title : `${s.title} 副本`.slice(0, 40), ...at } as WidgetDef;
          if ((s.dataset ?? from) !== d.dataset) w.dataset = s.dataset ?? from;
          place(d, w, a.tab ?? (other ? d.tabs?.[0]?.id : s.tab));
          return e.addWidget(d.widgets, w, c, d.dataset, !other && a.tab == null ? d.widgets.findIndex(x => x.id === s.id) + 1 : undefined);
        });
        insertAt(e, d, ids);
        return ids;
      });
      return other ? { page: 1, dashboard: a.dashboard, widgets: ids } : { page: 1, focus: ids.at(-1), widget: ids[0], added: ids, ...layoutOf(e) };
    }
  },
  move_widget: {
    kind: 'edit', rare: true, title: '移动组件', desc: '调整组件顺序（index 从 0 开始）、移到别的页签（tab），或调上下层（layer）。',
    params: O({ widget: WID, widgets: WIDS, index: I('目标位置', 0, 100), tab: TAB_ARG, layer: S('front 最上层、back 最下层', { enum: ['front', 'back'] }) }),
    say: (a, e) => `${names(e, pick(a))}${a.index != null ? ` 到第 ${a.index + 1} 位` : a.tab != null ? ` 到${draft(e).tabs?.find(t => t.id === a.tab)?.title ?? '公共区'}` : a.layer === 'front' ? ' 到最上层' : a.layer ? ' 到最下层' : ''}`,
    run(a: { widget?: string; widgets?: string[]; index?: number; tab?: string; layer?: 'front' | 'back' }, e) {
      const ids = pick(a); ids.forEach(id => find(e, id));
      if (a.index == null && a.tab == null && !a.layer) fail('请给 index、tab 或 layer');
      e.edit(c => {
        const d = draft(e, c), moving = d.widgets.filter(w => ids.includes(w.id));
        if (a.tab != null) for (const w of moving) { if ((w.tab ?? '') !== a.tab) { delete w.x; delete w.y; } place(d, w, a.tab); }
        if (a.layer) { const rest = d.widgets.filter(w => !ids.includes(w.id)); d.widgets = a.layer === 'front' ? [...rest, ...moving] : [...moving, ...rest]; }
        if (a.index == null) return;
        const tab = d.tabs?.length ? moving[0].tab ?? null : null, area = areaWidgets(d, tab), rs = layoutRects(area, e.types, d.canvas);
        const seq = area.filter(w => !ids.includes(w.id)).sort((x, y) => rs.get(x.id)!.y - rs.get(y.id)!.y || rs.get(x.id)!.x - rs.get(y.id)!.x);
        seq.splice(a.index, 0, ...moving);
        seq.forEach(w => { delete w.x; delete w.y; });
        const set = new Set(seq);
        d.widgets = [...d.widgets.filter(w => !set.has(w)), ...seq];
      });
      return { page: 1, focus: ids[0], widget: ids[0], ...layoutOf(e) };
    }
  },
  arrange_widgets: {
    kind: 'edit', rare: true, title: '摆放组件', desc: '精确设置位置和大小，等于在画布上拖动。x、w 是 12 栅格，y、h 是像素（8 的倍数）；没写的不变，别的组件让开（自由摆放时可以重叠）；tab 移到别的页签。只想排整齐用 auto_layout。',
    params: O({ items: A(RECT) }, ['items']),
    say: (a, e) => names(e, a.items.map((x: { widget: string }) => x.widget)),
    run(a: { items: ({ widget: string; tab?: string } & Partial<Rect>)[] }, e) {
      if (!a.items.length) fail('items 不能为空');
      a.items.forEach(x => find(e, x.widget));
      e.edit(c => {
        const d = draft(e, c);
        const moves = a.items.map(({ widget, tab, ...r }) => {
          const w = d.widgets.find(w => w.id === widget)!, from = areaOf(d, w), to = tab == null ? from : tab ? tabOf(d, tab).id : null;
          return { w, r, to, came: from !== to, size: rectsOf(e, d, from).get(widget)! };
        });
        for (const tab of new Set(moves.map(m => m.to))) {
          // 从别的页签拖来的组件不在这个区域里，要写全位置：没写的沿用原来的大小，放在最下面
          const mine = moves.filter(m => m.to === tab), rs = rectsOf(e, d, tab);
          setRects(d, moveRects(rs, new Map(mine.map(m => [m.w.id, m.came ? { ...m.size, y: layoutHeight(rs), ...m.r } : m.r])), d.canvas));
        }
        for (const m of moves) if (m.came) place(d, m.w, m.to ?? '');
      });
      return { page: 1, focus: a.items[0].widget, ...layoutOf(e) };
    }
  },
  auto_layout: {
    kind: 'edit', title: '自动排版', desc: '自动排整齐：标题在最上，指标卡一行，走势配占比或排行，表格在最下。不写 tab 排整个看板。', params: O({ tab: TAB_ARG }),
    say: (a, e) => (a.tab ? draft(e).tabs?.find(t => t.id === a.tab)?.title ?? a.tab : ''),
    run(a: { tab?: string }, e) {
      e.edit(c => {
        const d = draft(e, c), tabs = a.tab == null ? [null, ...(d.tabs ?? []).map(t => t.id)] : [a.tab ? tabOf(d, a.tab).id : null], done = tabs.flatMap(t => autoLayout(areaWidgets(d, t), e.types)), ids = new Set(done.map(w => w.id));
        d.widgets = [...d.widgets.filter(w => !ids.has(w.id)), ...done];
      });
      return { page: 1, ...layoutOf(e) };
    }
  },
  fix_dashboard: {
    kind: 'edit', title: '修复检查出的问题', desc: '把 check_dashboard 里带 fix 的问题一次改完，算一步，能一次撤销。rules、widgets 只改这些规则、这些组件的。返回改了什么、还剩什么。',
    params: O({ rules: A(S('规则名', { enum: Object.keys(RULES) }), '只改这些规则的问题'), widgets: WIDS }),
    say: a => (a.rules ?? []).map((r: string) => RULES[r]).join('、'),
    async run(a: { rules?: string[]; widgets?: string[] }, e) {
      // 改的是草稿，检查的也要是草稿
      if (!e.draft) e.state.layout.edit = true;
      const done: { rule: string; text: string; fix: string }[] = [], mine = (p: Problem) => (!a.rules?.length || a.rules.includes(p.rule)) && (!a.widgets?.length || (!!p.widget && a.widgets.includes(p.widget)));
      await e.asOne(`修复检查出的问题${a.rules?.length ? `：${a.rules.map(r => RULES[r]).join('、')}` : ''}`, async () => {
        // 改一处可能带出新的问题（去掉重复的图后右边空了），所以多查几轮；排版放在每轮最后，改完大小再排
        for (let i = 0; i < 3; i++) {
          const ps = (await checkBoard(e)).problems.filter(p => p.fix && mine(p) && !done.some(x => x.text === p.text)).sort((x, y) => Number(x.fix!.command === 'auto_layout') - Number(y.fix!.command === 'auto_layout'));
          if (!ps.length) break;
          for (const p of ps) try { await e.commands[p.fix!.command].run(p.fix!.args, e); done.push({ rule: p.rule, text: p.text, fix: p.fix!.label }); } catch { /* 前面的修改已经让它不再需要，或改不了，留到结果里 */ }
          await e.ready();
        }
      });
      const left = (await checkBoard(e)).problems;
      return { page: 1, fixed: done, left: left.map(({ rule, level, text, how, widget }) => ({ rule, level, text, how, ...(widget && { widget }) })), ...(!done.length && { note: '没有能自动改的问题' }) };
    }
  },
  remove_widget: {
    kind: 'edit', title: '移除组件', desc: '移除组件，可以 undo。', params: O({ widget: WID, widgets: WIDS }),
    say: (a, e) => names(e, pick(a)),
    run(a: { widget?: string; widgets?: string[] }, e) {
      const ids = pick(a); ids.forEach(id => find(e, id));
      e.edit(c => { const d = draft(e, c); d.widgets = d.widgets.filter(w => !ids.includes(w.id)); dropRefs(d); });
      return { page: 1, ...layoutOf(e) };
    }
  },

  // ———————————————— 数据集 ————————————————
  save_dataset: {
    kind: 'edit', board: false, title: '保存数据集',
    desc: '新建或整体替换数据集。只能用分到的表，见 list_space_tables。先 describe_table 看字段、preview_data 看数据再存。会校验所有用到它的看板；改了马上对它们生效。',
    params: O({ dataset: DATASET }, ['dataset']),
    say: a => a.dataset?.title ?? a.dataset?.id,
    async run(a: { dataset: Dataset }, e) {
      const ds = checkDataset(clone(a.dataset)), old = e.conf.datasets[ds.id], isNew = !old;
      // 看数方式用 set_dataset_view 改，这里原样保留
      delete ds.view; delete ds.viewBy; delete ds.viewAt;
      if (old?.view === 'same') Object.assign(ds, { view: old.view, viewBy: old.viewBy, viewAt: old.viewAt });
      e.edit(c => { c.datasets[ds.id] = ds; });
      e.forget(ds.id);
      return { page: isNew ? undefined : 1, dataset: ds.id, created: isNew, ...(!isNew && { usedBy: boardsUsing(e.conf, ds.id).map(([, d]) => d.title) }) };
    }
  },
  delete_dataset: {
    kind: 'edit', rare: true, level: 'danger', board: false, title: '删除数据集', desc: '删除没有看板在用的数据集。用户明确要求时才用。', params: O({ dataset: S('数据集 id') }, ['dataset']),
    say: (a, e) => e.conf.datasets[a.dataset]?.title ?? a.dataset,
    run(a: { dataset: string }, e) {
      e.dataset(a.dataset);
      const used = boardsUsing(e.conf, a.dataset).map(([, d]) => d.title);
      if (used.length) fail(`这些看板在用它，不能删除：${used.join('、')}`);
      e.edit(c => { delete c.datasets[a.dataset]; });
      return 'chrome';
    }
  },

  // ———————————————— 系统设置 ————————————————
  update_settings: {
    kind: 'edit', rare: true, who: 'admin', level: 'danger', board: false, title: '改系统设置',
    desc: '改全公司生效的设置，马上对所有人生效。只传要改的项；列表整体替换，checks 只改传了的规则。用户明确要求时才用，能用 undo 退回。',
    params: O({ ...Object.fromEntries(SETTING_KEYS.map(k => [k, SETTINGS[k].schema])), reset: A(S('设置项', { enum: SETTING_KEYS }), '这些项恢复默认') }),
    say: (a, e) => settingsDiff(e.conf.settings, changed(e, a)).join('；'),
    run(a: SettingsArgs, e) {
      const next = changed(e, a), diff = settingsDiff(e.conf.settings, next);
      e.edit(c => { c.settings = next; });
      return { page: 1, changed: diff, ...(settingNotes(e.settings).length && { notes: settingNotes(e.settings) }) };
    }
  },

  // ———————————————— 版本 ————————————————
  restore_version: {
    kind: 'edit', board: false, title: '恢复历史版本',
    desc: '把看板草稿、数据集、目录、设置恢复到某个历史版本；published 直接换回以前发布的内容（空间超管）。version 不写时取最近一个没删除的版本（从回收站找回）。',
    params: O({ kind: KIND, id: S('看板或数据集 id；目录省略'), version: I('版本号', 1), folder: FID }),
    say: (a, e) => `${a.kind && isSingle(a.kind) ? DOC_NAMES[a.kind as DocKind] : a.kind === 'dataset' ? e.conf.datasets[a.id]?.title ?? a.id : title(e, a.id ?? e.state.dash)}${a.kind === 'published' ? '的线上内容' : ''}${a.version ? ` 到版本 ${a.version}` : ''}`,
    async run(a: { kind?: DocKind; id?: string; version?: number; folder?: string }, e) {
      const k = keyOf(a.kind ?? 'dashboard', a.id, e), { kind, id } = parseKey(k);
      if (kind === 'published' && !e.isOwner) fail('只有空间超管能直接换回以前发布的内容。搭建人可以恢复草稿，再发布');
      const v = a.version ?? (await e.store.history(k, 100)).find(x => !x.deleted)?.version ?? fail(`${DOC_NAMES[kind]} ${id} 没有可恢复的版本`);
      const body = await e.store.version(k, v) ?? fail(`版本 ${v} 是删除记录，请选一个更早的版本`);
      e.edit(c => {
        putDoc(c, k, body);
        reconcileMenu(c, a.folder);
      });
      if (kind === 'dataset') e.forget(id);
      if (kind === 'dashboard') await e.openBoard(id); else await e.ensureOpen();
      return { page: 1, key: k, version: v };
    }
  },
  create_release: {
    kind: 'edit', rare: true, who: 'owner', board: false, undoable: false, title: '存快照', desc: '把现在的全部看板、数据集和目录记下来，大改前用。', params: O({ name: S('名称，1–40 字，如“改版之前”'), note: S('说明') }, ['name']),
    say: a => a.name,
    async run(a: { name: string; note?: string }, e) {
      await e.stored();
      const r = await e.store.createRelease(a.name, a.note ?? '');
      return { release: r.id, name: r.name, docs: Object.keys(r.docs).length };
    }
  },
  restore_release: {
    kind: 'edit', rare: true, who: 'owner', level: 'danger', board: false, title: '回到快照', desc: '把全部看板、数据集、目录回到某个快照时的样子，之后新建的进回收站，空间设置和系统设置不变。用户明确要求时才用。', params: O({ release: I('快照编号，见 list_releases', 1) }, ['release']),
    say: a => `#${a.release}`,
    async run(a: { release: number }, e) {
      const r = (await e.store.releases()).find(x => x.id === a.release) ?? fail(`没有快照 ${a.release}`), next: Record<DocKey, unknown | null> = {};
      for (const [k, v] of Object.entries(r.docs)) next[k] = await e.store.version(k, v);
      const { dashboards, datasets, published } = e.conf;
      for (const k of [MENU_KEY, ...Object.keys(dashboards).map(id => docKey('dashboard', id)), ...Object.keys(datasets).map(id => docKey('dataset', id)), ...Object.keys(published).map(id => docKey('published', id))]) if (!(k in next)) next[k] = null;
      e.putDocs(next, c => reconcileMenu(c));
      Object.keys(datasets).forEach(id => e.forget(id));
      await e.ensureOpen();
      return { page: 1, release: r.id, name: r.name };
    }
  },
  undo: {
    kind: 'edit', who: 'anyone', board: false, title: '撤销', desc: '撤销自己上一次修改。', params: O(),
    run: (_a, e) => travel(e, true)
  },
  redo: {
    kind: 'edit', rare: true, who: 'anyone', board: false, title: '重做', desc: '恢复刚撤销的修改。', params: O(),
    run: (_a, e) => travel(e, false)
  }
};

type SettingsArgs = Partial<Settings> & { reset?: string[] };
const changed = (e: Engine, { reset, ...set }: SettingsArgs) => changeSettings(e.conf.settings, set, reset);
async function travel(e: Engine, back: boolean) {
  const p = e.travel(back) ?? fail(back ? '没有可撤销的修改' : '没有可重做的修改');
  Object.assign(e.state, { link: null, widgets: {}, dialog: null });
  await e.ensureOpen();
  return { page: 1, text: p.text };
}
/** 组件删掉后，清理控件的作用范围和手机顺序里的引用 */
function dropRefs(d: Dashboard) {
  const ids = new Set(d.widgets.map(w => w.id)), keep = (xs: string[]) => xs.filter(id => ids.has(id));
  for (const l of [d.controls, ...(d.tabs ?? []).map(t => t.controls)]) for (const c of l ?? []) if (typeof c !== 'string' && c.only) { c.only = keep(c.only); if (!c.only.length) delete c.only; }
  if (d.mobile) d.mobile = { ...(d.mobile.order && { order: keep(d.mobile.order) }), ...(d.mobile.hidden && { hidden: keep(d.mobile.hidden) }) };
}
/** 改一个或多个组件。只改标题、尺寸、样式时保留下钻、切换项、联动等查看状态 */
function patchAll(e: Engine, items: { widget: string; patch: Record<string, unknown> }[]): WidgetDef[] {
  for (const x of items) { find(e, x.widget); if ('id' in x.patch) fail('不能修改组件 id'); }
  const out = e.edit(c => {
    const d = draft(e, c);
    return items.map(({ widget, patch }) => {
      const i = d.widgets.findIndex(w => w.id === widget), old = d.widgets[i], n = patchWidget(old, patch);
      if ('tab' in patch) { place(d, n, n.tab); if ((n.tab ?? null) !== (old.tab ?? null) && !('x' in patch)) { delete n.x; delete n.y; } }
      // 换了数据集，换成新数据集的默认写法；变宽后超出画布的往左挪
      if (n.x != null && n.w && n.x + n.w > 12 && !('x' in patch)) n.x = Math.max(0, 12 - n.w);
      return (d.widgets[i] = e.checkWidget(n, c, d.dataset));
    });
  });
  for (const { widget, patch } of items) {
    if (Object.keys(patch).every(k => ['title', 'w', 'h', 'x', 'y', 'tab', 'style'].includes(k))) continue;
    delete e.state.widgets[widget];
    if (e.state.link?.widget === widget) e.state.link = null;
  }
  return out;
}
