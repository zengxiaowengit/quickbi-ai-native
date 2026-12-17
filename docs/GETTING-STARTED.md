# 从 0 开始

按顺序做。第 1 步几分钟就能看到效果；后面每一步只做自己需要的。

| 我想… | 要做的 | 见 |
|---|---|---|
| 先看看效果 | `pnpm install && pnpm dev` | [1](#1-本地跑起来) |
| 接我们自己的 StarRocks、配置库和登录 | 改示例服务端里的三处 | [2](#2-接自己的环境) |
| 建数据集和看板 | 在界面上点，或者让 AI 建 | [3](#3-建数据集和看板) |
| 页面里的 AI 助手用真模型 | 设一个环境变量 | [4](#4-页面里的-ai-助手) |
| 让 Claude Code 等 AI 客户端操作 BI | 复制一条命令 | [5](#5-让外部-ai-操作-bimcp) |
| 接到 Agent 平台或自己写的 Agent | 导入一个地址，或调两个接口 | [6](#6-接到-agent-平台或自己的-agenttools) |
| 嵌到别的系统里 | iframe 或 React 组件 | [7](#7-嵌到别的系统里) |
| 上线 | `pnpm build`，再用 node 启动 | [8](#8-上线) |

后面三种 AI 接入方式（第 4–6 步）走的是同一批命令：和界面上的按钮一样校验，修改进同一份版本历史（标为 AI），所有打开的页面实时更新，改坏了可以回滚。

## 1. 本地跑起来

需要 Node 24、pnpm 10。

```bash
pnpm install
pnpm dev          # http://localhost:5181
```

- 自带模拟数仓和几个示例看板，不需要连 StarRocks。
- 地址加 `?user=viewer` 是只读用户，加 `?user=analyst` 是另一个能编辑的用户，可以开两个窗口看实时同步。
- 用 Claude Code 打开这个仓库时，根目录的 `.mcp.json` 已经配好了本地服务（`litebi`），确认启用后就能让 Claude Code 直接查数、改本地看板（要先 `pnpm dev`）。

## 2. 接自己的环境

接入方做一次。示例服务端在 `examples/sales-demo/server/app.ts`，要换的只有三处：

```ts
import { createApi, createDataService, createRepo, mysqlDb, openSqlite, starrocks } from '@litebi/server';
import mysql from 'mysql2/promise';

// ① 配置库：单实例用 SQLite 文件；多实例用 MySQL
const repo = await createRepo(openSqlite('/data/litebi.db'));   // 或 createRepo(mysqlDb(pool))

// ② 取数：以当前用户的身份查 StarRocks，行列权限由 SR 生效
const data = createDataService(repo, {
  execute: starrocks({ connect: user => mysql.createConnection({ host, port: 9030, user: user.id, password: tokenOf(user) }) })
});

// ③ 当前用户：沿用你们现有的登录态，从请求里拿到用户即可
const api = createApi({
  repo, data, settings,
  auth: req => userFromSession(req),                 // 返回 null → 401
  authorize: (user, action) => action === 'ai' || isEditor(user)   // edit：能不能改配置；ai：能不能用 AI 接口
});
```

- `starrocks()` 只用文本协议、每次查询用新连接，避开了会让行列权限失效的几种用法。用服务账号连接再切换身份时，传 `runAs: user => SR 用户名`（需要 IMPERSONATE 权限）。细节见 [StarRocks 注意事项](ARCHITECTURE.md#starrocks-注意事项)。
- 前端不发 SQL，只发结构化请求；服务端按数据集白名单生成 SQL。
- 数据权限不在本系统判断，`authorize` 只管能不能改配置、能不能用 AI 接口。

## 3. 建数据集和看板

两种方式结果一样，选顺手的：

- **在界面上**：顶栏“编辑” → 左下角“配置 · 数据集” → 选 SR 表 → 读字段 → 标出维度、指标、日期列 → 保存；然后“+ 看板”，在看板上“添加组件”。
- **让 AI 建**：在页面助手或 Claude Code 里说“用 dw.ads_sales_d 建一个数据集，再建一个经营看板，放指标卡、趋势和区域排行”。AI 会依次调用 `list_columns` → `save_dataset` → `create_dashboard` → `add_widget` → `check_dashboard`，你在页面上实时看到。

改坏了：左下角“配置 · 版本与发布”里恢复某个版本；大改之前打一个发布标签，可以整体回退。

## 4. 页面里的 AI 助手

不配置时用的是演示助手，只认几类固定说法。接真模型只需要在启动服务端时设环境变量，**前端不用重新打包，浏览器里也没有 Key**：

```bash
cp examples/sales-demo/.env.example examples/sales-demo/.env.local    # 然后编辑 .env.local
# 或者直接在启动命令前设置：
LITEBI_LLM_URL=https://llm-gateway.example.com pnpm dev
```

| 变量 | 说明 |
|---|---|
| `LITEBI_LLM_URL` | 公司模型网关地址，或 `https://api.anthropic.com`。设置了就启用模型助手 |
| `LITEBI_LLM_KEY` | 上游要的 Key，只留在服务端。网关自己注入 Key 时不填 |
| `LITEBI_LLM_MODEL` | 可选，默认 `claude-opus-5-5` |
| `LITEBI_LLM_FALLBACKS` | 网关不支持 beta 参数时设为 `off`，关闭拒答后自动换模型 |

原理：浏览器把请求发到本系统的 `/api/llm/v1/messages`，服务端加上 Key 转发给上游，流式结果原样返回。只有能用 AI 接口的用户能调用，别的网站发来的请求会被拒绝。页面启动时读 `/api/me` 里的 `assistant`，不为空就自动换成模型助手（顶栏助手标题旁显示模型名）。

自己写服务端时，对应的是 `createApi({ llm: { upstream, apiKey, model } })`。业务口径（如“毛利指利润金额”）写在 `createClaudeAgent` 的 `instructions` 里，见 `examples/sales-demo/src/main.tsx`。

## 5. 让外部 AI 操作 BI（MCP）

打开页面，左下角“配置 · AI 接入”，里面的地址已经按当前部署填好，点“复制”就行：

```bash
claude mcp add --transport http --scope user litebi https://<部署地址>/api/mcp
```

- **团队共享**：把面板里的 `.mcp.json` 放进代码仓库根目录，团队成员用 Claude Code 打开项目时会提示启用。
- **其他 MCP 客户端**：填 `https://<部署地址>/api/mcp`（Streamable HTTP）。
- **身份**：MCP 请求和页面请求一样经过 `auth`。部署在登录网关后面、要在系统外带认证头时，接入方给 `<LiteBI connect={{ api: './api', header: 'Authorization: Bearer <令牌>' }}>`，面板给出的命令里就会带上这个头。
- 连上之后可以直接说：“列出所有看板”“经营总览的销售趋势改成按周”“检查一下区域分析”。只读用户只拿到查看类工具。

## 6. 接到 Agent 平台或自己的 Agent（tools）

**Agent 平台**（支持导入 OpenAPI 的平台）：导入 `https://<部署地址>/api/openapi.json`。每条命令是一个工具；文档说明里带着给 AI 的规则说明，可以直接当系统提示词。

**自己写的 Agent**：两个接口。

1. `GET /api/tools?format=anthropic`（或 `openai`；不填是 MCP 的写法）拿到工具定义，直接放进模型请求的 `tools`。返回里的 `guide` 是规则说明，放进系统提示词。
2. 模型要调用工具时，`POST /api/tools/<工具名>`，请求体就是工具参数：成功返回 `{ result }`，出错返回 `{ message }`。出错信息里带着可用的取值，原样交给模型，它会自己改正。
3. 同一段对话用同一个请求头 `x-litebi-session`，服务端会保留当前看板和查询条件。

```bash
curl "https://<部署地址>/api/tools?format=anthropic"
curl -X POST "https://<部署地址>/api/tools/query_data" -H "content-type: application/json" \
  -H "x-litebi-session: my-agent" -d '{"dims":["area"],"measures":["amount"],"sort":"amount","limit":5}'
```

循环的写法：

```
tools, guide ← GET /api/tools?format=anthropic
loop:
  回复 ← 模型(system = guide, tools, 对话)
  回复里没有工具调用 → 结束
  每个工具调用：结果 ← POST /api/tools/<name>（请求体 = 参数，带 x-litebi-session）
  把结果（或出错的 message）作为工具结果追加到对话
```

页面左下角“配置 · AI 接入”里也有这几个地址和命令。

## 7. 嵌到别的系统里

- **iframe**：地址是 `https://<部署地址>/#<看板 id>`。默认只允许同源页面嵌入，要嵌进别的网站时设置 `LITEBI_FRAME`（允许嵌入的站点，空格分隔）。
- **React 组件**：自己就是 React 的系统直接用 `<LiteBI engine={engine} theme="light" hash={false} />`，写法见 `examples/sales-demo/src/main.tsx`。
- 嵌入地址参数、单个组件嵌入、和宿主页面通信在规划中，见 [产品形态](PRODUCT-FORMS.md#b-嵌入整个看板或单个组件)。

## 8. 上线

```bash
pnpm build
PORT=8080 LITEBI_DB=/data/litebi.db node examples/sales-demo/dist-server/main.js
```

一个 Node 进程同时提供页面和接口，运行时只依赖 Node 自带模块（接 MySQL、StarRocks 时另装 `mysql2`）。启动目录下有 `.env.local` 时会读进来。

| 变量 | 说明 |
|---|---|
| `PORT` | 端口，默认 8080 |
| `LITEBI_DB` | 配置库文件，默认 `.data/litebi.db` |
| `LITEBI_STATIC` | 页面目录，默认 `dist-server` 旁边的 `dist` |
| `LITEBI_PUBLIC_URL` | 对外的接口地址，如 `https://bi.example.com/api`。反向代理没有传 `X-Forwarded-Host` / `X-Forwarded-Proto` 时要填，OpenAPI 文档里的地址用它 |
| `LITEBI_FRAME` | 允许用 iframe 嵌入的站点 |
| `LITEBI_LLM_*` | 页面助手的模型，见第 4 步 |

- 健康检查：`GET /api/health`（不需要登录），返回当前修订号。
- 多实例部署用 MySQL 配置库，另外要把各实例的提交广播出去，见 [已知限制](ARCHITECTURE.md#已知限制和后续工作)。

## 常见问题

| 现象 | 原因和处理 |
|---|---|
| 接口返回 401“请先登录” | `auth` 返回了 null。检查登录态有没有带到 `/api` |
| MCP 返回 403“不允许来自 … 的请求” | 浏览器从别的网站发起了请求。确实需要时把那个来源加进 `createApi({ allowedOrigins })` |
| 修改返回 409 | 别人先改了同一个看板。页面会自动载入最新内容并提示；AI 会重新读取后再改 |
| 助手标题旁显示“演示（无模型）” | 服务端没有设置 `LITEBI_LLM_URL`（`/api/me` 里 `assistant` 是 null） |
| 助手提示“连不上模型服务” | `LITEBI_LLM_URL` 写错，或服务端访问不到网关 |
| Agent 平台导入 OpenAPI 后地址不对 | 反向代理没有传转发头，设置 `LITEBI_PUBLIC_URL` |
| 启动时打印 SQLite ExperimentalWarning | Node 24 的 `node:sqlite` 的提示，不影响使用 |
