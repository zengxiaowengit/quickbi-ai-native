# 示例：销售看板

这是 ANBI 的一个接入示例，演示接入方要提供哪些东西，以及人和 AI 怎么使用、怎么配置。产品本身的设计见 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)。

## 运行

在仓库根目录执行：

```bash
pnpm install
pnpm dev        # 开发：http://localhost:5181（页面和 /api 在同一个端口）
pnpm build      # 打包页面（dist/）和服务端（dist-server/main.js）
pnpm start      # 运行打包结果：http://localhost:8080，可用 PORT、ANBI_DB 指定端口和数据库文件
pnpm check      # 类型检查 + 测试
```

- 配置库是 `examples/sales-demo/.data/anbi.db`（SQLite）。首次启动时写入出厂配置，之后的修改都存在里面，重启后还在。想回到出厂状态，停掉服务后删除 `.data/anbi.db*` 再启动。
- 数据来自服务端内存里模拟的几张 StarRocks 表，表说明来自模拟的数据网关，都不需要连接外部系统。
- 边界场景：开发时打开 http://localhost:5181/test/gallery.html，可以看到没有数据、只有一条、全是 0、有正有负、类别很多名称很长、极大极小、时间有缺口、没有去年同期等 10 种数据下每个组件的样子（左侧切换，加 `?theme=dark` 看深色）。数据和自动测试用的是同一份（`packages/react/test/scenarios.ts`），只在内存里，不影响配置库。
- 演示用户：默认是“示例用户”（可编辑）。页面地址后面加 `?user=analyst` 是“分析师小王”（可编辑），加 `?user=viewer` 是“只读访客”，加 `?user=east` 只能看华东大区和上海、江苏、浙江三个分公司，加 `?user=newcomer` 还没有分配数据范围（查出来是 0 行，会说明原因），加 `?user=region` 是“区域运营”（只能看和改“区域分析”，以及自己新建的看板），加 `?user=partner` 是“合作方”（只能看“区域分析”，不能导出）。用两个浏览器窗口分别以不同用户打开，可以看到修改实时同步、同时修改时的冲突提示。

## 接入方提供了什么

| 文件 | 内容 | 生产环境换成 |
|---|---|---|
| `server/app.ts` | 组装服务端：配置库、查询服务、认证（演示用户由请求头 `x-anbi-user` 选择）、授权（只读访客不能改配置） | `server/production.ts`：MySQL、StarRocks、数据网关、平台字典、公司登录、菜单权限，都从环境变量接上 |
| `server/seed.ts` | 出厂配置：5 个数据集（销售、营业部资金、客户成交明细、客户月汇总、实时成交），3 个目录，8 个看板。“客户经营”用了两个数据集，“公司日报”用公共账号查 | 不需要：由管理员、业务人员或 AI 在界面 / 接口上创建 |
| `server/mock-warehouse.ts` | 模拟数仓（固定随机种子）：每张表的内容见文件开头。查询走和生产一样的 `toSql()`，行权限的规则表和真的一样，最后一步在内存 SQLite 里执行 | StarRocks |
| `server/mock-gateway.ts` | 模拟的数据网关：说同样的 MCP 协议，返回表说明、登记的口径、权限申请结果 | 数据网关的地址和令牌 |
| `server/main.ts` | 启动：按 `ANBI_MODE` 选演示或生产模式，一个 Node 进程同时提供页面和 `/api`；`schema mysql` 打印建表语句 | 不用改 |
| `vite.config.ts` | 开发时把 `server/app.ts` 挂在 `/api` 下 | — |
| `src/main.tsx` | 前端：`/api/me` 取当前用户，`createHttpStore` / `createHttpSource` 连服务端 | 去掉 `?user=` 演示逻辑 |
| `src/demo-agent.ts` | 演示助手：不接模型，只认几类说法 | 服务端配置模型后自动改用真模型（OpenAI 兼容或 Claude） |

## 看数

- 左侧切换看板；查询栏选时间和筛选条件后点“查询”；“重置”恢复默认条件。
- **联动**：点击饼图扇区、柱子、表格行，其他组件按这个值筛选。查询栏下方会出现联动标签，点击标签取消联动。
- **下钻**：“区域订单销售情况”可以从区域下钻到省份、城市，用面包屑返回。
- **跳转**：点击带跳转的组件会打开“订单明细”并带上条件，用“返回”回到原看板。
- **组件菜单（⋮）**：查看数据、查看 SQL、放大、导出 Excel、导出 CSV、导出图片、分享。整张看板在右上角导出 Excel 或 PDF。
- **分享**：看板标题栏的分享按钮或组件菜单的“分享”，选有效期后复制链接或嵌入代码。打开链接（`?s=<id>`）看到的是实时数据，手机上是手机布局；地址加 `embed=1` 是嵌入模式（没有顶栏，把高度告诉宿主页面）。只读访客也能分享。
- **组件说明**：标题旁有 ⓘ 的组件，点开可以看说明和指标口径。
- **主题**：顶栏的“主题”按钮选跟随系统、浅色或深色，按用户保存，下次打开还是这个主题；只读访客也能切。
- **示例里已经配好的效果**：经营总览的柱图有平均线，交叉表有占比、同比和条件格式（利润率低于 10% 标 ✕，同比下降标 !）；区域分析的排行带同比；产品分析的子类排行取前 8 项，其余合并成“其他”。

## 配置（编辑模式）

有编辑权限的用户点顶栏“编辑”进入编辑模式，改完点“完成编辑”。修改立即保存到配置库，顶栏显示保存状态；其他打开的页面会收到“XX 修改了……”的提示并自动更新。

- **目录**：左侧“+ 看板”“+ 目录”；目录和看板右边的 ⋮ 可以重命名、上移下移、移到其他目录、复制、删除。
- **看板**：标题栏的“看板设置”改标题、说明、目录和查询栏里的筛选项；“检查”逐个运行组件，列出出错、没数据、类别太多的组件。
- **组件**：“+ 添加组件”或组件上的 ✎ 打开组件编辑器：
  - 数据：图表类型、标题、维度、指标、系列、**提示信息里额外显示的指标**、前 N 项和“其他”、快速计算、组件筛选；
  - 样式：宽度、高度、说明、数据标签、平滑、图例、辅助线、数值格式、排行条目是否铺满高度、类别多时是否出现滚动条；
  - 交互：联动、下钻路径、跳转目标；
  - JSON：直接编辑定义（固定颜色、条件格式、页签在这里改）。

  右侧按当前查询条件实时预览，不合法时底部直接提示原因。组件的 ⋮ 里还有显示设置、复制、前移后移、移除。
- **数据集**：三个入口都打开同一个面板——左下角“配置 · 数据集”；编辑模式下看板标题栏的“数据集 · 销售订单”（直接定位到这个看板用的数据集）；看板设置、组件编辑器里的“修改数据集”链接（叠在当前窗口上打开，关掉后原来填的内容还在，新加的字段马上能选）。新建时选一张表或写一条 SQL，自动带出维度、指标、中文名、单位和口径，核对后保存；保存后新建看板时就能选。被看板用到的字段不能删。
- **版本与发布**：左下角“配置 · 版本与发布”（或看板标题栏的“历史”）：
  - 历史版本：每个文档的每次修改，谁改的、人还是 AI、和当前内容的差别，可以恢复到任意版本；
  - 回收站：删掉的看板、数据集，可以恢复；
  - 发布标签：给当前全部配置打一个标签，之后可以整体回到这个状态。
- 每一步修改都可以撤销 / 重做（顶栏箭头）。

只读访客看不到这些入口，接口也会拒绝修改（403）。

## AI 助手（页面里）

点顶栏的“AI 助手”打开面板。面板列出每一步调用了什么命令；这一轮改了配置时可以“撤销这一轮的修改”。

**AI 和看板联动**：
- 看板 → AI：组件菜单（⋮）里的“AI 解读”，AI 读这个组件当前的数据讲重点；点图联动后，联动标签旁的“让 AI 分析「X」”，AI 把这一项和整体对比。
- AI → 看板：问“只看直营门店”“分析一下销售渠道「经销商」”，AI 改查询条件或把看板联动到这一项；改配置（提示信息、快速计算、新建看板）立即出现在看板上。
- 示例问题按当前看板生成，换看板就跟着变。

**没有配置模型时**用的是演示助手。它不理解自由文本，只认得这些说法：

- 今年哪个区域销售额最高？利润率呢？（指标、维度按当前数据集的名称认，换成别的数据集也能问，例如“哪个渠道好友渗透率最高”）
- 华东哪个省份利润最高
- 解读「各渠道渗透率对比」、分析一下销售渠道「经销商」
- 只看华东的线上商城、近 30 天
- 按月看趋势
- 柱图显示数据标签、加平均线
- 交叉表加上同比 / 占比
- 柱图提示里加上利润
- 新建一个渠道分析看板、新建一个运营专题目录
- 检查一下这个看板、这个看板谁改过
- 打个发布标签
- 切换到深色主题、改成浅色、跟随系统
- 撤销、重置条件

**接入真模型**：服务端设环境变量即可，前端不用重新打包。通义千问、DeepSeek、智谱 GLM、Kimi、vLLM / Ollama、公司模型网关等 OpenAI 兼容接口，和 Claude 都能接。把 `.env.example` 复制成 `examples/sales-demo/.env.local` 再改，或者直接写在启动命令前：

```bash
ANBI_LLM_URL=https://dashscope.aliyuncs.com/compatible-mode/v1   # OpenAI 兼容接口写到版本号为止；Claude 写 https://api.anthropic.com
ANBI_LLM_MODEL=qwen-plus                                         # OpenAI 兼容接口必填；Claude 不填默认 claude-opus-5-5
# ANBI_LLM_KEY=...                                               # 上游要的 Key，只留在服务端；网关自己注入 Key 时不填
# ANBI_LLM_PROTOCOL=openai                                       # 不填按地址判断：api.anthropic.com 是 anthropic，其余是 openai
# ANBI_LLM_FALLBACKS=off                                         # 只对 anthropic：网关不支持 beta 参数时关闭服务端自动换模型
```

浏览器把请求发到 `/api/llm/...`，服务端加上 Key 转发给上游，浏览器里没有 Key。页面从 `/api/me` 的 `assistant` 知道服务端配了模型和接口格式，自动换成对应的模型助手。模型要支持函数调用（tools）。

## 外部 AI 通过接口搭建看板

服务跑起来之后，AI 不需要改代码、不需要发布，直接连接口就能建目录、建看板、加组件、调提示信息、检查、回滚。修改实时出现在所有打开的页面上，历史里记作“AI”。

页面左下角“配置 · AI 接入”里有下面这些地址和命令，已经按当前地址填好，可以直接复制。根目录的 `.mcp.json` 已经配好了本地服务，支持项目级 MCP 配置的客户端（如 Claude Code）打开本仓库就能连上。

**MCP**（任何支持 MCP 的客户端填 `http://localhost:5181/api/mcp`；Claude Code 用下面一条命令）：

```bash
claude mcp add --transport http --scope user anbi http://localhost:5181/api/mcp
# 以只读身份连：加 --header "x-anbi-user: viewer"（只拿到查看类工具）
```

连上之后可以直接说“在经营分析目录下建一个渠道分析看板，有指标卡、各渠道销售额柱图（提示里带利润和利润率）、渠道 × 区域交叉表，建完检查一遍”。

示例库里的「私域运营 / 企微私域渗透率」就是这样建出来的：读 `demo.ads_wecom_private_d` 的说明（`describe_table`）→ 建数据集「企微私域运营」和 8 个渗透率指标（`save_dataset`）→ 查数核对（`query_data`）→ 建目录和看板 → 逐个加 8 个组件 → `check_dashboard` → 调整提示信息、换掉表达力弱的图 → 打发布标签。打开着的页面上每一步都实时出现。

**REST**（脚本、不支持 MCP 的智能体）：

```bash
curl -s localhost:5181/api/tools | head -c 300                               # 工具列表
curl -s -X POST localhost:5181/api/tools/list_dashboards -H 'content-type: application/json' -d '{}'
# 同一个会话：先打开看板，再检查它
curl -s -X POST localhost:5181/api/tools/open_dashboard -H 'content-type: application/json' -H 'x-anbi-session: s1' -d '{"dashboard":"region"}'
curl -s -X POST localhost:5181/api/tools/check_dashboard -H 'content-type: application/json' -H 'x-anbi-session: s1' -d '{}'
```

请求体就是命令参数，返回 `{ result }`。带上同一个 `x-anbi-session` 的请求共用查看状态（当前看板、筛选条件）。

**Agent 平台和自己写的 Agent**：

```bash
curl -s localhost:5181/api/openapi.json | head -c 300                # OpenAPI 文档，Agent 平台“从 URL 导入”
curl -s "localhost:5181/api/tools?format=openai" | head -c 300        # 函数调用格式的工具定义（Claude 用 format=anthropic），guide 是规则说明
```

## 手机 App、别的系统问数

服务端配置了模型（见上面“AI 助手”）后，MCP 里多一个 `ask` 工具，REST 是 `POST /api/tools/ask`：我们的 AI 在只读会话里查数作答，结果页做成分享链接。

```bash
curl -s -X POST localhost:5181/api/tools/ask -H 'content-type: application/json' \
  -d '{"question":"今年华东各省销售额怎么样","expires_days":7}'
# 返回 { result: { text, conversation, shares: [{ title, url, embed, expires_at }] } }
# 追问：带上上一次的 conversation
curl -s -X POST localhost:5181/api/tools/ask -H 'content-type: application/json' \
  -d '{"question":"那华南呢","conversation":"<上一次返回的 conversation>"}'
```

`url` 用浏览器或 WebView 打开，`embed` 是 iframe 代码。不传 `expires_days` 时链接永久有效。

完整步骤见 [从 0 开始](../../docs/GETTING-STARTED.md)。

## 给浏览器自动化用的入口

页面把引擎挂在 `window.anbi` 上。浏览器类智能体或调试脚本可以直接调用：

```js
await anbi.run('set_query', { filters: [{ field: 'area', values: ['华东'] }] }, 'ai');
anbi.tools();   // 全部命令的工具定义
anbi.log;       // 操作日志
```
