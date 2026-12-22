# ANBI 架构说明

ANBI 是一个只做展示端的 BI：看板、图表、筛选、联动、下钻、跳转、导出。数据存放在 StarRocks（SR），行列权限也由 SR 控制，本系统不做数据权限判断。

设计原则：

1. **一切操作都是命令**。点按钮、改筛选、建目录、建看板、改提示信息、建数据集、回滚版本，最后都调用 `engine.run(命令, 参数)`。同一批命令导出成工具，浏览器里的助手和服务端的 MCP 接口都用它。人和 AI 能做的事完全一样，走同一套校验，进同一份版本历史。
2. **配置即数据，改完即生效**。目录、看板、组件、数据集都是存在配置库（数据库）里的 JSON 文档，每次修改生成一个新版本。系统跑起来之后，人在界面上、AI 通过接口修改配置，所有打开的页面实时更新，不需要发布上线。迭代靠版本历史、发布标签和回滚兜底。
3. **产品和接入方分开**。产品包定义接口和默认实现；数据库、取数、登录用户、模型网关由接入方提供。`examples/sales-demo` 是一个接入方。

## 分层

```
                 浏览器                                              服务端（Node）
┌──────────────────────────────────────────┐        ┌────────────────────────────────────────────┐
│ @anbi/react  外框 · 编辑器 · 图表          │        │ @anbi/server                              │
│ @anbi/ai     助手面板 · 模型适配器          │  HTTP  │  createApi   /config /data /tools /mcp /shares│
│ @anbi/core   Engine（命令 · 校验 · 取数）    │◀──────▶│  createRepo  配置库：文档 · 版本 · 发布 · 审计    │──▶ SQLite / MySQL
│   createHttpStore（配置） createHttpSource（数据）│  SSE   │  createDataService  数据集白名单 → SQL → SR   │──▶ StarRocks（按用户身份）
└──────────────────────────────────────────┘        │  createSessions  每个 AI 会话一个无界面 Engine    │
                                                     │  createAsk   服务端问数（ask）               │
                                                     └──────────────────▲─────────────────────────┘
                                                                        │ MCP（Streamable HTTP）/ REST
                                                    MCP 客户端、Agent 平台、智能体、脚本、手机 App
```

| 包 | 内容 | 依赖 |
|---|---|---|
| `@anbi/core` | 类型、`Engine`、45 条内置命令、12 种组件类型、配置校验（`checkConfig` 等）、配置文档模型、`createMemoryStore` / `createHttpStore` / `createHttpSource`、SQL 生成、请求校验、`AI_GUIDE` | 无（浏览器和 Node 通用） |
| `@anbi/react` | `<Anbi>` 外框、查看界面、编辑界面（目录管理、看板设置、组件编辑器、数据集、版本与发布、检查）、渲染器注册表、导出 | core、React、ECharts |
| `@anbi/ai` | `Agent` 接口、`engineToolset`、系统提示词、`<Assistant>` 面板；模型适配器 `@anbi/ai/openai`（OpenAI 兼容）和 `@anbi/ai/claude` | core、react；OpenAI 兼容适配器只用 `fetch`，Claude 适配器另依赖 `@anthropic-ai/sdk` |
| `@anbi/server` | 配置库（SQLite / MySQL）、HTTP 接口、SSE 推送、查询服务、AI 会话、MCP 服务端、分享链接、服务端问数 | core、ai（问数时动态加载适配器）、Node 内置模块（`node:sqlite`、`node:http`） |

## 引擎和命令

- **状态**：`engine.conf` 是配置（目录、看板、数据集，纯 JSON）；`engine.meta` 是每个文档的版本号和最后修改人；`engine.state` 是查看状态（当前看板、时间、筛选、联动、下钻、页签、排序、分页、界面布局，不保存）。
- **命令分三类**，共 45 条：
  - `read`（13）：`get_state`、`list_dashboards`、`list_datasets`、`describe_data`、`list_columns`、`query_data`、`get_widget_data`、`check_dashboard`、`list_versions`、`get_version`、`list_deleted`、`list_releases`、`share`（生成分享链接，见“分享和嵌入”）。
  - `view`（13）：`open_dashboard`、`go_back`、`set_query`、`reset_query`、`link_widget`、`drill_widget`、`set_widget_view`、`refresh`、`set_favorite`，以及只对界面有意义的 `show_widget`、`export_widget`、`set_layout`、`set_theme`（`ui: true`，服务端不导出）。
  - `edit`（19）：目录 `create_folder` / `update_folder` / `delete_folder`；看板 `create_dashboard` / `update_dashboard` / `copy_dashboard` / `delete_dashboard`；组件 `add_widget` / `update_widget` / `copy_widget` / `move_widget` / `remove_widget`；数据集 `save_dataset` / `delete_dataset`；版本 `restore_version` / `create_release` / `restore_release`；`undo` / `redo`。
- **`engine.run(name, args, by)`**：按 JSON Schema 校验参数 → 检查编辑权限（`canEdit`）→ 执行 → 发事件 → 写 `engine.log`（谁做的：`user` / `ai` / 自定义）。
- **edit 命令**在配置副本上修改，用 `checkConfig` 整体校验（组件字段、目录里每个看板恰好出现一次、跳转目标存在、数据集字段没被删掉……），通过后才生效，并记一条文档级的撤销记录。
- **出错时**抛出的 `BIError` 里带可用的取值，例如“没有维度 x。可用：area、province…”，AI 可以据此自己改正。
- **`engine.tools({ headless })`** 返回每条命令的名称、说明、参数和级别（只读、修改、危险），`headless` 去掉 `ui` 命令；没有编辑权限的用户拿不到 `edit` 命令。给模型用时再过一层 `layerTools`：用得少的命令（`rare: true`）合成一个 `run_command({ command, args, help })`，清单短一半以上，模型也不容易选错；`forModel` 把结果写成省字数的样子，太长时截断并说明剩下的怎么取；`errorForModel` 在报错后接上下一步怎么做。页面助手和 MCP 共用这三个函数，REST 仍是全部命令。Schema 里不放数据集的字段，工具定义稳定，利于提示词缓存。
- 规则说明 `AI_GUIDE`（建看板的顺序、选图、布局、版本操作的注意事项）由页面助手的系统提示词和 MCP 的 `initialize.instructions` 共用；`skills/anbi-report/` 是给 AI 平台装的技能，讲得更细，按步骤读。`examples/sales-demo/test/skill.test.ts` 核对里面提到的命令、参数、组件类型和规则都真实存在，例子能直接执行。

React 侧通过 `useSyncExternalStore(engine.subscribe, engine.getVersion)` 订阅引擎；`engine.requestKey(widget)` 变化时重新取数。

## 配置库与版本管理

### 文档

配置拆成独立的文档，各自有版本号：

| 文档键 | 内容 |
|---|---|
| `menu:main` | 目录：`[{ id, title, items: [看板 id] }]` |
| `dashboard:<id>` | 一个看板：标题、说明、数据集、查询控件、组件 |
| `dataset:<id>` | 一个数据集：物理表、日期列、维度、指标（语义层） |

改一个看板只提交这个看板的文档，所以两个人改不同的看板互不影响。

### 保存、冲突和实时同步

- 引擎修改后立即在页面上生效，后台把**变了的文档**提交给配置库（`ConfigStore.commit`），每个改动带上它基于的版本号 `base`。连续的修改排队合并成一次提交。
- 配置库逐个比对版本号（乐观锁）。目录不同：几个人同时加看板、挪位置时，服务端按各自的改动自动合并。有人先改了同一个看板或数据集就整体拒绝（409，带上是谁、哪个版本），引擎载入最新内容并提示“XX 刚被谁修改过，你的这次修改没有保存”。网络或服务出错时保留本地修改，15 秒后自动重试；顶栏显示“保存中 / 未保存 · 重试”，关页面前提醒。
- 配置库在提交时**再校验一次**完整配置（422），不信任客户端。
- 每次提交得到一个全局修订号。服务端通过 SSE（`/config/events`）推送 `{ revision, keys, by, actor, text }`；其他打开的页面收到后载入最新配置，提示“XX 修改了看板「…」”。涉及这些文档的撤销记录作废（撤销会覆盖别人的修改），其他的保留。

### 历史、回收站、发布标签

- **历史版本**：每个文档的每个版本都保留（谁、人还是 AI、哪条命令、说明、时间）。`list_versions` / `get_version`（看板会给出和当前内容的逐项差别）/ `restore_version`（恢复本身也是一个新版本）。
- **回收站**：删除看板或数据集时文档内容置空、历史保留。`list_deleted` 列出，`restore_version` 不传版本号时恢复最近一个未删除的版本。
- **发布标签**：`create_release` 记录此刻所有文档的版本号；`restore_release` 把全部配置一次性恢复到那个状态（标签之后新建的进回收站），整体是一次修改，可以撤销。大改之前打标签，改坏了整体回退。
- **审计**：每次提交一行（修订号、时间、用户、`actor`、命令、说明、涉及的文档），`GET /config/audit` 分页查询。看过、导出过什么另外记在访问记录里（见“访问记录”）。

### 数据库表

`createRepo(db)` 启动时自动建表；DBA 手工建表时用 `node dist-server/main.js schema mysql` 导出语句，再把 `ANBI_MIGRATE` 设为 `off`。

| 表 | 内容 |
|---|---|
| `anbi_doc` | 每个文档的当前版本：`kind, id, version, body(JSON；NULL 表示已删除), user_id, user_name, actor, at` |
| `anbi_doc_version` | 每个文档的全部历史版本，外加 `text`（修改说明）和 `revision` |
| `anbi_commit` | 每次提交一行：全局修订号、用户、`actor`、命令、说明、涉及的文档——也是操作审计 |
| `anbi_release` | 发布标签：名称、说明、创建人、时间、`docs`（文档 → 版本号） |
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
const sr = createStarRocks({ fe: ['fe1:9030', 'fe2:9030'], connect: mysql.createConnection, service, platform });
const data = createDataService(repo, { execute: sr.execute, meta, dict, scope });   // 见“对接数据平台”
const api = createApi({
  repo, data, settings,
  auth: req => userFromSession(req),                        // 返回 null → 401
  authorize: (user, action) => action === 'ai' || isEditor(user),  // 谁能做什么，见“权限”
  visible: menu.visible,                                    // 可选：能看哪些看板
  llm: { protocol: 'openai', upstream: 'https://llm-gateway.example.com/v1', apiKey: process.env.LLM_KEY, model: 'qwen-plus' },  // 可选：页面助手的模型转发，也用于服务端问数
  pageUrl: 'https://bi.example.com/'                        // 可选：分享链接的页面地址，默认是接口地址的上一级
});
const http = await serve({ api, root: '/app/dist', port: 8080 });  // 页面、接口、安全头、优雅退出
```

完整的生产拼装在 `examples/sales-demo/server/production.ts`：MySQL、StarRocks、公司 IAM、菜单、访问记录、健康检查都从环境变量接上。

- **接口**（挂在 `/api` 下）：

| 路由 | 用途 |
|---|---|
| `GET /health`、`GET /ready`、`GET /metrics` | 进程活着没有；能不能接请求；运行指标（见“健康检查和指标”） |
| `GET /me` | 当前用户、能做什么（编辑、发布、导出、设公共账号、AI、管理）、全局设置、退出登录的地址 |
| `GET /auth/login`、`/auth/callback`、`/auth/logout` | 页面登录（配置了 `login` 时） |
| `GET /config`、`POST /config/commit` | 配置快照；提交改动（乐观锁 409、校验 422、无权限 403） |
| `GET /config/history`、`/config/version`、`/config/deleted`、`GET|POST /config/releases`、`/config/audit` | 历史、某个版本、回收站、发布标签、审计 |
| `GET /config/events` | SSE 变更推送（每 25 秒心跳，登录过期就断开） |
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

## 组件的显示设置和快速计算

组件配置（`WidgetDef`）里有 6 个可选字段，用来调整显示、追加计算列：

| 字段 | 作用 | 例子 |
|---|---|---|
| `style` | 只改显示，不重新取数 | `{ labels: true, legend: 'bottom', ref: { value: 'avg' } }` |
| `calc` | 快速计算：占比 `share`、累计 `cum`、排名 `rank`、同比 `yoy`、环比 `pop` | `[{ fn: 'share', m: 'amount' }, { fn: 'yoy' }]` |
| `filters` | 只对这个组件生效的筛选，和查询栏的筛选叠加 | `[{ field: 'channel', values: ['线上商城'] }]` |
| `top` + `other` | 只取前 N 项，其余合并成“其他” | `top: 8, other: true` |
| `tips` | 提示信息：鼠标悬停时额外显示的指标，和图表同一次查询取回，最多 5 个 | `['profit', 'rate']` |

`style` 的属性：

| 属性 | 含义 |
|---|---|
| `note` | 组件说明。标题旁的 ⓘ 会显示它，以及所用指标的口径（数据集里的 `desc`） |
| `labels` | 数据标签。柱、堆积、趋势默认关；饼图、散点、热力默认开。热力格子放不下数字时自动隐藏，散点超过 30 个点时默认不显示名称，明确设置了 `labels` 时以设置为准 |
| `legend` | 图例位置：`top`（默认）、`bottom`、`none` |
| `smooth` | 折线平滑 |
| `spread` | 排行榜、目标完成率的条目铺满组件高度（均匀分布）；默认从顶部依次排列，条目少时下面留白 |
| `scroll` | 柱图、堆积柱图、热力图的类别放不下时出现滚动条（默认开启）；`false` 时全部挤在一屏，重叠的标签自动隐藏 |
| `ref` | 辅助线：固定值或 `'avg'`（平均值，不含“其他”），可加 `label` |
| `colors` | 固定颜色：维度值或指标 → 色板第几档（1–8），只影响这个组件。不设置时按看板统一配色（见下） |
| `formats` | 数值格式：指标 → `{ decimals: 0–4, scale: 'auto' \| 'none' \| '万' \| '亿' }` |
| `rules` | 条件格式：`[{ m, op: '>' \| '>=' \| '<' \| '<=', value, tone: 'good' \| 'warn' \| 'bad' }]`。`m` 可以是计算列，例如 `amount:yoy` |

每种组件类型在定义里声明自己支持哪些（`styles`、`calc`、`top`、`tips`），`describe_data` 会把这些列给 AI。不支持的配置由 `checkWidget` 拒绝，并说明可用的值，例如“（cross）不支持样式 legend，支持：note、formats、rules”。

| 组件 | 样式 | 快速计算 | top | tips |
|---|---|---|---|---|
| 指标卡 | rules | — | — | — |
| 趋势 | labels、legend、smooth、ref | cum | — | — |
| 面积 | legend、smooth、colors | — | — | — |
| 柱状 | labels、legend、ref、colors、scroll | 全部 5 种 | 支持 | 支持 |
| 堆积 | labels、legend、colors、scroll | — | — | 支持（按类别汇总） |
| 饼图 | labels、colors | yoy、pop | — | 支持 |
| 排行、目标完成率 | spread | 排行：share、cum、yoy、pop | 排行支持 | — |
| 散点 | labels | — | — | 支持 |
| 热力 | labels、scroll | — | — | 支持 |
| 交叉表 | rules | 全部 5 种 | — | — |
| 明细 | rules | — | — | — |

所有组件都支持 `note`、`formats` 和 `filters`。

计算方式：

- 快速计算在前端完成，SQL 里仍然只有 GROUP BY。占比的分母是同样条件下的合计，也由 SR 按当前用户的权限算出，所以用户看到的占比只基于他能看到的数据。
- `share` = 本行 ÷ 合计；`cum` 按当前排序逐行累加；`rank` 按数值从大到小。占比和累计跳过比率指标，因为比率不能相加。
- `yoy` 对比去年同期，`pop` 对比紧挨着的上一段等长时间。为此多查一次对比期。对比期早于数据起始日期时显示“--”。比率指标的同比、环比显示百分点差（pp），而不是变化率。
- 交叉表按列头分别计算，例如每个产品类型下各自一列“订单金额占比”。趋势只支持 `cum`，显示本期累计、去年同期累计和累计同比。
- 组件设置了系列（`series`）时不做快速计算。
- “其他” = 合计 − 前 N 项之和。比率指标用分子、分母重算。“其他”不能点击联动，也不参与排名。
- 计算列的键是 `指标:函数`（交叉表里是 `列头|指标:函数`），条件格式和 `formats` 都按这个名字引用。

显示相关的实现：

- `engine.formatter(w)` 返回这个组件的格式化函数，图表、表格、提示框和“查看数据”都用它。导出 CSV 保留原始数值，方便再计算。`engine.rule(w, ref, v)` 返回命中的条件格式。
- 条件格式用独立的状态色 `--good` / `--warn` / `--bad`，不占用图表色板。每种状态都配了符号（✓ ! ✕），色弱用户和打印时也能区分。浅色、深色主题各有一组取值，单元格底色上的对比度都在 5:1 以上。
- 组件修改的合并规则（`patchWidget`，`update_widget`、组件编辑器、显示设置共用一套）：只改传入的属性，没传的不变，`null` 删除；`style` 按设置项合并，只传要改的那几项，某项为 `null` 表示去掉这项设置，`colors`、`formats` 再按维度取值 / 指标合并；辅助线、条件格式、单个指标的格式和所有数组（维度、指标、快速计算、筛选、提示信息）整体替换，不会留下旧的子字段，也不会按位置错拼。`update_widget` 返回 `updated`：修改后这些属性的完整值，AI 能马上核对结果。组件编辑器用 `widgetPatch(原定义, 新定义)` 只交出改动。
- `requestKey` 不包含 `style`，所以只改样式不会重新取数。`update_widget` 只改标题、尺寸、样式时，保留组件当前的下钻、页签和排序。
- 导出在 `packages/react/src/export/`，用到时才加载：`content.ts` 取数和条件的说法，`table.ts` 表格模型（多级表头、行头合并、小计），Excel、打印、图片都从它们出。`xlsx.ts` + `zip.ts` 自己写文件，不依赖第三方库。打印（`pages.tsx`）不截屏：在页面外按纸张宽度重新画一遍，量出高度后由 `paginate.ts` 分排、拆页（纯计算，有单元测试），图表用 SVG 重画。明细表在纸面上最多 100 行，其他表 300 行，超过时注明。
- 提示信息列在 `WidgetData.cols` 里带 `tip: true`：图表的悬停提示、“查看数据”和导出 CSV 会显示它们，图形本身不画。比率指标的分子分母会一起查，堆积图按类别汇总后重算。
- 界面入口：编辑模式下组件的 ✎ 打开组件编辑器（数据 / 样式 / 交互 / JSON 四页，右侧实时预览）；⋮ 菜单 →“显示设置”快速切换常用样式。两种方式和 AI 一样调用 `update_widget`，都可以撤销。
- 看板统一配色（`widgets/palette.ts`）：没有固定颜色时，同一个看板里同一个指标、同一个维度取值在所有图表里颜色相同。指标按在看板上第一次用颜色画出来的顺序取色（柱图的每个指标、趋势线、排行榜和目标完成率的条、交叉表的数据条；指标卡、散点、热力图、明细不占颜色）；维度取值按数据集声明的顺序，没声明的按在这个看板上第一次画出来的顺序记住，筛选后颜色不变，不按名次上色；“其他”是灰色。一个图表里撞色时（看板上超过 8 个指标或取值）后一个顺延到这个图表还没用的颜色。颜色只记主题色的序号，深色、浅色主题各自取值；HTML 组件用 `var(--sN)`，跟着主题变。
- 和尺寸有关的配置放在图表配置的 `fit(box)` 里：按图表实际宽高计算滚动条、标签宽度、热力图格子大小、环图半径、散点名称的位置，改变大小时只合并这部分，不重放动画。`fit` 结果里有函数（如按尺寸摆放标签）时，尺寸变了就重新合并。`chartOption(spec, colors, box)` 得到和页面上一样的完整配置，测试和导出用它。
- 深浅色主题：用户在顶栏“主题”里选跟随系统 / 浅色 / 深色（命令 `set_theme`，AI 也能切），存在个人偏好里，换设备登录还是这个主题；不影响别人，不进撤销记录，只读用户也能切。接入方传 `<Anbi theme="dark">` 时固定主题，不跟随用户的选择，也不显示切换入口。主题只是 `.anbi` 上的一组 CSS 变量（`[data-theme=dark]` 和跟随系统时的 `prefers-color-scheme: dark` 是同一组值，测试保证两处一致）；ECharts 图表从这些变量读颜色（`useColors`），切换时重画。深色不是浅色反过来：色板、色阶、状态色、条形底色各有一组在深色背景上校验过的取值。
- 文字和底色的对比度：热力图格子里的数字按格子的实际颜色选主题文字色或黑 / 白，整条色阶上（深浅主题、单向和双向）都不低于 4.5:1；图例、坐标轴、标签只用主题的文字色，不用系列色。
- 手机（宽度 ≤ 600px，内容区按容器宽度 ≤ 520px 判断，嵌在别的系统里也一样生效）：正文 13px，卡片、间距、控件收紧（控件 34px、图标 32–36px）；查询栏只露出第一个条件，其余收进“筛选”（标出已设置的个数），展开后两列排列；指标卡一行三个；图表高度按配置的 80% 显示（不低于 180px）；表格、分页更紧凑，跳页收起；顶栏只保留图标，撤销 / 重做只在编辑时显示。宽度小于 420px 的图表字小一号、图例更紧凑（`sizedText`，和 `fit` 一起按尺寸合并）。输入框和下拉框保持 16px，避免 iOS 点开时自动放大页面。散点图放不下象限名称时不显示，象限从平均线和悬停提示看。
- 标签防重叠：ECharts 的标签布局（`LabelLayout`）已注册，散点名称、柱图标签重叠时自动隐藏一部分，悬停仍可看到。散点的名称不超出绘图区，也不压住四角的象限名称，放不下时换到点的下方、右侧或左侧。

### 边界情况的默认表现

数据少、数据多、数值特殊时，各组件的默认表现如下。原则：不让少量数据撑满组件，不让多的数据挤成一团，画不出来时说明原因而不是留一块空白。

| 情况 | 默认表现 |
|---|---|
| 区间内没有数据 | 组件显示“当前条件下没有数据”；`check_dashboard` 对每个组件提示没有数据（趋势图的时间轴是补齐的、指标卡没有数据时值为空，按 `hasData` 判断而不是看行数） |
| 热力图的列 | 行是维度取值，列是时间，粒度和趋势图一样按查询区间自动选（45 天内按日、180 天内按周、更长按月），卡片右上角可以切换日 / 周 / 月（`set_widget_view` 的 `grain`）；时间列按区间补齐，没有数据的列留空。不再固定按月，避免“本月”这类短区间只剩一列 |
| 热力图只有一格或很少几格 | 格子高最多 40px、宽最多 120px，从左上角排起；数值直接标在格子里；只有一个值时不显示色阶 |
| 热力图有正有负 | 双向色阶（负 `--hn` → 0 `--hz` 中性灰 → 正 `--h2`），两端对称，0 在正中间 |
| 热力图行或列很多 | 每行至少 18px、每列至少 24px，放不下时出现滚动条，横向滚动条默认停在最近的时间；色阶紧跟在格子下方 |
| 柱图类别很多 | 竖向每个类别至少 24px（多指标时更宽）、横向至少 20px，放不下时出现只能拖动的滚动条；滚动时数值轴保持全部数据的刻度 |
| 类别名很长 | 竖向柱的名称放不下时倾斜 40°；横向柱的名称最多占宽度的 30%；热力图、排行榜、目标完成率、环图标签同样限宽。放不下时从中间省略，保留开头和结尾（“华东…第12营业部”），悬停看完整名称 |
| 负数 | 柱子圆角和数据标签朝外（朝下 / 朝左）；排行榜、交叉表的负数标红，交叉表数据条换色；堆积柱图的占比按绝对值之和算，不超过 ±100% |
| 环图有 0 或负数 | 只画正数，底部注明“另有 N 项为 0 或负数，没有画出”；全部不是正数时显示说明，建议换成柱图 |
| 环图只有一项 | 不画外侧标签（必然是 100%），名称写在中间 |
| 环图在窄的组件里 | 圆环按最长的名称收小，保证外侧标签放得下；收小后半径太小或组件太矮时不画外侧标签，悬停查看 |
| 数值全是 0 | 柱图、堆积柱图在绘图区中间注明“都是 0”；热力图不显示色阶 |
| 时间上有缺口 | 趋势图、面积图、热力图的时间轴按区间补齐（`periods`），没有数据的日 / 周 / 月留空（断开），不跳过也不当成 0；前后都没有数据的孤立点画成实心大圆点 |
| 只有一个时间点 | 点居中显示并画圆点；有数据的点不超过 12 个时都画圆点 |
| 没有去年同期 | 趋势图不画同期线和它的图例；同比显示“--”；目标完成率不设目标，说明“没有去年同期数据”。去年同期为 0 或负数时同样不设目标，不会出现“负数达成” |
| 散点图点太少或数值都一样 | 少于 3 个点，或某个指标全部相同时，不分象限、不画平均线；绘图区位置固定，象限名称放在四个角里；两个平均值写在绘图区上方的一行说明里（“虚线为平均：…”），不放在线端，免得和点的名称叠在一起 |
| 比率指标的分母为 0 | 值为空，显示“--”；散点图没有可画的点时说明原因 |
| 数值很大或很小 | ≥ 1 万亿写成“1.2万亿”；很小的非零值保留两位有效数字（0.0003），不显示成 0；坐标轴刻度最多 2 位小数，间隔小时不重复；格子里用紧凑写法（3229万、56.1%） |
| 系列很多 | 图例超出一行时分页；系列维度必须声明固定取值且最多 8 个，所以颜色不会重复 |
| 排行榜、目标完成率条目多 | 列表在组件内滚动，目标完成率的汇总行不跟着滚 |
| 排行榜数值长短不一 | 名称、数值、同比 / 占比等列按所有行里最宽的定宽，每行的条从同一个位置开始、到同一个位置结束；同比等列的名称靠左、数值靠右 |
| 目标完成率里没有目标的项 | 显示“--”，进度条是中性的空轨道（有目标的项轨道是指标颜色的浅色），不会被看成有进度 |

测试：`packages/react/test/scenarios.ts` 定义了 10 个数据场景（正常、没有数据、只有一条、数值全部相同、有正有负、全部为 0、类别很多名称很长、极大极小、时间有缺口、没有去年同期）和一个按明细现算的内存数据源，每个场景一套看板，放了全部 12 种组件（柱图另有多指标、横向，堆积柱图另有占比）。`edge.test.ts` 把每个场景的每个组件都真正画出来——图表用 ECharts 服务端 SVG 渲染，按卡片、很小的组件、放大弹窗三种尺寸各画一次，HTML 组件用 `react-dom/server` 渲染——检查没有报错、没有 NaN / Infinity / undefined、ECharts 没有告警，再逐项检查上表里的默认表现。同一份场景可以在浏览器里看：`pnpm dev` 后打开 http://localhost:5181/test/gallery.html，左侧切换场景，`?theme=dark` 看深色。

### StarRocks 注意事项

以下问题会让权限失效，接入时必须避开。

- **不要用服务端预编译（PREPARE / EXECUTE）**。[#78176](https://github.com/StarRocks/starrocks/issues/78176)：通过 PREPARE / EXECUTE 执行的语句不会应用 Ranger 的行过滤和列脱敏。所以 `toSql` 直接生成转义后的字面量。JDBC 不要开 `useServerPrepStmts`。
- **不要用 PIVOT 语法**。[#78174](https://github.com/StarRocks/starrocks/issues/78174)：PIVOT 里的表同样不会应用行过滤和脱敏。交叉表由前端拼列，SQL 里只有 GROUP BY。修复 PR [#86846](https://github.com/StarRocks/starrocks/pull/86846) 合并前，不要改成用 PIVOT。
- **SELECT 列表里不要写子查询**。[#82969](https://github.com/StarRocks/starrocks/issues/82969)：会绕过行策略和脱敏。生成的 SQL 不这样写，SQL 数据集保存时检查，写了不让保存。
- **连接池不要用 `COM_CHANGE_USER` 切换用户**。[#81876](https://github.com/StarRocks/starrocks/issues/81876)：切换失败时服务端仍返回 OK，连接里还是上一个用户。可以按用户分连接池，或者用服务账号连接后执行 `EXECUTE AS <用户> WITH NO REVERT`（需要 IMPERSONATE 权限）。`WITH NO REVERT` 之后该连接不能切回原账号，用完要关闭，不能放回连接池。
- **缓存键要包含用户**。查询服务如果有结果缓存，缓存键必须包含 SR 用户。否则一个人的查询结果会被另一个人看到。

## AI 接入

### 外部智能体：MCP

系统跑起来之后，任何支持 MCP 的客户端都可以直接连上来查数、建看板、调试、回滚，改完立即对所有人生效：

```bash
claude mcp add --transport http anbi http://<部署地址>/api/mcp --header "Authorization: Bearer <令牌>"
```

- 对外的名称是“ANBI”。实现了 `initialize`（协议版本协商，`instructions` 是 `AI_GUIDE`，分配 `Mcp-Session-Id`）、`tools/list`（分页）、`tools/call`、`prompts`（做一张报表、检查一张报表、核对数字）、`resources`（组件说明、数据集说明、看板定义）、`ping`；`GET /mcp` 是事件流，工具有变化时通知客户端。支持协议版本 2025-11-25、2025-06-18、2025-03-26。
- 工具就是引擎命令（去掉 `ui` 命令；没有编辑权限的用户只拿到查看类工具），名称后标明只读、修改还是危险，带 `readOnlyHint`、`destructiveHint`、`idempotentHint`。
- 修改类工具和 `open_dashboard` 的结果带 `board: { id, title, status, url }`。没发布的给草稿链接 `?draft=1#<看板 id>`，有编辑权限的人打开就能看草稿。
- 每个 MCP 会话在服务端有一个无界面引擎（`createSessions`）：有自己的当前看板和条件，配置直接读写配置库。状态存在库里，落到哪个副本都能接着做；同一会话的调用排队执行；修改类调用等到写进配置库才返回，保存冲突作为错误返回给 AI（“XX 刚被谁修改过”），它重新读取后再改。会话空闲 2 小时作废。
- 浏览器发起的请求校验 `Origin`（默认只允许同源，`allowedOrigins` 可配置），防 DNS 重绑定。
- 典型流程（`AI_GUIDE` 和技能里写明了）：弄清问题 → `list_datasets`、`describe_data` 找数据 → 出设计稿给人确认 → `create_dashboard` → `check_dashboard`、`fix_dashboard` → `reconcile` 核对数字 → 交草稿链接，由人决定发布。

### 服务端问数：ask

手机 App 和别的系统不想自己接模型时，问题交给我们答：MCP 的 `ask` 工具，或 `POST /api/tools/ask`（配置了 `llm` 才提供）。

- 参数 `{ question, conversation?, expires_days?, timeout_seconds? }`，返回 `{ text, conversation, turn, basis, shares: [{ title, url, embed, expires_at }] }`；`basis` 是回答依据的每次查询（数据集、指标、条件）。MCP 里 `text` 放在 `content`，整个对象放在 `structuredContent`。
- 服务端为每个对话开一个只读、无界面的会话引擎（`ask:<对话 id>`），工具只有查看类命令和 `share`；用和页面助手同一个适配器（按 `llm.protocol` 动态加载），系统提示词是 `AI_GUIDE` + `ASK_PROMPT` + 接入方的 `llm.instructions`（业务口径）。
- `ASK_PROMPT` 要求：先查数再下结论；已有看板或组件能回答时分享它，否则用 1–4 个组件生成结果页；结论用纯文本，最后一行给出链接。
- 对话属于发起人，别人传同一个 `conversation` 返回 403；一天内都能接着问，对话太长时之前的只带文字；同一对话的提问排队，超时返回 504，客户端断开或取消时立刻停下。
- 数据按提问人的身份查，和页面上一样受 StarRocks 权限控制。

### 分享和嵌入

`share` 命令（read 类，只读用户和 AI 都能用）把三种东西变成链接：整个看板（带当前条件）、单个组件（`widget`）、问数结果（`charts` + `dataset` + `text`）。

- 链接只存定义和条件，不存数据：打开时按打开人的身份实时查。看板和组件的分享引用看板本身，看板改了跟着变。
- `expires_days`（1–3650）设有效期，不传为永久。返回 `{ id, title, url, embed, expires_at }`；`url` 是页面地址加 `?s=<id>`，`embed` 是 iframe 代码（地址加 `embed=1`）。
- 页面打开 `?s=` 时：`openShare` 取分享，`shareConfig` 转成只有一个看板的配置，引擎只读、不显示目录和助手；`<Anbi share={{ text, expiresAt, embed, open }}>` 在标题下显示结论和有效期。
- `embed=1` 时不显示顶栏，内容高度变化时向父页面发 `postMessage({ type: 'anbi:height', height })`。被别的网站嵌入要在 `ANBI_FRAME` 里放行。
- 界面入口：看板标题栏和组件菜单的“分享”，弹窗里选有效期，复制链接或嵌入代码。

### REST、Agent 平台

脚本和不支持 MCP 的智能体可以用 REST：`POST /api/tools/query_data`，请求体就是命令参数，返回 `{ result }`。自己写的 Agent 用 `GET /api/tools?format=openai`（或 `anthropic`）拿到现成的工具定义和 `guide`；Agent 平台导入 `/api/openapi.json`。

`<Anbi connect={{ api: './api', header?, name? }}>` 时目录底部出现“AI 接入”：按当前地址给出 MCP 地址、Claude Code 命令、`.mcp.json`、OpenAPI 地址、问数（`ask: true` 时）和 REST 示例，一键复制（`connectSnippets` 也可以单独用）。外部 AI 没有浏览器里的登录态，接口要认证时由接入方用 `header` 把认证头写进这些命令。仓库根目录的 `.mcp.json` 指向本地开发服务，支持项目级 MCP 配置的客户端（如 Claude Code）打开仓库即可连上。

### 页面里的助手

- `@anbi/ai` 的 `<Assistant agent={...}>` 放在 `<Anbi assistant={...}>` 里。面板列出每一步做了什么，展开能看参数、查到的数和 SQL；改了看板后给“看草稿”“撤销这一轮”“发布”，可以中途停止、出错重试，回答后有追问建议；输入 @ 选组件或看板，选中组件后提问会自动带上它。对话太长时换成文字摘要接着聊。用户之后又手动改过时，这个按钮会消失，免得把用户的修改一起撤掉。
- **看板和 AI 联动**：`useUI().ask(问题)` 把问题交给助手（打开面板并发送），组件菜单的“AI 解读”和联动标签旁的“让 AI 分析”都用它；AI 反过来通过 `set_query`、`link_widget`、`drill_widget` 等命令改看板。`suggestions` 可以传函数，按当前看板生成示例问题。
- **跟着看别人（或 AI）改**：配置库推送的修改载入后，提示里写明是谁（AI 代谁改的写作“AI（某人）”），改的是别的看板时提供“打开”；当前看板上新增或改动的组件滚动到可见并闪一下。
- 系统提示词 = `AI_GUIDE` + 面板里的回答方式；每一轮的用户消息附上当前界面状态（`<current_view>`）。系统提示词和工具列表保持不变，可以命中提示词缓存。
- **模型不绑定厂商**。适配器只负责“调模型 → 执行工具 → 再调模型”的循环，工具、系统提示词、每轮的界面状态都在 `agent.ts` 里共用。两种适配器的共同点：流式输出；工具按顺序逐个执行（看板状态有先后依赖），每一步走 `engine.run(..., 'ai')`；历史只追加不修改，拦截、截断或出错时退回到这一轮开始前；中途停止时没执行的调用回“用户已停止”。
- **OpenAI 兼容适配器**（`@anbi/ai/openai` 的 `createOpenAIAgent`）：通义千问、DeepSeek、智谱 GLM、Kimi、豆包、vLLM、Ollama 以及大多数公司模型网关都用这个格式。
  - 只用 `fetch` 调 `<baseURL>/chat/completions`（`stream: true`），不依赖 SDK，几 KB。
  - 工具调用的参数按 `index` 分片拼接；参数不是合法 JSON 时不执行，把错误交给模型重新生成。
  - 模型返回的 `reasoning_content`（思考内容）原样带回：DeepSeek 的思考模式配合工具调用时要求这样做，其他家忽略。
  - 各家特有的开关（如通义的 `enable_thinking`、`max_tokens`）用 `extraBody` 并进请求体。
  - `finish_reason: content_filter` 当作拒答；`length` 且有工具调用时当作截断，都退回本轮。
- **Claude 适配器**（`@anbi/ai/claude` 的 `createClaudeAgent`）：
  - 默认模型 `claude-opus-5-5`，`effort: 'medium'`，开启自适应思考。
  - 使用流式输出，工具参数边生成边传输（`eager_input_streaming`），由 `engine.run` 校验参数。
  - 工具按顺序逐个执行，结果放在同一条消息里返回。
  - 历史记录只追加不修改。拒答、截断或出错时退回到这一轮开始前。
  - **默认开启服务端自动换模型**：`betas: ['server-side-fallback-2026-07-01']` + `fallbacks: 'default'`。如果网关不支持 beta 参数，传 `fallbacks: false` 关闭。
- **浏览器里不放 API Key**。服务端 `createApi({ llm: { protocol, upstream, apiKey, model } })` 提供 `/llm/...`，加上 Key 转发给上游；`GET /me` 的 `assistant`（`{ protocol, path, model, fallbacks }`）不为空时页面按 `protocol` 选适配器，换成模型助手（示例里由 `ANBI_LLM_URL` 等环境变量控制，不用重新打包前端）。也可以让 `baseURL` 直接指向自己的模型网关。
- 适配器各自一个入口，只在配置了模型时动态加载用到的那个；Claude 适配器带的 SDK 约 95 KB（gzip）。
- **别的接口格式**：实现 `Agent` 接口（`send` / `reset` / `label`），工具定义用 `engineToolset(engine).tools()`，执行用 `engineToolset(engine).run`，系统提示词用 `SYSTEM_PROMPT`，每轮附上 `turnContext(engine)`。

## 编辑界面

有编辑权限的用户点顶栏“编辑”进入编辑模式（`set_layout { edit: true }`）。所有保存动作都是上面的命令，和 AI 走同一套校验，进同一份历史。

| 入口 | 能做什么 | 命令 |
|---|---|---|
| 目录：“+ 看板”“+ 目录”、目录和看板的 ⋮ | 新建、重命名、上移下移、移到其他目录、复制、删除 | `create_folder`、`update_folder`、`delete_folder`、`create_dashboard`、`update_dashboard`、`copy_dashboard`、`delete_dashboard` |
| 看板标题栏：添加组件、看板设置、数据集、检查、历史 | 组件编辑器；标题 / 说明 / 目录 / 数据集 / 查询控件；逐个运行组件找问题；版本 | `add_widget`、`update_dashboard`、`check_dashboard`、`list_versions` |
| 组件 ✎ 和 ⋮ | 组件编辑器（数据 / 样式 / 交互 / JSON，右侧按当前条件实时预览）、显示设置、复制、前移后移、移除 | `update_widget`、`copy_widget`、`move_widget`、`remove_widget` |
| 目录底部“配置 · 数据集”；看板标题栏“数据集 · 名称”；看板设置和组件编辑器里的“修改数据集”链接（叠一层打开，原表单不丢） | 选 SR 表 → 读字段 → 标出维度、指标、日期列、比率指标 → 保存；或直接编辑 JSON | `list_columns`、`save_dataset`、`delete_dataset` |
| 目录底部“配置 · 版本与发布” | 历史版本（和当前对比、恢复）、回收站、发布标签 | `list_versions`、`get_version`、`restore_version`、`list_deleted`、`create_release`、`restore_release` |

组件编辑器的预览用草稿定义直接取数（`engine.widgetData(draft)`），不写配置；草稿每次变化都用 `checkWidget` 校验，错误直接显示在底部。没有看板时页面显示空状态，引导新建数据集或看板。

## 扩展点

| 扩展什么 | 怎么做 |
|---|---|
| 数据库 | 实现 `SqlDb`（参数化 `all` / `run`、`tx`、`exec`、`close`），或直接用 `openSqlite` / `mysqlDb` |
| 取数 | `createDataService(repo, { execute, meta?, dict?, scope? })`。自带 StarRocks、数据网关、平台字典、数据范围四个实现（见“对接数据平台”），也可以各自换成自己的函数；前端用 `createHttpSource`，或自己实现 `DataSource` |
| 认证、授权 | `createApi({ auth, authorize })` |
| 组件类型 | `createEngine({ widgetTypes })` 定义取数和校验（`grain: true` 表示按时间粒度取数，卡片上出现日 / 周 / 月切换，取数时用 `c.grain()`），`registerRenderer` 定义渲染；服务端 `createRepo(db, { types })`、`createApi({ widgetTypes })` 传同一份，校验才一致 |
| 命令 | `createEngine({ commands })` / `createApi({ commands })`，会自动出现在工具列表和 MCP 里 |
| 模型 | 服务端 `createApi({ llm: { protocol, upstream, apiKey?, model?, fallbacks?, headers?(user, req) } })` 转发模型请求；页面用 `@anbi/ai/openai` 或 `@anbi/ai/claude`，或实现 `Agent`（`send` / `reset` / `label`），工具执行统一用 `engineToolset(engine).run` |
| AI 接入入口 | `<Anbi connect>` 显示“AI 接入”面板 |
| 导出 | `<Anbi download={...}>` 自定义下载方式；`canExport: false` 关掉导出；`settings.exportLimit` 行数上限（默认 5 万）；`settings.watermark` 图片和打印的水印（默认“导出人 时间”，`false` 不加，也可以写文字，`{user}`、`{time}` 会替换） |
| 自己的图表 | `registerRenderer(类型, chartRenderer(生成配置的函数))`：打印和导出图片会按纸张大小重新画；直接给 React 组件时按页面上的样子画 |
| 嵌入网页、外部图片 | `settings.embedHosts`：允许的域名，`*.example.com` 含子域名；端口不是默认的要写上 |
| 外观 | 覆盖 `.anbi` 上的 CSS 变量（`--pri`、色板 `--s1..--s8`、状态色 `--good` / `--warn` / `--bad` 等），深色模式有一组独立的取值；`<Anbi theme>` 固定主题 |

### 数据集约定

- 看板有一个默认数据集（`dashboard.dataset`），组件可以用别的（`widget.dataset`），查询条件按维度的 key 对应。时间维度 `day` / `week` / `month` 由 `dateField` 自动生成，不需要在数据集里声明。
- 维度用作系列（`series`）或交叉表列（`cols`）时，必须声明固定取值 `values`，最多 8 个。分类色只有 8 档，超过 8 个就分辨不清。
- 指标怎么汇总见“口径怎么算”。
- 字段 key 是语义名，`column` 指向物理列（不填表示同名）。修改数据集时会检查所有用到它的看板，被组件用到的字段不能删。

## 部署

一个 Node 进程同时提供页面和接口（示例见 `examples/sales-demo/server/main.ts`）：

```bash
pnpm build                                        # 页面 → dist/，服务端 → dist-server/main.js
PORT=8080 node examples/sales-demo/dist-server/main.js                    # 演示模式：SQLite、模拟数据、不用登录
ANBI_MODE=production node examples/sales-demo/dist-server/main.js         # 生产模式：MySQL、StarRocks、公司登录
docker build -f deploy/Dockerfile -t <仓库>/anbi:<版本> .                  # 镜像，默认就是生产模式
```

- 全部环境变量和说明在 `deploy/env.example`。生产模式缺了哪些，启动时一次列全。启动目录下有 `.env.local` 时读进来（已经设置的环境变量优先）。
- `dist-server/main.js` 已经把工作区里的包打进去，运行时只依赖 Node 自带模块；生产模式另要 `mysql2`，镜像里已经装好。
- 页面和接口在同一个地址下，可以挂在子路径里（`ANBI_PUBLIC_URL=https://bi.example.com/anbi/`），代理原样转发，不要去掉路径。代理要传 `X-Forwarded-For`；`/api/config/events` 和 `/api/llm` 是流式返回，不要缓冲，空闲超时大于 30 秒。
- 探针：存活用 `/health`，就绪用 `/ready`，都直接访问容器端口。
- 退出：收到 SIGTERM 后 `/ready` 先变成 503，5 秒后（`ANBI_DRAIN_MS`）停收新请求、断开推送（页面自动连到别的副本），等在途请求做完（最多 30 秒），写完访问记录、关库再退出。编排平台的等待时间设成 45 秒以上。
- 静态资源：`/assets/*` 长缓存（文件名带哈希），其余 `no-cache`，没有扩展名的地址回退到 `index.html`。页面带内容安全策略：脚本只认自己的文件，能嵌本系统的站点由 `ANBI_FRAME` 决定。
- 演示模式首次启动时写入示例看板；生产模式从空库开始，由管理员、业务人员或 AI 在界面 / 接口上创建。

## 已知限制和后续工作

- 限流按副本各算各的：有几个副本，总上限就是几倍。
- MCP 的取消通知落到别的副本上时停不下正在执行的调用，要等客户端断开或超时。
- 没有审批流：编辑权限内的修改立即生效，依靠版本历史、发布标签和回滚兜底。需要“改完先审核再生效”时，可以在 `authorize` 之外加草稿空间（另一组文档键）。
- StarRocks、数据网关、平台字典只用假连接和模拟网关测过，还没有连过真实环境。平台字典接口还没有定稿。
- ECharts 打包后约 214 KB（gzip），已经单独成块，可以按图表类型进一步拆分。
- 交叉表和明细表没有做虚拟滚动，大数据量依赖服务端分页。
- 还没有计算字段（在数据集之外新建指标）、维度分组（把几个取值合成一组）和季度 / 年粒度。
- 快速计算没有覆盖面积、堆积、指标卡和明细；趋势只支持累计。
- 文字宽度按字号估算（中文一个字号宽，其他字符 0.6 倍，再留 6% 余量），没有用浏览器实测，特殊字体下截断位置可能略有偏差。
- 组件编辑器里固定颜色、条件格式、页签只能在 JSON 页编辑。
