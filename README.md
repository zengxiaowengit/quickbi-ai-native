# ANBI

替代现有 BI 的看板产品。BI 开发在界面上搭，AI 通过接口搭，做出来的是同一种报表，存在同一个配置库里。

- **只做可视化**。表由数据平台加工，每个人能看哪些行登记在 StarRocks 的权限表里，用户角色在管理控制台配。ANBI 有什么数据就显示什么，照登记的权限过滤，不另建一套。
- **按空间管理**。看板、数据集、表和成员都归到空间，每个空间有自己的超管和搭建人。
- **对标 Quick BI 的看板搭建和数据对接**，其他模块不做。
- **人能做的 AI 都能做**。界面上每个动作都是一条命令，页面助手、MCP、REST 用的是同一批。

| 想做什么 | 看哪里 |
|---|---|
| 跑起来、接环境、接模型、上线 | [从 0 开始](docs/GETTING-STARTED.md) |
| 怎么设计的、接口、表结构、部署细节 | [架构说明](docs/ARCHITECTURE.md) |
| 示例怎么用，接入方要提供什么 | [示例说明](examples/sales-demo/README.md) |
| 接下来做什么，怎么推广 | [融合产品方案](docs/PRODUCT-PLAN.md)（待评审） |
| 空间、角色和权限的规则和设计 | [功能说明](docs/功能说明/空间和权限.md)、[权限执行设计](docs/版本/V0.1/详细设计/SPC-008-权限执行.md)（代码先写了，设计待评审） |
| 点着看空间和权限的原型 | [原型](prototype/README.md) |
| 怎么一起干活 | [项目规则](CLAUDE.md)、[协作规范](docs/协作规范.md)、[提交规范](CONTRIBUTING.md) |
| 除了看板还能放到哪里 | [产品形态](docs/PRODUCT-FORMS.md) |
| 让 AI 按规范做报表 | [skills/anbi-report](skills/anbi-report/SKILL.md) |

## 跑起来

需要 Node 24、pnpm 10。

```bash
pnpm install
pnpm dev          # http://localhost:5181，自带模拟数据，不用连任何外部系统
pnpm check        # 类型检查 + 测试
pnpm build && pnpm start      # 打包后运行，http://localhost:8080
```

地址加 `?user=viewer` 换成看报表的人，其他演示用户见[示例说明](examples/sales-demo/README.md)。

## 有什么

- **看板**：21 种组件；拖拽摆放、对齐、多选、自由画布；页签、公共区；手机排版单独调整；深浅色主题；七套图表配色，也可以填公司的颜色。
- **查询条件**：日期、下拉、树形、数值、文字；级联；跨数据集对应字段；可以只管某几个图或某个页签。
- **分析**：联动、下钻、跳转、看明细、排序、时间粒度切换；同比、环比、占比、累计、排名等快速计算；辅助线、条件格式。
- **空间和角色**：平台管理员建空间，空间超管加成员、分配表，搭建人搭看板，发布时选给哪些用户角色看。
- **数据权限**：数据集可以“各看各的”，按每个人的权限过滤；也可以“大家看一样的”。有人看不到数时，用权限检查看停在哪一步。
- **数据集**：选表或写 SQL，自动带出中文名、单位、口径、编码；公式指标、比率、去重人数、期末值按正确口径汇总。
- **草稿和发布**：改的是草稿，发布后看的人才看到；发布前自动检查；每次修改都有历史，能撤销、恢复、整体回退。
- **导出**：Excel（带多级表头和格式）、CSV、图片、排好版的打印和 PDF；带水印。
- **分享和嵌入**：看板、单个组件、问数结果都能生成链接或嵌入代码，有期限，按打开人的权限实时查。
- **AI**：页面助手（通义、DeepSeek、GLM、Claude、公司网关都能接）；MCP；OpenAPI；服务端问数。
- **系统设置**：产品名、配色、水印、可嵌入的网站、AI 用的模型和业务说明、查询和导出上限、检查规则、平台管理员名单，平台管理员在界面上改，马上生效，不用发版。
- **数据对接**：StarRocks，搭建人用本人账号查，看报表的人用空间账号加条件查；数据网关给表说明和口径；平台字典给编码名称；血缘接口给中台。

## 代码在哪

一个 pnpm 工作区，四个包加一个示例。除了 React 和 ECharts 没有引入界面库。

```
packages/core      引擎：命令、组件取数、校验、SQL 生成、排版、口径计算。纯 TypeScript，浏览器和 Node 共用
packages/react     界面：看板、编辑、导出
packages/ai        页面助手和模型适配器
packages/server    服务端：配置库、查询、登录和权限接入、MCP、分享、监控
examples/sales-demo   接入示例：演示数据、演示用户，以及生产环境的拼装 server/production.ts
skills/anbi-report    给 AI 平台装的做报表技能
deploy/               镜像和环境变量说明
prototype/            可点的原型，不进产品
```

从这几个文件读起：

| 文件 | 内容 |
|---|---|
| [core/src/types.ts](packages/core/src/types.ts) | 看板、数据集、查询条件长什么样 |
| [core/src/engine.ts](packages/core/src/engine.ts) | 状态、执行命令、取数、保存和同步 |
| [core/src/commands/](packages/core/src/commands/) | 全部命令，分读取、查看、编辑、空间四个文件 |
| [core/src/space.ts](packages/core/src/space.ts) | 空间设置，三种平台角色能做什么 |
| [core/src/widgets.ts](packages/core/src/widgets.ts) | 每种组件查什么数 |
| [react/src/widgets/](packages/react/src/widgets/) | 每种组件怎么画 |
| [server/src/api.ts](packages/server/src/api.ts)、[data.ts](packages/server/src/data.ts)、[repo.ts](packages/server/src/repo.ts) | 接口、查询、配置库 |
| [server/src/decide.ts](packages/server/src/decide.ts) | 查数前的权限判断：能不能看、用哪个账号、加什么条件 |

## 还没验证的

代码都写好了，也用假的服务测过，但**还没连过真实环境**：StarRocks、数据网关、平台字典、公司登录、管理控制台、MySQL、真实模型、镜像构建。管理控制台和平台字典的接口、读每个人数据范围的视图还没定。由 ANBI 按权限加条件的做法还在评审，没有在真实的大表上测过。浏览器只用 Chrome 看过。
