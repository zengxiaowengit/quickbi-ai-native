# ANBI

轻量的 BI 展示端：看板、图表、筛选、联动、下钻、跳转、导出，交互和版式参照 Quick BI。数据和行列权限都在 StarRocks（SR）上，本系统只负责展示，不做数据权限判断。界面上人能做的每一件事，AI 都能通过同一批命令来做。

文档：

- **从 0 开始**（本地运行、接自己的环境、页面助手接模型、MCP / Agent 平台 / 自己的 Agent 接入、嵌入、上线）：[docs/GETTING-STARTED.md](docs/GETTING-STARTED.md)
- 设计细节、接口、数据库表、部署：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 产品形态（看板、嵌入、AI 工具结果组件、外部 Agent 问数、消息推送、大屏、报告）：[docs/PRODUCT-FORMS.md](docs/PRODUCT-FORMS.md)
- 接入示例和使用说明：[examples/sales-demo/README.md](examples/sales-demo/README.md)

## 架构与设计

### 设计原则

1. **一切操作都是命令，人和 AI 用同一套**。点按钮、改筛选、建看板、改组件、建数据集、回滚版本，最后都执行 `engine.run(命令, 参数, 谁)`。45 条命令（读取 13、视图 13、编辑 19）导出成工具，页面里的助手、MCP、REST 接口用的都是它们。人和 AI 能做的事完全一样，走同一套校验，进同一份历史，历史里记着是人还是 AI 改的。
2. **配置即数据，改完即生效**。目录、看板、数据集都是配置库里的 JSON 文档，每次修改生成一个新版本。没有“开发—发布”环节：人在界面上、AI 通过接口改完，所有打开的页面实时更新。历史版本、回收站、发布标签负责兜底。
3. **只做展示，数据和权限交给 SR**。前端从不发 SQL，只发结构化请求（数据集、维度、指标、时间、筛选）。服务端按数据集白名单生成 SQL，以当前用户的身份在 SR 执行，行列权限由 SR 生效。
4. **产品和接入方分开**。`packages/*` 是产品，定义接口和默认实现；配置库用哪个数据库、怎么查 SR、当前用户是谁、模型走哪个网关，由接入方提供。`examples/sales-demo` 是一个接入方，用户使用和配置的示例都在这里。

### 分层

```
浏览器
  @anbi/react    外框、查看界面、编辑界面、12 种组件的渲染（ECharts 图表 + HTML 组件）
  @anbi/ai       助手面板、模型适配器（OpenAI 兼容 / Claude）
  @anbi/core     Engine：命令 · 校验 · 取数 · 撤销（浏览器和 Node 共用）
        │  HTTP：读写配置、结构化查询            ▲  SSE：别人和 AI 的修改
        ▼                                         │
服务端 @anbi/server（Node）
  createApi          /config  /data  /tools  /mcp  /prefs  /shares
  createRepo         配置库：文档 · 版本 · 发布标签 · 审计          → SQLite / MySQL
  createDataService  数据集白名单 → SQL → 以当前用户身份执行         → StarRocks
  createSessions     每个 AI 会话一个无界面的 Engine
  createAsk          服务端问数：我们的 AI 查数作答，结果页给链接
        ▲
        │  MCP（Streamable HTTP）/ REST 命令接口
外部 AI：MCP 客户端、Agent 平台、自己写的智能体、脚本、手机 App（问数）
```

| 包 | 职责 | 依赖 |
|---|---|---|
| `@anbi/core` | 类型、`Engine`、内置命令、组件类型（取数和校验）、配置校验、SQL 生成、请求校验、配置库和数据源的浏览器端实现、给 AI 的规则说明 `AI_GUIDE` | 无 |
| `@anbi/react` | `<Anbi>` 外框、查看和编辑界面、组件渲染器、主题和配色、导出 | core、React 19、ECharts 6 |
| `@anbi/ai` | `Agent` 接口、命令转工具 `engineToolset`、`<Assistant>` 面板；模型适配器 `@anbi/ai/openai`（OpenAI 兼容：通义千问、DeepSeek、GLM、Kimi、vLLM、Ollama、多数模型网关）和 `@anbi/ai/claude` | core、react；OpenAI 兼容适配器不依赖 SDK，Claude 适配器另依赖 Anthropic SDK |
| `@anbi/server` | 配置库（SQLite / MySQL）、HTTP 接口、SSE 推送、查询服务、AI 会话、MCP 服务端、分享链接、服务端问数 | core、ai、Node 内置模块 |

### 主要流程

**看一张图**

1. 打开看板后，引擎按组件定义（不含样式）和当前条件（时间、筛选、联动、下钻、页签）给每个组件算出取数键。键变了才重新取数，所以只改样式不会重新查询。
2. 组件类型的 `data(c)` 决定查什么。例如趋势图查本期和去年同期按日 / 周 / 月的值，排行榜查前 N 项再算同比。查询经 `DataSource` 发到 `/api/data/query`。
3. 服务端按数据集白名单校验请求、生成 SQL，调用接入方的 `execute(sql, user)` 在 SR 上执行。
4. 组件类型把结果整理成 `WidgetData`（列定义 + 行），快速计算列、提示信息列都在里面。
5. 渲染器把它画出来：柱图、堆积柱图、环图、趋势图、面积图、散点图、热力图生成 ECharts 配置，和尺寸有关的部分（滚动条、标签宽度、格子大小）按实际宽高计算；指标卡、排行榜、目标完成率、交叉表、明细表是 HTML 组件。“查看数据”和导出 CSV 用的是同一份 `WidgetData`。

**改一个组件**（人点按钮和 AI 调工具走的是同一条路）

1. `engine.run('update_widget', { widget, patch }, 'user' | 'ai')`：按 JSON Schema 校验参数 → 检查编辑权限 → 在配置副本上合并修改 → `checkConfig` 校验整份配置 → 生效，记一条撤销记录。出错时报错信息里带可用的取值（“没有维度 x。可用：area、province…”），AI 可以据此自己改正。
2. 后台把变了的文档连同它基于的版本号提交给配置库。服务端再校验一次，并按版本号做乐观锁：别人先改了同一个看板就拒绝，提示是谁改的。
3. 提交成功得到新的修订号，通过 SSE 推给其他打开的页面。它们载入新配置，提示谁改了什么，并高亮变化的组件。

**AI 接进来**

- **页面里的助手**：工具就是当前页面引擎的命令。AI 改的条件、联动、配置直接出现在用户眼前，可以整轮撤销。组件菜单里的“AI 解读”、联动后的“让 AI 分析”把当前看板的上下文交给助手。
- **外部智能体**：通过 MCP（`/api/mcp`）或 REST（`/api/tools/<命令>`）连进来；Agent 平台导入 `/api/openapi.json`，自己写的 Agent 用 `/api/tools?format=openai|anthropic` 拿到现成的工具定义。服务端给每个会话开一个无界面的引擎，有自己的当前看板和条件，直接读写配置库，改完所有人的页面实时更新。没有编辑权限的用户只拿到查看类工具。页面左下角“AI 接入”给出这些地址和一键复制的命令。
- **页面助手接模型**：不绑定哪一家。OpenAI 兼容接口（通义千问、DeepSeek、智谱 GLM、Kimi、vLLM / Ollama 私有部署、公司模型网关）和 Anthropic 接口（Claude）都能接。浏览器请求本系统的 `/api/llm`，服务端加上 Key 转发给上游。只需要在服务端设 `ANBI_LLM_URL`、`ANBI_LLM_MODEL`，前端不用重新打包，浏览器里没有 Key。
- **手机 App、别的系统问数**：调 MCP 的 `ask`（或 `POST /api/tools/ask`），由我们的 AI 在服务端只读地查数作答，返回结论和结果页链接；结果页可以直接打开，也可以用 iframe 嵌进去。追问带上 `conversation`。
- 建看板的顺序、选图、布局、版本操作这些规则写在 `AI_GUIDE` 里，页面助手的系统提示词和 MCP 的 `instructions` 共用一份。

### 关键设计

| 方面 | 做法 |
|---|---|
| 配置模型 | 三种文档：`menu:main`（目录）、`dashboard:<id>`（看板：数据集、查询控件、组件）、`dataset:<id>`（语义层：物理表、日期列、维度、指标）。各自有版本号，改一个看板只提交这一个文档，两个人改不同的看板互不影响 |
| 数据集 | 维度、指标用语义名，`column` 指向物理列；指标支持 sum、count 和比率（分子、分母先分别汇总再相除，小计和总计都对）；日 / 周 / 月三个时间维度由日期列自动生成 |
| 组件 | 12 种：指标卡、趋势、面积、柱状、堆积、环图、排行、散点、热力、目标完成率、交叉表、明细。组件类型（取数、校验）在 core，渲染器在 react，两边按类型名注册，可以各自扩展。组件定义上可以加显示设置 `style`、快速计算 `calc`（占比、累计、排名、同比、环比）、组件级筛选、前 N 项加“其他”、提示信息 |
| 修改的合并规则 | `update_widget` 只改传入的属性，`null` 表示删除；`style` 按设置项合并，数组整体替换。组件编辑器、显示设置菜单和 AI 共用这一套 |
| 版本管理 | 每个文档的每个版本都保留（谁改的、人还是 AI、哪条命令）；删除的进回收站；发布标签记下所有文档当时的版本号，可以整体回退；每次提交写一条审计 |
| 外观 | 深浅色主题是 `.anbi` 上的一组 CSS 变量，图表从变量读颜色，深色有一组单独校验过的取值；同一个看板里同一个指标、同一个维度取值颜色一致，筛选后不变；手机布局按容器宽度生效，嵌进别的系统也一样 |
| 边界情况 | 没数据、只有一条、全是 0、有负数、类别很多、名称很长、时间上有缺口……每种图表都有明确的默认表现，测试逐项检查（10 个数据场景 × 15 个组件） |
| StarRocks | 不用 PREPARE / EXECUTE 和 PIVOT（这两种写法不会应用 Ranger 的行过滤和脱敏）；连接池不用 `COM_CHANGE_USER` 切换用户；查询缓存的键包含用户 |

### 扩展点

接入方要提供或可以替换的部分：

| 扩展什么 | 怎么做 |
|---|---|
| 配置库 | `createRepo(openSqlite(file))` 或 `createRepo(mysqlDb(pool))`；也可以自己实现 `SqlDb` |
| 取数 | `createDataService(repo, { execute: (sql, user) => ... })`，以当前用户身份查 SR；也可以自己实现 `DataSource` |
| 登录用户和权限 | `createApi({ auth, authorize })`：`auth` 把请求换成用户；`authorize` 只管能不能改配置、能不能用 AI 接口 |
| 模型 | 服务端 `createApi({ llm: { protocol: 'openai' \| 'anthropic', upstream, apiKey, model } })` 转发模型请求；页面用 `@anbi/ai/openai` 或 `@anbi/ai/claude`，别的接口格式自己实现 `Agent` |
| 组件类型和命令 | `createEngine({ widgetTypes, commands })` + `registerRenderer`；服务端 `createRepo`、`createApi` 传同一份，校验才一致。新命令自动出现在工具列表和 MCP 里 |
| 外观 | 覆盖 `.anbi` 上的 CSS 变量；`<Anbi theme>` 固定主题 |

### 产品形态

同一份组件定义可以放进不同的地方：BI 看板、嵌入业务系统、AI 工具调用的结果、外部 Agent 的问数回答、消息推送、大屏、报告。能运行页面的地方显示交互组件，不能的地方显示文字和表格，再加一个打开看板的链接，不出图片。开放取数和指标服务由数据中台提供，本系统和中台对接。详见 [docs/PRODUCT-FORMS.md](docs/PRODUCT-FORMS.md)。

## 目录

```
packages/core      @anbi/core    引擎、命令、组件取数、配置校验、SQL 生成、请求校验（纯 TS，浏览器和 Node 通用）
packages/react     @anbi/react   界面：查看、编辑（目录、看板、组件编辑器、数据集、版本与发布）（React 19 + ECharts 6）
packages/ai        @anbi/ai      AI：工具导出、助手面板、模型适配器（openai 兼容 / claude）
packages/server    @anbi/server  配置库（SQLite / MySQL）、HTTP 接口、SSE、查询服务、MCP 服务端
examples/sales-demo                接入示例：示例服务端、出厂配置、模拟数仓、演示用户、演示助手
docs/                              设计文档
```

从这几个文件读起：

| 文件 | 内容 |
|---|---|
| `packages/core/src/engine.ts` | 引擎：状态、`run`、取数、撤销、和配置库的同步 |
| `packages/core/src/commands.ts` | 全部内置命令（参数 Schema、说明、执行） |
| `packages/core/src/widgets.ts` | 12 种组件类型的取数和校验 |
| `packages/core/src/sql.ts`、`validate-request.ts` | 结构化请求的校验和 SQL 生成 |
| `packages/react/src/widgets/charts.ts`、`html.tsx`、`palette.ts` | 图表配置、HTML 组件、看板统一配色 |
| `packages/server/src/repo.ts`、`api.ts`、`data.ts`、`mcp.ts`、`sessions.ts` | 配置库、HTTP 接口、查询服务、MCP、AI 会话 |

## 常用命令

```bash
pnpm install
pnpm dev          # 开发服务器（页面 + 接口）http://localhost:5181
pnpm build        # 打包页面和服务端
pnpm start        # 运行打包结果 http://localhost:8080
pnpm typecheck    # tsc 严格模式
pnpm test         # vitest
pnpm check        # typecheck + test
```

页面助手接真模型：`ANBI_LLM_URL=<模型接口地址> ANBI_LLM_MODEL=<模型名> pnpm dev`（如通义千问 `https://dashscope.aliyuncs.com/compatible-mode/v1` + `qwen-plus`），或者写进 `examples/sales-demo/.env.local`（见 `.env.example`）。

环境：Node 24、pnpm 10、TypeScript 7、Vite 8、Vitest 5。

## 当前状态（2026-12-17）

已完成，并在无头 Chrome 里检查过：

- **展示**：12 种组件（指标卡、趋势、面积、柱状、堆积、饼图、排行、散点、热力、目标、交叉表、明细）；查询栏、联动、下钻、跳转与返回、页签、时间粒度、排序分页、查看数据 / SQL、放大、全屏、收藏；浅色和深色主题（跟随系统或用户自选，按用户保存；接入方可以固定），同一个看板里同一个指标、同一个维度取值的颜色一致；手机布局（字号和间距收紧，查询条件收进“筛选”，指标卡一行三个，图表按比例压低）。
- **显示设置和快速计算**：数据标签、图例、平滑、辅助线、固定颜色、数值格式、条件格式、提示信息里的附加字段、组件说明；占比、累计、排名、同比、环比，前 N 项加“其他”，组件级筛选。
- **编辑界面**：编辑模式下可以新建 / 重命名 / 排序 / 删除目录，新建 / 设置 / 复制 / 移动 / 删除看板；组件编辑器（数据、样式、交互、JSON，实时预览）；从 SR 表读字段建数据集；版本历史、和当前对比、恢复、回收站、发布标签；检查看板。没有编辑权限的用户只能看。
- **导出和打印**：组件导出 Excel（真数字、真日期、合并表头、小计可收起）、CSV、图片；整张看板导出一个 Excel（每个组件一个工作表，第一页写明条件、数据截至、导出人），或排成 A4 打印 / 存成 PDF（横竖可选，全部页签，长表格分页重复表头）。可以关掉导出、设行数上限和水印，每次导出都记录。
- **文字和网页**：Markdown 说明（可以带指标数值），通栏标题、提示条、无底色几种外观；网页只能嵌入允许的网站。
- **命令**：45 条（读取 13、视图 13、编辑 19），导出为工具；参数按 JSON Schema 校验，配置按整体规则校验，出错时说明可用的取值。
- **配置库**：按文档分别存版本（目录、每个看板、每个数据集）；乐观锁防止覆盖别人的修改；服务端提交时再校验一次；SSE 把别人的修改实时推到打开的页面；历史版本、回收站、发布标签、审计；SQLite 和 MySQL 两种实现。
- **服务端**：HTTP 接口（认证、授权钩子由接入方实现），查询服务（数据集白名单生成 SQL，以当前用户身份在 SR 执行），MCP 服务端（Streamable HTTP），REST 命令接口；请求体大小限制、Origin 校验、正常退出。
- **分享和嵌入**：看板、单个组件、问数结果都能生成链接，分享时选有效期（不设为永久）；链接只存定义和条件，打开时按打开人的身份实时查；结果页在手机上是手机布局，能筛选、联动、下钻；嵌入模式（`embed=1`）去掉顶栏并把内容高度告诉宿主页面。
- **AI 和看板联动**：组件菜单“AI 解读”、联动后“让 AI 分析”（看板 → AI）；AI 用命令改条件、联动、改配置（AI → 看板）；别人或 AI 的修改实时载入，提示是谁改的，并高亮变化的组件。
- **AI**：页面里的助手面板（不绑定模型厂商：OpenAI 兼容适配器接通义千问、DeepSeek、GLM、私有部署和公司网关，Claude 适配器接 Claude；流式输出、按顺序执行工具；服务端转发模型请求，浏览器不放 Key；不接模型时用演示助手）；外部智能体通过 MCP 连上来搭建和调试看板，修改实时出现在所有人的页面上；Agent 平台导入 OpenAPI，自己的 Agent 直接拿函数调用格式的工具定义；服务端问数（MCP 的 `ask`），手机 App 和别的系统不用自己接模型；页面上“AI 接入”一键复制接入命令。
- **测试** 296 个，全部通过：SQL 生成与转义、请求校验、所有组件取数、合计与比率口径、命令与撤销、快速计算、配置校验、保存冲突和实时同步、配置库（冲突、校验、历史、回收站、发布、并发提交、重开数据库）、HTTP 接口（401 / 403 / 404 / 409 / 413 / 422）、MCP 完整流程（建看板、检查、回滚、只读用户、Origin 校验）、REST 命令接口、工具定义的几种格式和 OpenAPI 文档、页面助手的模型转发（OpenAI 兼容和 Anthropic 两种格式，Key 只在服务端、流式原样返回、拒绝跨站请求）、AI 接入面板给出的命令、分享（浏览器和 AI 生成链接、服务端重新校验、看板删除后 404、过期 410、分享页的配置和条件）、服务端问数（MCP 和 REST 的 ask、只读工具、追问保留上下文、别人的对话 403、链接有效期）、改名前旧表自动迁移、AI 工具循环（两种适配器：参数分片拼接、错误回传、拦截和截断时退回本轮）、演示助手（含新数据集上的解读、分析和联动）、样式表检查（编辑界面的样式不影响查看界面）、深浅色主题（两处深色变量一致、热力图文字对比度、主题偏好的保存和校验）、看板统一配色，以及边界场景：10 个数据场景 × 15 个组件逐个渲染（ECharts 服务端渲染 + react-dom/server），再逐项检查各图表在边界上的默认表现（见架构文档“边界情况的默认表现”）。

还没做：

- 接真实环境：用 `mysqlDb` 接配置库，`createDataService({ execute: starrocks({ connect }) })` 以当前用户身份查 StarRocks（`starrocks()` 只用假连接测过，还没连过真实 SR，需要另装 `mysql2`），`auth` 接登录态。注意 [StarRocks 注意事项](docs/ARCHITECTURE.md#starrocks-注意事项)。
- 多实例部署时的变更广播（消息队列或轮询修订号）。
- 审批流：目前编辑权限内的修改立即生效，靠版本历史和发布标签兜底。
- 用真实模型做评测：用典型问题和建看板任务检查回答和工具调用。
- 计算字段、维度分组、季度 / 年粒度；ECharts 按图表类型拆包；交叉表、明细表的虚拟滚动。
