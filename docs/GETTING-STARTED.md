# 从 0 开始

按顺序做。第 1 步几分钟就能看到效果；后面每一步只做自己需要的。

| 我想… | 要做的 | 见 |
|---|---|---|
| 先看看效果 | `pnpm install && pnpm dev` | [1](#1-本地跑起来) |
| 接我们自己的 StarRocks、配置库、登录和用户角色 | 填环境变量；要改拼装时看示例 | [2](#2-接自己的环境) |
| 建数据集和看板 | 在界面上点，或者让 AI 建 | [3](#3-建数据集和看板) |
| 页面里的 AI 助手用真模型（通义、DeepSeek、GLM、Claude 等） | 设两三个环境变量 | [4](#4-页面里的-ai-助手) |
| 让支持 MCP 的 AI 客户端操作 BI | 复制一个地址或一条命令 | [5](#5-让外部-ai-操作-bimcp) |
| 接到 Agent 平台或自己写的 Agent | 导入一个地址，或调两个接口 | [6](#6-接到-agent-平台或自己的-agenttools) |
| 手机 App、其他系统里问数并看图 | 调一个 ask 工具，拿到链接 | [7](#7-手机和其他系统问数分享嵌入) |
| 上线 | `pnpm build`，再用 node 启动 | [8](#8-上线) |

后面几种 AI 接入方式（第 4–7 步）走的是同一批命令：和界面上的按钮一样校验，改的是草稿，历史里标为 AI，打开着的页面实时更新，改坏了可以恢复。

## 1. 本地跑起来

需要 Node 24、pnpm 10。

```bash
pnpm install
pnpm dev          # http://localhost:5181
```

- 自带模拟数仓和几个示例看板，不需要连 StarRocks。
- 顶栏的下拉或地址里的 `?user=` 换身份，可以开两个窗口看实时同步：

  | 身份 | 是谁 |
  |---|---|
  | `demo`（默认） | 平台管理员，也是统一空间的超管 |
  | `analyst` | 统一空间的搭建人，只能用分到的表 |
  | `region` | 部门空间的超管 |
  | `viewer` | 看报表的人，全部数据都能看 |
  | `east` | 看报表的人，只能看华东大区和三个分公司 |
  | `newcomer` | 看报表的人，还没有数据权限 |
  | `partner` | 看报表的人，只有一个看板 |

- `east` 和 `newcomer` 打开“各看各的”看板，看到的不一样；打开“大家看一样的”看板，看到的一样。
- 根目录的 `.mcp.json` 已经配好了本地服务（`anbi`）：用支持项目级 MCP 配置的客户端（如 Claude Code）打开这个仓库，确认启用后就能直接查数、改本地看板（要先 `pnpm dev`）。

## 2. 接自己的环境

接入方做一次。示例服务端在 `examples/sales-demo/server/app.ts`，要换的有四处：

```ts
// 完整的生产拼装见 examples/sales-demo/server/production.ts，大多数情况填环境变量就够了（第 8 步）。下面是要接的四处
import { createApi, createDataService, createGatewayMeta, createHttpDict, createRepo, createRoles, createRules, createStarRocks, fileCopy, httpRoles, mysqlDb, openSqlite } from '@anbi/server';
import mysql from 'mysql2/promise';

// ① 配置库：单机用 SQLite 文件；多副本用 MySQL
const repo = await createRepo(openSqlite('/data/anbi.db'));   // 或 createRepo(mysqlDb(pool))
const { settings } = repo;                                     // 系统设置：超时、并发、缓存这些，平台管理员在界面上改

// ② 取数：搭建人用自己的 StarRocks 账号，看报表的人用空间账号。密码、令牌都从环境变量来
const sr = createStarRocks({
  fe: ['fe1:9030', 'fe2:9030'], connect: mysql.createConnection,
  service: { user, password },                        // 只用来登录和切换到搭建人（要有 IMPERSONATE 权限）
  accounts: { anbi_main: mainPassword },              // 空间账号：名字和密码。每个空间用一个，空间设置里只写名字
  rules: { user: rulesUser, password: rulesPassword }, // 只读权限表的账号
  account: u => u.id,                                 // 搭建人对应的 StarRocks 账号，默认同名
  settings
});
// 下面三个可以先不接：没有网关时填表名读表结构，没有字典时用数据集里写的枚举
const meta = createGatewayMeta({ url: gatewayUrl, token: u => tokenOf(u), copy: fileCopy('/data/gateway') });
const dict = createHttpDict({ url: dictUrl, appCode, secret, copy: fileCopy('/data/dict') });

// ③ 谁能看什么：用户角色从管理控制台读，每个人能看哪些行从 StarRocks 的权限表读
const roles = createRoles(repo, httpRoles({ url: consoleUrl, appCode, secret }));   // 先不接就写 createRoles(repo, undefined)
const rules = createRules({ read: sr.rules });
const data = createDataService(repo, { execute: sr.execute, roles, rules, meta, dict, settings });

// ④ 当前用户：沿用你们现有的登录态，从请求里拿到用户即可
const api = createApi({
  repo, data,
  auth: req => userFromSession(req),                 // 返回 null → 401
  admin: user => user.id === 'admin001',              // 保底的平台管理员，其他人在系统设置里加
  accounts: [{ name: 'anbi_main', source: '数据中台' }]   // 新建空间时能选的空间账号
});
```

- 切换身份失败就不查，不会用服务账号代查。空间账号只授权读推到这个空间的表，敏感字段照样打码。细节见 [对接数据平台](ARCHITECTURE.md#对接数据平台) 和 [StarRocks 注意事项](ARCHITECTURE.md#starrocks-注意事项)。
- 前端不发 SQL，只发结构化请求；服务端按数据集白名单生成 SQL。
- 没接管理控制台时，登录的人都能打开已发布的看板，不能用“大家看一样的”数据集。没接权限表时，“各看各的”查不出数。见 [权限](ARCHITECTURE.md#权限)。

**接好以后，先把空间设好：**

1. 平台管理员打开“全部空间”，给统一空间选空间账号、指定超管；要部门空间就新建。
2. 数据平台调接口把表推到空间。令牌在 `ANBI_SERVICE_TOKENS` 里配，只开放 `/spaces`：

   ```bash
   curl -X POST "https://<部署地址>/api/spaces/main/tables" -H "authorization: Bearer <服务令牌>" \
     -H "content-type: application/json" -d '{"add":["ads_pub.branch_fund_di"],"note":"审批编号"}'
   ```
3. 空间超管在“空间设置”里加搭建人，把表分给他们。
4. 看报表的人不用加进空间。发布看板时选用户角色，角色里的人就能看到。

## 3. 建数据集和看板

两种方式结果一样，选顺手的：

- **在界面上**：左下角“数据集” → 从分到的表里选，或写 SQL → 自动带出中文名、单位和口径 → 核对保存 → 点“用它新建看板”。看板上从左侧“组件库”拖图进来，双击改字段和样式。改完点“发布”，选给哪些用户角色看，他们才看到。
- **让 AI 建**：在页面助手或 Claude Code 里说“用 dw.ads_sales_d 建一个数据集，再建一个经营看板，放指标卡、趋势和区域排行”。AI 建好草稿，把链接给你，看过再发布。

改坏了：左下角“历史版本”里恢复。大改之前请空间超管在“全部快照”里记一次，出问题能整体回去。

数据集默认是“各看各的”：每个人只看到自己权限范围内的数。要让看的人都看到同一个数，请空间超管把数据集改成“大家看一样的”。规则见[权限](ARCHITECTURE.md#权限)。

## 4. 页面里的 AI 助手

不配置时用的是演示助手，只认几类固定说法。接真模型只需要在启动服务端时设环境变量，**前端不用重新打包，浏览器里也没有 Key**。不绑定哪一家：OpenAI 兼容接口（通义千问、DeepSeek、智谱 GLM、Kimi、豆包、vLLM / Ollama 私有部署，以及大多数公司模型网关）和 Anthropic 接口（Claude）都能接。

```bash
cp examples/sales-demo/.env.example examples/sales-demo/.env.local    # 然后编辑 .env.local
# 或者直接在启动命令前设置，例如：
ANBI_LLM_URL=https://dashscope.aliyuncs.com/compatible-mode/v1 ANBI_LLM_MODEL=qwen-plus ANBI_LLM_KEY=sk-... pnpm dev
```

| 变量 | 说明 |
|---|---|
| `ANBI_LLM_URL` | 模型接口地址。设置了就启用模型助手 |
| `ANBI_LLM_MODEL` | 模型名。OpenAI 兼容接口必填（如 `qwen-plus`、`deepseek-chat`、`glm-4.6`）；Anthropic 不填默认 `claude-opus-5-5` |
| `ANBI_LLM_KEY` | 上游要的 Key，只留在服务端。网关自己注入 Key 时不填 |
| `ANBI_LLM_PROTOCOL` | 接口格式 `openai` 或 `anthropic`。不填时按地址判断：`api.anthropic.com` 是 anthropic，其余都按 openai |
| `ANBI_LLM_FALLBACKS` | 只对 anthropic：网关不支持 beta 参数时设为 `off`，关闭拒答后自动换模型 |

常见地址（OpenAI 兼容接口写到版本号为止，系统会在后面接 `/chat/completions`）：

| 模型 | `ANBI_LLM_URL` |
|---|---|
| 公司模型网关 | 网关给的地址，如 `https://llm-gateway.example.com/v1` |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| DeepSeek | `https://api.deepseek.com` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` |
| vLLM / Ollama 私有部署 | `http://<主机>:8000/v1`、`http://<主机>:11434/v1` |
| Claude | `https://api.anthropic.com` |

模型要支持函数调用（tools）。助手每一步都靠调用工具完成，不支持的模型只能聊天，查不了数也改不了看板。

原理：浏览器把请求发到本系统的 `/api/llm/...`（OpenAI 兼容是 `/api/llm/chat/completions`，Anthropic 是 `/api/llm/v1/messages`），服务端加上 Key 转发给上游，流式结果原样返回。登录的人都能调用，别的网站发来的请求会被拒绝。页面启动时读 `/api/me` 里的 `assistant`，按其中的 `protocol` 选适配器，自动换成模型助手（助手标题旁显示模型名）。

自己写服务端时，对应的是 `createApi({ llm: { protocol, upstream, apiKey, model } })`。页面上用 `@anbi/ai/openai` 的 `createOpenAIAgent` 或 `@anbi/ai/claude` 的 `createClaudeAgent`，见 `examples/sales-demo/src/main.tsx`。业务口径（如“毛利指利润金额”）由平台管理员写在「系统设置 → AI」里，要换模型也在那里。只和一个空间有关的，由空间超管写在「空间设置 → 给 AI 的说明」里。别的接口格式：实现 `Agent` 接口（`send` / `reset` / `label`），工具执行用 `engineToolset(engine).run`。

## 5. 让外部 AI 操作 BI（MCP）

打开页面，左下角“AI 接入”，里面的地址已经按当前部署填好，点“复制”就行。

- **任何支持 MCP 的客户端或 Agent 平台**：填 `https://<部署地址>/api/mcp`（Streamable HTTP）。
- **Claude Code**：一条命令，之后所有项目都能用：

  ```bash
  claude mcp add --transport http --scope user anbi https://<部署地址>/api/mcp
  ```
- **团队共享**：把面板里的 `.mcp.json` 放进代码仓库根目录，支持项目级 MCP 配置的客户端（如 Claude Code）打开项目时会提示启用。
- **做报表的技能**：把仓库里的 `skills/anbi-report/` 整个目录装进 AI 平台的技能目录，AI 会按“先出设计稿、再建、检查、核对、交草稿”的步骤做。不装也能用，连接器自带简要规则。
- **身份**：MCP 请求和页面请求一样经过 `auth`。部署在登录网关后面、要在系统外带认证头时，接入方给 `<Anbi connect={{ api: './api', header: 'Authorization: Bearer <令牌>' }}>`，面板给出的命令里就会带上这个头。
- 连上之后可以直接说：“列出所有看板”“经营总览的销售趋势改成按周”“检查一下区域分析”。看报表的人只拿到查看类工具。能进几个空间时，说“换到某某空间”就行。

## 6. 接到 Agent 平台或自己的 Agent（tools）

**Agent 平台**（支持导入 OpenAPI 的平台）：导入 `https://<部署地址>/api/openapi.json`。每条命令是一个工具；文档说明里带着给 AI 的规则说明，可以直接当系统提示词。

**自己写的 Agent**：两个接口。

1. `GET /api/tools?format=openai` 拿到工具定义，直接放进模型请求的 `tools`。`openai` 适用于通义千问、DeepSeek、GLM 等 OpenAI 兼容模型，`anthropic` 适用于 Claude，不填是 MCP 的写法。返回里的 `guide` 是规则说明，放进系统提示词。
2. 模型要调用工具时，`POST /api/tools/<工具名>`，请求体就是工具参数：成功返回 `{ result }`，出错返回 `{ message }`。出错信息里带着可用的取值，原样交给模型，它会自己改正。
3. 同一段对话用同一个请求头 `x-anbi-session`，服务端会保留当前看板和查询条件。

```bash
curl "https://<部署地址>/api/tools?format=openai"
curl -X POST "https://<部署地址>/api/tools/query_data" -H "content-type: application/json" \
  -H "x-anbi-session: my-agent" -d '{"dims":["area"],"measures":["amount"],"sort":"amount","limit":5}'
```

循环的写法：

```
tools, guide ← GET /api/tools?format=openai（或 anthropic）
loop:
  回复 ← 模型(system = guide, tools, 对话)
  回复里没有工具调用 → 结束
  每个工具调用：结果 ← POST /api/tools/<name>（请求体 = 参数，带 x-anbi-session）
  把结果（或出错的 message）作为工具结果追加到对话
```

页面左下角“AI 接入”里也有这几个地址和命令。

## 7. 手机和其他系统：问数、分享、嵌入

典型场景：用户在手机 App 里问“今年华东各省销售额怎么样”，App 显示结论，下面是可以点、可以筛选的图。分两步：**问数由我们来答（MCP 的 `ask`）**，**结果页由 App 自己选怎么显示（链接或 iframe）**。

```
手机 App ──MCP 调 ask──→ anbi：我们的 AI 查数（只读，按提问人的权限）→ 生成结果页
         ←── text（结论）+ shares[]（url、embed）+ conversation（追问用）
显示：url 用浏览器或 WebView 打开；或者把 embed（iframe）放进 App 的页面
```

**1. 问数**（服务端要先配好模型，见第 4 步）

- MCP 客户端直接调 `ask` 工具；不用 MCP 的系统调 REST，效果一样：

  ```bash
  curl -X POST "https://<部署地址>/api/tools/ask" -H "content-type: application/json" \
    -d '{"question":"今年华东各省销售额怎么样","expires_days":7}'
  ```
- 返回：

  ```json
  { "result": {
      "text": "今年华东销售额 … 浙江最高 …\n查看图表：https://<部署地址>/?s=Xq3…",
      "conversation": "6f0c…",
      "shares": [{ "title": "华东各省销售额", "url": "https://<部署地址>/?s=Xq3…", "embed": "<iframe …>", "expires_at": "…" }] } }
  ```
  MCP 调用时，`text` 在 `content` 里，整个对象在 `structuredContent` 里。
- 追问（“那华南呢”）时把 `conversation` 传回来，上下文还在，一天内都能接着问。
- `expires_days` 设结果页链接的有效天数，1–90，不传是 30 天。
- 问数会话是只读的，改不了看板；只能查提问人能打开的看板里用到的数据，范围和他打开看板时一样。业务口径写在「系统设置 → AI」里。

**2. 显示结果页**（下游自己选）

| 方式 | 做法 | 适合 |
|---|---|---|
| 链接 | 用浏览器或 App 的 WebView 打开 `url` | 最快接入、原生 App、发到群里 |
| iframe 嵌入 | 把 `embed` 放进页面。嵌入模式不显示顶栏；内容高度变化时向宿主发 `{ type: 'anbi:height', height }`，宿主据此调整 iframe 高度 | 自己的 H5 问数界面，图和对话排在一起 |

结果页在手机上自动是手机布局；能筛选、联动、下钻、看数据。地址加 `theme=dark` 或 `theme=light` 固定主题。打开链接的人要能登录本系统（嵌进别的网站时，先在「系统设置 → 链接和嵌入」里加上那个网站），要能打开用到这些数据的看板，看到的数据按打开人自己的权限实时查，不是截图。

```js
// 宿主页面：按嵌入页的内容调整 iframe 高度
addEventListener('message', e => {
  if (e.origin === 'https://<部署地址的域名>' && e.data?.type === 'anbi:height') iframe.style.height = e.data.height + 'px';
});
```

**3. 人在页面上分享**

看板标题栏的“分享”按钮、组件菜单里的“分享”：选有效期（默认 30 天，最长按系统设置，默认 90 天），复制链接或嵌入代码。没发布的看板不能分享；链接不带权限，打开的人要自己能看这个看板。和 AI 用的是同一条 `share` 命令；AI 助手里说“把这个看板分享出去，三天有效”也可以。分享看板和组件时链接引用看板本身，看板改了分享页跟着变；看板删了链接就打不开了。

**整个系统嵌进别的系统**

- iframe：地址是 `https://<部署地址>/?space=<空间 id>#<看板 id>`。默认只允许同源页面嵌入，要嵌进别的网站时，平台管理员在「系统设置 → 链接和嵌入」里加上它的域名。
- React 组件：自己就是 React 的系统直接用 `<Anbi engine={engine} theme="light" hash={false} />`，写法见 `examples/sales-demo/src/main.tsx`。

## 8. 上线

```bash
pnpm build
PORT=8080 ANBI_DB=/data/anbi.db node examples/sales-demo/dist-server/main.js
```

上面是演示模式：SQLite 文件、模拟数据、不用登录，只适合自己看。正式环境用镜像：

```bash
docker build -f deploy/Dockerfile -t <仓库>/anbi:<版本> .
docker run --env-file anbi.env -p 8080:8080 --stop-timeout 45 <仓库>/anbi:<版本>
```

1. 复制 `deploy/env.example` 为 `anbi.env` 填好：配置库、公司登录、StarRocks、管理控制台。缺了哪些，启动时会一次列全。和权限有关的几项：

   | 变量 | 说明 |
   |---|---|
   | `ANBI_ADMIN_USERS` | 保底的平台管理员，填工号。其他人在系统设置里加 |
   | `ANBI_SR_SPACE_ACCOUNTS` | 空间账号，每行一个：`账号=密码@数据来源` |
   | `ANBI_SR_RULES_USER`、`ANBI_SR_RULES_PASSWORD` | 只读权限表的账号。不填时“各看各的”查不出数 |
   | `ANBI_CONSOLE_URL`、`ANBI_CONSOLE_APP_CODE`、`ANBI_CONSOLE_SECRET` | 管理控制台：用户角色、找人、登记看板。不填时登录的人都能打开已发布的看板 |
2. 在公司 IAM 登记回调地址：`<页面地址>api/auth/callback`。
3. 数据库账号没有建表权限时，先让 DBA 执行 `docker run --rm <镜像> node dist-server/main.js schema mysql` 打印的语句，并设 `ANBI_MIGRATE=off`。
4. 探针：存活 `/health`，就绪 `/ready`。可以直接开多个副本，不用粘住会话。
5. 从旧版本升级：先备份配置库，启动时自动升级。做了什么、升级后要人做什么，见[旧版本升级](ARCHITECTURE.md#旧版本升级)。
6. 平台管理员登录后先按[第 2 步](#2-接自己的环境)把空间设好，再打开目录底部的“系统设置”：产品名、配色、水印、能嵌入的网站、给 AI 的业务说明。以后要改也在这里，马上生效，不用重启。

演示模式能用的变量见 `examples/sales-demo/.env.example`。登录、权限、多副本、退出过程的细节见 [架构文档](ARCHITECTURE.md#部署)。

## 常见问题

| 现象 | 原因和处理 |
|---|---|
| 接口返回 401“请先登录” | `auth` 返回了 null。检查登录态有没有带到 `/api` |
| MCP 返回 403“不允许来自 … 的请求” | 浏览器从别的网站发起了请求。确实需要时把那个来源加进 `createApi({ allowedOrigins })` |
| 修改返回 409 | 别人先改了同一个看板。页面会自动载入最新内容并提示；AI 会重新读取后再改 |
| 助手标题旁显示“演示（无模型）” | 服务端没有设置 `ANBI_LLM_URL`（`/api/me` 里 `assistant` 是 null） |
| 助手提示“连不上模型服务” | `ANBI_LLM_URL` 写错，或服务端访问不到网关 |
| 启动时报“要写模型名” | OpenAI 兼容接口没有设 `ANBI_LLM_MODEL` |
| 助手提示“模型服务出错（404）” | 地址多写或少写了 `/v1`：OpenAI 兼容接口写到版本号为止；也可能是 `ANBI_LLM_PROTOCOL` 和上游格式不一致 |
| 助手只聊天，不查数也不改看板 | 模型不支持函数调用（tools），换一个支持的模型 |
| Agent 平台导入 OpenAPI 后地址不对 | 反向代理没有传转发头，设置 `ANBI_PUBLIC_URL` |
| 分享链接的地址不对（内网地址、少了路径） | 同上，设置 `ANBI_PUBLIC_URL`；页面不在接口的上一级时，自己写服务端用 `createApi({ pageUrl })` |
| 分享链接打开提示“链接已过期” | 分享时设了有效期，请分享人重新分享 |
| 嵌入的 iframe 显示空白或拒绝连接 | 嵌入方的网站没有加到「系统设置 → 链接和嵌入」，或加了以后没刷新页面 |
| 图上显示“你还没有……的数据权限，所以这里没有数据” | 权限表里没有给这个人登记范围，不是表里没数据。去申请数据权限 |
| 图上显示“暂时读不到你的权限，所以先不出数” | 权限表读不到，或者没有配 `ANBI_SR_RULES_USER`。读不到权限时一律不查 |
| 图上显示“……还没有登记过滤方式” | 请数仓登记这张表按什么过滤，不用过滤的也要写明 |
| 有人说打不开看板、数不对 | 空间超管用“权限检查”，选人和看板，会写明停在哪一步、为什么 |
| 看板发布了，别人看不到 | 发布时没有选他的用户角色，或者没选角色 |
| 指标显示“—” | 这个指标是表里算好的比率或去重数，不能把多行合成一行。按说明换维度，或者改成公式、在底表上去重 |
| 提示“你还没有 StarRocks 账号” | 搭建人预览用本人的账号，请数据平台开通。看报表的人不需要 |
| 提示“空间账号连不上” | 空间设置里的账号没有配密码，或者密码不对。检查 `ANBI_SR_SPACE_ACCOUNTS` |
| MCP 里没有 `ask` 工具 | 服务端没有配置模型（`ANBI_LLM_URL`） |
| 启动时打印 SQLite ExperimentalWarning | Node 24 的 `node:sqlite` 的提示，不影响使用 |
