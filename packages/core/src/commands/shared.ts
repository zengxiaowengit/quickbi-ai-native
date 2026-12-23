// 命令共用的部分：命令的定义、参数说明（同时给模型看）、把条件和改动说成人话的小函数。
import { docKey, isSingle } from '../docs';
import type { Engine } from '../engine';
import { areaWidgets, layoutRects } from '../layout';
import { TIME_AGG_NAME } from '../measure';
import { A, B, I, N, O, S, type Schema } from '../schema';
import type { BIConfig, CommandKind, Dashboard, Dataset, DocKey, DocKind, Filter, Range, Row, ThemeMode } from '../types';
import { fail, PRESETS } from '../util';

export const THEME_NAMES: Record<ThemeMode, string> = { auto: '跟随系统', light: '浅色', dark: '深色' };

export type ToolLevel = 'read' | 'edit' | 'danger';
export const LEVEL_NAME: Record<ToolLevel, string> = { read: '只读', edit: '修改', danger: '危险' };
export const levelOf = (c: Pick<CommandDef, 'kind' | 'level'>): ToolLevel => c.level ?? (c.kind === 'edit' ? 'edit' : 'read');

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
  /** false：edit 命令不产生撤销记录（例如存快照） */
  undoable?: boolean;
  /** 给 AI 的标注，不写时按 kind：edit 为 edit，其余为 read。danger 是会删东西、影响看的人的操作，外部 AI 平台据此先问人 */
  level?: ToolLevel;
  /** 只有管理员能用 */
  admin?: boolean;
  /** 用得少的命令：MCP 不直接列成工具，通过 run_command 按名调用，工具清单短一些 */
  rare?: boolean;
  /** 一句话描述这次调用，用于日志、撤销提示 */
  say?(a: Args, e: Engine): string;
  run(a: Args, e: Engine): unknown;
}

export const WID = S('组件 id'), DID = S('看板 id'), FID = S('目录 id');
const OPS = ['in', 'not', 'contains', 'range', 'tree'] as const;
const FILTER: Schema = {
  type: 'object', description: '筛选条件',
  properties: {
    field: S('维度；op 为 range 时也可以是指标，按汇总后的结果筛'), values: A(S('取值'), '空数组表示不限'),
    op: S('in 等于其中之一（默认）、not 不等于、contains 文字包含、range 数值范围（min、max）、tree 树形（levels、paths）', { enum: OPS }),
    min: N('range 的下限'), max: N('range 的上限'), levels: A(S('维度'), 'tree：从上到下的维度'), paths: A(A(S('取值')), 'tree：选中的节点，如 [["华东"], ["华南", "广东"]]'),
    control: S('作用在哪个查询控件上；不写时自动对应同字段的控件')
  },
  required: ['field'],
  brief: { type: 'object', properties: { field: { type: 'string' }, values: { type: 'array', items: { type: 'string' } }, op: { type: 'string', enum: OPS }, min: { type: 'number' }, max: { type: 'number' } }, required: ['field'] }
};
export const FILTERS = A(FILTER, '条件之间为“且”。range 用 min、max，可以按指标筛；tree 写 levels、paths');
/** 筛选条件的写法在一处说清楚，其他命令只指过去 */
export const FILTERS_REF: Schema = { ...FILTERS, brief: { type: 'array', items: { type: 'object' }, description: '写法同 query_data 的 filters' } };
const PRESET = S('快捷区间', { enum: Object.keys(PRESETS) });
export const RANGE: Schema = {
  ...O({ preset: PRESET, from: S('开始日期 YYYY-MM-DD'), to: S('结束日期 YYYY-MM-DD') }),
  brief: { type: 'object', description: '时间：preset，或 from、to（YYYY-MM-DD）', properties: { preset: { type: 'string', enum: Object.keys(PRESETS) }, from: { type: 'string' }, to: { type: 'string' } } }
};
export const RANGE_REF: Schema = { ...RANGE, brief: { type: 'object', description: '写法同 query_data 的 range' } };
export const KIND = S('dashboard 看板草稿（默认）、published 发布记录、dataset 数据集、menu 目录、settings 系统设置', { enum: ['dashboard', 'published', 'dataset', 'menu', 'settings'] });
export const WIDS = A(S('组件 id'), '组件 id');
export const GRAIN_ENUM = ['minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'] as const;
const TIME_AGG = Object.keys(TIME_AGG_NAME);
export const TIME = { type: 'object', description: `多天怎么合并 { 指标: ${TIME_AGG.join('|')} }，如 { "equity": "avg" } 看日均` } satisfies Schema;
export const CONTROL: Schema = {
  type: 'object', description: '查询控件',
  properties: {
    id: S('看板内唯一'), kind: S('date 日期、select 下拉、tree 树形下拉、number 数值范围、text 文字包含', { enum: ['date', 'select', 'tree', 'number', 'text'] }), label: S('显示名，不填用字段名'),
    field: S('默认数据集的字段；number 可以是指标'), levels: A(S('维度'), 'tree：从上到下的维度'), single: B('select：单选'),
    grain: S('date：按什么选', { enum: ['day', 'week', 'month', 'quarter', 'year'] }),
    default: { ...O({ preset: PRESET, values: A(S('取值')), min: N('下限'), max: N('上限') }), brief: { type: 'object', description: '打开看板时的默认条件：{ preset }（日期）、{ values }、{ min, max }' } },
    map: { type: 'object', description: '其他数据集里对应的字段 { 数据集 id: 字段 或 null }；null 表示不影响；没写的按同名字段' },
    only: A(S('组件 id'), '只作用于这些组件'), parent: S('级联：可选值受哪个控件限制')
  },
  required: ['id', 'kind']
};
export const CONTROLS: Schema = { type: 'array', description: "查询控件，简写 'date' 或维度字段名（多选下拉），或对象（写法见 add_control）", items: {} };
export const TAB: Schema = { ...O({ id: S('英文短 id'), title: S('名称，1–20 字'), controls: CONTROLS }, ['title'], '页签'), brief: { type: 'object', description: '{ id, title, controls? }' } };
export const WIDGET: Schema = {
  type: 'object', description: '组件定义',
  properties: {
    id: S('可省略，自动生成'), type: S('组件类型'), title: S('标题，1–40 字，写对象和指标，不用写单位'), dataset: S('数据集 id，不写用看板的默认数据集'), tab: S('放在哪个页签'),
    w: N('宽度，12 栅格，可以是 0.5 的倍数，同一行相加为 12；不写按类型取'), h: I('高度（像素，含标题），不写用默认高度', 48, 4000), x: N('左边位置（栅格）。x、y 一般不写，按顺序自动排'), y: I('上边位置（像素）', 0, 100000),
    dims: A(S('维度字段'), '维度；按时间看写 day / week / month / quarter / year'), measures: A(S('指标字段'), '指标'),
    series: S('系列维度，见 describe_data 的 seriesDims'), cols: S('列维度：seriesDims 里的字段，或时间'),
    drill: A(S('维度字段'), '下钻层级，首项等于 dims[0]，如 ["area", "province"]'), link: B('点击后联动本看板其他组件'), jump: S('点击后带条件跳到哪个看板（id）'), href: S('点击后打开的外部页面，{字段} 换成点中的取值'),
    sort: O({ key: S('字段'), desc: B('是否降序') }, ['key', 'desc'], '默认排序 { key: 字段, desc }'), top: I('只显示前 N 项', 1, 100), other: B('和 top 一起用：其余项合并为“其他”'),
    target: S('目标指标'), growth: N('没有 target 时，目标 = 去年同期 × growth'), lastYear: B('叠加去年同期'), lines: A(S('指标'), '画成线的指标'), right: A(S('指标'), '用右轴的指标'),
    percent: B('按 100% 显示占比'), horizontal: B('横向'), rose: B('画成玫瑰图'), bar: S('显示数据条的指标（一个）'),
    subtotal: B('显示小计（两个以上维度）'), collapse: I('默认折叠到第几层', 1, 5), freeze: I('冻结前几列', 0, 6),
    filters: A(FILTER, '只作用于本组件的筛选，写法同 query_data 的 filters'), range: { type: 'object', description: '本组件自己的时间范围，不跟随看板：{ preset } 或 { from, to }' },
    grain: S('默认时间粒度，不写按时间范围自动选', { enum: GRAIN_ENUM }), time: TIME,
    tips: A(S('指标字段'), '鼠标悬停时额外显示的指标，最多 5 个，不和 measures 重复'),
    calc: A(O({ fn: S('快速计算', { enum: ['share', 'cum', 'rank', 'yoy', 'pop', 'ytd', 'mtd', 'roll'] }), m: S('指标，省略表示全部指标'), n: I('roll：近几期', 2, 60) }, ['fn']),
      '快速计算 [{ fn, m?, n? }]：share 占比、cum 累计、rank 排名、yoy 同比、pop 环比、ytd 年累计、mtd 月累计、roll 近 n 期；m 省略为全部指标'),
    style: {
      type: 'object', description: '样式，只影响显示',
      properties: {
        note: S('组件说明，标题旁 ⓘ 里显示'), labels: B('数据标签'), legend: S('图例位置 top、bottom、none', { enum: ['top', 'bottom', 'none'] }), smooth: B('平滑曲线'), spread: B('条目铺满组件高度'), scroll: B('类别太多时出现滚动条，默认开启'),
        zoom: B('缩略轴'), marks: B('标出最大值和最小值'), look: S('外观：card 白卡片、plain 无底色、banner 通栏标题、note 提示条', { enum: ['card', 'plain', 'banner', 'note'] }),
        axis: { type: 'object', description: '数值轴范围 { min?, max?, right?: { min?, max? } }' }, names: { type: 'object', description: '改显示名 { 字段: 名称 }' },
        ref: { type: 'object', description: "辅助线 { value: 数字或 'avg', label? }；百分比按小数写" },
        colors: { type: 'object', description: '固定颜色 { 维度取值或指标: 分类色序号 1–8 }' },
        formats: { type: 'object', description: "数值格式 { 指标: { decimals?: 0–4, scale?: 'auto' | 'none' | '万' | '亿' } }" },
        rules: { type: 'array', description: "条件格式 [{ m: 指标或 指标:fn（如 amount:yoy）, op: '>' | '>=' | '<' | '<=', value: 数字（百分比按小数）, tone: 'good' | 'warn' | 'bad' }]", items: { type: 'object' } }
      }
    },
    variants: A({ type: 'object', description: '{ name, dims?, measures? }' }, '组件内的切换 [{ name, dims?, measures? }]，切换时覆盖 dims / measures'),
    text: S('内容，Markdown；{{指标}}、{{指标:yoy}}、{{指标:pop}}、{{日期}} 换成实时数值'), url: S('网页地址')
  },
  required: ['type', 'title'],
  brief: {
    type: 'object',
    description: '组件定义。type 有 kpi 指标卡、gauge 仪表盘、trend 趋势、area 面积、bar 柱图、combo 组合图、stack 堆积、pie 环图、treemap 矩形树图、rank 排行榜、funnel 漏斗、waterfall 瀑布、scatter 散点、radar 雷达、sankey 桑基、heat 热力、goal 目标完成率、cross 交叉表、detail 明细表、text 文字、web 网页。这里只列常用属性，其他（series、drill、top、calc、filters、style 等）和例子先用 describe_widget 查',
    properties: {
      type: { type: 'string' }, title: { type: 'string', description: '1–40 字' }, dims: { type: 'array', items: { type: 'string' }, description: '维度字段；时间写 day、week、month、quarter、year。trend、area 不写，横轴就是时间' }, measures: { type: 'array', items: { type: 'string' }, description: '指标字段' },
      w: { type: 'number', description: '宽度，12 栅格，同一行合计 12；不写按类型取' }, tab: { type: 'string', description: '页签 id' }
    },
    required: ['type', 'title']
  }
};
export const WIDGETS: Schema = { ...A(WIDGET), brief: { type: 'array', items: { type: 'object' }, description: '组件，写法同 add_widget 的 widget' } };
export const DATASET: Schema = {
  type: 'object',
  description: '{ id, title, desc?, owner?, table: 库名.表名 或 sql: 一条 SELECT（二选一）, dateField: 日期列, timeField?: 时间列（实时表）, timeGrain?: day|month, grain?: 除日期外确定一行的维度 key, realtime?, rowKey?: { field, label }, detail?: 明细默认字段,'
    + ' dims: { key: { label, column?, type?: string|number|date, values?, dict?: 平台字典编码, codes?: { 编码: 名称 }, parent?: 上级维度, desc? } },'
    + ' measures: { key: { label, column?, agg?: sum|count|distinct|max|min|avg, nature?: flow 发生额|stock 时点值|rate 价格、比率, time?: 多天合并方式, additive?, ratio?: [分子, 分母], expr?: 公式如 (amount - cost) / qty, format?: number|percent, decimals?, unit?, desc? } } }。'
    + 'values（固定取值，最多 8 个）写了才能作系列和交叉表列；时点值写 nature: stock；比率写 ratio，去重人数写 agg: distinct，都在底表上算；表里已经算好、不能相加的才写 additive: false'
};

/** 组件属性的中文名，用于操作记录和提示 */
const FIELD_NAMES: Record<string, string> = {
  type: '类型', title: '标题', w: '宽度', h: '高度', dims: '维度', measures: '指标', series: '系列', cols: '列维度', drill: '下钻', link: '联动', jump: '跳转',
  top: '前 N 项', other: '其他', growth: '目标系数', percent: '占比显示', horizontal: '横向', bar: '数据条', filters: '组件筛选', tips: '提示信息', calc: '快速计算', style: '样式', variants: '组件内切换', dataset: '数据集', tab: '所在页签', x: '位置', y: '位置', href: '外部链接', sort: '默认排序',
  target: '目标指标', lastYear: '去年同期', lines: '画成线的指标', right: '右轴指标', rose: '玫瑰图', subtotal: '小计', collapse: '默认折叠', freeze: '冻结列', range: '时间范围', grain: '时间粒度', time: '多天合并方式', text: '内容', url: '网址'
};
export const fieldNames = (ks: string[]) => [...new Set(ks.map(k => FIELD_NAMES[k] ?? k))].join('、');
export const round = (r: Row) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'spark').map(([k, v]) => [k, typeof v === 'number' ? +v.toPrecision(6) : v]));
/** 一个条件的说法：区域=华东、浙江；销售额≥100 */
const fdesc = (e: Engine, f: Filter, ds?: Dataset) => {
  const l = e.label(f.op === 'tree' ? f.levels?.[0] ?? f.field : f.field, ds);
  if (f.op === 'tree') return `${l}=${f.paths?.map(p => p.join('/')).join('、') || '全部'}`;
  if (f.op === 'range') return `${l}${f.min != null && f.max != null ? ` ${f.min}–${f.max}` : f.min != null ? `≥${f.min}` : f.max != null ? `≤${f.max}` : '=全部'}`;
  return `${l}${f.op === 'not' ? '≠' : f.op === 'contains' ? '包含' : '='}${f.values?.join('、') || '全部'}`;
};
export const ftxt = (e: Engine, fs: Filter[], ds?: Dataset) => fs.map(f => fdesc(e, f, ds)).join('，');
export const rtxt = (r: Partial<Range>) => (r.preset ? PRESETS[r.preset] : `${r.from} 至 ${r.to}`);
export const title = (e: Engine, id: string) => e.conf.dashboards[id]?.title ?? id;
export const ftitle = (e: Engine, id: string) => e.conf.menu.find(g => g.id === id)?.title ?? id;
/** 改完看板后返回的排版概况：每个区域从上到下的位置，AI 据此判断好不好看 */
export const layoutOf = (e: Engine) => {
  const d = e.conf.dashboards[e.state.dash], area = (tab: string | null) => { const rs = layoutRects(areaWidgets(d, tab), e.types, d.canvas); return areaWidgets(d, tab).map(w => ({ id: w.id, type: w.type, title: w.title, ...rs.get(w.id)! })); };
  return d.tabs?.length ? { common: area(null), tabs: Object.fromEntries(d.tabs.map(t => [t.id, area(t.id)])) } : { widgets: area(null) };
};
/** 看板用到的全部数据集 id */
export const usedSets = (d: Dashboard) => [...new Set([d.dataset, ...d.widgets.map(w => w.dataset ?? d.dataset)])];
export const boardsUsing = (c: BIConfig, ds: string) => Object.entries(c.dashboards).filter(([id, d]) => usedSets(d).includes(ds) || (c.published[id] && usedSets(c.published[id]).includes(ds)));
/** 看板和目录的 id 用随机的：两个人同时新建、或者撞上他看不到的看板时都不会重 */
export const randomId = (prefix: string, taken: object): string => { const id = `${prefix}_${Math.random().toString(36).slice(2, 8)}`; return Object.hasOwn(taken, id) ? randomId(prefix, taken) : id; };
/** 看板用公共账号查数时，能打开的人看到的都是公共账号能看的数：设置和发布都要有这个权限 */
export const needSharedAccount = (e: Engine, what: string) => { if (!e.canSharedAccount) fail(`你没有“用公共账号查数”的权限，不能${what}：这样能打开看板的人看到的都是公共账号能看的数。请让有权限的人来做`); };
export const newId = (prefix: string, taken: (id: string) => boolean) => { let i = 1; while (taken(`${prefix}${i}`)) i++; return `${prefix}${i}`; };
export const folder = (c: BIConfig, id: string) => c.menu.find(g => g.id === id) ?? fail(`没有目录 ${id}。可用：${c.menu.map(g => `${g.id}（${g.title}）`).join('、') || '（还没有目录，先用 create_folder 新建）'}`);
export const removeFromMenu = (c: BIConfig, id: string) => c.menu.forEach(g => { g.items = g.items.filter(x => x !== id); });
export const putInMenu = (c: BIConfig, id: string, fid: string, index?: number) => {
  const g = folder(c, fid);
  g.items.splice(index == null ? g.items.length : Math.max(0, Math.min(index, g.items.length)), 0, id);
};
/** 恢复历史后目录可能和看板对不上：去掉已不存在的看板，把没有归属的看板放进第一个目录 */
export function reconcileMenu(c: BIConfig, fallback?: string) {
  const seen = new Set<string>();
  for (const g of c.menu) g.items = g.items.filter(x => Object.hasOwn(c.dashboards, x) && !seen.has(x) && seen.add(x));
  const lost = Object.keys(c.dashboards).filter(x => !seen.has(x));
  if (!lost.length) return;
  if (!c.menu.length) c.menu.push({ id: 'f1', title: '我的看板', items: [] });
  (c.menu.find(g => g.id === fallback) ?? c.menu[0]).items.push(...lost);
}
export const keyOf = (kind: DocKind, id: string | undefined, e: Engine): DocKey => isSingle(kind) ? docKey(kind, 'main') : docKey(kind, id ?? (kind === 'dashboard' || kind === 'published' ? e.state.dash : fail('缺少参数 id')));
/** 两个看板版本的差别，给人和 AI 看 */
export function boardDiff(a: Dashboard | null, b: Dashboard | null) {
  if (!a || !b) return a ? '看板已删除' : '新建的看板';
  const out: string[] = [];
  if (a.title !== b.title) out.push(`标题「${a.title}」→「${b.title}」`);
  for (const [k, n] of [['desc', '说明'], ['dataset', '默认数据集'], ['tabs', '页签'], ['canvas', '画布方式'], ['palette', '配色'], ['refresh', '自动刷新'], ['access', '权限方式'], ['mobile', '手机显示']] as const) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.push(n);
  if (JSON.stringify(a.controls) !== JSON.stringify(b.controls)) out.push('查询控件');
  const ia = new Map(a.widgets.map(w => [w.id, w])), ib = new Map(b.widgets.map(w => [w.id, w]));
  for (const [id, w] of ib) if (!ia.has(id)) out.push(`新增「${w.title}」`);
  for (const [id, w] of ia) if (!ib.has(id)) out.push(`删除「${w.title}」`);
  for (const [id, w] of ib) {
    const x = ia.get(id);
    if (!x) continue;
    const ks = [...new Set([...Object.keys(x), ...Object.keys(w)])].filter(k => JSON.stringify((x as any)[k]) !== JSON.stringify((w as any)[k]));
    if (ks.length) out.push(`「${w.title}」：${fieldNames(ks)}`);
  }
  if (!out.length && a.widgets.map(w => w.id).join() !== b.widgets.map(w => w.id).join()) out.push('组件顺序');
  return out.join('；') || '没有差别';
}
