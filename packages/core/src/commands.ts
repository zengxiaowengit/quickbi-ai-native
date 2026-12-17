// 命令：界面上每一个操作都对应一条命令，AI 用同一份定义调用（engine.tools() 导出，服务端也通过 MCP / HTTP 暴露）。
// 返回值约定：字符串 = 要发出的事件；{ page } = 重画整页；{ widget } = 只重画一个组件；read 命令直接返回数据。
import { docKey, DOC_NAMES, MENU_KEY, parseKey } from './docs';
import type { Engine } from './engine';
import { patchWidget } from './patch';
import { embedCode, MAX_SHARE_WIDGETS } from './share';
import { A, B, I, N, O, S, type Schema } from './schema';
import { THEME_MODES, type BIConfig, type CommandKind, type Dashboard, type Dataset, type DialogMode, type DocKey, type DocKind, type Filter, type Grain, type Range, type Row, type ShareBody, type SortSpec, type ThemeMode, type WidgetDef } from './types';

const THEME_NAMES: Record<ThemeMode, string> = { auto: '跟随系统', light: '浅色', dark: '深色' };
import { clone, fail, list, PRESETS } from './util';
import { checkConfig, checkDataset, ID_RE, isTime, MAX_WIDGETS } from './validate';
import { hasData } from './widgets';

export interface CommandDef<Args = any> {
  kind: CommandKind;
  /** 日志和界面上显示的名称 */
  title: string;
  /** 给模型看的说明 */
  desc: string;
  params: Schema;
  /** 只在界面上有意义（弹窗、导出文件、界面布局），服务端的 AI 接口不提供 */
  ui?: boolean;
  /** false：没有任何看板时也能执行 */
  board?: boolean;
  /** false：edit 命令不产生撤销记录（例如打发布标签） */
  undoable?: boolean;
  /** 一句话描述这次调用，用于日志、撤销提示 */
  say?(a: Args, e: Engine): string;
  run(a: Args, e: Engine): unknown;
}

const WID = S('组件 id'), DID = S('看板 id'), FID = S('目录 id，见 list_dashboards');
const FILTERS = A(O({ field: S('维度字段，见 describe_data'), values: A(S('取值'), '空数组表示不限') }, ['field', 'values']), '筛选条件，条件之间为“且”');
const RANGE = O({ preset: S('快捷区间', { enum: Object.keys(PRESETS) }), from: S('开始日期 YYYY-MM-DD'), to: S('结束日期 YYYY-MM-DD') });
const KIND = S('文档类型', { enum: ['dashboard', 'dataset', 'menu'] });
const WIDGET: Schema = {
  type: 'object', description: '组件定义，各类型的维度 / 指标个数见 describe_data 的 widgetTypes',
  properties: {
    id: S('可省略，自动生成'), type: S('组件类型'), title: S('标题，1–40 字'),
    w: I('宽度，12 栅格；同一行相加为 12', 3, 12), h: I('图表高度 px', 160, 800),
    dims: A(S('维度字段')), measures: A(S('指标字段')),
    series: S('堆积图的系列维度，见 describe_data 的 seriesDims'), cols: S('交叉表的列维度，见 seriesDims'),
    drill: A(S('维度字段'), '下钻层级，首项等于 dims[0]'), link: B('点击后联动本看板其他组件'), jump: S('点击后可带条件跳转的看板 id'),
    top: I('排行榜 / 柱图只显示前 N 项', 3, 20), other: B('和 top 一起用：其余项合并为“其他”'),
    growth: N('目标 = 去年同期 × growth'), percent: B('堆积图显示为 100%'), horizontal: B('横向柱图'),
    bar: S('交叉表里显示数据条的指标'),
    filters: A(O({ field: S('维度字段'), values: A(S('取值')) }, ['field', 'values']), '只作用于本组件的筛选，和看板条件同时生效'),
    tips: A(S('指标字段'), '提示信息：鼠标悬停时额外显示的指标（最多 5 个，不能和 measures 重复）。支持的类型见 describe_data'),
    calc: A(O({ fn: S('快速计算', { enum: ['share', 'cum', 'rank', 'yoy', 'pop'] }), m: S('指标，省略表示全部指标') }, ['fn']),
      '快速计算：share 占比、cum 累计、rank 排名、yoy 同比、pop 环比。交叉表追加列；柱图、排行、环图显示在提示和列表里；趋势图只支持 cum（显示累计值）。各类型支持哪些见 describe_data'),
    style: {
      type: 'object', description: '样式，只影响显示。各类型支持哪些项见 describe_data 的 widgetTypes',
      properties: {
        note: S('组件说明，标题旁 ⓘ 里显示'), labels: B('数据标签'), legend: S('图例位置', { enum: ['top', 'bottom', 'none'] }), smooth: B('平滑曲线'), spread: B('排行榜、目标完成率的条目铺满组件高度（均匀分布）；默认从顶部排列'), scroll: B('柱图、堆积柱图、热力图的类别太多放不下时出现滚动条，默认开启；false 时全部挤在一屏'),
        ref: { type: 'object', description: "辅助线 { value: 数字或 'avg', label? }；百分比按小数写" },
        colors: { type: 'object', description: '固定颜色：{ 维度取值或指标: 主题分类色序号 1–8 }' },
        formats: { type: 'object', description: "数值格式：{ 指标: { decimals?: 0–4, scale?: 'auto' | 'none' | '万' | '亿' } }" },
        rules: { type: 'array', description: "条件格式（表格、指标卡）：[{ m: 指标或 指标:fn（如 amount:yoy）, op: '>' | '>=' | '<' | '<=', value: 数字（百分比按小数）, tone: 'good' | 'warn' | 'bad' }]", items: { type: 'object' } }
      }
    },
    variants: A({ type: 'object', description: '{ name, dims?, measures? }' }, '页签，切换时覆盖 dims / measures')
  },
  required: ['type', 'title']
};
const DATASET: Schema = {
  type: 'object',
  description: '数据集定义：{ id, title, desc?, table: 库名.表名, dateField: 日期列, rowKey?: { field, label }, dims: { key: { label, column?, values?, desc? } }, measures: { key: { label, column?, agg?: sum|count, ratio?: [分子, 分母], format?: number|percent, decimals?, unit?, desc? } } }。'
    + '维度声明 values（固定取值，最多 8 个）才能作系列 / 交叉表列。比率指标用 ratio，分子分母先汇总再相除。'
};

/** 组件属性的中文名，用于操作记录和提示 */
const FIELD_NAMES: Record<string, string> = {
  type: '类型', title: '标题', w: '宽度', h: '高度', dims: '维度', measures: '指标', series: '系列', cols: '列维度', drill: '下钻', link: '联动', jump: '跳转',
  top: '前 N 项', other: '其他', growth: '目标系数', percent: '占比显示', horizontal: '横向', bar: '数据条', filters: '组件筛选', tips: '提示信息', calc: '快速计算', style: '样式', variants: '页签'
};
const round = (r: Row) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'spark').map(([k, v]) => [k, typeof v === 'number' ? +v.toPrecision(6) : v]));
const mergeFilters = (a: Filter[], b: Filter[]) => [...a.filter(x => !b.some(y => y.field === x.field)), ...b.filter(y => y.values.length)];
const resetPages = (e: Engine) => Object.values(e.state.widgets).forEach(w => { delete w.page; });
const ftxt = (e: Engine, fs: Filter[]) => fs.map(f => `${e.label(f.field)}=${f.values.join('、') || '全部'}`).join('，');
const rtxt = (r: Partial<Range>) => (r.preset ? PRESETS[r.preset] : `${r.from} 至 ${r.to}`);
const title = (e: Engine, id: string) => e.conf.dashboards[id]?.title ?? id;
const ftitle = (e: Engine, id: string) => e.conf.menu.find(g => g.id === id)?.title ?? id;
const layoutOf = (e: Engine) => ({ widgets: e.board().widgets.map(w => ({ id: w.id, type: w.type, title: w.title, w: w.w })) });
const newId = (prefix: string, taken: (id: string) => boolean) => { let i = 1; while (taken(`${prefix}${i}`)) i++; return `${prefix}${i}`; };
const folder = (c: BIConfig, id: string) => c.menu.find(g => g.id === id) ?? fail(`没有目录 ${id}。可用：${c.menu.map(g => `${g.id}（${g.title}）`).join('、') || '（还没有目录，先用 create_folder 新建）'}`);
const removeFromMenu = (c: BIConfig, id: string) => c.menu.forEach(g => { g.items = g.items.filter(x => x !== id); });
const putInMenu = (c: BIConfig, id: string, fid: string, index?: number) => {
  const g = folder(c, fid);
  g.items.splice(index == null ? g.items.length : Math.max(0, Math.min(index, g.items.length)), 0, id);
};
/** 恢复历史后目录可能和看板对不上：去掉已不存在的看板，把没有归属的看板放进第一个目录 */
function reconcileMenu(c: BIConfig, fallback?: string) {
  const seen = new Set<string>();
  for (const g of c.menu) g.items = g.items.filter(x => Object.hasOwn(c.dashboards, x) && !seen.has(x) && seen.add(x));
  const lost = Object.keys(c.dashboards).filter(x => !seen.has(x));
  if (!lost.length) return;
  if (!c.menu.length) c.menu.push({ id: 'f1', title: '我的看板', items: [] });
  (c.menu.find(g => g.id === fallback) ?? c.menu[0]).items.push(...lost);
}
const checkControls = (ds: Dataset, cs: string[] | undefined) => {
  for (const c of cs ?? []) if (c !== 'date' && !ds.dims[c]) fail(`查询控件 ${c} 不是维度。可用：date、${list(Object.keys(ds.dims))}`);
};
const keyOf = (kind: DocKind, id: string | undefined, e: Engine): DocKey => kind === 'menu' ? MENU_KEY : docKey(kind, id ?? (kind === 'dashboard' ? e.state.dash : fail('缺少参数 id')));
/** 两个看板版本的差别，给人和 AI 看 */
function boardDiff(a: Dashboard | null, b: Dashboard | null) {
  if (!a || !b) return a ? '看板已删除' : '新建的看板';
  const out: string[] = [];
  if (a.title !== b.title) out.push(`标题「${a.title}」→「${b.title}」`);
  if (JSON.stringify(a.controls) !== JSON.stringify(b.controls)) out.push('查询控件');
  const ia = new Map(a.widgets.map(w => [w.id, w])), ib = new Map(b.widgets.map(w => [w.id, w]));
  for (const [id, w] of ib) if (!ia.has(id)) out.push(`新增「${w.title}」`);
  for (const [id, w] of ia) if (!ib.has(id)) out.push(`删除「${w.title}」`);
  for (const [id, w] of ib) {
    const x = ia.get(id);
    if (!x) continue;
    const ks = [...new Set([...Object.keys(x), ...Object.keys(w)])].filter(k => JSON.stringify((x as any)[k]) !== JSON.stringify((w as any)[k]));
    if (ks.length) out.push(`「${w.title}」：${ks.map(k => FIELD_NAMES[k] ?? k).join('、')}`);
  }
  if (!out.length && a.widgets.map(w => w.id).join() !== b.widgets.map(w => w.id).join()) out.push('组件顺序');
  return out.join('；') || '没有差别';
}

export const builtinCommands: Record<string, CommandDef> = {
  // ———————————————— 读取 ————————————————
  get_state: {
    kind: 'read', board: false, title: '读取当前状态', desc: '返回当前用户、看板（含版本和最后修改人）、时间、筛选、联动，以及每个组件的完整配置和查看状态。', params: O(),
    run: (_a, e) => e.snapshot()
  },
  list_dashboards: {
    kind: 'read', board: false, title: '列出看板', desc: '返回目录（文件夹）和其中的看板：id、标题、数据集、组件概要、版本、最后修改人。', params: O(),
    run: (_a, e) => ({
      folders: e.conf.menu.map(g => ({
        id: g.id, title: g.title,
        dashboards: g.items.map(id => {
          const d = e.conf.dashboards[id], m = e.meta[docKey('dashboard', id)];
          return { id, title: d.title, dataset: d.dataset, widgets: d.widgets.map(w => `${w.id}:${w.type}:${w.title}`), version: m?.version, updatedBy: m?.by, updatedAt: m?.at };
        })
      })),
      current: e.state.dash || null
    })
  },
  list_datasets: {
    kind: 'read', board: false, title: '列出数据集', desc: '返回所有数据集：id、标题、说明、物理表、字段数，以及哪些看板在用。建看板时用它选数据集。', params: O(),
    run: (_a, e) => Object.values(e.conf.datasets).map(d => ({
      id: d.id, title: d.title, ...(d.desc && { desc: d.desc }), table: d.table, dims: Object.keys(d.dims).length, measures: Object.keys(d.measures).length,
      usedBy: Object.entries(e.conf.dashboards).filter(([, b]) => b.dataset === d.id).map(([id, b]) => `${id}:${b.title}`)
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
        dims[k] = { label: d.label, ...(d.desc && { desc: d.desc }), values: v.slice(0, 60), ...(v.length > 60 && { count: v.length }) };
      }
      for (const [k, d] of Object.entries(e.dims(ds))) if (isTime(k)) dims[k] = { label: d.label, time: true };
      return {
        datasets: Object.values(e.conf.datasets).map(d => ({ id: d.id, title: d.title })),
        dataset: { id: ds.id, title: ds.title, ...(ds.desc && { desc: ds.desc }) }, dims,
        measures: Object.fromEntries(Object.entries(ds.measures).map(([k, m]) => [k, { label: m.label, ...(m.unit && { unit: m.unit }), ...(m.format === 'percent' && { format: 'percent' }), ...(m.ratio && { ratio: m.ratio }), ...(m.desc && { desc: m.desc }) }])),
        dateRange: e.dataRange(ds.id), seriesDims: e.seriesDims(ds),
        widgetTypes: Object.fromEntries(Object.entries(e.types).map(([k, t]) => [k, `${t.label}；维度 ${(t.dims ?? [0, 0]).join('–')} 个，指标 ${t.measures.join('–')} 个${t.series ? '，必须有 series' : ''}${t.time ? '，可用时间维度' : ''}${t.hint ? `；${t.hint}` : ''}；样式 ${['note', 'formats', ...(t.styles ?? [])].join('、')}${t.calc?.length ? `；快速计算 ${t.calc.join('、')}` : ''}${t.top ? '；支持 top、other' : ''}${t.tips ? '；支持 tips' : ''}`]))
      };
    }
  },
  list_columns: {
    kind: 'read', board: false, title: '读取表字段', desc: '列出 StarRocks 物理表的字段名、类型和注释，用来新建数据集。', params: O({ table: S('库名.表名') }, ['table']),
    say: a => a.table,
    async run(a: { table: string }, e) {
      if (!e.source.columns) fail('当前查询服务不支持读取表字段，请手动填写数据集');
      if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/.test(a.table)) fail('表名应为 表名 或 库名.表名');
      return { table: a.table, columns: await e.source.columns(a.table) };
    }
  },
  query_data: {
    kind: 'read', board: false, title: '查询数据',
    desc: '按维度和指标查数，不改变页面，用来回答数据问题或在建看板前探查数据。默认用当前看板的数据集和页面条件；传 dataset 可查其他数据集（此时默认时间为本年、无筛选）。最多 100 行。',
    params: O({ dataset: S('数据集 id，可省略'), dims: A(S('维度')), measures: A(S('指标')), range: RANGE, filters: FILTERS, sort: S('按此指标降序'), limit: I('行数', 1, 100) }, ['measures']),
    say: (a, e) => `${a.measures.map((m: string) => e.label(m, a.dataset ? e.dataset(a.dataset) : undefined)).join('、')}${a.dims?.length ? '，按' + a.dims.map((d: string) => e.label(d, a.dataset ? e.dataset(a.dataset) : undefined)).join('、') : ''}`,
    async run(a: { dataset?: string; dims?: string[]; measures: string[]; range?: Range; filters?: Filter[]; sort?: string; limit?: number }, e) {
      const here = e.hasBoard() && (!a.dataset || a.dataset === e.board().dataset);
      const ds = e.dataset(a.dataset ?? (e.hasBoard() ? e.board().dataset : fail(`请指定 dataset。可用：${list(Object.keys(e.conf.datasets))}`))), dims = a.dims ?? [], all = e.dims(ds);
      await e.prepare(ds.id);
      if (!a.measures.length) fail('至少一个指标');
      const bad = [...dims.filter(d => !all[d]), ...a.measures.filter(m => !ds.measures[m])];
      if (bad.length) fail(`字段 ${bad.join('、')} 不存在。维度：${list(Object.keys(all))}；指标：${list(Object.keys(ds.measures))}`);
      if (a.sort && !a.measures.includes(a.sort)) fail('sort 必须是 measures 之一');
      const r = await e.source.query({
        dataset: ds.id, dims, measures: e.expand(a.measures, ds),
        range: a.range ? e.checkRange(a.range, ds.id) : here ? e.state.range : e.presetRange(e.settings.defaultRange, ds.id),
        filters: a.filters ? await e.checkFilters(a.filters, ds.id) : here ? e.state.filters : [],
        sort: a.sort ? { key: a.sort, desc: true } : undefined, limit: a.limit ?? 50
      });
      const keep = [...dims, ...a.measures];
      return { rows: r.rows.map(x => round(Object.fromEntries(keep.map(k => [k, x[k]])))), sql: r.sql };
    }
  },
  get_widget_data: {
    kind: 'read', title: '读取组件数据', desc: '返回组件当前显示的数据（最多 60 行）和对应 SQL。', params: O({ widget: WID }, ['widget']),
    say: a => a.widget,
    async run(a: { widget: string }, e) {
      const d = await e.widgetData(e.widget(a.widget));
      return { cols: d.cols.map(c => `${c.key}:${c.label}`), total: d.total ?? d.rows.length, rows: d.rows.slice(0, 60).map(round), sql: d.sql.slice(0, 1500) };
    }
  },
  check_dashboard: {
    kind: 'read', title: '检查看板',
    desc: '调试用：按当前条件逐个运行当前看板的组件，返回每个组件是否出错、行数、前几行数据、SQL 摘要，以及布局和图表选择上的提醒。改完看板后用它确认效果。',
    params: O(),
    async run(_a, e) {
      const d = e.board(), out: unknown[] = [], rows: number[] = [];
      let acc = 0;
      for (const w of d.widgets) { if (acc + w.w > 12) { rows.push(acc); acc = 0; } acc += w.w; }
      if (acc) rows.push(acc);
      for (const w of d.widgets) {
        const warn: string[] = [];
        try {
          const x = await e.widgetData(w), n = x.total ?? x.rows.length;
          if (!hasData(x)) warn.push('当前条件下没有数据');
          if (['bar', 'pie', 'stack'].includes(w.type) && !w.top && x.rows.length > 30) warn.push(`有 ${x.rows.length} 个类别，太挤；建议设置 top 或改用 rank`);
          if (w.type === 'pie' && x.rows.length > 4) warn.push('环图超过 4 项会把其余合并成“其他”');
          out.push({ id: w.id, type: w.type, title: w.title, ok: true, rows: n, sample: x.rows.slice(0, 3).map(round), sql: x.sql.split('\n').slice(0, 6).join(' ').slice(0, 300), ...(warn.length && { warnings: warn }) });
        } catch (err) {
          out.push({ id: w.id, type: w.type, title: w.title, ok: false, error: (err as Error).message });
        }
      }
      const layout = rows.map((s, i) => s < 12 ? `第 ${i + 1} 行宽度合计 ${s}，右侧会留空` : '').filter(Boolean);
      return { dashboard: e.state.dash, range: e.state.range, filters: e.state.filters, widgets: out, ...(layout.length && { layout }), ...(!d.widgets.length && { hint: '看板还没有组件，用 add_widget 添加' }) };
    }
  },
  list_versions: {
    kind: 'read', board: false, title: '查看历史版本', desc: '返回看板、数据集或目录的历史版本（新的在前）：版本号、修改人、是人还是 AI、时间、修改说明。不传参数时为当前看板。',
    params: O({ kind: KIND, id: S('看板或数据集 id；目录省略'), limit: I('条数', 1, 100) }),
    say: (a, e) => a.kind === 'menu' ? '目录' : a.kind === 'dataset' ? a.id : title(e, a.id ?? e.state.dash),
    run: async (a: { kind?: DocKind; id?: string; limit?: number }, e) => ({ items: await e.store.history(keyOf(a.kind ?? 'dashboard', a.id, e), a.limit ?? 30) })
  },
  get_version: {
    kind: 'read', board: false, title: '读取历史版本', desc: '返回某个历史版本的完整内容；看板还会给出和当前内容的差别。', params: O({ kind: KIND, id: S('看板或数据集 id；目录省略'), version: I('版本号', 1) }, ['version']),
    say: a => `版本 ${a.version}`,
    async run(a: { kind?: DocKind; id?: string; version: number }, e) {
      const k = keyOf(a.kind ?? 'dashboard', a.id, e), body = await e.store.version(k, a.version), { kind, id } = parseKey(k);
      return { key: k, version: a.version, body, ...(kind === 'dashboard' && { diff: boardDiff(body as Dashboard | null, e.conf.dashboards[id] ?? null) }) };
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

  // ———————————————— 查看 ————————————————
  open_dashboard: {
    kind: 'view', board: false, title: '打开看板', desc: '切换看板，可附带筛选条件（参数跳转，之后可用 go_back 返回）。', params: O({ dashboard: DID, filters: FILTERS }, ['dashboard']),
    say: (a, e) => title(e, a.dashboard),
    async run(a: { dashboard: string; filters?: Filter[] }, e) {
      const target = e.board(a.dashboard);
      await e.prepare(target.dataset);
      const f = a.filters && await e.checkFilters(a.filters, target.dataset);
      e.state.back = f && e.hasBoard() ? { dash: e.state.dash, range: e.state.range, filters: e.state.filters } : null;
      e.open(a.dashboard);
      if (f) e.state.filters = mergeFilters(e.state.filters, f);
      return 'page';
    }
  },
  go_back: {
    kind: 'view', title: '返回上一看板', desc: '跳转后返回来源看板，并恢复原来的条件。', params: O(),
    async run(_a, e) {
      const b = e.state.back ?? fail('没有可返回的看板');
      e.state.back = null;
      await e.openBoard(b.dash);
      e.state.range = b.range;
      e.state.filters = b.filters;
      return 'page';
    }
  },
  set_query: {
    kind: 'view', title: '设置查询条件',
    desc: '设置时间范围和筛选条件，作用于整个看板。mode=merge（默认）只改提到的字段，values 为空表示清除该字段；replace 清掉其余条件。',
    params: O({ range: RANGE, filters: FILTERS, mode: S('合并方式', { enum: ['merge', 'replace'] }) }),
    say: (a, e) => [a.range && rtxt(a.range), a.filters && ftxt(e, a.filters)].filter(Boolean).join('，'),
    async run(a: { range?: Range; filters?: Filter[]; mode?: 'merge' | 'replace' }, e) {
      const r = a.range && e.checkRange(a.range), f = a.filters && await e.checkFilters(a.filters);
      if (r) e.state.range = r;
      if (f) e.state.filters = a.mode === 'replace' ? f : mergeFilters(e.state.filters, a.filters!.map(x => f.find(y => y.field === x.field) ?? { field: x.field, values: [] }));
      e.state.link = null;
      resetPages(e);
      return 'query';
    }
  },
  reset_query: {
    kind: 'view', title: '重置查询', desc: '恢复默认时间范围，清空筛选、联动和下钻。', params: O(),
    run(_a, e) {
      Object.assign(e.state, { range: e.presetRange(e.settings.defaultRange), filters: [], link: null, widgets: {} });
      return 'page';
    }
  },
  link_widget: {
    kind: 'view', title: '图表联动', desc: '用某个组件里的一个取值筛选本看板其他组件，等同于在图上点击。不传 value 表示取消联动。组件需要 link=true。',
    params: O({ widget: WID, value: S('维度取值，如“华东”'), field: S('取值所属维度，可省略') }, ['widget']),
    say: a => a.value ?? '取消',
    async run(a: { widget: string; value?: string; field?: string }, e) {
      if (!a.value) { e.state.link = null; resetPages(e); return 'query'; }
      const w = e.widget(a.widget), x = e.eff(w), drill = e.vs(w.id).drill;
      if (!w.link) fail(`组件 ${w.id} 没有开启联动（link）`);
      const fields = (x.drill ? [x.drill[drill.length]] : x.dims ?? []).filter(k => !isTime(k));
      let field = a.field;
      if (field && !fields.includes(field)) fail(`组件 ${w.id} 可联动的维度：${fields.join('、')}`);
      if (!field) for (const k of fields) if ((await e.values(k)).includes(a.value)) { field = k; break; }
      if (!field) fail(`${fields.map(k => e.label(k)).join('、')}没有取值 ${a.value}`);
      await e.checkFilters([{ field: field!, values: [a.value] }]);
      e.state.link = { widget: w.id, field: field!, value: a.value, filters: [...drill, { field: field!, values: [a.value] }] };
      resetPages(e);
      return 'query';
    }
  },
  drill_widget: {
    kind: 'view', title: '下钻 / 上卷', desc: '传 value 进入下一层级（如 区域→省份）；传 level 回到指定层（0 为最上层）。组件需要配置 drill。',
    params: O({ widget: WID, value: S('要进入的取值'), level: I('回到第几层', 0, 9) }, ['widget']),
    say: a => a.value ?? `回到第 ${(a.level ?? 0) + 1} 层`,
    async run(a: { widget: string; value?: string; level?: number }, e) {
      const w = e.widget(a.widget), st = e.vs(w.id);
      if (!w.drill) fail(`组件 ${w.id} 没有配置下钻（drill）`);
      if (a.value) {
        if (st.drill.length >= w.drill.length - 1) fail('已经是最底层');
        const f = w.drill[st.drill.length];
        await e.checkFilters([{ field: f, values: [a.value] }]);
        st.drill = [...st.drill, { field: f, values: [a.value] }];
      } else st.drill = st.drill.slice(0, a.level ?? 0);
      if (e.state.link?.widget === w.id) { e.state.link = null; return 'query'; }
      return { widget: w.id };
    }
  },
  set_widget_view: {
    kind: 'view', title: '调整组件视图', desc: '切换页签（variant 从 0 开始）、时间粒度、表格排序、分页和隐藏列。只影响当前查看，不改配置。',
    params: O({
      widget: WID, variant: I('页签序号', 0, 9), grain: S('时间粒度', { enum: ['day', 'week', 'month'] }),
      sort: O({ key: S('字段'), desc: B('是否降序，默认是') }, ['key']), page: I('页码', 1, 100000), pageSize: I('每页条数', 10, 100), hidden: A(S('指标字段'), '要隐藏的指标列')
    }, ['widget']),
    say: (a, e) => Object.entries(a).filter(([k]) => k !== 'widget').map(([k, v]: [string, any]) =>
      `${({ variant: '页签', grain: '粒度', sort: '排序', page: '页码', pageSize: '每页', hidden: '隐藏列' } as Record<string, string>)[k] ?? k} ${k === 'sort' ? e.label(v.key) : k === 'variant' ? v + 1 : k === 'hidden' ? v.length : v}`).join('，'),
    run({ widget: id, ...v }: { widget: string; variant?: number; grain?: Grain; sort?: Partial<SortSpec>; page?: number; pageSize?: number; hidden?: string[] }, e) {
      const w = e.widget(id), st = e.vs(id);
      if (v.variant != null && !w.variants?.[v.variant]) fail(`组件 ${id} 没有第 ${v.variant + 1} 个页签`);
      const vv = w.variants?.[v.variant ?? st.variant ?? 0], x: WidgetDef = vv ? { ...w, ...vv } : w;
      const sortable = [...(x.measures ?? []), ...(w.type === 'detail' ? x.dims ?? [] : [])];
      if (v.sort && !sortable.includes(v.sort.key!)) fail(`不能按 ${v.sort.key} 排序。可用：${sortable.join('、')}`);
      if (v.grain && !e.types[x.type]?.grain) fail('只有趋势图、面积图和热力图能切换时间粒度');
      if (v.hidden && !v.hidden.every(k => x.measures?.includes(k))) fail('只能隐藏该组件的指标列');
      if (v.hidden && v.hidden.length >= (x.measures?.length ?? 0)) fail('至少保留一个指标');
      if (v.variant != null) { st.drill = []; if (e.state.link?.widget === id) e.state.link = null; delete st.sort; delete st.hidden; }
      if (v.sort || v.pageSize || v.variant != null) delete st.page;
      Object.assign(st, v, v.sort ? { sort: { desc: true, ...v.sort } } : {});
      return { widget: id };
    }
  },
  show_widget: {
    kind: 'view', ui: true, title: '查看组件', desc: '弹窗查看组件：data 数据表，sql 查询语句，enlarge 放大；close 关闭弹窗。',
    params: O({ widget: WID, mode: S('方式', { enum: ['data', 'sql', 'enlarge', 'close'] }) }, ['mode']),
    say: a => ({ data: '数据', sql: 'SQL', enlarge: '放大', close: '关闭' } as Record<string, string>)[a.mode],
    run(a: { widget?: string; mode: DialogMode | 'close' }, e) {
      if (a.mode === 'close') e.state.dialog = null;
      else { if (!a.widget) fail('缺少参数 widget'); e.widget(a.widget); e.state.dialog = { widget: a.widget, mode: a.mode }; }
      return 'dialog';
    }
  },
  export_widget: {
    kind: 'view', ui: true, title: '导出组件', desc: '把组件导出为 CSV 数据或 PNG 图片，浏览器可能要求用户确认。', params: O({ widget: WID, format: S('格式', { enum: ['csv', 'png'] }) }, ['widget', 'format']),
    say: a => String(a.format).toUpperCase(),
    async run(a: { widget: string; format: 'csv' | 'png' }, e) { await e.host.save(e.widget(a.widget), a.format); return {}; }
  },
  refresh: {
    kind: 'view', board: false, title: '刷新', desc: '载入别人刚保存的配置，并重新查询当前看板。', params: O(),
    run: async (_a, e) => { await e.sync(); e.state.nonce++; return 'page'; }
  },
  set_favorite: {
    kind: 'view', title: '收藏看板', desc: '收藏或取消收藏看板。', params: O({ dashboard: DID, on: B('是否收藏') }, ['dashboard', 'on']),
    say: (a, e) => `${a.on ? '' : '取消 '}${title(e, a.dashboard)}`,
    run(a: { dashboard: string; on: boolean }, e) {
      e.board(a.dashboard);
      e.state.favorites = [...e.state.favorites.filter(x => x !== a.dashboard), ...(a.on ? [a.dashboard] : [])];
      e.savePrefs();
      return 'chrome';
    }
  },
  set_theme: {
    kind: 'view', ui: true, board: false, title: '切换主题', desc: '切换浅色、深色主题，或跟随系统设置。只影响当前用户，下次打开还是这个主题。',
    params: O({ theme: S('auto 跟随系统，light 浅色，dark 深色', { enum: THEME_MODES }) }, ['theme']),
    say: a => THEME_NAMES[a.theme as ThemeMode] ?? a.theme,
    run(a: { theme: ThemeMode }, e) {
      if (!THEME_MODES.includes(a.theme)) fail(`主题只能是 ${THEME_MODES.join('、')}`);
      e.state.theme = a.theme;
      e.savePrefs();
      return 'chrome';
    }
  },
  set_layout: {
    kind: 'view', ui: true, board: false, title: '调整界面', desc: '展开或收起目录、AI 助手，进入或退出全屏、编辑模式。',
    params: O({ sidebar: B('目录'), assistant: B('AI 助手'), fullscreen: B('全屏'), edit: B('编辑模式') }),
    say: a => [a.edit != null && (a.edit ? '进入编辑' : '退出编辑'), a.fullscreen != null && (a.fullscreen ? '全屏' : '退出全屏')].filter(Boolean).join('，'),
    run(a: { sidebar?: boolean; assistant?: boolean; fullscreen?: boolean; edit?: boolean }, e) {
      if (a.edit && !e.canEdit) fail('当前用户没有修改看板的权限');
      Object.assign(e.state.layout, a);
      return 'chrome';
    }
  },

  // ———————————————— 编辑：目录 ————————————————
  create_folder: {
    kind: 'edit', board: false, title: '新建目录', desc: '在左侧目录新建一个文件夹。index 为位置（从 0 开始），省略放最后。', params: O({ title: S('名称，1–20 字'), id: S('英文短 id，可省略'), index: I('位置', 0, 100) }, ['title']),
    say: a => a.title,
    run(a: { title: string; id?: string; index?: number }, e) {
      const id = e.edit(c => {
        const id = a.id ?? newId('f', x => c.menu.some(g => g.id === x));
        if (!ID_RE.test(id)) fail('目录 id 只能用字母开头的英文、数字、下划线、短横线');
        if (c.menu.some(g => g.id === id)) fail(`目录 id ${id} 已存在`);
        if (c.menu.some(g => g.title === a.title.trim())) fail(`已经有名为「${a.title.trim()}」的目录`);
        c.menu.splice(a.index ?? c.menu.length, 0, { id, title: a.title.trim(), items: [] });
        checkConfig(c, e.types);
        return id;
      });
      return { page: 1, folder: id };
    }
  },
  update_folder: {
    kind: 'edit', board: false, title: '修改目录', desc: '重命名目录，或调整它在目录列表里的位置。', params: O({ folder: FID, title: S('新名称'), index: I('新位置', 0, 100) }, ['folder']),
    say: (a, e) => `${ftitle(e, a.folder)}${a.title ? ` → ${a.title}` : ''}`,
    run(a: { folder: string; title?: string; index?: number }, e) {
      e.edit(c => {
        const g = folder(c, a.folder);
        if (a.title != null) {
          if (c.menu.some(x => x !== g && x.title === a.title!.trim())) fail(`已经有名为「${a.title.trim()}」的目录`);
          g.title = a.title.trim();
        }
        if (a.index != null) { c.menu.splice(c.menu.indexOf(g), 1); c.menu.splice(a.index, 0, g); }
        checkConfig(c, e.types);
      });
      return 'chrome';
    }
  },
  delete_folder: {
    kind: 'edit', board: false, title: '删除目录', desc: '删除目录。目录里还有看板时，需要用 moveTo 指定把它们移到哪个目录。', params: O({ folder: FID, moveTo: S('看板移到哪个目录') }, ['folder']),
    say: (a, e) => ftitle(e, a.folder),
    run(a: { folder: string; moveTo?: string }, e) {
      e.edit(c => {
        const g = folder(c, a.folder);
        if (g.items.length) {
          if (!a.moveTo) fail(`目录「${g.title}」里还有 ${g.items.length} 个看板，请用 moveTo 指定移到哪个目录`);
          if (a.moveTo === a.folder) fail('moveTo 不能是要删除的目录');
          folder(c, a.moveTo).items.push(...g.items);
        }
        c.menu = c.menu.filter(x => x !== g);
      });
      return 'chrome';
    }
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
        body = { title: (a.title?.trim() || w?.title || d.title).slice(0, 30), board, ...(w && { widget: w.id }) };
      }
      if (a.text && a.text.length > 500) fail('结论最多 500 字');
      const here = e.hasBoard() && e.board().dataset === ds;
      const range = a.range ? e.checkRange(a.range, ds) : here ? clone(e.state.range) : e.presetRange(e.settings.defaultRange, ds);
      const filters = a.filters ? await e.checkFilters(a.filters, ds) : here ? clone(e.state.filters) : [];
      const r = await store.createShare({ ...body, ...(a.text?.trim() && { text: a.text.trim() }), range, filters }, a.expires_days ?? null);
      return { id: r.id, title: body.title, url: r.url, embed: embedCode(r.url, body.title), expires_at: r.expiresAt };
    }
  },

  // ———————————————— 编辑：看板 ————————————————
  create_dashboard: {
    kind: 'edit', board: false, title: '新建看板',
    desc: '新建看板并打开。dataset 用 list_datasets 选；folder 省略时放在当前看板所在目录。widgets 可以一次给全（同一行的 w 相加为 12），也可以先建空看板再 add_widget。',
    params: O({ id: S('英文短 id，可省略'), title: S('标题，1–30 字'), desc: S('看板说明'), dataset: S('数据集 id'), folder: FID, controls: A(S("'date' 或维度字段"), '查询控件'), widgets: A(WIDGET) }, ['title']),
    say: a => a.title,
    async run(a: { id?: string; title: string; desc?: string; dataset?: string; folder?: string; controls?: string[]; widgets?: WidgetDef[] }, e) {
      if (!a.title.trim() || a.title.length > 30) fail('标题需要 1–30 字');
      if ((a.widgets?.length ?? 0) > MAX_WIDGETS) fail(`组件最多 ${MAX_WIDGETS} 个`);
      const dsId = a.dataset ?? (e.hasBoard() ? e.board().dataset : fail(`请指定 dataset。可用：${list(Object.keys(e.conf.datasets))}`)), ds = e.dataset(dsId);
      checkControls(ds, a.controls);
      await e.prepare(ds.id);
      const id = e.edit(c => {
        const id = a.id ?? newId('board', x => Object.hasOwn(c.dashboards, x));
        if (!ID_RE.test(id)) fail('id 只能用字母开头的英文、数字、下划线、短横线');
        if (c.dashboards[id]) fail(`看板 id ${id} 已存在`);
        if (!c.menu.length) c.menu.push({ id: 'f1', title: '我的看板', items: [] });
        const fid = a.folder ?? e.folderOf(e.state.dash)?.id ?? c.menu[0].id;
        const d: Dashboard = c.dashboards[id] = { title: a.title.trim(), ...(a.desc && { desc: a.desc }), dataset: ds.id, ...(a.controls && { controls: a.controls }), widgets: [] };
        putInMenu(c, id, fid);
        (a.widgets ?? []).forEach(w => e.addWidget(d.widgets, w, c, ds.id));
        return id;
      });
      e.state.back = null;
      e.open(id);
      return { page: 1, dashboard: id, ...layoutOf(e) };
    }
  },
  update_dashboard: {
    kind: 'edit', title: '修改看板', desc: '修改看板标题、说明、查询控件，或移动到其他目录 / 位置（folder、index）。', params: O({ dashboard: DID, title: S('新标题'), desc: S('看板说明'), folder: FID, index: I('在目录里的位置', 0, 200), controls: A(S("'date' 或维度字段"), '查询控件') }, ['dashboard']),
    say: (a, e) => `${title(e, a.dashboard)}：${[a.title && '标题', a.desc != null && '说明', a.controls && '查询控件', (a.folder || a.index != null) && '位置'].filter(Boolean).join('、')}`,
    run(a: { dashboard: string; title?: string; desc?: string; folder?: string; index?: number; controls?: string[] }, e) {
      checkControls(e.dataset(e.board(a.dashboard).dataset), a.controls);
      e.edit(c => {
        const d = c.dashboards[a.dashboard];
        if (a.title != null) d.title = a.title.trim();
        if (a.desc != null) a.desc ? (d.desc = a.desc) : delete d.desc;
        if (a.controls) d.controls = a.controls;
        if (a.folder || a.index != null) {
          const fid = a.folder ?? e.folderOf(a.dashboard)!.id;
          folder(c, fid);
          removeFromMenu(c, a.dashboard);
          putInMenu(c, a.dashboard, fid, a.index);
        }
        checkConfig(c, e.types);
      });
      return a.controls && a.dashboard === e.state.dash ? 'page' : 'chrome';
    }
  },
  copy_dashboard: {
    kind: 'edit', title: '复制看板', desc: '复制一个看板（含全部组件），放在同一目录或指定目录，并打开副本。', params: O({ dashboard: DID, title: S('副本标题，默认“原标题 副本”'), folder: FID }, ['dashboard']),
    say: (a, e) => title(e, a.dashboard),
    async run(a: { dashboard: string; title?: string; folder?: string }, e) {
      const src = e.board(a.dashboard);
      const id = e.edit(c => {
        const id = newId('board', x => Object.hasOwn(c.dashboards, x));
        const copy: Dashboard = { ...clone(src), title: (a.title ?? `${src.title} 副本`).slice(0, 30) };
        // 组件跳转到原看板自身的，副本里也跳到副本
        copy.widgets.forEach(w => { if (w.jump === a.dashboard) w.jump = id; });
        c.dashboards[id] = copy;
        const fid = a.folder ?? e.folderOf(a.dashboard)!.id, g = folder(c, fid);
        putInMenu(c, id, fid, g.items.includes(a.dashboard) ? g.items.indexOf(a.dashboard) + 1 : undefined);
        checkConfig(c, e.types);
        return id;
      });
      await e.openBoard(id);
      return { page: 1, dashboard: id };
    }
  },
  delete_dashboard: {
    kind: 'edit', title: '删除看板', desc: '删除看板，可用 undo 或 restore_version 恢复（回收站见 list_deleted）。仅在用户明确要求时使用。', params: O({ dashboard: DID }, ['dashboard']),
    say: (a, e) => title(e, a.dashboard),
    async run(a: { dashboard: string }, e) {
      e.board(a.dashboard);
      const used = Object.entries(e.conf.dashboards).filter(([id]) => id !== a.dashboard).flatMap(([, d]) => d.widgets).filter(w => w.jump === a.dashboard);
      if (used.length) fail(`这些组件会跳转到它，请先修改：${used.map(w => w.title).join('、')}`);
      e.edit(c => { delete c.dashboards[a.dashboard]; removeFromMenu(c, a.dashboard); });
      e.state.back = null;
      e.state.favorites = e.state.favorites.filter(x => x !== a.dashboard);
      await e.ensureOpen();
      return 'page';
    }
  },

  // ———————————————— 编辑：组件 ————————————————
  add_widget: {
    kind: 'edit', title: '添加组件', desc: '在当前看板添加一个组件。after 指定放在哪个组件后面，省略则放最后。', params: O({ widget: WIDGET, after: S('组件 id') }, ['widget']),
    say: a => a.widget?.title,
    run(a: { widget: WidgetDef; after?: string }, e) {
      const id = e.edit(c => {
        const d = c.dashboards[e.state.dash], l = d.widgets, i = a.after ? l.findIndex(w => w.id === a.after) : l.length - 1;
        if (i < 0 && a.after) fail(`没有组件 ${a.after}`);
        if (l.length >= MAX_WIDGETS) fail(`一个看板最多 ${MAX_WIDGETS} 个组件`);
        return e.addWidget(l, a.widget, c, d.dataset, i + 1);
      });
      return { page: 1, focus: id, widget: id, ...layoutOf(e) };
    }
  },
  update_widget: {
    kind: 'edit', title: '修改组件', desc: '修改组件配置，只传要改的属性，没传的保持不变；值为 null 表示删除这个属性。style 按设置项合并：只传要改的设置，例如 {"style":{"ref":{"value":"avg"}}} 加平均线，已有的数据标签等设置不变；某项为 null 表示去掉这项设置；colors、formats 再按维度取值 / 指标合并。辅助线 ref、条件格式 rules、单个指标的格式整体替换；dims、measures、calc、filters、tips 等数组也整体替换，要在数组里追加，先用 get_state 读出原来的再一起传。返回的 updated 是修改后这些属性的完整值。只改 title、w、h、style 时保留下钻和页签等查看状态。', params: O({ widget: WID, patch: { type: 'object', description: '同组件定义的属性' } }, ['widget', 'patch']),
    say: (a, e) => `${e.widget(a.widget).title}：${Object.keys(a.patch ?? {}).map(k => FIELD_NAMES[k] ?? k).join('、')}`,
    run(a: { widget: string; patch: Record<string, unknown> }, e) {
      e.widget(a.widget);
      if ('id' in a.patch) fail('不能修改组件 id');
      // 只改标题、尺寸、样式时保留下钻、页签、联动等查看状态
      const keep = Object.keys(a.patch).every(k => ['title', 'w', 'h', 'style'].includes(k));
      const n = e.edit(c => {
        const d = c.dashboards[e.state.dash], i = d.widgets.findIndex(w => w.id === a.widget);
        return (d.widgets[i] = e.checkWidget(patchWidget(d.widgets[i], a.patch), c, d.dataset));
      });
      if (!keep) {
        delete e.state.widgets[a.widget];
        if (e.state.link?.widget === a.widget) e.state.link = null;
      }
      const now = n as unknown as Record<string, unknown>, updated = Object.fromEntries(Object.keys(a.patch).map(k => [k, now[k] ?? null]));
      return { page: 1, focus: a.widget, widget: a.widget, updated, ...layoutOf(e) };
    }
  },
  copy_widget: {
    kind: 'edit', title: '复制组件', desc: '在原组件后面放一个副本，标题加“副本”。', params: O({ widget: WID }, ['widget']),
    say: (a, e) => e.widget(a.widget).title,
    run(a: { widget: string }, e) {
      const src = e.widget(a.widget);
      const id = e.edit(c => {
        const d = c.dashboards[e.state.dash], l = d.widgets;
        if (l.length >= MAX_WIDGETS) fail(`一个看板最多 ${MAX_WIDGETS} 个组件`);
        const { id: _id, ...rest } = clone(src);
        return e.addWidget(l, { ...rest, title: `${src.title} 副本`.slice(0, 40) } as WidgetDef, c, d.dataset, l.indexOf(l.find(w => w.id === a.widget)!) + 1);
      });
      return { page: 1, focus: id, widget: id, ...layoutOf(e) };
    }
  },
  move_widget: {
    kind: 'edit', title: '移动组件', desc: '把组件移动到指定位置，index 从 0 开始。', params: O({ widget: WID, index: I('目标位置', 0, 50) }, ['widget', 'index']),
    say: (a, e) => `${e.widget(a.widget).title} 到第 ${a.index + 1} 位`,
    run(a: { widget: string; index: number }, e) {
      e.widget(a.widget);
      e.edit(c => { const l = c.dashboards[e.state.dash].widgets, [w] = l.splice(l.findIndex(x => x.id === a.widget), 1); l.splice(a.index, 0, w); });
      return { page: 1, focus: a.widget, widget: a.widget, ...layoutOf(e) };
    }
  },
  remove_widget: {
    kind: 'edit', title: '移除组件', desc: '从当前看板移除组件，可用 undo 恢复。', params: O({ widget: WID }, ['widget']),
    say: (a, e) => e.board().widgets.find(w => w.id === a.widget)?.title ?? a.widget,
    run(a: { widget: string }, e) {
      e.widget(a.widget);
      e.edit(c => { const d = c.dashboards[e.state.dash]; d.widgets = d.widgets.filter(w => w.id !== a.widget); });
      if (e.state.link?.widget === a.widget) e.state.link = null;
      if (e.state.dialog?.widget === a.widget) e.state.dialog = null;
      return { page: 1, ...layoutOf(e) };
    }
  },

  // ———————————————— 编辑：数据集 ————————————————
  save_dataset: {
    kind: 'edit', board: false, title: '保存数据集',
    desc: '新建或整体替换一个数据集（语义层：物理表、日期列、维度、指标）。先用 list_columns 看表字段。修改会校验所有用到它的看板，删掉被组件使用的字段会失败并列出组件。',
    params: O({ dataset: DATASET }, ['dataset']),
    say: a => a.dataset?.title ?? a.dataset?.id,
    run(a: { dataset: Dataset }, e) {
      const ds = checkDataset(clone(a.dataset));
      const isNew = !Object.hasOwn(e.conf.datasets, ds.id);
      e.edit(c => { c.datasets[ds.id] = ds; checkConfig(c, e.types); });
      return { page: isNew ? undefined : 1, dataset: ds.id, created: isNew };
    }
  },
  delete_dataset: {
    kind: 'edit', board: false, title: '删除数据集', desc: '删除没有被任何看板使用的数据集，可撤销。', params: O({ dataset: S('数据集 id') }, ['dataset']),
    say: (a, e) => e.conf.datasets[a.dataset]?.title ?? a.dataset,
    run(a: { dataset: string }, e) {
      e.dataset(a.dataset);
      const used = Object.values(e.conf.dashboards).filter(d => d.dataset === a.dataset).map(d => d.title);
      if (used.length) fail(`这些看板在用它，不能删除：${used.join('、')}`);
      e.edit(c => { delete c.datasets[a.dataset]; });
      return 'chrome';
    }
  },

  // ———————————————— 编辑：版本 ————————————————
  restore_version: {
    kind: 'edit', board: false, title: '恢复历史版本',
    desc: '把看板、数据集或目录恢复到某个历史版本（恢复本身也是一个新版本，可以撤销）。version 省略时恢复最近一个未删除的版本，用于从回收站找回。看板不在目录里时放进 folder 或第一个目录。',
    params: O({ kind: KIND, id: S('看板或数据集 id；目录省略'), version: I('版本号', 1), folder: FID }),
    say: (a, e) => `${a.kind === 'menu' ? '目录' : a.kind === 'dataset' ? e.conf.datasets[a.id]?.title ?? a.id : title(e, a.id ?? e.state.dash)}${a.version ? ` 到版本 ${a.version}` : ''}`,
    async run(a: { kind?: DocKind; id?: string; version?: number; folder?: string }, e) {
      const k = keyOf(a.kind ?? 'dashboard', a.id, e), { kind, id } = parseKey(k);
      let v = a.version;
      if (v == null) v = (await e.store.history(k, 100)).find(x => !x.deleted)?.version ?? fail(`${DOC_NAMES[kind]} ${id} 没有可恢复的版本`);
      const body = await e.store.version(k, v);
      if (body == null) fail(`版本 ${v} 是删除记录，请选一个更早的版本`);
      if (kind === 'dashboard') await e.prepare((body as Dashboard).dataset).catch(() => {});
      e.edit(c => {
        if (kind === 'menu') c.menu = clone(body) as BIConfig['menu'];
        else if (kind === 'dashboard') c.dashboards[id] = clone(body) as Dashboard;
        else c.datasets[id] = clone(body) as Dataset;
        reconcileMenu(c, a.folder);
        checkConfig(c, e.types);
      });
      if (kind === 'dashboard') await e.openBoard(id);
      else await e.ensureOpen();
      return { page: 1, key: k, version: v };
    }
  },
  create_release: {
    kind: 'edit', board: false, undoable: false, title: '打发布标签', desc: '给当前全部配置打一个标签（快照），之后可以用 restore_release 整体回到这个状态。大改之前建议先打标签。', params: O({ name: S('名称，1–40 字，如“v1.2 上线前”'), note: S('说明') }, ['name']),
    say: a => a.name,
    async run(a: { name: string; note?: string }, e) {
      await e.whenSaved();
      if (e.dirty()) fail('还有修改没有保存成功，请稍后再打标签');
      const r = await e.store.createRelease(a.name, a.note ?? '');
      return { release: r.id, name: r.name, docs: Object.keys(r.docs).length };
    }
  },
  restore_release: {
    kind: 'edit', board: false, title: '回到发布标签', desc: '把全部配置（看板、数据集、目录）恢复到某个发布标签时的状态；标签之后新建的会被删除（可在回收站找回）。整体是一次修改，可以撤销。', params: O({ release: I('标签编号，见 list_releases', 1) }, ['release']),
    say: a => `#${a.release}`,
    async run(a: { release: number }, e) {
      const r = (await e.store.releases()).find(x => x.id === a.release) ?? fail(`没有发布标签 ${a.release}`);
      const next: Record<DocKey, unknown | null> = {};
      for (const [k, v] of Object.entries(r.docs)) next[k] = await e.store.version(k, v);
      for (const k of [MENU_KEY, ...Object.keys(e.conf.dashboards).map(id => docKey('dashboard', id)), ...Object.keys(e.conf.datasets).map(id => docKey('dataset', id))]) if (!(k in next)) next[k] = null;
      e.edit(c => {
        for (const [k, v] of Object.entries(next)) {
          const { kind, id } = parseKey(k);
          if (kind === 'menu') c.menu = (v as BIConfig['menu']) ?? [];
          else if (kind === 'dashboard') v ? (c.dashboards[id] = v as Dashboard) : delete c.dashboards[id];
          else v ? (c.datasets[id] = v as Dataset) : delete c.datasets[id];
        }
        reconcileMenu(c);
        checkConfig(c, e.types);
      });
      await e.ensureOpen();
      return { page: 1, release: r.id, name: r.name };
    }
  },
  undo: {
    kind: 'edit', board: false, title: '撤销', desc: '撤销上一次配置修改（只能撤销自己在本次会话里的修改）。', params: O(),
    async run(_a, e) { const p = e.travel(true) ?? fail('没有可撤销的修改'); Object.assign(e.state, { link: null, widgets: {}, dialog: null }); await e.ensureOpen(); return { page: 1, text: p.text }; }
  },
  redo: {
    kind: 'edit', board: false, title: '重做', desc: '恢复刚撤销的修改。', params: O(),
    async run(_a, e) { const p = e.travel(false) ?? fail('没有可重做的修改'); Object.assign(e.state, { link: null, widgets: {}, dialog: null }); await e.ensureOpen(); return { page: 1, text: p.text }; }
  }
};
