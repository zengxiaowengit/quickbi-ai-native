// 产品的公共类型。看板、目录、数据集都是纯 JSON 文档，存在配置库里，带版本；人和 AI 用同一批命令修改。

/** 时间粒度。每个数据集都自带 day / week / month 三个时间维度，由 dateField 派生，不用在 dims 里声明。 */
export type Grain = 'day' | 'week' | 'month';

export type PresetKey = 'last7' | 'last30' | 'last90' | 'month' | 'quarter' | 'year' | 'last365';

// ———————————————————— 数据集（语义层） ————————————————————

export interface DimDef {
  label: string;
  /** 物理列名，默认与字段 key 相同 */
  column?: string;
  /**
   * 固定取值及其顺序（可选）。声明后：颜色和排序按这个顺序，可以当作堆积图的系列 / 交叉表的列维度。
   * 不声明则运行时向取数层查询取值。
   */
  values?: string[];
  desc?: string;
}

export interface MeasureDef {
  label: string;
  /** 物理列名，默认与字段 key 相同 */
  column?: string;
  /** 聚合方式，默认 sum。v1 只支持可累加的聚合：小计、合计、比率都在汇总后计算。 */
  agg?: 'sum' | 'count';
  /** 比率指标：[分子指标, 分母指标]，两者分别汇总后再相除 */
  ratio?: [string, string];
  /** number：自动换算成 万 / 亿；percent：百分比 */
  format?: 'number' | 'percent';
  /** 明细表里显示的小数位，默认 2 */
  decimals?: number;
  /** 单位。同一坐标轴上的指标单位必须相同 */
  unit?: string;
  /** 口径说明，给人和 AI 看 */
  desc?: string;
}

export interface Dataset {
  id: string;
  title: string;
  /** 数据集说明，选择数据集时显示 */
  desc?: string;
  /** StarRocks 中的表或视图，如 db.table */
  table: string;
  /** DATE 类型的日期列 */
  dateField: string;
  /** 明细表的行主键 */
  rowKey?: { field: string; label: string };
  dims: Record<string, DimDef>;
  measures: Record<string, MeasureDef>;
}

// ———————————————————— 看板配置 ————————————————————

export interface Range { from: string; to: string; preset?: PresetKey }
export interface Filter { field: string; values: string[] }
export interface SortSpec { key: string; desc: boolean }
export type Row = Record<string, any>;

/** 组件页签：切换后覆盖组件的 dims / measures */
export interface Variant { name: string; dims?: string[]; measures?: string[] }

/** 快速计算：share 占比（占合计）、cum 累计、rank 排名、yoy 同比、pop 环比 */
export type CalcFn = 'share' | 'cum' | 'rank' | 'yoy' | 'pop';
/** m 省略表示组件的全部指标（占比、累计会跳过比率指标） */
export interface Calc { fn: CalcFn; m?: string }

/** 组件级数值格式。decimals 小数位；scale 数量单位，auto 自动换算万 / 亿，none 不换算 */
export interface NumFormat { decimals?: number; scale?: 'auto' | 'none' | '万' | '亿' }

/** 条件格式：值满足条件时按语气着色并加图标。m 为指标，或快速计算列（如 amount:yoy）；百分比按小数写（10% 写 0.1） */
export interface Rule { m: string; op: '>' | '>=' | '<' | '<='; value: number; tone: 'good' | 'warn' | 'bad' }

/** 样式只影响显示，不影响取数。每种组件支持哪些项见 WidgetType.styles */
export interface WidgetStyle {
  /** 组件说明，标题旁的 ⓘ 里显示，和指标口径放在一起 */
  note?: string;
  /** 数据标签 */
  labels?: boolean;
  /** 图例位置 */
  legend?: 'top' | 'bottom' | 'none';
  /** 平滑曲线 */
  smooth?: boolean;
  /** 排行榜、目标完成率：条目铺满组件高度（均匀分布）。默认从顶部依次排列，条目少时下面留白 */
  spread?: boolean;
  /** 柱图、堆积柱图、热力图：类别太多放不下时出现滚动条（默认开启）。false 时全部挤在一屏 */
  scroll?: boolean;
  /** 辅助线：固定值或平均值 */
  ref?: { value: number | 'avg'; label?: string };
  /** 固定颜色：维度取值或指标 → 主题分类色序号 1–8 */
  colors?: Record<string, number>;
  /** 按指标覆盖数值格式 */
  formats?: Record<string, NumFormat>;
  /** 条件格式（表格、指标卡） */
  rules?: Rule[];
}
export type StyleKey = 'labels' | 'legend' | 'smooth' | 'spread' | 'scroll' | 'ref' | 'colors' | 'rules';

export interface WidgetDef {
  id: string;
  /** 组件类型，见 widgetTypes */
  type: string;
  title: string;
  /** 宽度，12 栅格 */
  w: number;
  /** 图表高度 px */
  h?: number;
  dims?: string[];
  measures?: string[];
  /** 堆积图的系列维度 */
  series?: string;
  /** 交叉表的列维度 */
  cols?: string;
  /** 下钻路径，首项等于 dims[0] */
  drill?: string[];
  /** 点击后联动本看板其他组件 */
  link?: boolean;
  /** 点击后可带条件跳转到的看板 id */
  jump?: string;
  /** 排行榜 / 柱图只显示前 N 项 */
  top?: number;
  /** 和 top 一起用：其余项合并为“其他” */
  other?: boolean;
  /** 只作用于本组件的筛选，和看板条件同时生效 */
  filters?: Filter[];
  /** 提示信息：鼠标悬停时额外显示的指标（会一起查询） */
  tips?: string[];
  /** 快速计算 */
  calc?: Calc[];
  style?: WidgetStyle;
  /** 目标 = 去年同期 × growth */
  growth?: number;
  /** 堆积图按 100% 显示 */
  percent?: boolean;
  horizontal?: boolean;
  /** 交叉表里显示数据条的指标 */
  bar?: string;
  variants?: Variant[];
}

export interface Dashboard {
  title: string;
  /** 看板说明 */
  desc?: string;
  /** 绑定的数据集 id。一个看板内的组件共用一个数据集，查询条件和联动才能对齐 */
  dataset: string;
  /** 查询控件，'date' 表示日期区间，其余为维度字段；不填用 settings.controls */
  controls?: string[];
  widgets: WidgetDef[];
}

/** 目录：一级文件夹，items 是看板 id，顺序即显示顺序。每个看板必须且只能在一个目录里 */
export interface MenuGroup { id: string; title: string; items: string[] }
export interface BIConfig { menu: MenuGroup[]; dashboards: Record<string, Dashboard>; datasets: Record<string, Dataset> }

// ———————————————————— 配置文档与版本 ————————————————————
// 配置按文档存储和加锁：目录（menu:main）、每个看板（dashboard:id）、每个数据集（dataset:id）。
// 每次保存，改动的文档版本号加一并留下历史；提交时带上修改所基于的版本（base），不一致就是冲突。

export type DocKind = 'menu' | 'dashboard' | 'dataset';
/** 文档键：`${kind}:${id}`，目录固定为 menu:main */
export type DocKey = string;
export interface DocChange { kind: DocKind; id: string; /** 新内容；null 表示删除 */ body: unknown | null; /** 修改所基于的版本，新建为 0 */ base: number }
/** 一次提交的说明，写进历史和操作审计 */
export interface CommitMeta { by: Actor; command: string; text: string }
/** 文档的最近一次修改 */
export interface DocMeta { version: number; by: string; actor: Actor; at: string }
export interface ConfigSnapshot {
  config: BIConfig;
  /** DocKey → 最近一次修改 */
  meta: Record<DocKey, DocMeta>;
  /** 全局修订号，每次提交加一 */
  revision: number;
}
export interface CommitResult { meta: Record<DocKey, DocMeta>; revision: number }
export interface VersionInfo extends DocMeta { text: string; deleted: boolean }
export interface DeletedDoc { kind: DocKind; id: string; title: string; version: number; by: string; at: string }
/** 发布标签：记下某一时刻所有文档的版本，可以整体回到这个状态 */
export interface Release { id: number; name: string; note: string; by: string; at: string; docs: Record<DocKey, number> }
/** 配置库推送的变更：别人（或 AI 服务）提交后，打开的页面据此同步 */
export interface ConfigEvent { revision: number; keys: DocKey[]; by: string; actor: Actor; text: string }

// ———————————————————— 取数接口 ————————————————————
// 产品只依赖这个接口。示例里是浏览器内的模拟数据；生产环境接查询服务（createHttpSource），
// 由查询服务按 Dataset 把结构化请求编译成 SQL，用当前用户身份查 StarRocks，权限由 SR 控制。

export interface QueryRequest {
  dataset: string;
  dims: string[];
  measures: string[];
  range: Range;
  filters: Filter[];
  sort?: SortSpec;
  limit?: number;
}
export interface QueryResult { rows: Row[]; sql?: string }
export interface DetailRequest extends QueryRequest { offset: number; limit: number }
export interface DetailResult { rows: Row[]; total: number; sql?: string }

export interface DataSource {
  /** 数据集有数据的日期范围 YYYY-MM-DD */
  dateRange(dataset: string): Promise<{ from: string; to: string }>;
  /** 维度的全部取值（用于筛选下拉和校验） */
  values(dataset: string, field: string): Promise<string[]>;
  query(req: QueryRequest): Promise<QueryResult>;
  /** 明细查询，服务端分页 */
  detail(req: DetailRequest): Promise<DetailResult>;
  /** 可选：列出物理表的字段，帮助建数据集 */
  columns?(table: string): Promise<Column[]>;
}
export interface Column { name: string; type: string; comment?: string }

// ———————————————————— 存储与接入方信息 ————————————————————

/** 主题：auto 跟随系统 */
export type ThemeMode = 'auto' | 'light' | 'dark';
export const THEME_MODES: ThemeMode[] = ['auto', 'light', 'dark'];
/** 个人偏好：每个用户一份，存在服务端 */
export interface Prefs { favorites: string[]; theme?: ThemeMode }

/**
 * 配置库：看板、目录、数据集的持久化和版本管理。
 * 浏览器里用 createHttpStore 连配置服务；服务端（@dc-bi/server）直接连数据库；测试用 createMemoryStore。
 */
export interface ConfigStore {
  load(): Promise<ConfigSnapshot>;
  /** 原子提交一组文档改动。任何一个文档的 base 不是最新版本时抛出 ConflictError，全部不生效 */
  commit(changes: DocChange[], meta: CommitMeta): Promise<CommitResult>;
  /** 文档的版本历史，新的在前 */
  history(key: DocKey, limit?: number): Promise<VersionInfo[]>;
  /** 某个历史版本的内容；已删除的版本返回 null */
  version(key: DocKey, version: number): Promise<unknown | null>;
  /** 回收站：已删除的文档 */
  deleted(kind: DocKind): Promise<DeletedDoc[]>;
  releases(): Promise<Release[]>;
  createRelease(name: string, note: string): Promise<Release>;
  /** 订阅其他人的提交，返回取消订阅函数。不支持推送的实现可以不提供 */
  subscribe?(fn: (e: ConfigEvent) => void): () => void;
  loadPrefs(): Promise<Prefs | null>;
  savePrefs(prefs: Prefs): Promise<void>;
  /** 生成分享链接。expiresDays 为 null 时永久有效。不支持分享的实现可以不提供 */
  createShare?(body: ShareBody, expiresDays: number | null): Promise<ShareLink>;
}

// ———————————————————— 分享 ————————————————————

/**
 * 分享的内容，三种：board（整个看板）；board + widget（一个组件）；dataset + widgets（问数结果页，临时的图，不进目录）。
 * 只存定义和条件，不存数据：打开时按打开人的身份实时查数。分享看板和组件时引用看板，打开时用看板的当前配置。
 */
export interface ShareBody {
  title: string;
  /** 结论，显示在标题下面 */
  text?: string;
  board?: string;
  widget?: string;
  dataset?: string;
  widgets?: WidgetDef[];
  range: Range;
  filters: Filter[];
}
export interface Share extends ShareBody { id: string; by: string; at: string; expiresAt: string | null }
export interface ShareLink { id: string; url: string; expiresAt: string | null }
/** 打开分享链接时服务端返回的内容：分享本身，以及渲染要用的看板和数据集定义 */
export interface OpenedShare { share: Share; dashboard: Dashboard; dataset: Dataset }

export interface User { id: string; name: string }

export interface Settings {
  /** cn：红涨绿跌；intl：绿涨红跌 */
  trendColor: 'cn' | 'intl';
  defaultRange: PresetKey;
  /** 看板没有配置 controls 时使用 */
  controls: string[];
}

// ———————————————————— 运行时状态 ————————————————————

export interface ViewState {
  drill: Filter[];
  variant?: number;
  grain?: Grain;
  sort?: SortSpec;
  page?: number;
  pageSize?: number;
  hidden?: string[];
}
export interface LinkState { widget: string; field: string; value: string; filters: Filter[] }
export type DialogMode = 'data' | 'sql' | 'enlarge';
/** edit：编辑模式，显示新建、修改、移动、删除等入口 */
export interface Layout { sidebar: boolean; assistant: boolean; fullscreen: boolean; edit: boolean }

export interface State {
  dash: string;
  range: Range;
  filters: Filter[];
  link: LinkState | null;
  widgets: Record<string, ViewState>;
  back: { dash: string; range: Range; filters: Filter[] } | null;
  dialog: { widget: string; mode: DialogMode } | null;
  layout: Layout;
  favorites: string[];
  /** 当前用户选的主题 */
  theme: ThemeMode;
  /** 每次刷新加一，用来让组件重新取数 */
  nonce: number;
}

/** 组件取数结果。cols 描述列，界面和“查看数据 / 导出”都用它 */
export interface Col {
  key: string;
  label: string;
  /** 指标列：值按该指标格式化 */
  m?: string;
  /** 同比 / 环比列 */
  diff?: boolean;
  /** 百分比列 */
  pct?: boolean;
  /** 值按所在行的 r.m 指标格式化 */
  self?: boolean;
  /** 排名列：整数 */
  rank?: boolean;
  /** 条件格式和数值格式用的标识：指标 key，或快速计算列 指标:fn */
  ref?: string;
  /** 交叉表透视时所属的列取值 */
  head?: string;
  /** 透视表头里显示的短名称（不含列取值） */
  name?: string;
  /** 提示信息列：只在悬停提示和数据视图里显示 */
  tip?: boolean;
}
export interface WidgetData {
  cols: Col[];
  rows: Row[];
  sql: string;
  /** 当前层级的维度（下钻后会变） */
  level?: string;
  grain?: Grain;
  total?: number;
  /** 服务端分页 */
  paged?: boolean;
  foot?: Row | null;
  /** 交叉表的列维度取值 */
  heads?: string[] | null;
  /** 趋势、面积图的完整时间轴（区间内每个日 / 周 / 月），没有数据的点也在内 */
  axis?: string[];
  error?: string;
}

// ———————————————————— 命令 ————————————————————

/** read 只读；view 改变当前查看状态；edit 修改看板配置（可撤销、会保存） */
export type CommandKind = 'read' | 'view' | 'edit';
/** 谁发起的操作：界面上的人、AI，或者接入方自定义（如 'api'） */
export type Actor = 'user' | 'ai' | (string & {});

export interface LogEntry {
  at: Date;
  by: Actor;
  name: string;
  args: unknown;
  text: string;
  ok: boolean;
  error?: string;
}

/** synced：别人的修改已同步进来；saving：保存状态变化 */
export type EngineEvent = 'page' | 'query' | 'widget' | 'dialog' | 'chrome' | 'edited' | 'log' | 'error' | 'synced' | 'saving';
export type Listener = (type: EngineEvent, detail?: any) => void;

/** 界面层提供的能力，内核通过它触发下载等浏览器操作 */
export interface Host { save(widget: WidgetDef, format: 'csv' | 'png'): Promise<void> }
