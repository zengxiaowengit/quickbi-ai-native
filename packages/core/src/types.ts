// 产品的公共类型。看板、目录、数据集都是纯 JSON 文档，存在配置库里，带版本；人和 AI 用同一批命令修改。

/**
 * 时间粒度。每个数据集都自带 day / week / month / quarter / year 时间维度，由 dateField 派生，不用在 dims 里声明；
 * 有 timeField（DATETIME 列，实时表）的数据集还有 hour / minute。
 */
export type Grain = 'minute' | 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';

/** 快捷区间，都以“最近一个数据日”为今天。last1 最近一个数据日；lastMonth 等是上一个完整周期；last12m 近 12 个月（按整月） */
export type PresetKey = 'last1' | 'last7' | 'last30' | 'last90' | 'week' | 'month' | 'lastMonth' | 'quarter' | 'lastQuarter' | 'year' | 'lastYear' | 'last12m' | 'last365' | 'all';

// ———————————————————— 数据集（语义层） ————————————————————

export interface DimDef {
  label: string;
  /** 物理列名，默认与字段 key 相同 */
  column?: string;
  /** 物理类型，决定能用哪些筛选方式，默认 string */
  type?: 'string' | 'number' | 'date';
  /**
   * 固定取值及其顺序（可选）。声明后：颜色和排序按这个顺序，可以当作堆积图的系列 / 交叉表的列维度。
   * 不声明则运行时向取数层查询取值。有 codes 或 dict 时这里写名称，不写编码。
   */
  values?: string[];
  /** 平台字典的编码。表里存编码、看板显示名称；名称、顺序、上下级、停用状态都来自平台，本系统不维护码表 */
  dict?: string;
  /** 编码 → 名称的副本（来自数据网关登记的枚举值）。取值不多、没有平台字典时用 */
  codes?: Record<string, string>;
  /** 上级维度，如营业部的上级是分公司。树形筛选和默认下钻路径用 */
  parent?: string;
  /** 列里除了 NULL 还有空字符串：两种合并成一个（空）。查询服务发现空字符串时会自动按这个处理，一般不用写 */
  blank?: boolean;
  desc?: string;
}

/** 数值性质。flow 发生额（成交额、开户数）；stock 时点值（权益、保证金）；rate 比率或价格（风险度、均价） */
export type Nature = 'flow' | 'stock' | 'rate';
/** 把多天合并成一个数的方式：合计、日均、期末、期初、最大、最小、天数 */
export type TimeAgg = 'sum' | 'avg' | 'end' | 'begin' | 'max' | 'min' | 'days';

export interface MeasureDef {
  label: string;
  /** 物理列名，默认与字段 key 相同 */
  column?: string;
  /** 同一天内多行怎么合并，默认 sum。distinct 去重计数按整段时间去重 */
  agg?: 'sum' | 'count' | 'distinct' | 'max' | 'min' | 'avg';
  /** 去重计数的列在底表里存成 BITMAP 或 HLL 时写明，查询用对应的函数合并。不写时查询服务按列类型自动判断 */
  sketch?: 'bitmap' | 'hll';
  /** 数值性质，默认 flow。决定多天怎么合并：发生额求和，时点值和比率取期末 */
  nature?: Nature;
  /** 多天的合并方式，不填按数值性质 */
  time?: TimeAgg;
  /**
   * 能不能跨维度相加。默认：发生额、时点值能加，比率不能加。
   * 结果表里已经算好的去重计数、同比等要标成 false：查询要把多行合成一行时不出数，并说明原因。
   */
  additive?: boolean;
  /** 比率指标：[分子指标, 分母指标]，两者分别汇总后再相除 */
  ratio?: [string, string];
  /** 公式指标：用 + - * / 和括号引用其他指标的 key，如 (amount - cost) / qty。先汇总再计算，所以合计也是对的 */
  expr?: string;
  /** number：自动换算成 万 / 亿；percent：百分比 */
  format?: 'number' | 'percent';
  /** 明细表里显示的小数位，默认 2 */
  decimals?: number;
  /** 单位 */
  unit?: string;
  /** 口径说明，给人和 AI 看 */
  desc?: string;
}

export interface Dataset {
  id: string;
  title: string;
  /** 数据集说明，选择数据集时显示 */
  desc?: string;
  /** 负责人，元数据变化时提示他 */
  owner?: string;
  /** StarRocks 中的表或视图，如 db.table。和 sql 二选一 */
  table?: string;
  /** SQL 数据集：一条 SELECT，只能用登记过的表，SELECT 列表里不能有子查询。查询时放进 FROM 再汇总 */
  sql?: string;
  /** DATE 类型的日期列，用来裁剪分区和按时间汇总 */
  dateField: string;
  /** DATETIME 类型的时间列（实时表）。有它才能按小时、分钟看 */
  timeField?: string;
  /** 时间的最小粒度，默认 day。按月算好的结果表写 month，就不能按日、按周看 */
  timeGrain?: 'day' | 'month';
  /** 表的粒度：除日期外哪几个维度确定一行（写维度 key）。不能相加的指标靠它判断能不能出数 */
  grain?: string[];
  /** 实时表：数据一直在进，默认看今天，看板可以自动刷新 */
  realtime?: boolean;
  /** 明细表的行主键 */
  rowKey?: { field: string; label: string };
  /** 点数字看明细时默认显示的字段（维度和指标的 key），不填显示前 12 个 */
  detail?: string[];
  /** 看数方式。each 各看各的：按每个人的权限过滤（默认，不用写）；same 大家看一样的：能打开看板的人看到的都一样。空间超管才能改 */
  view?: 'each' | 'same';
  /** 谁、哪天设成“大家看一样的”，保存时自动写 */
  viewBy?: string;
  viewAt?: string;
  dims: Record<string, DimDef>;
  measures: Record<string, MeasureDef>;
}

// ———————————————————— 看板配置 ————————————————————

export interface Range { from: string; to: string; preset?: PresetKey }
/**
 * 筛选条件。op 默认 in：
 * - in / not：取值在 / 不在 values 里；contains：文字包含 values 中任意一个
 * - range：数值在 min 和 max 之间（可只给一边）。field 是指标时，按汇总后的结果筛选
 * - tree：树形筛选，levels 是从上到下的维度，paths 是选中的节点，如 [['华东'], ['华南', '广东']]；选上级等于选它下面的全部
 */
export interface Filter {
  field: string;
  values: string[];
  op?: 'in' | 'not' | 'contains' | 'range' | 'tree';
  min?: number;
  max?: number;
  levels?: string[];
  paths?: string[][];
  /** 来自哪个查询控件；没有表示临时条件（AI 或跳转带来的），作用于所有有这个字段的组件 */
  control?: string;
}
export interface SortSpec { key: string; desc: boolean }
export type Row = Record<string, any>;

/** 组件页签：切换后覆盖组件的 dims / measures */
interface Variant { name: string; dims?: string[]; measures?: string[] }

/** 快速计算：share 占比（占合计）、cum 累计、rank 排名、yoy 同比、pop 环比、ytd 年累计、mtd 月累计、roll 近 N 期 */
export type CalcFn = 'share' | 'cum' | 'rank' | 'yoy' | 'pop' | 'ytd' | 'mtd' | 'roll';
/** m 省略表示组件的全部指标（占比、累计会跳过不能相加的指标）。n 只用于 roll：近几期，默认 3 */
export interface Calc { fn: CalcFn; m?: string; n?: number }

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
  /** 数值轴范围；right 是双轴图的右轴。不填自动 */
  axis?: { min?: number; max?: number; right?: { min?: number; max?: number } };
  /** 缩略轴：时间点或类别很多时，下方出现可拖动的范围条 */
  zoom?: boolean;
  /** 标出最大值和最小值 */
  marks?: boolean;
  /** 改显示名：字段 key → 这个组件里显示的名称 */
  names?: Record<string, string>;
  /** 外观：card 默认白卡片；plain 不要底色和标题；banner 通栏标题；note 提示条。后三种主要给文字组件用 */
  look?: 'card' | 'plain' | 'banner' | 'note';
}
export type StyleKey = 'labels' | 'legend' | 'smooth' | 'spread' | 'scroll' | 'ref' | 'colors' | 'rules' | 'axis' | 'zoom' | 'marks';

export interface WidgetDef {
  id: string;
  /** 组件类型，见 widgetTypes */
  type: string;
  title: string;
  /** 数据集 id，不填用看板的默认数据集 */
  dataset?: string;
  /** 放在哪个页签；看板有页签而这里不填时，放在页签上方的公共区，切换页签一直显示 */
  tab?: string;
  /**
   * 位置和大小。x、w 按 12 栅格（可以是 0.5 的倍数），y、h 是像素（8 的倍数），h 含标题。
   * 不填 x、y 时自动排：按组件顺序从左到右、放不下就换行。h 不填用这种组件的默认高度。
   */
  x?: number;
  y?: number;
  w: number;
  h?: number;
  dims?: string[];
  measures?: string[];
  /** 系列维度：堆积图、分组柱图、多线趋势图按它拆成多个系列 */
  series?: string;
  /** 交叉表的列维度 */
  cols?: string;
  /** 下钻路径，首项等于 dims[0] */
  drill?: string[];
  /** 点击后联动本看板其他组件 */
  link?: boolean;
  /** 点击后可带条件跳转到的看板 id */
  jump?: string;
  /** 点击后打开的外部页面，{字段} 会换成点中的取值，如 https://crm.example.com/c/{cust_id} */
  href?: string;
  /** 默认排序。类别按指标或维度，不填：时间和有固定顺序的维度按顺序，其他按第一个指标降序 */
  sort?: SortSpec;
  /** 只显示前 N 项 */
  top?: number;
  /** 和 top 一起用：其余项合并为“其他” */
  other?: boolean;
  /** 只作用于本组件的筛选，和看板条件同时生效 */
  filters?: Filter[];
  /** 本组件自己的时间范围，不跟随看板的日期控件，如固定看“近 12 个月” */
  range?: { preset: PresetKey } | { from: string; to: string };
  /** 默认时间粒度，不填按时间范围自动选 */
  grain?: Grain;
  /** 本组件里指标的多天合并方式，如 { equity: 'avg' } 看日均权益 */
  time?: Record<string, TimeAgg>;
  /** 提示信息：鼠标悬停时额外显示的指标（会一起查询） */
  tips?: string[];
  /** 快速计算 */
  calc?: Calc[];
  style?: WidgetStyle;
  /** 目标完成率、仪表盘：目标指标的 key（目标值在表里） */
  target?: string;
  /** 没有 target 时，目标 = 去年同期 × growth */
  growth?: number;
  /** 趋势图是否叠加去年同期，默认只有一个指标且不拆系列时叠加 */
  lastYear?: boolean;
  /** 组合图：画成线的指标，其余画成柱 */
  lines?: string[];
  /** 组合图：用右轴的指标 */
  right?: string[];
  /** 堆积图、面积图按 100% 显示 */
  percent?: boolean;
  horizontal?: boolean;
  /** 环图画成玫瑰图（半径表示大小） */
  rose?: boolean;
  /** 交叉表里显示数据条的指标 */
  bar?: string;
  /** 交叉表：每一层维度显示小计 */
  subtotal?: boolean;
  /** 交叉表：默认折叠到第几层（1 表示只显示第一层），可以展开 */
  collapse?: number;
  /** 表格：冻结前几列，默认冻结维度列 */
  freeze?: number;
  variants?: Variant[];
  /** 文字组件的内容，Markdown。{{指标}}、{{指标:yoy}}、{{指标:pop}}、{{日期}} 会换成实时数值 */
  text?: string;
  /** 网页组件的地址，只能是接入方允许的网站（settings.embedHosts） */
  url?: string;
}

/** 查询控件。写成字符串是简写：'date' 是日期区间，其余是维度的多选下拉 */
export interface Control {
  /** 看板内唯一；同一个看板里页签和看板的控件也不能重名 */
  id: string;
  kind: 'date' | 'select' | 'tree' | 'number' | 'text';
  /** 不填用字段的名称 */
  label?: string;
  /** 看板默认数据集里的字段。number 可以是指标，按汇总后的结果筛选；date 不用填 */
  field?: string;
  /** tree：从上到下的维度，如 ['area', 'province', 'city'] */
  levels?: string[];
  /** select：单选 */
  single?: boolean;
  /** date：按什么选，默认 day（任意区间） */
  grain?: 'day' | 'week' | 'month' | 'quarter' | 'year';
  /** 打开看板时的默认条件 */
  default?: { preset?: PresetKey; values?: string[]; min?: number; max?: number };
  /** 其他数据集里对应的字段：数据集 id → 字段；null 表示不影响用这个数据集的组件。没写的按同名字段对应 */
  map?: Record<string, string | null>;
  /** 只作用于这些组件 id，不填作用于所在范围（看板或页签）的全部组件 */
  only?: string[];
  /** 级联：可选的取值受哪个控件限制，如省份受区域限制 */
  parent?: string;
}

/** 看板页签。controls 是这个页签自己的查询条件，只作用于页签里的组件 */
export interface BoardTab { id: string; title: string; controls?: (string | Control)[] }

/** 图表配色，见 color.ts 的 PALETTES。custom 是系统设置里填的公司配色 */
export type PaletteKey = 'classic' | 'business' | 'fresh' | 'warm' | 'elegant' | 'wine' | 'soft' | 'custom';

export interface Dashboard {
  title: string;
  /** 看板说明 */
  desc?: string;
  /** 默认数据集 id。组件可以用别的数据集（widget.dataset） */
  dataset: string;
  /** 查询控件；不填用 settings.controls */
  controls?: (string | Control)[];
  /** 页签 */
  tabs?: BoardTab[];
  widgets: WidgetDef[];
  /** 画布：grid 自动对齐、不重叠（默认）；free 自由摆放，可以叠放，后面的组件在上层 */
  canvas?: 'grid' | 'free';
  /** 图表配色，不填用系统设置里的 */
  palette?: PaletteKey;
  /** 自动刷新间隔（秒），不填不自动刷新 */
  refresh?: number;
  /** “大家看一样的”数据集默认不能看明细、不能导出，空间超管按看板打开 */
  detail?: boolean;
  /** 手机上的显示：order 组件顺序（没列出的按位置排在后面），hidden 不显示的组件 */
  mobile?: { order?: string[]; hidden?: string[] };
}

/** 发布出去的看板：内容加上发布给哪些用户角色（管理控制台里的编号） */
export interface Published extends Dashboard { roles?: string[] }

/** 目录：一级文件夹，items 是看板 id，顺序即显示顺序。每个看板必须且只能在一个目录里 */
export interface MenuGroup { id: string; title: string; items: string[] }
/**
 * 整份配置。dashboards 是草稿（正在编辑的内容），published 是已发布的内容，看的人只看到已发布的。
 * 发布 = 把草稿复制到 published。没有编辑权限的人从服务端拿到的 dashboards 就是已发布的内容。
 */
export interface BIConfig {
  menu: MenuGroup[];
  dashboards: Record<string, Dashboard>;
  datasets: Record<string, Dataset>;
  published: Record<string, Published>;
  /** 系统设置里改过的项，没改的用默认值 */
  settings?: Partial<Settings>;
  /** 所在空间的设置。没有时（测试、离线演示）不限制能做什么 */
  space?: SpaceDoc;
}

/** 在一个空间里的角色：空间超管、搭建人、看报表的人。平台管理员另算，不属于任何空间 */
export type Role = 'owner' | 'builder' | 'viewer';
export interface SpaceMember { user: string; name: string; role: 'owner' | 'builder'; /** 搭建人能用的表。超管能用全部，不用写 */ tables?: string[] }
/** 空间设置。表的归属、负责人、级别、过滤方式不存，每次从数据平台读 */
export interface SpaceDoc {
  title: string;
  /** unified 统一空间，全平台一个；dept 部门空间 */
  kind: 'unified' | 'dept';
  desc?: string;
  /** 服务器上配好的空间账号的名字，不含密码 */
  account: string;
  /** 停用后成员进不来，看的人打不开，内容保留 */
  on: boolean;
  members: SpaceMember[];
  /** 数据平台推过来的表，at 是推送日期 */
  tables: { name: string; at: string }[];
  /** 给 AI 的说明，接在系统设置的业务说明后面 */
  notes?: string;
  /** 新建看板时的默认条件 */
  defaults?: { range?: PresetKey };
}

// ———————————————————— 配置文档与版本 ————————————————————
// 配置按文档存储和加锁，每个空间一套：目录（menu:main）、空间设置（space:main）、系统设置（settings:main，全平台一份）、每个看板的草稿（dashboard:id）和已发布内容（published:id）、每个数据集（dataset:id）。
// 每次保存，改动的文档版本号加一并留下历史；提交时带上修改所基于的版本（base），不一致就是冲突。

export type DocKind = 'menu' | 'dashboard' | 'dataset' | 'published' | 'settings' | 'space';
/** 文档键：`${kind}:${id}`，目录、空间设置、系统设置只有一份，id 固定为 main */
export type DocKey = string;
export interface DocChange { kind: DocKind; id: string; /** 新内容；null 表示删除 */ body: unknown | null; /** 修改所基于的版本，新建为 0 */ base: number }
/** 一次提交的说明，写进历史和操作审计 */
export interface CommitMeta { by: Actor; command: string; text: string }
/** 谁建的：决定搭建人能不能发布、下线、删除 */
export interface Creator { id: string; name: string }
/** 文档的最近一次修改 */
export interface DocMeta { version: number; by: string; actor: Actor; at: string; creator?: Creator }
export interface ConfigSnapshot {
  config: BIConfig;
  /** DocKey → 最近一次修改 */
  meta: Record<DocKey, DocMeta>;
  /** 全局修订号，每次提交加一 */
  revision: number;
  /** 这是哪个空间 */
  space?: string;
  /** 当前用户是不是平台管理员 */
  admin?: boolean;
}
export interface CommitResult { meta: Record<DocKey, DocMeta>; revision: number; /** 目录和别人刚提交的改动合在了一起，实际保存的和提交的不完全一样 */ merged?: boolean }
export interface VersionInfo extends DocMeta { text: string; deleted: boolean }
export interface DeletedDoc { kind: DocKind; id: string; title: string; version: number; by: string; at: string }
/** 快照：记下某一时刻所有文档的版本，可以整体回到这个状态 */
export interface Release { id: number; name: string; note: string; by: string; at: string; docs: Record<DocKey, number> }
/** 配置库推送的变更：别人（或 AI 服务）提交后，打开的页面据此同步 */
export interface ConfigEvent { revision: number; keys: DocKey[]; by: string; actor: Actor; text: string }

// ———————————————————— 取数接口 ————————————————————
// 产品只依赖这个接口。页面接查询服务（createHttpSource），
// 由查询服务按 Dataset 把结构化请求编译成 SQL，用当前用户身份查 StarRocks，权限由 SR 控制。

/** 查数来自哪里。服务端据此判断能不能看、用哪个账号、加什么条件 */
export interface Via {
  /** 哪个看板；问数结果页写“share-分享编号” */
  board?: string;
  /** 空间超管预览时，按自己的权限看，不看全部 */
  mine?: boolean;
}
export interface QueryRequest extends Via {
  dataset: string;
  dims: string[];
  measures: string[];
  range: Range;
  filters: Filter[];
  /** 对指标的筛选：先按 by 分组汇总，只留下满足 filters 的组。by 和 dims 不同时（如查合计）也只算留下的组 */
  having?: { by: string[]; filters: Filter[] };
  /** 指标的多天合并方式，覆盖数据集里的设置 */
  time?: Record<string, TimeAgg>;
  /** 实时表：只算每天这个时刻（HH:MM，含）之前的数据 */
  until?: string;
  sort?: SortSpec;
  limit?: number;
  /** 来自哪个组件，记进审计 */
  widget?: string;
  /** 最多接受多少毫秒前的缓存：点了刷新之后不能再给刷新之前的旧结果 */
  maxAge?: number;
}
export interface QueryResult {
  rows: Row[];
  sql?: string;
  /** 没有出数的指标和原因，如“去重客户数是按营业部、按日算好的，不能再加总” */
  notes?: Record<string, string>;
}
export interface DetailRequest extends QueryRequest { offset: number; limit: number }
export interface DetailResult { rows: Row[]; total: number; sql?: string }

/** 数据集的日期范围：表里日期列的最小值和最大值。当天的数据有没有跑完由数据平台负责，表里有什么就显示什么 */
export interface DateInfo {
  from: string;
  to: string;
  /** 实时表：最新一条数据的时间 YYYY-MM-DD HH:MM。和昨天比时只比到同一时刻 */
  time?: string;
}

/** 表的概要：找表时返回 */
export interface TableInfo {
  name: string;
  title?: string;
  desc?: string;
  /** authoritative 权威表；normal 普通；deprecated 不建议用 */
  status?: 'authoritative' | 'normal' | 'deprecated';
  /** 当前用户能不能查；不能查的可以申请（request_access） */
  access?: boolean;
  /** 负责人、所属部门、数据级别 */
  owner?: string; dept?: string; level?: string;
  /** 一行代表什么（文字说明） */
  grain?: string;
  /** 找表时，是表里的哪些字段、指标对上了 */
  matched?: string[];
  /** 数据网关暂时连不上，这是什么时候读到的说明（ISO 时间） */
  asOf?: string;
}
export interface Column {
  name: string;
  type: string;
  /** 数据网关登记的中文名 */
  label?: string;
  comment?: string;
  unit?: string;
  /** 枚举：编码和名称 */
  values?: { value: string; label?: string }[];
  synonyms?: string[];
  nature?: Nature;
  additive?: boolean;
  /** 平台字典编码 */
  dict?: string;
  masked?: boolean;
}
/** 表详情：来自数据网关登记的元数据，没有登记的退回表结构 */
export interface TableMeta extends TableInfo {
  /** 确定一行的列 */
  keys?: string[];
  dateField?: string;
  timeField?: string;
  /** 分区列：按它过滤才不会全表扫描 */
  partitions?: string[];
  freshness?: string;
  realtime?: boolean;
  columns: Column[];
  /** 表上登记的口径和参考 SQL，写 SQL 数据集时照着写 */
  metrics?: { name: string; desc?: string; unit?: string; sql?: string }[];
  joins?: { table: string; on: string; desc?: string }[];
  notes?: string[];
}
export interface Preview { columns: Column[]; rows: Row[]; sql: string; /** 保存前的提醒，如不能裁剪分区 */ warnings?: string[] }

/** 能看的一个值 */
export interface ScopeValue { value: string; /** 显示的名称 */ label: string; /** 来自哪里：用户角色、审批单 */ source?: string; /** 到期日 YYYY-MM-DD */ until?: string }
/** 一张表按哪个维度过滤、能看哪些值。values 为 'all' 表示全部，空数组表示一个都看不到；expired 是已经到期的 */
export interface ScopeRule { table: string; title?: string; dim: string; label: string; values: 'all' | ScopeValue[]; expired?: ScopeValue[] }
/** 当前生效的数据权限，给人和 AI 解释“为什么我看到的是这些数” */
export interface ScopeInfo {
  /** 怎么查：self 本人的 SR 账号；space 空间账号，看全部；rules 空间账号，按本人的权限加条件 */
  by: 'self' | 'space' | 'rules';
  account: string;
  /** 数据集的看数方式 */
  view: 'each' | 'same';
  rules: ScopeRule[];
  tables: { name: string; title?: string; owner?: string }[];
  /** 有一种过滤字段一个值都没有，所以是 0 行 */
  zero?: boolean;
  /** 被脱敏的字段 */
  masked?: string[];
  /** 一句话说明：为什么看到的是这些数、为什么是 0 行 */
  summary?: string;
  /** 不出数的原因 */
  error?: string;
  /** 申请权限的入口 */
  applyUrl?: string;
}

/** 申请看一张表，或者多看一些行 */
export interface AccessRequest {
  table: string;
  /** 用途，审批人据此判断 */
  purpose: string;
  /** 要多少天，0 是长期 */
  days: number;
  /** 申请多看一些行时：按哪个维度、要哪些值 */
  dim?: string;
  values?: string[];
}
export interface AccessResult {
  /** pending 已提交，等审批；not_needed 已经有这个权限 */
  status: 'pending' | 'not_needed';
  message: string;
  id?: string;
  /** 谁来审批 */
  approver?: string;
  url?: string;
}

/** 取数层。只有前四个是必须的；其余给建数据集和权限说明用，没有时相应的命令会提示不支持 */
export interface DataSource {
  /** 数据集有数据的日期范围 */
  dateRange(dataset: string, via?: Via): Promise<DateInfo>;
  /** 维度的全部取值（用于筛选下拉和校验）。within：只要这些条件下有的取值（级联） */
  values(dataset: string, field: string, within?: Filter[], via?: Via): Promise<string[]>;
  /** signal：不要结果了（页面关了、条件变了），查询服务据此停掉还在跑的查询 */
  query(req: QueryRequest, signal?: AbortSignal): Promise<QueryResult>;
  /** 明细查询，服务端分页 */
  detail(req: DetailRequest, signal?: AbortSignal): Promise<DetailResult>;
  /** 树形筛选：各级取值的组合，如 [['华东', '浙江'], …] */
  tree?(dataset: string, levels: string[], via?: Via): Promise<string[][]>;
  /** 按名称、含义找表 */
  tables?(q: string): Promise<TableInfo[]>;
  /** 表详情 */
  table?(name: string): Promise<TableMeta>;
  /** 保存前看前几行；dataset 是还没保存的定义，也可以只给 table 或 sql */
  preview?(o: { table?: string; sql?: string; dataset?: Dataset }, limit?: number): Promise<Preview>;
  /** 数据集当前生效的权限 */
  scope?(dataset: string, via?: Via): Promise<ScopeInfo>;
  /** 申请数据权限 */
  requestAccess?(r: AccessRequest): Promise<AccessResult>;
}

// ———————————————————— 存储与接入方信息 ————————————————————

/** 主题：auto 跟随系统 */
export type ThemeMode = 'auto' | 'light' | 'dark';
export const THEME_MODES: ThemeMode[] = ['auto', 'light', 'dark'];
/** 个人偏好：每个用户一份，存在服务端 */
export interface Prefs { favorites: string[]; theme?: ThemeMode }

/**
 * 配置库：看板、目录、数据集的持久化和版本管理。
 * 浏览器里用 createHttpStore 连配置服务；服务端（@anbi/server）直接连数据库；测试用 createMemoryStore。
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
  /** 生成分享链接。expiresDays 为 null 时按 30 天。不支持分享的实现可以不提供 */
  createShare?(body: ShareBody, expiresDays: number | null): Promise<ShareLink>;
  /** 记录浏览器里的操作（打开看板、导出），服务端写进审计。失败不影响使用 */
  track?(e: TrackEvent): void;
  /** 空间、成员、发布对象、权限检查。没有时（测试、离线演示）相应的命令会提示不支持 */
  spaces?: SpaceService;
}

// ———————————————————— 空间、用户角色、权限检查 ————————————————————

/** 空间列表里的一行 */
export interface SpaceInfo {
  id: string; title: string; kind: SpaceDoc['kind']; desc?: string; on: boolean;
  /** 当前用户在里面的角色；平台管理员看全部空间时，不是成员的没有 */
  role?: Role;
  /** 下面这些只有平台管理员看得到 */
  account?: string; source?: string; owners?: Person[]; members?: number; boards?: number; published?: number;
}
/** 平台管理员建空间、改空间时能改的 */
export interface SpacePatch { title?: string; kind?: SpaceDoc['kind']; desc?: string; account?: string; on?: boolean; owners?: Person[] }
/** 服务器上配好的空间账号，和它连的数据来源 */
export interface SpaceAccount { name: string; source: string }
export interface Person { user: string; name: string; dept?: string }
/** 用户角色：在管理控制台配，发布时选 */
export interface UserRole { id: string; name: string; dept?: string; /** 人数；读不到时没有 */ people?: number; /** 这个角色一般能看到什么 */ sees?: string }
/** 空间里的表，除了 at 都来自数据平台 */
export interface SpaceTable {
  name: string; at: string; title?: string; dept?: string; owner?: string; level?: string;
  /** 怎么过滤：按哪些字段；open 登记为不用过滤；none 没有登记，“各看各的”查不出数 */
  filter: { by: string; label: string }[] | 'open' | 'none';
  /** 敏感字段个数 */
  sensitive?: number;
  /** 问的那个人自己的 SR 账号能不能查；查不到时没有 */
  usable?: boolean;
}
export interface CheckNote { text: string; how: string }
/** 发布前检查：errors 拦住发布，warnings 不拦 */
export interface PublishCheck {
  errors: CheckNote[]; warnings: CheckNote[];
  /** 选中的角色一共多少人（去重）；读不到时没有 */
  people?: number;
  /** 有“大家看一样的”、但表登记了要过滤时，发布前要确认的话 */
  confirm?: string;
}
/** 改看数方式之前看影响：哪些表要过滤、哪些已发布的看板马上变、多少人 */
export interface ViewImpact { filtered: { table: string; labels: string[] }[]; unregistered: string[]; boards: { id: string; title: string; roles: string[] }[]; people?: number }
export interface AccessStep { key: 'who' | 'board' | 'data' | 'account' | 'scope' | 'guard' | 'run'; title: string; ok: boolean; text: string; more?: string[] }
/** 权限检查：按查数时的七步走一遍，只算，不查数 */
export interface AccessCheck {
  person: Person; board: string; dataset: string;
  /** yes 能看到；zero 能打开，0 行；no 看不到数 */
  result: 'yes' | 'zero' | 'no';
  steps: AccessStep[];
  /** 他看到的那句话 */
  said: string;
  account?: string;
  /** 发给 SR 的 SQL，marks 是加进去的条件的位置 */
  sql?: string; marks?: [number, number][];
  rules: ScopeRule[];
  /** 他在这个空间能打开的看板，和来自哪个用户角色 */
  boards: { id: string; title: string; roles: string[] }[];
}
export interface AccessLog {
  id: string; at: string; user: string; name?: string; space?: string;
  /** 打开、查数、导出、分享、权限检查 */
  action: string; board?: string; title?: string; widget?: string; dataset?: string;
  account?: string;
  /** 当时能看的范围，一句话 */
  scope?: string; ms?: number; rows?: number; cached?: boolean; error?: string;
}
export interface LogQuery { user?: string; board?: string; action?: string; before?: string; limit?: number; /** 平台管理员看全部空间的 */ all?: boolean }
export interface SpaceService {
  /** 能进的空间；平台管理员看到全部 */
  list(): Promise<SpaceInfo[]>;
  accounts(): Promise<SpaceAccount[]>;
  /** 新建（create）或修改空间 */
  save(id: string, patch: SpacePatch, create?: boolean): Promise<SpaceInfo>;
  /** 空间里的表；user 是要看哪个人的 SR 账号能不能查 */
  tables(user?: string): Promise<{ tables: SpaceTable[]; /** 登记信息读不到时，这是什么时候读到的 */ asOf?: string }>;
  /** 用户角色：部门空间只有本部门的 */
  roles(): Promise<UserRole[]>;
  /** 按姓名、工号找人 */
  people(q: string): Promise<Person[]>;
  publishCheck(board: string, roles: string[]): Promise<PublishCheck>;
  viewImpact(dataset: string): Promise<ViewImpact>;
  accessCheck(user: string, board: string, dataset?: string): Promise<AccessCheck>;
  log(q: LogQuery): Promise<{ items: AccessLog[]; more: boolean }>;
}
export interface TrackEvent { type: 'open' | 'export'; board: string; widget?: string; format?: string; /** 导出了多少行 */ rows?: number }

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
  /** 其他日期控件的条件 */
  ranges?: Record<string, Range>;
  /** 打开时停在哪个页签 */
  tab?: string;
  filters: Filter[];
}
export interface Share extends ShareBody { id: string; by: string; at: string; expiresAt: string }
export interface ShareLink { id: string; url: string; expiresAt: string }
/** 打开分享链接时服务端返回的内容：分享本身，以及渲染要用的看板和数据集定义 */
export interface OpenedShare { share: Share; dashboard: Dashboard; datasets: Record<string, Dataset>; settings?: Partial<Settings>; /** 在哪个空间 */ space?: string }

export interface User { id: string; name: string }

/** 系统设置：管理员改了马上对所有人生效。每一项的说明、默认值、取值范围见 settings.ts */
export interface Settings {
  brand: string; theme: ThemeMode; trendColor: 'cn' | 'intl'; accent: string; palette: PaletteKey; colors: string[]; watermark: string;
  defaultRange: PresetKey; controls: string[];
  embedHosts: string[]; frameHosts: string[]; applyUrl: string;
  exportLimit: number; shareDays: number;
  aiNotes: string; aiModel: string;
  /** 平台管理员的工号 */
  admins: string[];
  queryTimeout: number; queryConcurrency: number; queryPerUser: number; cacheMinutes: number; rateLimit: number; sessionHours: number; logDays: number;
  /** 规则名 → 算多严重，off 不查。没写的按默认 */
  checks: Record<string, 'error' | 'warn' | 'tip' | 'off'>;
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
  /** 趋势图是否显示去年同期 */
  lastYear?: boolean;
  /** 交叉表展开 / 收起的节点：路径 → 是否展开 */
  open?: Record<string, boolean>;
}
/** range：点的是时间（如 6 月的柱子）时，其他组件只看这段时间 */
interface LinkState { widget: string; field: string; value: string; filters: Filter[]; range?: Range }
/** rows：点数字看明细 */
export type DialogMode = 'data' | 'sql' | 'enlarge' | 'rows';
/**
 * edit：编辑模式，显示草稿和新建、修改、移动、删除等入口；关掉后看到的是已发布的内容。
 * preview：在编辑模式里预览，按电脑或手机的样子显示草稿，不显示编辑入口。
 */
export interface Layout { sidebar: boolean; assistant: boolean; fullscreen: boolean; edit: boolean; preview: false | 'desktop' | 'phone' }

export interface State {
  dash: string;
  /** 当前页签 id，没有页签时为空 */
  tab: string;
  /** 看板的主日期条件 */
  range: Range;
  /** 其他日期控件（页签自己的日期、第二个日期控件）的条件：控件 id → 区间 */
  ranges: Record<string, Range>;
  filters: Filter[];
  link: LinkState | null;
  widgets: Record<string, ViewState>;
  back: { dash: string; tab: string; range: Range; ranges: Record<string, Range>; filters: Filter[] } | null;
  /** filters、range：看明细（rows）时点中的那一格 */
  dialog: { widget: string; mode: DialogMode; filters?: Filter[]; range?: Range; sort?: SortSpec } | null;
  /** 编辑时选中的组件。AI 也看得到，“把这个改成……”指的就是它们 */
  selected: string[];
  layout: Layout;
  favorites: string[];
  /** 空间超管预览时按自己的权限看，不看全部 */
  mine: boolean;
  /** 自己选过的主题；没选过时用系统设置里的默认主题 */
  theme?: ThemeMode;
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
  /** 去年同期的值 */
  prev?: boolean;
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
  /** 还没过完的那一期（时间轴上的取值）：图上画成虚线或浅色，避免误以为下跌 */
  partial?: string;
  /** 指标卡只看一天时，迷你走势画的是这段时间 */
  recent?: Range;
  /** 环比、同比和哪段时间比 */
  compare?: { pop?: Range; yoy?: Range };
  /** 文字组件：替换好数值的内容；网页组件：地址 */
  text?: string;
  /** 需要告诉看的人的话，如某个指标不能相加所以没有出数 */
  notes?: string[];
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
export type EngineEvent = 'page' | 'query' | 'widget' | 'dialog' | 'chrome' | 'edited' | 'log' | 'error' | 'synced' | 'saving' | 'space';
export type Listener = (type: EngineEvent, detail?: any) => void;

/** 点数字看明细时的那一格，以及要看的字段、排序：导出这些明细行用 */
export interface RowsQuery { filters?: Filter[]; range?: Range; fields?: string[]; sort?: SortSpec }
/** 导出的结果：文件名、导出的行数、没有导全或有组件没导出来时的说明 */
export interface ExportResult { file: string; rows?: number; note?: string }
/** 界面层提供的能力，内核通过它触发下载等浏览器操作 */
export interface Host {
  /** 导出一个组件。给了 rows 时导出的是它背后的明细行（csv、xlsx），不是组件自己的数据 */
  save(widget: WidgetDef, format: 'csv' | 'xlsx' | 'png', rows?: RowsQuery): Promise<ExportResult | void>;
  /** 导出整个看板：xlsx 每个组件一个工作表；pdf 排好版后打开浏览器的打印窗口，由浏览器存成 PDF。portrait 为 true 时纸张竖放 */
  saveBoard(format: 'xlsx' | 'pdf', o?: { portrait?: boolean }): Promise<ExportResult | void>;
}
