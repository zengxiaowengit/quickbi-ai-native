// 读取类命令：只返回数据，不改变页面，也不改配置。
import { checkBoard } from '../check';
import { docKey, parseKey } from '../docs';
import { describeSql, draftDataset } from '../draft';
import { lineage, type LineageQuery } from '../lineage';
import { derived, NATURE_NAME, TIME_AGG_NAME, timeAggOf } from '../measure';
import { A, B, I, O, S } from '../schema';
import { embedCode, MAX_SHARE_WIDGETS } from '../share';
import { isActive } from '../sql';
import { checkSql, tablesOf } from '../sql-check';
import type { AccessRequest, Dashboard, Dataset, DocKind, Filter, Range, ShareBody, SortSpec, WidgetDef } from '../types';
import { clone, fail, list } from '../util';
import { checkDataset, grainsOf, isTime, TABLE_RE } from '../validate';
import { boardDiff, boardsUsing, DID, FILTERS, keyOf, KIND, RANGE, round, TIME_AGG, title, usedSets, WID, type CommandDef } from './shared';
export const readCommands: Record<string, CommandDef> = {
  // ———————————————— 读取 ————————————————
  get_state: {
    kind: 'read', board: false, title: '读取当前状态', desc: '返回当前用户、看板（含版本和最后修改人）、时间、筛选、联动，以及每个组件的完整配置和查看状态。', params: O(),
    run: (_a, e) => e.snapshot()
  },
  list_dashboards: {
    kind: 'read', board: false, title: '列出看板', desc: '返回目录（文件夹）和其中的看板：id、标题、数据集、组件概要、发布状态、版本、最后修改人。', params: O(),
    run: (_a, e) => ({
      folders: e.conf.menu.map(g => ({
        id: g.id, title: g.title,
        dashboards: g.items.map(id => {
          const d = e.conf.dashboards[id], m = e.meta[docKey('dashboard', id)];
          return { id, title: d.title, dataset: d.dataset, widgets: d.widgets.map(w => `${w.id}:${w.type}:${w.title}`), publish: { new: '未发布', changed: '有未发布的修改', published: '已发布' }[e.publishState(id)], version: m?.version, updatedBy: m?.by, updatedAt: m?.at };
        })
      })),
      current: e.state.dash || null
    })
  },
  list_datasets: {
    kind: 'read', board: false, title: '列出数据集', desc: '返回所有数据集：id、标题、说明、用到的表、字段数，以及哪些看板在用。建看板时用它选数据集。', params: O(),
    run: (_a, e) => Object.values(e.conf.datasets).map(d => ({
      id: d.id, title: d.title, ...(d.desc && { desc: d.desc }), tables: tablesOf(d), ...(d.sql && { kind: 'SQL 数据集' }), ...(d.realtime && { realtime: true }), dims: Object.keys(d.dims).length, measures: Object.keys(d.measures).length,
      usedBy: boardsUsing(e.conf, d.id).map(([id, b]) => `${id}:${b.title}`)
    }))
  },
  describe_data: {
    kind: 'read', board: false, title: '读取数据说明',
    desc: '返回数据集的维度（含取值）、指标口径、数据日期范围、可作系列的维度和各组件类型的规则。编写或修改看板前先读它。不传 dataset 时为当前看板的数据集。',
    params: O({ dataset: S('数据集 id') }),
    say: a => a.dataset ?? '',
    async run(a: { dataset?: string }, e) {
      const ds = e.dataset(a.dataset ?? (e.hasBoard() ? e.board().dataset : fail(`请指定 dataset。可用：${list(Object.keys(e.conf.datasets))}`))), dims: Record<string, unknown> = {};
      await e.prepare(ds.id);
      for (const [k, d] of Object.entries(ds.dims)) {
        const v = await e.values(k, ds.id).catch(() => []);
        dims[k] = { label: d.label, ...(d.type && d.type !== 'string' && { type: d.type }), ...(d.parent && { parent: d.parent }), ...(d.desc && { desc: d.desc }), values: v.slice(0, 60), ...(v.length > 60 && { count: v.length }) };
      }
      for (const [k, d] of Object.entries(e.dims(ds))) if (isTime(k)) dims[k] = { label: d.label, time: true };
      return {
        datasets: Object.values(e.conf.datasets).map(d => ({ id: d.id, title: d.title })),
        dataset: { id: ds.id, title: ds.title, ...(ds.desc && { desc: ds.desc }), tables: tablesOf(ds), ...(ds.sql && { sql: ds.sql }), ...(ds.grain && { grain: `每天每个${ds.grain.map(k => ds.dims[k].label).join(' × ')}一行` }), ...(ds.realtime && { realtime: true }) }, dims,
        measures: Object.fromEntries(Object.entries(ds.measures).map(([k, m]) => [k, { label: m.label, ...(m.unit && { unit: m.unit }), ...(m.format === 'percent' && { format: 'percent' }), ...(m.ratio && { ratio: m.ratio }), ...(m.expr && { expr: m.expr }), ...(m.nature && m.nature !== 'flow' && { nature: NATURE_NAME[m.nature] }), ...(!derived(m) && timeAggOf(m) !== 'sum' && { time: `多天取${TIME_AGG_NAME[timeAggOf(m)]}` }), ...(m.additive === false && { additive: false }), ...(m.desc && { desc: m.desc }) }])),
        dateRange: e.dataRange(ds.id), grains: grainsOf(ds), seriesDims: e.seriesDims(ds),
        widgetTypes: Object.fromEntries(Object.entries(e.types).map(([k, t]) => [k, `${t.label}；维度 ${(t.dims ?? [0, 0]).join('–')} 个，指标 ${t.measures.join('–')} 个${t.series ? '，必须有 series' : t.split ? '，可以有 series（此时 1 个指标）' : ''}${t.time ? '，可用时间维度' : ''}${t.hint ? `；${t.hint}` : ''}；样式 ${['note', 'formats', ...(t.styles ?? [])].join('、')}${t.calc?.length ? `；快速计算 ${t.calc.join('、')}` : ''}${t.top ? '；支持 top、other' : ''}${t.tips ? '；支持 tips' : ''}`]))
      };
    }
  },
  search_tables: {
    kind: 'read', board: false, title: '找表', desc: '按业务名称或含义找数据仓库里的表，返回表名、说明、是否权威表、当前用户能不能查。建数据集前先找现成的结果表。', params: O({ q: S('要找什么数据，如“营业部 日成交额”') }, ['q']),
    say: a => a.q,
    run: async (a: { q: string }, e) => (e.source.tables ? { tables: await e.source.tables(a.q) } : fail('当前环境没有接数据网关，请直接给出库名.表名'))
  },
  describe_table: {
    kind: 'read', board: false, title: '读取表详情', desc: '返回表的说明、粒度、日期列、字段（中文名、含义、单位、枚举、数值性质）、登记的口径和参考 SQL。新建数据集或写 SQL 数据集前先读它。', params: O({ table: S('库名.表名') }, ['table']),
    say: a => a.table,
    async run(a: { table: string }, e) {
      if (!e.source.table) fail('当前查询服务不支持读取表详情，请手动填写数据集');
      if (!TABLE_RE.test(a.table)) fail('表名应为 库名.表名');
      return e.source.table(a.table);
    }
  },
  draft_dataset: {
    kind: 'read', board: false, title: '生成数据集草稿',
    desc: '给一张表或一条 SELECT（二选一），按登记的说明自动生成完整的数据集定义（维度、指标、中文名、单位、数值性质、能不能相加、编码、上下级、粒度），返回 dataset 和 notes（需要核对的判断）。不会保存：先核对 notes、用 preview_data 看几行，再用 save_dataset 保存。表里算好的比率，如果同表有分子分母，会直接改成公式。',
    params: O({ table: S('库名.表名'), sql: S('一条 SELECT，表写全库名.表名，表达式要用 AS 起名，要输出一个日期列') }),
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
    kind: 'read', board: false, title: '查看影响范围',
    desc: '列出库表和字段 → 数据集（负责人）→ 看板（是否已发布）→ 图和查询条件。用来回答“改这张表、这个字段会影响谁”。SQL 数据集里确定不了来源的字段只到表这一级（column 为 null）。不写条件时列出全部。',
    params: O({ table: S('库名.表名'), column: S('列名，配合 table 用'), dataset: S('数据集 id') }),
    say: a => [a.table, a.column, a.dataset].filter(Boolean).join(' '),
    // 只能看的人手里的看板就是已发布的内容
    run: (a: LineageQuery, e) => lineage(e.canEdit ? e.conf : { ...e.conf, published: e.conf.dashboards }, a.dataset ? { ...a, dataset: e.dataset(a.dataset).id } : a)
  },
  preview_data: {
    kind: 'read', board: false, title: '预览数据', desc: '保存数据集之前看前几行：给表名、一条 SELECT，或完整的数据集定义（还没保存的）。返回字段、数据、实际执行的 SQL 和提醒（如不能按日期裁剪分区）。用当前用户自己的权限查。',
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
    kind: 'read', board: false, title: '查看数据权限', desc: '说明当前用户看这个数据集时，用谁的账号查、每张表按什么过滤、能看哪些值。用来回答“为什么我看不到上海”“为什么我的数和别人不一样”。不传参数时看当前看板。',
    params: O({ dataset: S('数据集 id') }),
    say: a => a.dataset ?? '',
    async run(a: { dataset?: string }, e) {
      if (!e.source.scope) fail('当前环境没有接数据权限说明');
      const ids = a.dataset ? [e.dataset(a.dataset).id] : usedSets(e.board());
      return { datasets: await Promise.all(ids.map(async id => ({ dataset: id, title: e.dataset(id).title, ...(await e.source.scope!(id, !a.dataset || (e.hasBoard() && usedSets(e.board()).includes(id)) ? e.state.dash : undefined)) }))) };
    }
  },
  request_access: {
    kind: 'read', board: false, title: '申请数据权限',
    desc: '替当前用户提交一条真实的权限申请，由表负责人审批。提交前要先和用户确认用途和有效期。只要多看一些行（如再看一个分公司）时写 dim 和 values。已经有权限时不会重复提交。',
    params: O({ table: S('库名.表名'), purpose: S('申请的用途，审批人据此判断'), days: I('有效期天数，如 30、90；0 表示长期', 0, 3650), dim: S('按哪个维度多看一些行，见 get_data_scope 的 dim'), values: A(S('取值')) }, ['table', 'purpose', 'days']),
    say: a => `${a.table}${a.values?.length ? `：${a.values.join('、')}` : ''}`,
    run: (a: AccessRequest, e) => (e.source.requestAccess ? e.source.requestAccess(a) : fail('当前环境不能在这里申请权限，请联系数据平台'))
  },
  query_data: {
    kind: 'read', board: false, title: '查询数据',
    desc: '按维度和指标查数，不改变页面，用来回答数据问题或在建看板前探查数据。默认用当前看板的数据集和页面条件；传 dataset 可查其他数据集（此时默认时间为本年、无筛选）。最多 100 行。notes 说明哪些指标没有出数和原因。',
    params: O({ dataset: S('数据集 id，可省略'), dims: A(S('维度')), measures: A(S('指标')), range: RANGE, filters: FILTERS, sort: S('按哪个字段排序，默认按指标降序'), desc: B('是否降序，默认是'), limit: I('行数', 1, 100), time: { type: 'object', description: `指标的多天合并方式：{ 指标: ${TIME_AGG.join('|')} }` } }, ['measures']),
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
      const r = await e.source.query({
        dataset: ds.id, dims, measures: e.expand(a.measures, ds), range, filters: fs.filter(f => !isM(f)).map(({ control: _c, ...f }) => f), ...(having.length && { having: { by, filters: having } }), ...(a.time && { time: a.time }),
        sort: a.sort ? { key: a.sort, desc: a.desc ?? true } : undefined, limit: a.limit ?? 50, ...(here && { board: e.state.dash })
      });
      const keep = [...dims, ...a.measures];
      return { range, rows: r.rows.map(x => round(Object.fromEntries(keep.map(k => [k, x[k]])))), ...(r.notes && { notes: r.notes }), sql: r.sql };
    }
  },
  get_widget_data: {
    kind: 'read', title: '读取组件数据', desc: '返回组件当前显示的数据（最多 60 行）和对应 SQL。', params: O({ widget: WID }, ['widget']),
    say: a => a.widget,
    async run(a: { widget: string }, e) {
      const w = e.widget(a.widget), d = await e.widgetData(w), c = e.conditions(e.eff(w));
      return {
        range: c.range, ...(c.skipped.length && { notAffectedBy: c.skipped }), cols: d.cols.map(c => `${c.key}:${c.label}`), total: d.total ?? d.rows.length, rows: d.rows.slice(0, 60).map(round),
        ...(d.text && { text: d.text }), ...(d.partial && { partial: `${d.partial} 还没过完` }), ...(d.compare && { compare: d.compare }), ...(d.notes && { notes: d.notes }), sql: d.sql.slice(0, 1500)
      };
    }
  },
  query_detail: {
    kind: 'read', board: false, title: '查询明细', desc: '返回某个数字背后的明细行（不弹窗）。给 widget 时在它当前的条件上再加 filters、range；不给时按 dataset 查。最多 100 行，total 是总行数。',
    params: O({ widget: WID, dataset: S('数据集 id'), filters: FILTERS, range: RANGE, fields: A(S('字段'), '要哪些字段（维度或普通指标），不填用数据集的默认明细字段'), sort: S('按哪个字段排序'), desc: B('是否降序，默认是'), offset: I('从第几行开始', 0, 100000), limit: I('行数，默认 20', 1, 100) }),
    say: (a, e) => (a.widget ? e.widget(a.widget).title : a.dataset ?? ''),
    async run(a: { widget?: string; dataset?: string; filters?: Filter[]; range?: Range; fields?: string[]; sort?: string; desc?: boolean; offset?: number; limit?: number }, e) {
      if (a.widget && !e.hasBoard()) fail('还没有打开看板');
      const ds = a.widget ? e.dsOf(e.widget(a.widget)) : e.dataset(a.dataset);
      await e.prepare(ds.id);
      const sort: SortSpec | undefined = a.sort ? { key: a.sort, desc: a.desc ?? true } : undefined;
      const r = await e.detailRows({ widget: a.widget, dataset: ds.id, filters: a.filters && await e.checkFilters(a.filters, ds.id), range: a.range && e.checkRange(a.range, ds.id), fields: a.fields, sort, offset: a.offset ?? 0, limit: a.limit ?? 20 });
      return { cols: r.cols.map(c => `${c.key}:${c.label}`), total: r.total, rows: r.rows.map(round), sql: r.sql };
    }
  },
  check_dashboard: {
    kind: 'read', title: '检查看板',
    desc: '按当前条件逐个运行当前看板的组件，返回问题清单（error 要修、warn 建议修、tip 供参考，每条都写了怎么改）和每个组件的行数、前几行数据、SQL 摘要。改完看板后用它确认效果，修到没有 error 和 warn 再给用户看。',
    params: O(),
    run: async (_a, e) => ({ dashboard: e.state.dash, range: e.state.range, filters: e.state.filters, ...(await checkBoard(e, round)) })
  },
  list_versions: {
    kind: 'read', board: false, title: '查看历史版本', desc: '返回看板、数据集或目录的历史版本（新的在前）：版本号、修改人、是人还是 AI、时间、修改说明。不传参数时为当前看板。',
    params: O({ kind: KIND, id: S('看板或数据集 id；目录省略'), limit: I('条数', 1, 100) }),
    say: (a, e) => a.kind === 'menu' ? '目录' : a.kind === 'dataset' ? a.id : `${title(e, a.id ?? e.state.dash)}${a.kind === 'published' ? '的发布记录' : ''}`,
    run: async (a: { kind?: DocKind; id?: string; limit?: number }, e) => ({ items: await e.store.history(keyOf(a.kind ?? 'dashboard', a.id, e), a.limit ?? 30) })
  },
  get_version: {
    kind: 'read', board: false, title: '读取历史版本', desc: '返回某个历史版本的完整内容；看板还会给出和当前内容的差别。', params: O({ kind: KIND, id: S('看板或数据集 id；目录省略'), version: I('版本号', 1) }, ['version']),
    say: a => `版本 ${a.version}`,
    async run(a: { kind?: DocKind; id?: string; version: number }, e) {
      const k = keyOf(a.kind ?? 'dashboard', a.id, e), body = await e.store.version(k, a.version), { kind, id } = parseKey(k);
      return { key: k, version: a.version, body, ...((kind === 'dashboard' || kind === 'published') && { diff: boardDiff(body as Dashboard | null, e.conf.dashboards[id] ?? null) }) };
    }
  },
  list_deleted: {
    kind: 'read', board: false, title: '查看回收站', desc: '返回已删除的看板或数据集，可以用 restore_version 恢复。', params: O({ kind: S('类型', { enum: ['dashboard', 'dataset'] }) }),
    run: async (a: { kind?: DocKind }, e) => ({ items: await e.store.deleted(a.kind ?? 'dashboard') })
  },
  list_releases: {
    kind: 'read', board: false, title: '查看发布标签', desc: '返回发布标签（某一时刻全部配置的快照）：编号、名称、说明、创建人、时间。', params: O(),
    run: async (_a, e) => ({ items: (await e.store.releases()).map(({ docs, ...r }) => ({ ...r, docs: Object.keys(docs).length })) })
  },

  share: {
    kind: 'read', board: false, title: '分享',
    desc: '生成分享链接和嵌入代码。手机、电脑都能打开，也能用 iframe 嵌进别的系统；打开时按打开人的权限实时查数，不是截图。三种：不传 widget 和 charts，分享看板（默认当前看板）；传 widget，只分享这个组件；传 charts，生成问数结果页：结论 text 加上回答用到的图（组件定义同 add_widget，同一个数据集，手机上从上到下排），不进目录。range、filters 不传时用当前条件。expires_days 是有效天数，不传为永久有效。',
    params: O({
      title: S('标题，1–30 字'), text: S('结论，最多 500 字'), board: DID, widget: WID,
      dataset: S('charts 的数据集 id'), charts: A({ type: 'object', description: '组件定义，写法同 add_widget 的 widget' }, `问数结果页的图，1–${MAX_SHARE_WIDGETS} 个`),
      range: RANGE, filters: FILTERS, expires_days: I('有效天数，不传为永久', 1, 3650)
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
