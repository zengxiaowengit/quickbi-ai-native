// 查看类命令：改变当前页面显示什么（看板、页签、条件、联动、下钻……），不改配置，不影响别人。
import type { Engine } from '../engine';
import { A, B, I, O, S } from '../schema';
import { THEME_MODES, type DialogMode, type Filter, type Grain, type Layout, type Range, type RowsQuery, type SortSpec, type ThemeMode, type WidgetDef } from '../types';
import { BIError, fail, periodRange } from '../util';
import { hostAllowed } from '../url';
import { isTime } from '../validate';
import { DID, FILTERS_REF, ftxt, GRAIN_ENUM, RANGE_REF, rtxt, THEME_NAMES, title, WID, WIDS, type CommandDef } from './shared';

/** 外部链接的地址：{字段} 换成点中的取值，没点中的从当前条件里取（只选了一个值时）。只允许 settings.embedHosts 里的 http、https 网站 */
function linkUrl(e: Engine, w: WidgetDef, values: Record<string, string>): string {
  if (!w.href) fail(`组件 ${w.id} 没有设置外部链接（href）`);
  const one = new Map(e.conditions(w).filters.filter(f => (f.op ?? 'in') === 'in' && f.values.length === 1).map(f => [f.field, f.values[0]])), lost: string[] = [];
  const url = w.href.replace(/\{([^}]*)\}/g, (_, k: string) => { const v = values[k] ?? one.get(k); if (v == null) lost.push(e.label(k, e.dsOf(w))); return encodeURIComponent(v ?? ''); });
  if (lost.length) fail(`打开这个链接需要先选定一个${lost.join('、')}`);
  if (!hostAllowed(url, e.settings.embedHosts)) fail(`不能打开 ${url.slice(0, 80)}：它不在允许的网站里，管理员可以在系统设置里加（embedHosts）`);
  return url;
}
const needRows = (e: Engine, dsId?: string) => { const no = e.noRows(dsId); if (no) throw new BIError(no, 403); };
const resetPages = (e: Engine) => Object.values(e.state.widgets).forEach(w => { delete w.page; });
const TIME_VALUE: [RegExp, Grain][] = [[/^\d{4}$/, 'year'], [/^\d{4}-Q[1-4]$/, 'quarter'], [/^\d{4}-\d\d$/, 'month'], [/^\d{4}-\d\d-\d\d$/, 'day'], [/^\d{4}-\d\d-\d\d \d\d:\d\d$/, 'minute']];

export const viewCommands: Record<string, CommandDef> = {
  open_dashboard: {
    kind: 'view', board: false, title: '打开看板', desc: '打开看板，可以带页签、条件和时间。', params: O({ dashboard: DID, tab: S('页签 id'), filters: FILTERS_REF, range: RANGE_REF }, ['dashboard']),
    say: (a, e) => title(e, a.dashboard),
    async run(a: { dashboard: string; tab?: string; filters?: Filter[]; range?: Range }, e) {
      const target = e.board(a.dashboard), from = e.hasBoard() ? { dash: e.state.dash, tab: e.state.tab, range: e.state.range, ranges: e.state.ranges, filters: e.state.filters } : null;
      await e.enter(a.dashboard);
      const f = a.filters && await e.checkFilters(a.filters, target.dataset), r = a.range && e.checkRange(a.range, target.dataset);
      e.open(a.dashboard, a.tab);
      e.track({ type: 'open', board: a.dashboard });
      e.state.back = (f || r) ? from : null;
      if (r) e.setRange(r);
      if (f) e.setFilters(a.filters!, f);
      return 'page';
    }
  },
  go_back: {
    kind: 'view', rare: true, title: '返回上一看板', desc: '跳转后返回来源看板，恢复原来的条件。', params: O(),
    async run(_a, e) {
      const { dash, tab, range, ranges, filters } = e.state.back ?? fail('没有可返回的看板');
      e.state.back = null;
      await e.openBoard(dash, e.board(dash).tabs?.some(t => t.id === tab) ? tab : undefined);
      Object.assign(e.state, { range, ranges, filters });
      return 'page';
    }
  },
  set_tab: {
    kind: 'view', rare: true, title: '切换页签', desc: '切换到看板的某个页签。', params: O({ tab: S('页签 id') }, ['tab']),
    say: (a, e) => e.board().tabs?.find(t => t.id === a.tab)?.title ?? a.tab,
    run(a: { tab: string }, e) {
      const ts = e.board().tabs ?? [];
      if (!ts.some(t => t.id === a.tab)) fail(`没有页签 ${a.tab}。可用：${ts.map(t => `${t.id}（${t.title}）`).join('、') || '（看板没有页签）'}`);
      Object.assign(e.state, { tab: a.tab, selected: [] });
      return 'page';
    }
  },
  set_query: {
    kind: 'view', title: '设置查询条件',
    desc: '设置看板的时间和筛选条件。mode=merge（默认）只改提到的字段，values 为空数组清除该字段；replace 清掉其余条件。',
    params: O({ range: RANGE_REF, control: S('有多个日期控件时写改哪个'), ranges: { type: 'object', description: '一次改几个日期控件 { 控件 id: 时间范围 }' }, filters: FILTERS_REF, mode: S('合并方式', { enum: ['merge', 'replace'] }) }),
    say: (a, e) => [a.range && rtxt(a.range), ...Object.values(a.ranges ?? {}).map(r => rtxt(r as Range)), a.filters && ftxt(e, a.filters)].filter(Boolean).join('，'),
    async run(a: { range?: Range; control?: string; ranges?: Record<string, Range>; filters?: Filter[]; mode?: 'merge' | 'replace' }, e) {
      for (const id of [a.control, ...Object.keys(a.ranges ?? {})]) if (id && e.control(id).kind !== 'date') fail(`查询控件 ${id} 不是日期控件；筛选条件写在 filters 里`);
      const r = a.range && e.checkRange(a.range), rs = Object.entries(a.ranges ?? {}).map(([id, x]) => [id, e.checkRange(x)] as const), f = a.filters && await e.checkFilters(a.filters);
      if (r) e.setRange(r, a.control);
      for (const [id, x] of rs) e.setRange(x, id);
      if (f) { e.setFilters(a.filters!, f, a.mode === 'replace'); await e.trimChildren(); }
      e.state.link = null;
      resetPages(e);
      return 'query';
    }
  },
  reset_query: {
    kind: 'view', rare: true, title: '重置查询', desc: '恢复看板的默认条件，清空筛选、联动和下钻。', params: O(),
    run(_a, e) { e.resetQuery(); return 'page'; }
  },
  link_widget: {
    kind: 'view', rare: true, title: '图表联动', desc: '用组件里的一个取值筛选本看板其他组件，等于在图上点一下；时间点（如 2026-06）也可以。不传 value 取消。组件要有 link。',
    params: O({ widget: WID, value: S('维度取值，或时间点'), field: S('取值所属维度，可省略') }, ['widget']),
    say: a => a.value ?? '取消',
    async run(a: { widget: string; value?: string; field?: string }, e) {
      if (!a.value) { e.state.link = null; resetPages(e); return 'query'; }
      const w = e.widget(a.widget), x = e.eff(w), ds = e.dsOf(w), drill = e.vs(w.id).drill;
      if (!w.link) fail(`组件 ${w.id} 没有开启联动（link）`);
      const all = [...new Set([...(x.drill ? [x.drill[drill.length]] : x.dims ?? []), x.series, x.cols, ...(e.types[x.type]?.grain ? [e.grainOf(x)] : [])].filter((k): k is string => !!k))];
      let field = a.field;
      if (field && !all.includes(field)) fail(`组件 ${w.id} 可联动的维度：${all.join('、')}`);
      const time = all.filter(isTime);
      if (!field && time.length) { const g = TIME_VALUE.find(([re]) => re.test(a.value!))?.[1]; field = time.find(t => t === g || (g === 'day' && t === 'week') || (g === 'minute' && t === 'hour')); }
      if (!field) for (const k of all.filter(k => !isTime(k))) if ((await e.values(k, ds.id)).includes(a.value)) { field = k; break; }
      if (!field) fail(`${all.map(k => e.label(k, ds)).join('、')}没有取值 ${a.value}`);
      if (isTime(field)) e.state.link = { widget: w.id, field, value: a.value, filters: drill, range: periodRange(a.value, field) };
      else {
        const f = { field: field!, values: [a.value] };
        await e.checkFilters([f], ds.id);
        e.state.link = { widget: w.id, field: field!, value: a.value, filters: [...drill, f] };
      }
      resetPages(e);
      return 'query';
    }
  },
  drill_widget: {
    kind: 'view', rare: true, title: '下钻 / 上卷', desc: '下钻：value 进入下一层（如 华东 → 各省），level 回到第几层（0 最上）。组件要有 drill。',
    params: O({ widget: WID, value: S('要进入的取值'), level: I('回到第几层', 0, 9) }, ['widget']),
    say: a => a.value ?? `回到第 ${(a.level ?? 0) + 1} 层`,
    async run(a: { widget: string; value?: string; level?: number }, e) {
      const w = e.widget(a.widget), st = e.vs(w.id);
      if (!w.drill) fail(`组件 ${w.id} 没有配置下钻（drill）`);
      if (a.value) {
        if (st.drill.length >= w.drill.length - 1) fail('已经是最底层');
        const f = { field: w.drill[st.drill.length], values: [a.value] };
        await e.checkFilters([f], e.dsOf(w).id);
        st.drill = [...st.drill, f];
      } else st.drill = st.drill.slice(0, a.level ?? 0);
      delete st.page;
      if (e.state.link?.widget === w.id) { e.state.link = null; return 'query'; }
      return { widget: w.id };
    }
  },
  set_widget_view: {
    kind: 'view', rare: true, title: '调整组件视图', desc: '只改自己现在看到的样子，不改配置：切换项、时间粒度、排序、分页、隐藏列、去年同期、交叉表展开。',
    params: O({
      widget: WID, variant: I('第几个切换项，从 0 开始', 0, 9), grain: S('时间粒度', { enum: GRAIN_ENUM }),
      sort: O({ key: S('字段'), desc: B('是否降序，默认是') }, ['key']), page: I('页码', 1, 100000), pageSize: I('每页条数', 10, 100), hidden: A(S('指标字段'), '要隐藏的指标列'),
      lastYear: B('趋势图是否叠加去年同期'), open: { type: 'object', description: '交叉表的节点展开或收起：{ 路径: true / false }，路径是各级取值用 \\u0001 连接；"*" 表示全部' }
    }, ['widget']),
    say: (a, e) => Object.entries(a).filter(([k]) => k !== 'widget').map(([k, v]: [string, any]) => {
      const name = ({ variant: '切换到第', grain: '粒度', sort: '排序', page: '页码', pageSize: '每页', hidden: '隐藏列', lastYear: '去年同期', open: '展开收起' } as Record<string, string>)[k] ?? k;
      return k === 'open' ? name : `${name} ${k === 'sort' ? e.label(v.key, e.dsOf(e.widget(a.widget))) : k === 'variant' ? `${v + 1} 项` : k === 'hidden' ? v.length : k === 'lastYear' ? (v ? '显示' : '不显示') : v}`;
    }).join('，'),
    run({ widget: id, ...v }: { widget: string; variant?: number; grain?: Grain; sort?: Partial<SortSpec>; page?: number; pageSize?: number; hidden?: string[]; lastYear?: boolean; open?: Record<string, boolean> }, e) {
      const w = e.widget(id), st = e.vs(id);
      if (v.variant != null && !w.variants?.[v.variant]) fail(`组件 ${id} 没有第 ${v.variant + 1} 个切换项`);
      const vv = w.variants?.[v.variant ?? st.variant ?? 0], x: WidgetDef = vv ? { ...w, ...vv } : w, t = e.types[x.type];
      const sortable = [...(x.measures ?? []), ...(x.dims ?? [])];
      if (v.sort && !sortable.includes(v.sort.key!)) fail(`不能按 ${v.sort.key} 排序。可用：${sortable.join('、')}`);
      if (v.grain && !t?.grain) fail('只有趋势图、面积图和热力图能切换时间粒度');
      if (v.grain && !e.grainsFor(e.eff(w)).includes(v.grain)) fail(`现在的时间范围能用的粒度：${e.grainsFor(e.eff(w)).join('、')}`);
      if (v.lastYear != null && (x.type !== 'trend' || x.series)) fail('只有不拆系列的趋势图能叠加去年同期');
      if (v.open && x.type !== 'cross') fail('只有交叉表能展开收起');
      if (v.hidden && !v.hidden.every(k => x.measures?.includes(k))) fail('只能隐藏该组件的指标列');
      if (v.hidden && v.hidden.length >= (x.measures?.length ?? 0)) fail('至少保留一个指标');
      if (v.variant != null) { st.drill = []; if (e.state.link?.widget === id) e.state.link = null; delete st.sort; delete st.hidden; delete st.open; }
      if (v.sort || v.pageSize || v.variant != null) delete st.page;
      Object.assign(st, v, v.sort ? { sort: { desc: true, ...v.sort } } : {}, v.open ? { open: Object.hasOwn(v.open, '*') ? v.open : { ...st.open, ...v.open } } : {});
      return { widget: id };
    }
  },
  show_widget: {
    kind: 'view', ui: true, title: '查看组件', desc: '弹窗看组件：data 数据表、sql 语句、enlarge 放大、close 关闭。',
    params: O({ widget: WID, mode: S('方式', { enum: ['data', 'sql', 'enlarge', 'close'] }) }, ['mode']),
    say: a => ({ data: '数据', sql: 'SQL', enlarge: '放大', close: '关闭' } as Record<string, string>)[a.mode],
    run(a: { widget?: string; mode: DialogMode | 'close' }, e) {
      if (a.mode === 'close') e.state.dialog = null;
      else { if (!a.widget) fail('缺少参数 widget'); e.widget(a.widget); e.state.dialog = { widget: a.widget, mode: a.mode }; }
      return 'dialog';
    }
  },
  show_detail: {
    kind: 'view', ui: true, title: '看明细', desc: '弹窗看某个数字背后的明细，等于点图上的一格。filters、range 是点中的那一格，sort 是先按什么排。只要数据、不弹窗用 query_detail。',
    params: O({ widget: WID, filters: FILTERS_REF, range: { ...O({ from: S('开始日期'), to: S('结束日期') }, ['from', 'to']), brief: { type: 'object', description: '{ from, to }' } }, sort: O({ key: S('字段'), desc: B('是否降序') }, ['key', 'desc']) }, ['widget']),
    say: (a, e) => [e.widget(a.widget).title, a.filters && ftxt(e, a.filters, e.dsOf(e.widget(a.widget)))].filter(Boolean).join('，'),
    async run(a: { widget: string; filters?: Filter[]; range?: Range; sort?: SortSpec }, e) {
      const w = e.widget(a.widget), filters = a.filters && await e.checkFilters(a.filters, e.dsOf(w).id);
      needRows(e, e.dsOf(w).id);
      e.state.dialog = { widget: w.id, mode: 'rows', ...(filters?.length && { filters }), ...(a.range && { range: a.range }), ...(a.sort && { sort: a.sort }) };
      return 'dialog';
    }
  },
  open_link: {
    kind: 'view', ui: true, title: '打开外部页面', desc: '组件设置了外部链接（href）时，取得点中某个取值后要打开的地址，由页面在新窗口打开。', params: O({ widget: WID, values: { type: 'object', description: '点中的取值：{ 字段: 取值 }，如 { "cust_id": "10023" }' } }, ['widget']),
    say: (a, e) => e.widget(a.widget).title,
    run(a: { widget: string; values?: Record<string, string> }, e) {
      const w = e.widget(a.widget);
      return { url: linkUrl(e, w, a.values ?? {}) };
    }
  },
  select_widgets: {
    kind: 'view', ui: true, title: '选中组件', desc: '在编辑模式选中组件，空数组取消。用户说“这个图”“选中的这些”，指 get_state 的 selected。', params: O({ widgets: WIDS }, ['widgets']),
    say: (a, e) => a.widgets.map((id: string) => e.widget(id).title).join('、') || '取消选中',
    run(a: { widgets: string[] }, e) { a.widgets.forEach(id => e.widget(id)); e.state.selected = [...new Set(a.widgets)]; return 'chrome'; }
  },
  export_widget: {
    kind: 'view', ui: true, title: '导出组件',
    desc: '把组件导出成文件，由浏览器下载。明细表导出当前条件下的全部行，超过上限时返回里会说明。',
    params: O({
      widget: WID, format: S('格式', { enum: ['xlsx', 'csv', 'png'] }),
      rows: {
        ...O({ filters: FILTERS_REF, range: O({ from: S('开始日期'), to: S('结束日期') }, ['from', 'to']), fields: A(S('维度或指标'), '要导出的字段，不写用数据集的默认明细字段'), sort: O({ key: S('字段'), desc: B('是否降序') }, ['key', 'desc']) }),
        brief: { type: 'object', description: '改为导出背后的明细行（xlsx、csv）：{ filters, range, fields, sort: { key, desc } }，{} 是当前条件下的全部明细' }
      }
    }, ['widget', 'format']),
    say: (a, e) => `${e.widget(a.widget).title}${a.rows ? ' 的明细' : ''} ${String(a.format).toUpperCase()}`,
    async run(a: { widget: string; format: 'xlsx' | 'csv' | 'png'; rows?: RowsQuery }, e) {
      const w = e.widget(a.widget);
      needRows(e, e.dsOf(w).id);
      if (e.types[w.type]?.still && a.format !== 'png') fail(`「${w.title}」没有数据，只能导出图片`);
      if (a.rows && a.format === 'png') fail('明细行只能导出 xlsx 或 csv');
      const rows = a.rows && { ...a.rows, ...(a.rows.filters && { filters: await e.checkFilters(a.rows.filters, e.dsOf(w).id) }) }, r = await e.host.save(w, a.format, rows);
      e.track({ type: 'export', board: e.state.dash, widget: a.widget, format: a.format, ...(r?.rows != null && { rows: r.rows }) });
      return { ...r };
    }
  },
  export_dashboard: {
    kind: 'view', ui: true, title: '导出看板',
    desc: '导出整个看板，包括全部页签。xlsx 每个组件一个工作表；pdf 按 A4 排好版后打开浏览器的打印窗口。',
    params: O({ format: S('格式', { enum: ['xlsx', 'pdf'] }), portrait: B('pdf：纸张竖放，默认横放') }, ['format']),
    say: (a, e) => `${title(e, e.state.dash)} ${String(a.format).toUpperCase()}`,
    async run(a: { format: 'xlsx' | 'pdf'; portrait?: boolean }, e) {
      needRows(e);
      if (!e.board().widgets.length) fail('这个看板还没有组件');
      const r = await e.host.saveBoard(a.format, a.portrait ? { portrait: true } : undefined);
      e.track({ type: 'export', board: e.state.dash, format: a.format, ...(r?.rows != null && { rows: r.rows }) });
      return { ...r };
    }
  },
  refresh: {
    kind: 'view', rare: true, board: false, title: '刷新', desc: '载入别人刚保存的修改，重新查询当前看板。', params: O(),
    run: async (_a, e) => { await e.sync(); await e.renew(); return 'page'; }
  },
  set_favorite: {
    kind: 'view', rare: true, level: 'edit', title: '收藏看板', desc: '收藏或取消收藏看板。', params: O({ dashboard: DID, on: B('是否收藏') }, ['dashboard', 'on']),
    say: (a, e) => `${a.on ? '' : '取消 '}${title(e, a.dashboard)}`,
    run(a: { dashboard: string; on: boolean }, e) {
      e.board(a.dashboard);
      e.state.favorites = [...e.state.favorites.filter(x => x !== a.dashboard), ...(a.on ? [a.dashboard] : [])];
      e.savePrefs();
      return 'chrome';
    }
  },
  set_theme: {
    kind: 'view', ui: true, board: false, title: '切换主题', desc: '切换浅色、深色主题，只影响自己。',
    params: O({ theme: S('auto 跟随系统，light 浅色，dark 深色', { enum: THEME_MODES }) }, ['theme']),
    say: a => THEME_NAMES[a.theme as ThemeMode] ?? a.theme,
    run(a: { theme: ThemeMode }, e) { e.state.theme = a.theme; e.savePrefs(); return 'chrome'; }
  },
  set_layout: {
    kind: 'view', ui: true, board: false, title: '调整界面', desc: '展开或收起目录、AI 助手，进入或退出全屏、编辑、预览。编辑时显示草稿，退出后显示已发布的内容；preview 按电脑或手机的样子看草稿。',
    params: O({ sidebar: B('目录'), assistant: B('AI 助手'), fullscreen: B('全屏'), edit: B('编辑模式'), preview: S('预览', { enum: ['desktop', 'phone', 'off'] }) }),
    say: a => [a.edit != null && (a.edit ? '进入编辑' : '退出编辑'), a.fullscreen != null && (a.fullscreen ? '全屏' : '退出全屏'), a.preview && ({ desktop: '预览', phone: '手机预览', off: '退出预览' } as Record<string, string>)[a.preview]].filter(Boolean).join('，'),
    async run(a: { sidebar?: boolean; assistant?: boolean; fullscreen?: boolean; edit?: boolean; preview?: 'desktop' | 'phone' | 'off' }, e) {
      if ((a.edit || (a.preview && a.preview !== 'off')) && !e.canEdit) fail('当前用户没有修改看板的权限');
      const { preview, ...rest } = a, l = e.state.layout, was = l.edit, next: Partial<Layout> = { ...rest };
      if (preview) { next.preview = preview === 'off' ? false : preview; if (preview !== 'off') next.edit = true; }
      if (next.edit === false) next.preview = false;
      Object.assign(l, next);
      if (!l.edit) e.state.selected = [];
      if (l.edit === was) return preview ? 'page' : 'chrome';
      // 草稿和线上不一样时，显示的内容整个换了
      if (e.hasBoard() && e.publishState() === 'changed') { const tab = e.state.tab; await e.enter(e.state.dash); e.open(e.state.dash, e.board().tabs?.some(t => t.id === tab) ? tab : undefined); }
      return 'page';
    }
  }
};
