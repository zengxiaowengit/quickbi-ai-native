// 读取类命令：只返回数据，不改变页面，也不改配置。
import { checkBoard } from '../check';
import { docKey, DOC_NAMES, isSingle, parseKey } from '../docs';
import { describeSql, draftDataset } from '../draft';
import { lineage, type LineageQuery } from '../lineage';
import { derived, NATURE_NAME, TIME_AGG_NAME, timeAggOf } from '../measure';
import { reconcile } from '../reconcile';
import { A, B, I, N, O, S } from '../schema';
import { SETTING_GROUPS, SETTING_KEYS, SETTINGS, settingsDiff } from '../settings';
import { embedCode, MAX_SHARE_WIDGETS } from '../share';
import { isActive } from '../sql';
import { checkSql, tablesOf } from '../sql-check';
import type { AccessRequest, Dashboard, Dataset, DocKind, Filter, Range, Settings, ShareBody, SortSpec, WidgetDef } from '../types';
import { clone, fail, list } from '../util';
import { checkDataset, grainsOf, isTime, TABLE_RE } from '../validate';
import { lackOf, usedSets } from '../space';
import { boardDiff, boardsUsing, DID, FILTERS, FILTERS_REF, keyOf, KIND, RANGE, RANGE_REF, round, TIME, title, WID, WIDS, type CommandDef } from './shared';
import { widgetCommon, widgetDoc, widgetList } from './widget-doc';

/** describe_data 每个维度最多列几个取值；超过时给出总数 count，要找具体的值用 query_data 按这个维度查 */
const VALUES = 30;
export const readCommands: Record<string, CommandDef> = {
  // ———————————————— 读取 ————————————————
  get_state: {
    kind: 'read', board: false, title: '读取当前状态', desc: '当前看板的完整状态：条件、页签、选中的组件（selected）、每个组件的完整配置。改组件前先读它；只改几个时传 widgets，返回更短。', params: O({ widgets: WIDS }),
    run(a: { widgets?: string[] }, e) {
      const s = e.snapshot();
      if (!a.widgets?.length || !('widgets' in s)) return s;
      a.widgets.forEach(id => e.widget(id));
      return { ...s, widgets: s.widgets.filter(w => a.widgets!.includes(w.id)), others: s.widgets.filter(w => !a.widgets!.includes(w.id)).map(w => `${w.id}:${w.type}:${w.title}`) };
    }
  },
  list_dashboards: {
    kind: 'read', board: false, title: '列出看板', desc: '目录和里面的看板：id、标题、数据集、发布状态、最后修改人。q 按标题、说明、组件名找。', params: O({ q: S('关键词') }),
    say: a => a.q ?? '',
    run(a: { q?: string }, e) {
      const q = a.q?.trim().toLowerCase(), all = Object.keys(e.conf.dashboards).length;
      // 看板多时不带组件清单，免得一次返回几万字；找的时候带上，好说明为什么找到它
      const brief = all > 20 && !q, hit = (d: Dashboard) => !q || [d.title, d.desc ?? '', ...d.widgets.map(w => w.title)].some(x => x.toLowerCase().includes(q));
      return {
        folders: e.conf.menu.map(g => ({
          id: g.id, title: g.title,
          dashboards: g.items.filter(id => hit(e.conf.dashboards[id])).map(id => {
            const d = e.conf.dashboards[id], m = e.meta[docKey('dashboard', id)];
            return { id, title: d.title, ...(d.desc && { desc: d.desc }), dataset: d.dataset, ...(!brief && { widgets: d.widgets.map(w => `${w.id}:${w.type}:${w.title}`) }), publish: { new: '未发布', changed: '有未发布的修改', published: '已发布' }[e.publishState(id)], version: m?.version, updatedBy: m?.by, updatedAt: m?.at };
          })
        })).filter(g => !q || g.dashboards.length),
        current: e.state.dash || null
      };
    }
  },
  list_datasets: {
    kind: 'read', board: false, title: '列出数据集', desc: '你能用的数据集：id、标题、说明、来源表、看数方式，哪些看板在用。', params: O(),
    run: (_a, e) => Object.values(e.conf.datasets).filter(d => !e.canEdit || !lackOf(e.conf.space, e.user.id, d).length).map(d => ({
      id: d.id, title: d.title, ...(d.desc && { desc: d.desc }), tables: tablesOf(d), ...(d.sql && { kind: 'SQL 数据集' }), ...(d.view === 'same' && { view: '大家看一样的' }), ...(d.realtime && { realtime: true }), dims: Object.keys(d.dims).length, measures: Object.keys(d.measures).length,
      usedBy: boardsUsing(e.conf, d.id).map(([id, b]) => `${id}:${b.title}`)
    }))
  },
  describe_data: {
    kind: 'read', board: false, title: '读取数据说明',
    desc: '一个数据集的维度（含取值）、指标口径和单位、日期范围、能作系列的维度。查数、建图前先读它，字段一律用这里的 key。',
    params: O({ dataset: S('数据集 id') }),
    say: (a, e) => (a.dataset ? e.conf.datasets[a.dataset]?.title ?? a.dataset : ''),
    async run(a: { dataset?: string }, e) {
      const ds = e.dataset(a.dataset ?? (e.hasBoard() ? e.board().dataset : fail(`请指定 dataset。可用：${list(Object.keys(e.conf.datasets))}`))), dims: Record<string, unknown> = {};
      await e.prepare(ds.id);
      for (const [k, d] of Object.entries(ds.dims)) {
        const v = await e.values(k, ds.id).catch(() => []);
        dims[k] = { label: d.label, ...(d.type && d.type !== 'string' && { type: d.type }), ...(d.parent && { parent: d.parent }), ...(d.desc && { desc: d.desc }), values: v.slice(0, VALUES), ...(v.length > VALUES && { count: v.length }) };
      }
      for (const [k, d] of Object.entries(e.dims(ds))) if (isTime(k)) dims[k] = { label: d.label, time: true };
      return {
        dataset: { id: ds.id, title: ds.title, ...(ds.desc && { desc: ds.desc }), tables: tablesOf(ds), ...(ds.sql && { sql: ds.sql }), ...(ds.grain && { grain: `每天每个${ds.grain.map(k => ds.dims[k].label).join(' × ')}一行` }), ...(ds.realtime && { realtime: true }) }, dims,
        measures: Object.fromEntries(Object.entries(ds.measures).map(([k, m]) => [k, { label: m.label, ...(m.unit && { unit: m.unit }), ...(m.format === 'percent' && { format: 'percent' }), ...(m.ratio && { ratio: m.ratio }), ...(m.expr && { expr: m.expr }), ...(m.nature && m.nature !== 'flow' && { nature: NATURE_NAME[m.nature] }), ...(!derived(m) && timeAggOf(m) !== 'sum' && { time: `多天取${TIME_AGG_NAME[timeAggOf(m)]}` }), ...(m.additive === false && { additive: false }), ...(m.desc && { desc: m.desc }) }])),
        dateRange: e.dataRange(ds.id), grains: grainsOf(ds), seriesDims: e.seriesDims(ds)
      };
    }
  },
  describe_widget: {
    kind: 'read', board: false, title: '读取组件说明', desc: '组件怎么写：要几个维度和指标、能用的属性、样式、快速计算，按数据集给出能直接用的例子。不传 types 列出全部类型，用来选图。',
    params: O({ types: A(S('组件类型'), '组件类型，如 ["bar", "cross"]'), dataset: S('例子用哪个数据集，默认当前看板的') }),
    say: a => (a.types ?? []).join('、'),
    run(a: { types?: string[]; dataset?: string }, e) {
      const bad = (a.types ?? []).filter(t => !Object.hasOwn(e.types, t));
      if (bad.length) fail(`没有组件类型 ${bad.join('、')}。可用：${list(Object.keys(e.types))}`);
      if (!a.types?.length) return { types: widgetList(e.types), next: '选好后传 types 看属性和例子' };
      const id = a.dataset ?? (e.hasBoard() ? e.board().dataset : Object.keys(e.conf.datasets)[0]), ds = id ? e.dataset(id) : null;
      return { common: widgetCommon(), types: Object.fromEntries(a.types.map(t => [t, widgetDoc(t, e.types[t], ds)])) };
    }
  },
  search_tables: {
    kind: 'read', board: false, title: '找表', desc: '按业务含义在数据平台找表：表名、说明、是否权威、你能不能查。建数据集前先找现成的结果表。', params: O({ q: S('要找什么数据，如“营业部 日成交额”') }, ['q']),
    say: a => a.q,
    run: async (a: { q: string }, e) => (e.source.tables ? { tables: await e.source.tables(a.q) } : fail('当前环境没有接数据网关，请直接给出库名.表名'))
  },
  describe_table: {
    kind: 'read', board: false, title: '读取表详情', desc: '表的说明、粒度、日期列、字段（中文名、含义、单位、枚举、数值性质）、登记的指标和参考 SQL。', params: O({ table: S('库名.表名') }, ['table']),
    say: a => a.table,
    async run(a: { table: string }, e) {
      if (!e.source.table) fail('当前查询服务不支持读取表详情，请手动填写数据集');
      if (!TABLE_RE.test(a.table)) fail('表名应为 库名.表名');
      return e.source.table(a.table);
    }
  },
  draft_dataset: {
    kind: 'read', board: false, title: '生成数据集草稿',
    desc: '给一张表或一条 SELECT，按登记的说明生成数据集定义（dataset）和要人核对的判断（notes）。不保存：核对 notes、用 preview_data 看几行后再 save_dataset。',
    params: O({ table: S('库名.表名'), sql: S('一条 SELECT，和 table 二选一；要输出一个日期列，表达式用 AS 起名') }),
    say: a => a.table ?? 'SQL',
    async run(a: { table?: string; sql?: string }, e) {
      if (!a.table === !a.sql) fail('table、sql 给其中一个');
      const { table, preview } = e.source;
      if (!table || (a.sql && !preview)) fail('当前查询服务不支持读取表详情，请手动填写数据集');
      if (a.table && !TABLE_RE.test(a.table)) fail('表名应为 库名.表名');
      let made: ReturnType<typeof draftDataset>, names = [a.table!];
      if (a.sql) {
        names = checkSql(a.sql).tables;
        // 列和类型以实际查出来的为准；引用的表读不到说明时，只是带不出中文名
        const [p, metas] = await Promise.all([preview!({ sql: a.sql }, 20), Promise.all(names.map(n => table!(n).catch(() => null)))]), { meta, lost } = describeSql(a.sql, p.columns, metas.filter(x => x != null));
        made = draftDataset(meta, { sql: a.sql.trim(), lost });
        made.notes.push(...(p.warnings ?? []), ...(p.rows.length ? [] : ['这条 SQL 现在没有查到数据，字段类型是猜的']));
      } else made = draftDataset(await table!(a.table!));
      const { dataset, notes } = made, used = Object.values(e.conf.datasets).filter(d => names.every(n => tablesOf(d).includes(n))), id = dataset.id;
      for (let i = 2; Object.hasOwn(e.conf.datasets, dataset.id); i++) dataset.id = `${id.slice(0, 28)}_${i}`;
      return { dataset, notes: [...(used.length ? [`已经有数据集用${names.length > 1 ? '这几张' : '这张'}表：${used.map(d => `${d.title}（${d.id}）`).join('、')}，能用就不用新建`] : []), ...notes] };
    }
  },
  list_lineage: {
    kind: 'read', rare: true, board: false, title: '查看影响范围',
    desc: '改一张表、一个字段会影响谁：库表和字段 → 数据集（负责人）→ 看板 → 图和查询条件。column 为 null 表示 SQL 数据集里确定不了是哪一列。',
    params: O({ table: S('库名.表名'), column: S('列名，配合 table 用'), dataset: S('数据集 id；都不写时列出全部') }),
    say: a => [a.table, a.column, a.dataset].filter(Boolean).join(' '),
    // 只能看的人手里的看板就是已发布的内容
    run: (a: LineageQuery, e) => lineage(e.canEdit ? e.conf : { ...e.conf, published: e.conf.dashboards }, a.dataset ? { ...a, dataset: e.dataset(a.dataset).id } : a)
  },
  preview_data: {
    kind: 'read', board: false, title: '预览数据', desc: '看几行数据，确认写对了再保存。table、sql、dataset（没保存的数据集定义）给一个。返回数据、实际 SQL 和提醒。',
    params: O({ table: S('库名.表名'), sql: S('一条 SELECT'), dataset: { type: 'object', description: '数据集定义，写法同 save_dataset' }, limit: I('行数，默认 20', 1, 100) }),
    say: a => a.dataset?.title ?? a.table ?? 'SQL',
    async run(a: { table?: string; sql?: string; dataset?: Dataset; limit?: number }, e) {
      if (!e.source.preview) fail('当前查询服务不支持预览');
      if ([a.table, a.sql, a.dataset].filter(Boolean).length !== 1) fail('table、sql、dataset 给其中一个');
      const r = await e.source.preview({ table: a.table, sql: a.sql, ...(a.dataset && { dataset: checkDataset(clone(a.dataset)) }) }, a.limit ?? 20);
      return { ...r, rows: r.rows.map(round) };
    }
  },
  get_data_scope: {
    kind: 'read', board: false, title: '查看数据范围', desc: '你看这个数据集时用哪个账号查、按什么过滤、能看哪些值、哪天到期。用来回答“为什么看不到上海”“为什么我的数和别人不一样”。默认看当前看板。',
    params: O({ dataset: S('数据集 id') }),
    say: (a, e) => (a.dataset ? e.conf.datasets[a.dataset]?.title ?? a.dataset : ''),
    async run(a: { dataset?: string }, e) {
      if (!e.source.scope) fail('当前环境没有接数据权限说明');
      const ids = a.dataset ? [e.dataset(a.dataset).id] : usedSets(e.board());
      return { datasets: await Promise.all(ids.map(async id => ({ dataset: id, title: e.dataset(id).title, ...(await e.source.scope!(id, e.via(id))) }))) };
    }
  },
  request_access: {
    kind: 'read', level: 'danger', rare: true, board: false, title: '申请数据权限',
    desc: '替当前用户提交一条真实的权限申请，由表的负责人审批。用户明确要求时才用，先和他确认用途和有效期。',
    params: O({ table: S('库名.表名'), purpose: S('申请的用途，审批人据此判断'), days: I('有效期天数，如 30、90；0 表示长期', 0, 3650), dim: S('只要多看一些行时写：维度，见 get_data_scope 的 dim'), values: A(S('取值'), '要多看的取值，如再看一个分公司') }, ['table', 'purpose', 'days']),
    say: a => `${a.table}${a.values?.length ? `：${a.values.join('、')}` : ''}`,
    run: (a: AccessRequest, e) => (e.source.requestAccess ? e.source.requestAccess(a) : fail('当前环境不能在这里申请权限，请联系数据平台'))
  },
  query_data: {
    kind: 'read', board: false, title: '查询数据',
    desc: '按维度和指标查数，不改页面，最多 100 行。默认用当前看板的数据集和条件；传了 dataset 时默认本年、无筛选。结果里的 notes 是没有出数的指标和原因。',
    params: O({ dataset: S('数据集 id'), dims: A(S('维度'), '维度，按时间看写 day、week、month 等'), measures: A(S('指标'), '指标'), range: RANGE, filters: FILTERS, sort: S('按哪个字段排序，默认第一个指标'), desc: B('是否降序，默认是'), limit: I('行数，默认 50', 1, 100), time: TIME }, ['measures']),
    say: (a, e) => `${a.measures.map((m: string) => e.label(m, a.dataset ? e.dataset(a.dataset) : undefined)).join('、')}${a.dims?.length ? '，按' + a.dims.map((d: string) => e.label(d, a.dataset ? e.dataset(a.dataset) : undefined)).join('、') : ''}`,
    async run(a: { dataset?: string; dims?: string[]; measures: string[]; range?: Range; filters?: Filter[]; sort?: string; desc?: boolean; limit?: number; time?: Record<string, any> }, e) {
      const here = e.hasBoard() && (!a.dataset || a.dataset === e.board().dataset);
      const ds = e.dataset(a.dataset ?? (e.hasBoard() ? e.board().dataset : fail(`请指定 dataset。可用：${list(Object.keys(e.conf.datasets))}`))), dims = a.dims ?? [], all = e.dims(ds);
      await e.prepare(ds.id);
      if (!a.measures.length) fail('至少一个指标');
      const bad = [...dims.filter(d => !all[d]), ...a.measures.filter(m => !ds.measures[m])];
      if (bad.length) fail(`字段 ${bad.join('、')} 不存在。维度：${list(Object.keys(all))}；指标：${list(Object.keys(ds.measures))}`);
      if (a.sort && !a.measures.includes(a.sort) && !dims.includes(a.sort)) fail('sort 必须是 dims 或 measures 之一');
      const fs = a.filters ? await e.checkFilters(a.filters, ds.id) : here ? e.state.filters.filter(isActive) : [], isM = (f: Filter) => !Object.hasOwn(ds.dims, f.field) && Object.hasOwn(ds.measures, f.field);
      const having = fs.filter(isM), by = dims.filter(d => !isTime(d));
      if (having.length && !by.length) fail('按指标的数值范围筛选时，需要至少一个维度');
      const range = a.range ? e.checkRange(a.range, ds.id) : here ? e.state.range : e.presetRange(e.settings.defaultRange, ds.id);
      // 只看报表的人只能问自己能打开的看板里的数据，由服务端按数据集找是哪个看板
      const r = await e.source.query({
        dataset: ds.id, dims, measures: e.expand(a.measures, ds), range, filters: fs.filter(f => !isM(f)).map(({ control: _c, ...f }) => f), ...(having.length && { having: { by, filters: having } }), ...(a.time && { time: a.time }),
        sort: a.sort ? { key: a.sort, desc: a.desc ?? true } : undefined, limit: a.limit ?? 50, ...e.via(ds.id)
      });
      const keep = [...dims, ...a.measures];
      return { range, rows: r.rows.map(x => round(Object.fromEntries(keep.map(k => [k, x[k]])))), ...(r.notes && { notes: r.notes }), sql: r.sql };
    }
  },
  get_widget_data: {
    kind: 'read', title: '读取组件数据', desc: '一个组件现在显示的数据（最多 60 行）、条件和 SQL。', params: O({ widget: WID }, ['widget']),
    say: (a, e) => e.widget(a.widget).title,
    async run(a: { widget: string }, e) {
      const w = e.widget(a.widget), d = await e.widgetData(w), c = e.conditions(e.eff(w));
      return {
        range: c.range, ...(c.skipped.length && { notAffectedBy: c.skipped }), cols: d.cols.map(c => `${c.key}:${c.label}`), total: d.total ?? d.rows.length, rows: d.rows.slice(0, 60).map(round),
        ...(d.text && { text: d.text }), ...(d.partial && { partial: `${d.partial} 还没过完` }), ...(d.compare && { compare: d.compare }), ...(d.notes && { notes: d.notes }), sql: d.sql.slice(0, 1500)
      };
    }
  },
  query_detail: {
    kind: 'read', board: false, title: '查询明细', desc: '某个数字背后的明细行。给 widget 时在它当前的条件上再加 filters、range；否则按 dataset 查。total 是总行数。',
    params: O({ widget: WID, dataset: S('数据集 id'), filters: FILTERS_REF, range: RANGE_REF, fields: A(S('字段'), '要哪些字段，不填用默认的'), sort: S('按哪个字段排序'), desc: B('是否降序，默认是'), offset: I('从第几行开始', 0, 100000), limit: I('行数，默认 20', 1, 100) }),
    say: (a, e) => (a.widget ? e.widget(a.widget).title : a.dataset ?? ''),
    async run(a: { widget?: string; dataset?: string; filters?: Filter[]; range?: Range; fields?: string[]; sort?: string; desc?: boolean; offset?: number; limit?: number }, e) {
      if (a.widget && !e.hasBoard()) fail('还没有打开看板');
      const ds = a.widget ? e.dsOf(e.widget(a.widget)) : e.dataset(a.dataset), no = e.noRows(ds.id);
      if (no) fail(no);
      await e.prepare(ds.id);
      const sort: SortSpec | undefined = a.sort ? { key: a.sort, desc: a.desc ?? true } : undefined;
      const r = await e.detailRows({ widget: a.widget, dataset: ds.id, filters: a.filters && await e.checkFilters(a.filters, ds.id), range: a.range && e.checkRange(a.range, ds.id), fields: a.fields, sort, offset: a.offset ?? 0, limit: a.limit ?? 20 });
      return { cols: r.cols.map(c => `${c.key}:${c.label}`), total: r.total, rows: r.rows.map(round), sql: r.sql };
    }
  },
  check_dashboard: {
    kind: 'read', title: '检查看板',
    desc: '逐个运行当前看板的组件，返回问题清单：error 要修、warn 建议修、tip 供参考，每条有怎么改，能自动改的带 fix（用 fix_dashboard 一次改完）。搭完、大改后都要调用。',
    params: O(),
    async run(_a, e) {
      const r = await checkBoard(e, round), n = (l: string) => r.problems.filter(p => p.level === l).length, fix = r.problems.filter(p => p.fix).length;
      const summary = r.problems.length ? `${n('error')} 个要修、${n('warn')} 个建议修、${n('tip')} 个供参考${fix ? `，其中 ${fix} 个能用 fix_dashboard 自动改` : ''}` : '没有发现问题';
      return { dashboard: e.state.dash, summary, range: e.state.range, filters: e.state.filters, ...r };
    }
  },
  reconcile: {
    kind: 'read', title: '核对数字', desc: '把看板上的数和另一条口径比，列出对不上的和可能的原因。传 widget 和参考 sql（一条 SELECT，日期写 :from、:to，列名用维度和指标的 key，条件自己写全）；不传 sql 时用表上登记的口径算一遍，没有登记的查各分组相加和总数是否一致。',
    params: O({ widget: WID, sql: S('参考 SQL，如 SELECT area, SUM(fee) AS fee FROM dw.t WHERE dt BETWEEN :from AND :to GROUP BY area'), tolerance: N('允许的相对误差，默认 0.0001') }),
    say: (a, e) => (a.widget ? e.widget(a.widget).title : ''),
    run: (a: { widget?: string; sql?: string; tolerance?: number }, e) => reconcile(e, a)
  },
  list_versions: {
    kind: 'read', rare: true, board: false, title: '查看历史版本', desc: '历史版本（新的在前）：版本号、谁改的、人还是 AI、改了什么。默认当前看板。',
    params: O({ kind: KIND, id: S('看板或数据集 id；目录省略'), limit: I('条数', 1, 100) }),
    say: (a, e) => a.kind && isSingle(a.kind) ? DOC_NAMES[a.kind as DocKind] : a.kind === 'dataset' ? a.id : `${title(e, a.id ?? e.state.dash)}${a.kind === 'published' ? '的发布记录' : ''}`,
    run: async (a: { kind?: DocKind; id?: string; limit?: number }, e) => ({ items: await e.store.history(keyOf(a.kind ?? 'dashboard', a.id, e), a.limit ?? 30) })
  },
  get_version: {
    kind: 'read', rare: true, board: false, title: '读取历史版本', desc: '某个历史版本的完整内容；看板和系统设置还给出和现在的差别。', params: O({ kind: KIND, id: S('看板或数据集 id；目录省略'), version: I('版本号', 1) }, ['version']),
    say: a => `版本 ${a.version}`,
    async run(a: { kind?: DocKind; id?: string; version: number }, e) {
      const k = keyOf(a.kind ?? 'dashboard', a.id, e), body = await e.store.version(k, a.version), { kind, id } = parseKey(k);
      return { key: k, version: a.version, body, ...((kind === 'dashboard' || kind === 'published') && { diff: boardDiff(body as Dashboard | null, e.conf.dashboards[id] ?? null) }), ...(kind === 'settings' && { diff: settingsDiff(body as Partial<Settings> | null, e.conf.settings).join('；') }) };
    }
  },
  list_deleted: {
    kind: 'read', rare: true, board: false, title: '查看回收站', desc: '回收站：已删除的看板或数据集，用 restore_version 恢复。', params: O({ kind: S('类型', { enum: ['dashboard', 'dataset'] }) }),
    run: async (a: { kind?: DocKind }, e) => ({ items: await e.store.deleted(a.kind ?? 'dashboard') })
  },
  list_releases: {
    kind: 'read', rare: true, board: false, title: '查看快照', desc: '快照列表。快照记下某一时刻的全部看板、数据集和目录。', params: O(),
    run: async (_a, e) => ({ items: (await e.store.releases()).map(({ docs, ...r }) => ({ ...r, docs: Object.keys(docs).length })) })
  },

  get_settings: {
    kind: 'read', rare: true, who: 'admin', board: false, title: '查看系统设置', desc: '全公司生效的设置：每一项现在的值、默认值、说明。用 update_settings 改。', params: O(),
    run: (_a, e) => SETTING_KEYS.map(k => { const d = SETTINGS[k]; return { key: k, group: SETTING_GROUPS[d.group], title: d.title, value: e.settings[k], ...(e.conf.settings && k in e.conf.settings && { default: d.init }), desc: d.desc }; })
  },
  share: {
    kind: 'read', board: false, title: '分享',
    desc: '生成分享链接和 iframe 嵌入代码，手机、电脑都能打开。链接不带权限：打开的人要自己有看板的权限，看到的是他自己范围内的数。默认分享当前看板；widget 只分享一个组件；charts 生成问数结果页（结论 text 加几个图，不进目录）。条件默认用现在的。',
    params: O({
      title: S('标题，1–30 字'), text: S('结论，最多 500 字'), board: DID, widget: WID,
      dataset: S('charts 的数据集 id'), charts: A({ type: 'object' }, `1–${MAX_SHARE_WIDGETS} 个组件，写法同 add_widget 的 widget`),
      range: RANGE_REF, filters: FILTERS_REF, expires_days: I('有效天数，常用 7、30、90；默认 30。系统设置了上限时按上限', 1, 3650)
    }),
    say: (a, e) => a.title ?? (a.board ?? (e.hasBoard() ? e.state.dash : '') ? title(e, a.board ?? e.state.dash) : ''),
    async run(a: { title?: string; text?: string; board?: string; widget?: string; dataset?: string; charts?: WidgetDef[]; range?: Range; filters?: Filter[]; expires_days?: number }, e) {
      const store = e.store;
      if (!store.createShare) fail('当前环境不支持分享');
      let body: Omit<ShareBody, 'range' | 'filters'>, ds: string;
      if (a.charts) {
        if (a.widget || a.board) fail('charts 和 board / widget 只能二选一');
        if (!a.charts.length || a.charts.length > MAX_SHARE_WIDGETS) fail(`问数结果页需要 1–${MAX_SHARE_WIDGETS} 个图`);
        if (!a.title?.trim()) fail('问数结果页需要 title，写问题的简短说法');
        ds = e.dataset(a.dataset ?? (e.hasBoard() ? e.board().dataset : fail(`请指定 dataset。可用：${list(Object.keys(e.conf.datasets))}`))).id;
        await e.prepare(ds);
        // 和 add_widget 同一套检查：补 id、校验字段和类型
        const widgets: WidgetDef[] = [];
        for (const w of a.charts) e.addWidget(widgets, w, e.conf, ds);
        body = { title: a.title.trim(), dataset: ds, widgets };
      } else {
        const board = a.board ?? (e.hasBoard() ? e.state.dash : fail('还没有看板。分享问数结果请传 charts')), d = e.board(board);
        const w = a.widget == null ? null : d.widgets.find(x => x.id === a.widget) ?? fail(`看板「${d.title}」里没有组件 ${a.widget}。可用：${list(d.widgets.map(x => x.id))}`);
        if (!e.conf.published[board] && e.canEdit) fail(`看板「${d.title}」还没有发布，先发布给用户角色再分享`);
        ds = d.dataset;
        await e.prepare(ds);
        const same = board === e.state.dash, tab = same && !w ? e.tab() : null, ranges = same ? e.state.ranges : {};
        body = { title: (a.title?.trim() || w?.title || d.title).slice(0, 30), board, ...(w && { widget: w.id }), ...(tab && { tab }), ...(Object.keys(ranges).length && { ranges: clone(ranges) }) };
      }
      if (a.text && a.text.length > 500) fail('结论最多 500 字');
      const here = e.hasBoard() && e.board().dataset === ds;
      const range = a.range ? e.checkRange(a.range, ds) : here ? clone(e.state.range) : e.presetRange(e.settings.defaultRange, ds);
      const filters = a.filters ? await e.checkFilters(a.filters, ds) : here ? clone(e.state.filters) : [];
      const r = await store.createShare({ ...body, ...(a.text?.trim() && { text: a.text.trim() }), range, filters }, a.expires_days ?? null);
      return { id: r.id, title: body.title, url: r.url, embed: embedCode(r.url, body.title), expires_at: r.expiresAt };
    }
  }
};
