# ANBI 架构说明

ANBI 是替代现有 BI 的看板产品，只做可视化：看板搭建、数据接入、查看分析。数据和行列权限在 StarRocks，加工和就绪由数据平台负责，看板菜单权限在管理控制台。

三条设计原则：

1. **一切操作都是命令**。点按钮、改筛选、建看板、发布，最后都是 `engine.run(命令, 参数, 谁)`。同一批命令导出成工具，页面助手和 MCP 都用它。人和 AI 走同一套校验，进同一份历史。
2. **配置是数据，不是代码**。目录、看板、数据集都是配置库里带版本的 JSON 文档。改的是草稿，发布后看的人才看到，不需要上线。
3. **产品和接入方分开**。`packages/*` 定义接口和默认实现；用哪个库、怎么登录、连哪个模型由接入方拼装，生产环境的拼装在 `examples/sales-demo/server/production.ts`。

## 分层

```
浏览器                                              服务端（Node）
┌──────────────────────────────────┐      ┌──────────────────────────────────────────┐
│ @anbi/react  看板 · 编辑 · 导出     │ HTTP │ @anbi/server                               │
│ @anbi/ai     页面助手              │◀────▶│  配置库   文档 · 版本 · 发布 · 审计              │──▶ MySQL / SQLite
│ @anbi/core   引擎                  │ SSE  │  查询服务  校验 → SQL → 以本人账号执行            │──▶ StarRocks
└──────────────────────────────────┘      │  元数据   表说明、口径、编码                    │──▶ 数据网关、平台字典
                                          │  登录、菜单权限、访问记录、监控                  │──▶ 公司 IAM、管理控制台
      AI 客户端、Agent 平台、脚本 ──MCP / REST──▶│  AI 会话  每个会话一个没有界面的引擎               │
                                          └──────────────────────────────────────────┘
```

| 包 | 内容 | 依赖 |
|---|---|---|
| `@anbi/core` | 引擎、76 条命令、21 种组件的取数和校验、口径计算、SQL 生成、排版、检查规则、给 AI 的规则 `AI_GUIDE` | 无 |
| `@anbi/react` | `<Anbi>`：看板、查询条件、编辑界面、组件渲染、导出 | core、React、ECharts |
| `@anbi/ai` | `<Assistant>` 面板、`Agent` 接口、OpenAI 兼容和 Claude 两个适配器 | core、react；Claude 适配器另用 Anthropic SDK |
| `@anbi/server` | 配置库、HTTP 接口、查询、对接、MCP、分享、问数、监控 | core、ai、Node 自带模块 |

浏览器先加载外框、指标卡和表格，图表库、编辑面板、导出随后或用到时再加载。系统升级后没刷新的页面要不到旧文件时，提示刷新。

## 引擎和命令

- **状态分两份**：`engine.conf` 是配置（目录、草稿、已发布的看板、数据集）；`engine.state` 是查看状态（当前看板、条件、联动、下钻、排序），不保存。
- **命令分三类**：读取 23 条、查看 18 条、编辑 35 条。只对界面有意义的 8 条（`ui: true`，如切主题、导出）不给服务端的 AI。
- **执行**：按参数格式校验 → 检查权限 → 在配置副本上改 → 整体校验 → 生效，记一条可撤销的修改。报错写清楚可用的取值，如“没有维度 x。可用：area、province…”，AI 能自己改对。
- **级别**：删除、发布、整体回退等标为危险，AI 只有在用户明确要求时才用。
- **给模型的工具清单**：68 条里用得少的 34 条合成一个 `run_command`，清单从 2.8 万字符减到 1.8 万；结果写成省字数的样子，太长时截断并说明怎么取剩下的。清单里不放字段名，内容稳定，能命中提示词缓存。
- **规则说明**：`AI_GUIDE` 由页面助手和 MCP 共用；`skills/anbi-report/` 讲得更细，按步骤读。测试会核对里面提到的命令、参数、组件都真实存在。

## 配置库与版本管理

### 文档

| 文档键 | 内容 |
|---|---|
| `menu:main` | 目录：文件夹和里面的看板 |
| `dashboard:<id>` | 看板草稿 |
| `published:<id>` | 看板已发布的内容。发布就是把草稿复制过来 |
| `dataset:<id>` | 数据集：表或 SQL、日期列、维度、指标 |
| `settings:main` | 系统设置里改过的项，没改的用默认值 |

每个文档各有版本号，改一个看板只提交这一个文档，两个人改不同的看板互不影响。看板和目录的编号是随机的，两个人同时新建不会撞。没有编辑权限的人从服务端只拿到已发布的看板。

### 保存、冲突和同步

- 修改先在页面上生效，后台把变了的文档连同它基于的版本号交给配置库。连续的修改合并成一次提交。
- 有人先改了同一个看板就拒绝（409），载入最新内容，提示是谁改的。目录例外：几个人同时加看板、挪位置会自动合并。
- 服务端提交时再完整校验一次（422），不信任浏览器。
- 提交成功后通过 SSE 推给其他打开的页面：正在看草稿的直接更新，看线上的提示草稿有改动。涉及这些文档的撤销记录作废，免得撤掉别人的修改。
- 断网或服务出错时修改留在页面上，15 秒后自动重试，关页面前提醒。

### 历史和回退

- **每次修改**都留一版：谁、人还是 AI、改了什么。可以和现在对比，恢复到任意一版。
- **发布记录**：每次发布的内容和说明，可以换回以前发布的版本。
- **回收站**：删掉的看板、数据集，恢复后是删除前的样子。
- **全部快照**：给此刻的全部看板、数据集和目录记一个名字，改坏了整体回到那时。系统设置不在里面，单独恢复。
- 恢复本身也是一次修改，可以撤销。每次提交同时写一条审计。

### 系统设置

管理员在目录底部的“系统设置”里改，或让 AI 用 `update_settings` 改。改了马上对所有人生效，不用重启，也不用发版；和看板一样有历史，能撤销、能恢复。

| 分组 | 能设什么 |
|---|---|
| 外观 | 产品名、默认主题、涨跌颜色、主题色、图表配色、公司配色、水印 |
| 看板默认 | 默认时间、默认查询条件 |
| 链接和嵌入 | 看板里能打开的网站、能嵌入看板的网站、数据权限申请地址 |
| 分享和导出 | 一次最多导出多少行、分享链接最长有效几天 |
| AI | 业务说明、模型 |
| 查询和运行 | 查询超时、并发、每人并发、结果保留多久、每人每分钟请求数、登录保持多久、访问记录留多久 |
| 检查规则 | 每条规则算多严重、查不查 |

- 每一项的名称、说明、默认值、取值范围只写在 `core/src/settings.ts`。校验、命令参数、设置界面都从这里来，加一项只改这一处，再在用到的地方读。
- 服务端每次用时取 `repo.settings()`，不在启动时记住。别的副本改了，最多 2 秒跟上。
- 图表配色内置七套，写在 `core/src/color.ts` 的 `PALETTES`。浅色、深色各 8 个颜色，相邻的在红绿色盲下也分得开，加深后的细线也不撞色，都由 `core/test/color.test.ts` 检查。
- 主题色和公司配色只填浅色的，深色由 `color.ts` 换算，保证文字和图形看得清。
- 连接地址、账号、密钥不放这里：登录的人都读得到这份设置。它们在环境变量里。
- 能进页面的网站写在浏览器的安全策略里，页面打开时就定了：新加网站后，已经打开的页面要刷新一次。

### 数据库表

`createRepo(db)` 启动时自动建表；DBA 手工建表时用 `node dist-server/main.js schema mysql` 导出语句，再把 `ANBI_MIGRATE` 设为 `off`。

| 表 | 内容 |
|---|---|
| `anbi_doc` | 每个文档的当前版本：`kind, id, version, body(JSON；NULL 表示已删除), user_id, user_name, actor, at` |
| `anbi_doc_version` | 每个文档的全部历史版本，外加 `text`（修改说明）和 `revision` |
| `anbi_commit` | 每次提交一行：全局修订号、用户、`actor`、命令、说明、涉及的文档——也是操作审计 |
| `anbi_release` | 全部快照：名称、说明、创建人、时间、`docs`（文档 → 版本号） |
| `anbi_pref` | 个人偏好（收藏、主题） |
| `anbi_share` | 分享链接：`id`（随机 16 位）、`body`（看板 / 组件引用或问数结果的组件定义，加分享时的条件）、分享人、时间、`expires_at`（空为永久） |
| `anbi_state` | 库自身的状态，以及多个副本之间“谁来做这件事”的约定 |
| `anbi_login`、`anbi_session` | 正在进行的登录（十分钟内用一次）；登录会话，只存会话号的哈希，令牌加密保存 |
| `anbi_ai_session` | AI 会话（MCP、命令接口、问数）：当前看板和条件、撤销记录、对话 |
| `anbi_access_log` | 访问记录：谁、什么时候、打开 / 查询 / 导出 / 登录，用哪个账号查的 |
| `anbi_menu_item` | 看板登记到公司菜单的进度 |

提交在一个事务里完成：逐个 `SELECT` 当前版本比对 `base` → 套用改动后 `checkConfig` → `UPDATE ... WHERE version = base`（或 `INSERT`）→ 写历史 → 写提交记录。数据库访问只用到参数化的 `SELECT / INSERT / UPDATE` 和事务（`SqlDb` 接口），自带两种实现：

- `openSqlite(file)`：Node 内置 `node:sqlite`，WAL 模式，开发、测试和单机部署。
- `mysqlDb(pool)`：传入 `mysql2/promise` 的连接池，生产环境用，可以多副本。

**多副本**：副本之间不直接通信，都以配置库为准。每个副本每 2 秒看一次修订号，有新的提交就载入并推给自己连着的页面；登录会话、AI 会话都存在库里，请求落到哪个副本都能接着做；同一个 AI 会话同时只在一个副本上执行（带期限的占用，副本突然退出后别的副本能接手）。库断开时继续展示内存里的配置，不能修改。

`ConfigStore` 是引擎和配置库之间的接口：浏览器用 `createHttpStore({ baseUrl })`，服务端按人过滤后的实现是 `userStore`（`view.ts`），测试和离线演示用 `createMemoryStore(seed)`。三者语义一致（乐观锁、校验、历史、回收站、发布、订阅）。

## 服务端（@anbi/server）

```ts
const repo = await createRepo(mysqlDb(pool));             // 或 openSqlite('/data/anbi.db')
const { settings } = repo;                                 // 现在生效的系统设置，每次用时取
const sr = createStarRocks({ fe: ['fe1:9030', 'fe2:9030'], connect: mysql.createConnection, service, platform, settings });
const data = createDataService(repo, { execute: sr.execute, meta, dict, scope, settings });   // 见“对接数据平台”
const api = createApi({
  repo, data,
  auth: req => userFromSession(req),                        // 返回 null → 401
  authorize: (user, action) => action === 'ai' || isEditor(user),  // 谁能做什么，见“权限”
  visible: menu.visible,                                    // 可选：能看哪些看板
  llm: { protocol: 'openai', upstream: 'https://llm-gateway.example.com/v1', apiKey: process.env.LLM_KEY, model: 'qwen-plus' },  // 可选：页面助手的模型转发，也用于服务端问数
  pageUrl: 'https://bi.example.com/'                        // 可选：分享链接的页面地址，默认是接口地址的上一级
});
const http = await serve({ api, settings, root: '/app/dist', port: 8080 });  // 页面、接口、安全头、优雅退出
```

完整的生产拼装在 `examples/sales-demo/server/production.ts`：MySQL、StarRocks、公司 IAM、菜单、访问记录、健康检查都从环境变量接上。

- **接口**（挂在 `/api` 下）：

| 路由 | 用途 |
|---|---|
| `GET /health`、`GET /ready`、`GET /metrics` | 进程活着没有；能不能接请求；运行指标（见“健康检查和指标”） |
| `GET /me` | 当前用户、能做什么（编辑、发布、导出、设公共账号、AI、管理）、退出登录的地址 |
| `GET /auth/login`、`/auth/callback`、`/auth/logout` | 页面登录（配置了 `login` 时） |
| `GET /config`、`POST /config/commit` | 配置快照；提交改动（乐观锁 409、校验 422、无权限 403） |
| `GET /config/history`、`/config/version`、`/config/deleted`、`GET|POST /config/releases`、`/config/audit` | 历史、某个版本、回收站、全部快照、审计 |
| `GET /config/events` | SSE 变更推送（每 25 秒心跳，登录过期就断开）。标签页切到后台时断开，切回来重连并补上错过的修改，不占浏览器的连接数 |
| `POST /track`、`GET /access-log` | 页面上报打开和导出；查访问记录 |
| `GET|PUT /prefs` | 个人偏好：`{ favorites, theme? }`，`theme` 只能是 `auto` / `light` / `dark` |
| `POST /data/<接口>` | 查询服务（见下） |
| `GET /lineage` | 血缘：表和字段用在哪些数据集、看板、图上（见“对接数据平台”）。没有编辑权限的只看到已发布的 |
| `GET /tools`、`POST /tools/<命令>` | 给脚本 / 智能体用的 REST 命令接口；会话头 `x-anbi-session`，同一会话保留查看状态。`GET /tools?format=openai|anthropic` 直接给出两种函数调用的工具格式，返回里的 `guide` 是规则说明 `AI_GUIDE` |
| `GET /openapi.json` | 同一批命令的 OpenAPI 3.0 文档（每条命令一个 `POST /tools/<命令>`，说明里带 `AI_GUIDE`），Agent 平台从 URL 导入。地址按 `X-Forwarded-Host` / `X-Forwarded-Proto` 和挂载前缀推算，`publicUrl` 可以固定 |
| `POST /mcp`、`GET /mcp`、`DELETE /mcp` | MCP（Streamable HTTP，JSON 响应）；`GET` 是清单变化的事件流 |
| `POST /shares`、`GET /shares/<id>` | 建分享链接（`{ body, expiresDays }`，服务端按当前配置重新校验）；打开分享（看板、组件、数据集已删除时 404，过期 410） |
| `POST /tools/ask` | 服务端问数（配置了 `llm` 时才有，MCP 里是 `ask` 工具），见“AI 接入” |
| `POST /llm/chat/completions`、`POST /llm/v1/messages` | 页面助手的模型转发（配置了 `llm` 时，按 `protocol` 只开其中一个：openai 转到 `<upstream>/chat/completions`，Key 以 `Authorization: Bearer` 发送；anthropic 转到 `<upstream>/v1/messages`，Key 以 `x-api-key` 发送）：请求体原样转给上游，流式结果原样返回；需要 `ai` 权限，只接受同源请求，上游连不上时返回 502 |

- 请求体上限 2 MB（413），JSON 错误 400，未知路由 404，请求太频繁 429（带 `Retry-After`）。服务内部错误只给一个编号，原因由 `onError` 写进日志，按编号能查到。
- 会改东西的请求要能看出来自本站：浏览器带的 `Origin` 是本站或 `allowedOrigins` 里的站点；用 Cookie 登录又看不出来源的一律拒绝。

### 登录

- **页面**：`createOidc` 走公司 IAM 的授权码流程（带 PKCE、state、nonce）。登录后的会话存在库里，浏览器只拿到一个会话号（HttpOnly、SameSite=Lax、Secure），库里只有它的哈希；IAM 给的令牌用会话号加密保存。页面打开时没登录就跳去登录，回来还是原来的地址；用着用着过期时，页面上方提示重新登录，没保存的修改还在。
- **AI 平台、手机应用**：`bearerAuth` 校验 `Authorization: Bearer` 里的 RS256 令牌（签名、签发方、受众、有效期），公钥直接给或从 JWKS 取，换了密钥会自动重新取。
- `combineAuth(...)` 把几种方式合起来。都要换成同一个用户名：它就是 StarRocks 账号，也是菜单里的账号。

### 权限

| 管什么 | 在哪里定 |
|---|---|
| 能看哪些数据（行、列） | StarRocks。查询账号只有两种：登录人自己的账号，或公共账号（看板的 `access` 设成 `menu` 时） |
| 能看哪些看板 | 公司的菜单。`createApi({ visible })` 返回能看的看板，`null` 表示全部 |
| 能做什么操作 | `createApi({ authorize })`：`edit` 改配置，`publish` 发布，`export` 导出，`shared-account` 把看板设成用公共账号查数，`ai` 用 AI 接口，`admin` 看全部访问记录。返回 `undefined` 时：`publish`、`shared-account` 跟着 `edit` 走，`export` 允许 |

- 看板权限在每个入口都查：配置、历史、回收站、查数、分享、AI 工具和 MCP 会话、变更推送。只能看一部分的人提交目录时，看不到的看板留在原处，不会被删掉。
- 分享链接只用来定位：打开分享的看板要有它的菜单权限；问数结果页登录了就能打开，数据按打开人自己的账号查。
- `createMenuAccess(repo, source)` 对接菜单：结果按人缓存 5 分钟；菜单服务连不上时沿用 30 分钟内的结果，再久就提示稍后再试，不放行。看板新建、改名、移动、发布、删除后在后台登记到菜单，失败了自动重试，不影响保存；登记好之前只有创建人看得到。`httpMenu` 是管理控制台的实现，接口地址、菜单编码、签名方式**待确认**。

### 访问记录

`createAudit` 记录谁在什么时候打开了哪个看板、执行了什么查询、导出了多少行、登录和退出，以及打开人和实际查数的账号（自己的账号还是公共账号）。批量写库，写不进去不影响使用；默认留 180 天。管理员看全部，能编辑的人只看得到自己有权限的看板，看不到 SQL。

### 健康检查和指标

- `/health` 只说明进程活着，给“要不要重启”用。
- `/ready` 检查配置库、StarRocks、菜单服务，给“要不要分流量”用。启动后还没连通过算不可用（503）；连通过以后再断只算降级（200，`degraded`），因为配置和缓存里的数据还能看。准备退出时返回 503。
- `/metrics` 是 Prometheus 文本：请求数和耗时、查询数和耗时（成功、失败、取消分开）、StarRocks 上正在执行和排队的查询数、连不上的 FE 数、缓存命中、错误、限流、在线页面数、待写的访问记录。
- 这三个地址在根路径和 `/api` 下都有。直接连到副本上才给细节，经过代理来的 `/ready` 只给结论，`/metrics` 要服务令牌。

### 给公司其他系统的令牌

`parseServiceTokens` 解析固定令牌，每个只能读指定的几个接口：`/lineage`（中台拉取数据血缘）、`/access-log`、`/metrics`。它不代表任何人，不能查数、不能改东西。

### 查询服务

前端从不发送 SQL，只发送结构化请求。`createDataService` 的处理步骤：

1. 从配置库读数据集定义（随配置变更自动失效），所以界面上或由 AI 新建、修改数据集后立即可查。
2. 用 `validateQuery` / `validateDetail` 按数据集白名单校验请求，限制行数（默认 5000 行，到了上限会在 `notes` 里说明）。
3. 决定用谁的账号：默认是打开人自己的；“只按菜单”（`access: 'menu'`）的已发布看板用公共账号，并且只能查这个看板用到的字段。
4. 编码和名称互换：条件里的名称换成编码再查，结果里的编码换回名称。名称来自平台字典（`dims.dict`）或数据集里登记的枚举（`dims.codes`）；字典读不到时先显示编码并说明。
5. 用 `toSql` 等生成 SQL，汇总、去重、比率的分子分母全部由 StarRocks 算，服务端不对明细做聚合。字段名只取自数据集定义，取值经过转义。
6. 同样的查询共用一次执行；同时发来、只有指标不同的合并成一条；页面关了、条件变了就取消。结果缓存 5 分钟（实时数据集 10 秒），缓存键包含账号。

| 路径 | 请求 | 返回 |
|---|---|---|
| `/date-range` | `{ dataset, board? }` | `{ from, to, time? }`。`to` 是日期列的最大值，实时表带 `time`（到分钟）。表有没有跑完由数据平台负责，这里有什么显示什么 |
| `/values`、`/tree` | `{ dataset, field, within?, board? }`、`{ dataset, levels, board? }` | 下拉取值、树形取值。只扫最近一年 |
| `/query` | `{ dataset, dims, measures, range, filters, having?, time?, sort?, limit?, board?, widget? }` | `{ rows, sql?, notes? }`。`notes` 说明哪个指标为什么不出数 |
| `/detail` | 同上 + `{ offset, limit }` | `{ rows, total, sql? }` |
| `/scope` | `{ dataset, board? }` | 用谁的账号查、按什么过滤、能看哪些值、为什么是 0 行 |
| `/access` | `{ table, purpose, days, dim?, values? }` | 提交数据权限申请 |
| `/tables`、`/table`、`/preview` | `{ q }`、`{ name }`、`{ table? \| sql? \| dataset? }` | 建数据集用：找表、表详情、预览。需要编辑权限 |

### 口径怎么算

- **先合并同一天的多行，再合并多天**。`agg`（求和、去重、最大……）管前一步，`time`（合计、日均、期末……）管后一步；数值性质 `nature` 决定默认值：发生额相加，时点值（余额、权益）取期末最后一个有数据的日子，不会把每天的余额加起来。
- **比率用分子、分母两个指标写公式**（`ratio` 或 `expr`），先汇总再相除，小计、总计、换维度都对。
- **去重人数在底表上算**：`agg: 'distinct'`。列是 BITMAP / HLL 时自动用 `BITMAP_UNION_COUNT` / `HLL_UNION_AGG`。
- **表里算好的比率、去重数**（`nature: 'rate'`、`additive: false`）只在查询粒度和表的粒度（`grain`）一致时原样显示；要把多行合成一行时显示“—”并说明原因，不给错的数。
- `examples/sales-demo/test/truth.test.ts` 用随机组合的条件、维度、指标和逐行计算的结果对数。

### 对接数据平台

| 接什么 | 用哪个 | 说明 |
|---|---|---|
| StarRocks | `createStarRocks` | 多个 FE 轮换；服务账号登录后 `EXECUTE AS` 切到本人账号（切不过去就不查，绝不退回服务账号）；排队（全部 16、每人 4）、超时、取消；报错换成人能看懂的话。`ping()`、`stats()` 给健康检查和监控用。每条 SQL 前有注释 `/* anbi qid=… board=… widget=… dataset=… user=… use=… */`，在 StarRocks 审计日志里能对上 |
| 数据网关（问数 MCP） | `createGatewayMeta` | 找表、表和字段说明、登记的口径、权限申请。`as: 'user'`（默认）用当前用户的令牌，能标出他有没有权限；`as: 'service'` 用 ANBI 自己的令牌，只读说明。断了用上次读到的，并标出是哪天的 |
| 平台字典 | `createHttpDict` | 应用签名（HMAC-SHA256）。本地留一份，每天同步，平台断了用本地的。接口定稿后如果路径不同，传 `path` |
| 数据范围说明 | `createScopeSource` | 读行策略（`authz_scope.v_row_policy`、`authz_rule.v_row_rule`、`v_row_dim`）和本人的权限值（`user_data_scope`、`scope_all*` 角色）。只做说明，过滤由 StarRocks 完成 |

- **选表建数据集**（`draft_dataset`）：给一张表或一条 SELECT，按登记的说明自动写好维度、指标、中文名、单位、数值性质、粒度、编码、上下级；算好的比率如果同表有分子分母就改成公式。拿不准的判断写进 `notes`，人核对后再保存。
- **血缘**：`GET /lineage?table=&column=&dataset=`（命令 `list_lineage`）给出 表和字段 → 数据集（负责人）→ 看板（是否发布）→ 图、查询条件，结构带版本号（`version: 1`），供中台评估“改这张表影响谁”。中台用服务令牌来拉（见“给公司其他系统的令牌”），登录的人只看得到自己有权限的看板。SQL 数据集里确定不了是哪一列的，`column` 为 null。
- 表或列不见了：报错说清是哪个数据集的哪个字段、用到哪一列、找谁。

### StarRocks 注意事项

以下问题会让权限失效，接入时必须避开。

- **不要用服务端预编译（PREPARE / EXECUTE）**。[#78176](https://github.com/StarRocks/starrocks/issues/78176)：通过 PREPARE / EXECUTE 执行的语句不会应用 Ranger 的行过滤和列脱敏。所以 `toSql` 直接生成转义后的字面量。JDBC 不要开 `useServerPrepStmts`。
- **不要用 PIVOT 语法**。[#78174](https://github.com/StarRocks/starrocks/issues/78174)：PIVOT 里的表同样不会应用行过滤和脱敏。交叉表由前端拼列，SQL 里只有 GROUP BY。修复 PR [#86846](https://github.com/StarRocks/starrocks/pull/86846) 合并前，不要改成用 PIVOT。
- **SELECT 列表里不要写子查询**。[#82969](https://github.com/StarRocks/starrocks/issues/82969)：会绕过行策略和脱敏。生成的 SQL 不这样写，SQL 数据集保存时检查，写了不让保存。
- **连接池不要用 `COM_CHANGE_USER` 切换用户**。[#81876](https://github.com/StarRocks/starrocks/issues/81876)：切换失败时服务端仍返回 OK，连接里还是上一个用户。可以按用户分连接池，或者用服务账号连接后执行 `EXECUTE AS <用户> WITH NO REVERT`（需要 IMPERSONATE 权限）。`WITH NO REVERT` 之后该连接不能切回原账号，用完要关闭，不能放回连接池。
- **缓存键要包含用户**。查询服务如果有结果缓存，缓存键必须包含 SR 用户。否则一个人的查询结果会被另一个人看到。

## 看板和组件

### 组件

21 种，类型定义（查什么、能配什么、怎么校验）在 `core/src/widgets.ts`，画法在 `react/src/widgets/`，两边按类型名对应。

| 类别 | 组件 |
|---|---|
| 指标 | 指标卡、仪表盘 |
| 趋势 | 趋势图、面积图 |
| 比较 | 柱图（横向、分组）、组合图（双轴）、排行榜、漏斗图、目标完成率 |
| 构成 | 堆积柱图、环图（玫瑰图）、矩形树图、瀑布图 |
| 关系 | 散点图、雷达图、桑基图、热力图 |
| 表格 | 交叉表（小计、折叠、冻结列、数据条）、明细表 |
| 内容 | 文字（可以带实时指标）、网页 |

能配什么（每种组件支持哪些由类型定义声明，不支持的会被拒绝并说明可用的）：

| 属性 | 作用 |
|---|---|
| `dims`、`measures`、`series`、`cols` | 维度、指标、拆成几组、交叉表的列 |
| `calc` | 快速计算：占比、累计、排名、同比、环比、年累计、月累计、近 N 期 |
| `filters`、`range` | 只看一部分数据、固定的时间范围 |
| `sort`、`top`、`other` | 排序、前 N 项、其余合并成“其他” |
| `time` | 指标在这个组件里怎么合并多天，如看日均权益 |
| `drill`、`link`、`jump`、`href` | 点击后下钻、联动、跳到别的看板、打开外部页面 |
| `variants` | 组件里切换几组指标或维度 |
| `tips` | 鼠标提示里多显示的指标 |
| `style` | 只影响显示，改了不重新取数：标签、图例、辅助线、坐标轴、条件格式、数值格式、显示名、颜色、说明、外观 |

计算规则：

- 快速计算在取回汇总结果之后做。占比的分母是同样条件下的合计，也按本人权限查。
- “其他”等于合计减去前 N 项；比率按分子分母重算。
- 同比和去年同期比；环比在从月初、季初、年初开始的区间里和上期同样的天数比，其他区间和紧挨着的前一段比。比率的变化写成百分点（pp）。
- 改组件时只传要改的属性，`null` 表示去掉；`style` 逐项合并，数组整体替换。界面和 AI 共用 `patchWidget`。

### 摆放

- 横向 12 格（可以半格），纵向按像素（8 的倍数）。自动对齐的画布不重叠，拖动时别的组件让开；自由画布可以叠放，有置前置后。
- 新组件按类型取宽度，一行有空位就正好补满，高度和旁边对齐。拖进来、点一下添加、AI 不写位置时都是这个规则（`fitGap`）。
- 新组件和新看板的默认写法是同一份（`templates.ts` 的 `starter`、`fromTemplate`），按数据集的字段挑合适的维度和指标，挑不出时说明原因。
- 手机上按宽度自动换成单列，可以单独调顺序、隐藏组件。按容器宽度判断，嵌在别的系统里也生效。
- 颜色按看板统一：同一个指标、同一个取值在所有图里颜色一样，筛选后不变。看板可以选一套配色（`palette`），不选就用系统设置的；涨跌、提醒这些有固定含义的颜色不跟着变。红涨绿跌，可以改成相反。

### 查询条件

- 五种：日期、下拉、树形、数值、文字。放在整个看板或某个页签上，可以只管某几个图。
- 改完点“查询”才生效。级联的下级只列上级选中范围里的取值。
- 看板里有几个数据集时，同名字段自动对应，不同名的在条件设置里指定；对不上的图会说明这个条件不起作用。

### 时间轴

- 粒度按时间范围自动选：45 天以内按日，半年以内按周，再长按月；有时间列的表看一天时按小时。看的人可以切换，只列画得出走势（至少两个点）的粒度。
- 没有数据的时间点留空，不跳过、不当成 0。**周末从来没有数据的表**按交易日处理，不在周末断开，环比和上一个有数据的日子比。
- 只选了一天时，走势图和指标卡的小走势画到这天为止的 30 天，并标出“近 30 天”。
- 最后一期没过完时画成虚线并注明。

### 边界情况

原则：数据少不撑满，数据多不挤成一团，画不出来说明原因。

| 情况 | 表现 |
|---|---|
| 没有数据 | 写“没有数据”，带上这个组件自己的筛选；数据范围没分配时说明是权限原因 |
| 指标不能合并多行 | 显示“—”并说明原因 |
| 类别很多 | 出现滚动条，名称从中间省略，悬停看全名 |
| 环图有 0 或负数 | 只画正数，注明有几项没画 |
| 全是 0 | 注明“都是 0” |
| 没有去年同期 | 不画同期线，同比写“—” |
| 散点少于 3 个 | 不分象限、不画平均线 |
| 变化小到显示为 0.0 | 不标涨跌 |

`packages/react/test/scenarios.ts` 有 10 套这样的数据，每种组件都真正画出来检查。也可以在浏览器里看：`pnpm dev` 后打开 http://localhost:5181/test/gallery.html 。

### 发布前检查

`check_dashboard` 逐个运行组件，规则在 `core/src/check.ts`：取数失败、没有数据、百分比多乘了 100、同名指标口径不同、网页或链接打不开、跳转的看板没发布、右边留空、标题放不下等。能自动改的给“修复”（`fix_dashboard`）。有错误时发布按钮变红，要再确认一次。

### 导出

代码在 `react/src/export/`，用到时才加载，文件都是自己写的，没有第三方库。

- Excel：真数字、真日期、合并表头、可折叠的小计；整张看板一个文件，第一页写明条件、数据截至、导出人。
- 打印和 PDF：按纸张重新排版，表格分页重复表头，图表用矢量重画。看板里按 ⌘P 或 Ctrl+P 直接用它。
- 图片固定用浅色。水印默认是“导出人 时间”。单次最多 5 万行。每次导出都进访问记录。

## AI 接入

### 外部智能体：MCP

系统跑起来之后，任何支持 MCP 的客户端都可以直接连上来查数、建看板、调试、回滚，改完立即对所有人生效：

```bash
claude mcp add --transport http anbi http://<部署地址>/api/mcp --header "Authorization: Bearer <令牌>"
```

- 对外的名称是系统设置里的产品名。实现了 `initialize`（协议版本协商，`instructions` 是 `AI_GUIDE` 加系统设置里的业务说明，分配 `Mcp-Session-Id`）、`tools/list`（分页）、`tools/call`、`prompts`（做一张报表、检查一张报表、核对数字）、`resources`（组件说明、数据集说明、看板定义）、`ping`；`GET /mcp` 是事件流，工具有变化时通知客户端。支持协议版本 2025-11-25、2025-06-18、2025-03-26。
- 工具就是引擎命令（去掉 `ui` 命令；没有编辑权限的用户只拿到查看类工具），名称后标明只读、修改还是危险，带 `readOnlyHint`、`destructiveHint`、`idempotentHint`。
- 修改类工具和 `open_dashboard` 的结果带 `board: { id, title, status, url }`。没发布的给草稿链接 `?draft=1#<看板 id>`，有编辑权限的人打开就能看草稿。
- 每个 MCP 会话在服务端有一个无界面引擎（`createSessions`）：有自己的当前看板和条件，配置直接读写配置库。状态存在库里，落到哪个副本都能接着做；同一会话的调用排队执行；修改类调用等到写进配置库才返回，保存冲突作为错误返回给 AI（“XX 刚被谁修改过”），它重新读取后再改。会话空闲 2 小时作废。
- 浏览器发起的请求校验 `Origin`（默认只允许同源，`allowedOrigins` 可配置），防 DNS 重绑定。
- 典型流程（`AI_GUIDE` 和技能里写明了）：弄清问题 → `list_datasets`、`describe_data` 找数据 → 出设计稿给人确认 → `create_dashboard` → `check_dashboard`、`fix_dashboard` → `reconcile` 核对数字 → 交草稿链接，由人决定发布。

### 服务端问数：ask

手机 App 和别的系统不想自己接模型时，问题交给我们答：MCP 的 `ask` 工具，或 `POST /api/tools/ask`（配置了 `llm` 才提供）。

- 参数 `{ question, conversation?, expires_days?, timeout_seconds? }`，返回 `{ text, conversation, turn, basis, shares: [{ title, url, embed, expires_at }] }`；`basis` 是回答依据的每次查询（数据集、指标、条件）。MCP 里 `text` 放在 `content`，整个对象放在 `structuredContent`。
- 服务端为每个对话开一个只读、无界面的会话引擎（`ask:<对话 id>`），工具只有查看类命令和 `share`；用和页面助手同一个适配器（按 `llm.protocol` 动态加载），系统提示词是 `AI_GUIDE` + `ASK_PROMPT` + 系统设置里的业务说明。
- `ASK_PROMPT` 要求：先查数再下结论；已有看板或组件能回答时分享它，否则用 1–4 个组件生成结果页；结论用纯文本，最后一行给出链接。
- 对话属于发起人，别人传同一个 `conversation` 返回 403；一天内都能接着问，对话太长时之前的只带文字；同一对话的提问排队，超时返回 504，客户端断开或取消时立刻停下。
- 数据按提问人的身份查，和页面上一样受 StarRocks 权限控制。

### 分享和嵌入

`share` 命令（read 类，只读用户和 AI 都能用）把三种东西变成链接：整个看板（带当前条件）、单个组件（`widget`）、问数结果（`charts` + `dataset` + `text`）。

- 链接只存定义和条件，不存数据：打开时按打开人的身份实时查。看板和组件的分享引用看板本身，看板改了跟着变。
- `expires_days`（1–3650）设有效期，不传为永久；系统设置了上限时按上限。返回 `{ id, title, url, embed, expires_at }`；`url` 是页面地址加 `?s=<id>`，`embed` 是 iframe 代码（地址加 `embed=1`）。
- 页面打开 `?s=` 时：`openShare` 取分享，`shareConfig` 转成只有一个看板的配置，引擎只读、不显示目录和助手；`<Anbi share={{ text, expiresAt, embed, open }}>` 在标题下显示结论和有效期。
- `embed=1` 时不显示顶栏，内容高度变化时向父页面发 `postMessage({ type: 'anbi:height', height })`。被别的网站嵌入，要先在系统设置里加上那个网站。
- 界面入口：看板标题栏和组件菜单的“分享”，弹窗里选有效期，复制链接或嵌入代码。

### REST、Agent 平台

脚本和不支持 MCP 的智能体可以用 REST：`POST /api/tools/query_data`，请求体就是命令参数，返回 `{ result }`。自己写的 Agent 用 `GET /api/tools?format=openai`（或 `anthropic`）拿到现成的工具定义和 `guide`；Agent 平台导入 `/api/openapi.json`。

`<Anbi connect={{ api: './api', header?, name? }}>` 时目录底部出现“AI 接入”：按当前地址给出 MCP 地址、Claude Code 命令、`.mcp.json`、OpenAPI 地址、问数（`ask: true` 时）和 REST 示例，一键复制（`connectSnippets` 也可以单独用）。外部 AI 没有浏览器里的登录态，接口要认证时由接入方用 `header` 把认证头写进这些命令。仓库根目录的 `.mcp.json` 指向本地开发服务，支持项目级 MCP 配置的客户端（如 Claude Code）打开仓库即可连上。

### 页面里的助手

- 面板列出每一步做了什么，展开能看参数、查到的数和 SQL。改了看板后给“看草稿”“撤销这一轮”“发布”。可以中途停止、出错重试。输入 @ 选组件或看板。示例问题和追问按当前看板生成。
- **和看板联动**：组件菜单的“AI 解读”、联动后的“让 AI 分析”把当前内容交给助手（`useUI().ask`）；助手用同一批命令改条件、联动、改组件。
- **跟着看别人改**：别人或 AI 提交后，页面提示是谁，当前看板上变了的组件滚动到可见并闪一下。
- 系统提示词 = `AI_GUIDE` + 回答方式 + 系统设置里的业务说明；每轮附上当前界面状态。提示词和工具清单不变，能命中缓存。管理员换了模型或业务说明，下一句就用新的，之前的对话以文字带过去。
- **不绑定模型**。适配器只管“调模型 → 执行工具 → 再调模型”，配置了哪种就加载哪个：
  - `@anbi/ai/openai`：通义千问、DeepSeek、智谱 GLM、Kimi、vLLM、Ollama 和多数公司网关。只用 `fetch`，各家特有的开关放 `extraBody`。
  - `@anbi/ai/claude`：用 Anthropic SDK，默认开启拒答后自动换模型，网关不支持时传 `fallbacks: false`。
  - 共同点：流式输出；工具按顺序一个个执行；历史只追加；拒答、截断、出错时退回到这一轮开始前。
- **浏览器里没有 Key**。请求发到本系统的 `/api/llm/...`，服务端加上 Key 转发，流式结果原样返回。`GET /me` 里的 `assistant` 告诉页面用哪种格式。没配置模型时是演示助手，只认几类固定说法。

## 编辑界面

顶栏“编辑”进入编辑模式，改的都是草稿，“发布”后看的人才看到。每个动作都是一条命令，都能撤销。

| 在哪里 | 能做什么 |
|---|---|
| 左侧“看板目录” | 新建、改名、排序、移动、复制、删除看板和文件夹；数据集、历史版本、AI 接入、系统设置（管理员） |
| 左侧“组件库” | 拖到画布上，或点一下直接添加；也可以自己挑字段 |
| 画布 | 拖动、改大小、框选、对齐、复制粘贴、方向键微调；双击组件打开编辑器 |
| 选中后的工具条 | 编辑、复制、删除、对齐、批量改数据集和样式、置前置后 |
| 组件编辑器 | 字段、样式、点击操作、JSON 四页，右边按当前条件实时预览 |
| 查询条件右边的设置 | 改名、换字段、默认值、级联、管哪些图 |
| 工具栏 | 加页签、自动排版、看板设置、手机显示、检查看板、历史版本、预览、放弃修改、发布 |

建数据集：选一张表或写一条 SELECT，自动写好中文名、单位、数值性质、编码、上下级，拿不准的列出来让人核对；保存后可以直接用它新建看板。被看板用到的字段不能删，换表时逐个对应字段。

## 扩展点

| 扩展什么 | 怎么做 |
|---|---|
| 配置库 | `createRepo(mysqlDb(pool))`、`createRepo(openSqlite(file))`，或自己实现 `SqlDb` |
| 取数 | `createDataService(repo, { execute, meta?, dict?, scope? })`，四项都可以换成自己的函数 |
| 登录和权限 | `createApi({ auth, authorize, visible })` |
| 模型 | `createApi({ llm })` 转发；别的接口格式实现 `Agent`（`send`、`reset`、`label`） |
| 命令 | `createEngine({ commands })`、`createApi({ commands })`，自动出现在工具清单和 MCP 里 |
| 组件类型 | `createEngine({ widgetTypes })` 定义取数和校验，`registerRenderer(类型, …)` 定义画法；图表用 `chartRenderer(生成配置的函数)`，打印和导出会按纸张重画。服务端 `createRepo`、`createApi` 要传同一份类型 |
| 导出 | `<Anbi download>` 换下载方式 |
| 外观 | 颜色在系统设置里改，看板可以单独选配色；其他的覆盖 `.anbi` 上的 CSS 变量，深色另有一组；`<Anbi theme>` 固定主题 |

数据集约定：拆成几组的维度（`series`、`cols`）要写明固定取值，最多 8 个；字段编号是语义名，`column` 指向物理列；日、周、月、季、年由日期列自动生成，不用声明。

## 部署

一个 Node 进程同时提供页面和接口（示例见 `examples/sales-demo/server/main.ts`）：

```bash
pnpm build                                        # 页面 → dist/，服务端 → dist-server/main.js
PORT=8080 node examples/sales-demo/dist-server/main.js                    # 演示模式：SQLite、模拟数据、不用登录
ANBI_MODE=production node examples/sales-demo/dist-server/main.js         # 生产模式：MySQL、StarRocks、公司登录
docker build -f deploy/Dockerfile -t <仓库>/anbi:<版本> .                  # 镜像，默认就是生产模式
```

- 环境变量只管地址、账号、密钥和部署方式，全部说明在 `deploy/env.example`；其余的在[系统设置](#系统设置)里改，不用重启。生产模式缺了哪些，启动时一次列全。启动目录下有 `.env.local` 时读进来（已经设置的环境变量优先）。
- `dist-server/main.js` 已经把工作区里的包打进去，运行时只依赖 Node 自带模块；生产模式另要 `mysql2`，镜像里已经装好。
- 页面和接口在同一个地址下，可以挂在子路径里（`ANBI_PUBLIC_URL=https://bi.example.com/anbi/`），代理原样转发，不要去掉路径。代理要传 `X-Forwarded-For`；`/api/config/events` 和 `/api/llm` 是流式返回，不要缓冲，空闲超时大于 30 秒。
- 探针：存活用 `/health`，就绪用 `/ready`，都直接访问容器端口。
- 退出：收到 SIGTERM 后 `/ready` 先变成 503，5 秒后（`ANBI_DRAIN_MS`）停收新请求、断开推送（页面自动连到别的副本），等在途请求做完（最多 30 秒），写完访问记录、关库再退出。编排平台的等待时间设成 45 秒以上。
- 静态资源：`/assets/*` 长缓存（文件名带哈希），其余 `no-cache`，没有扩展名的地址回退到 `index.html`。页面带内容安全策略：脚本只认自己的文件，能打开和能嵌入的网站按系统设置来。
- 演示模式首次启动时写入示例看板；生产模式从空库开始，由管理员、业务人员或 AI 在界面 / 接口上创建。

## 已知限制

- StarRocks、数据网关、平台字典、公司登录、菜单服务、MySQL、真实模型都只用假的服务测过，还没连过真实环境。平台字典和菜单服务的接口没有定稿。
- 没有审批流。能发布的人发布后立即生效，靠发布前检查和历史回退兜底；`publish` 权限可以单独给人。
- 限流按副本各算各的：有几个副本，总上限就是几倍。
- MCP 的取消通知落到别的副本上时停不下正在执行的调用，要等客户端断开或超时。
- 表格一次最多取 5000 行，明细表由服务端分页。
- 文字宽度按字号估算，特殊字体下截断位置可能有几个像素的偏差。
- 只用 Chrome 看过，Safari、Firefox、企业微信内置浏览器还没看。
