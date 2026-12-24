<div align="center">

<img src="examples/sales-demo/src/logo.svg" width="112" alt="ANBI 的图标：一只猫头鹰，眼睛是环图">

# ANBI

### AI 和人，搭同一张看板

开源的 AI 原生 BI。说一句话，AI 把看板搭出来；不满意，直接上手拖。<br>
改动实时出现在每个人的屏幕上，能撤销，有历史，分得清是谁改的。

[**在线试用**](https://zengxiaowengit.github.io/quickbi-ai-native/) · [21 种组件](#21-种组件拖进来就能用) · [快速开始](#快速开始) · [接入 AI](#接入-ai) · [架构](#架构) · [English](README.en.md)

[![测试](https://github.com/zengxiaowengit/quickbi-ai-native/actions/workflows/ci.yml/badge.svg)](https://github.com/zengxiaowengit/quickbi-ai-native/actions/workflows/ci.yml)
[![在线试用](https://img.shields.io/badge/在线试用-打开就能改-2f5bdb)](https://zengxiaowengit.github.io/quickbi-ai-native/)
[![MCP](https://img.shields.io/badge/MCP-开箱即用-f59e0b)](#接入-ai)
[![Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-green)](LICENSE)

</div>

![左边跟 AI 说一句，右边同事的看板马上多出一张图；他拖动位置，AI 接着加](docs/images/live.gif)

<p align="center"><sub>两个窗口、两个人。左边跟 AI 说一句，右边马上多出一张图；他拖一下位置，AI 接着加下一张。</sub></p>

## 21 种组件，拖进来就能用

从组件库拖到画布上，字段自动配好；或者跟 AI 说一句“加一张桑基图”。点图上的一块，能联动、下钻、跳转、看明细。

<table>
<tr>
<td width="230"><b>指标</b><br>离目标差多少</td>
<td align="center" width="112"><img src="docs/images/widgets/kpi.svg" height="30" alt=""><br>指标卡</td>
<td align="center" width="112"><img src="docs/images/widgets/gauge.svg" height="30" alt=""><br>仪表盘</td>
<td colspan="3"></td>
</tr>
<tr>
<td width="230"><b>趋势</b><br>和去年比怎么变</td>
<td align="center" width="112"><img src="docs/images/widgets/trend.svg" height="30" alt=""><br>趋势图</td>
<td align="center" width="112"><img src="docs/images/widgets/area.svg" height="30" alt=""><br>面积图</td>
<td colspan="3"></td>
</tr>
<tr>
<td width="230"><b>比较</b><br>谁领先，谁落后</td>
<td align="center" width="112"><img src="docs/images/widgets/bar.svg" height="30" alt=""><br>柱图</td>
<td align="center" width="112"><img src="docs/images/widgets/combo.svg" height="30" alt=""><br>组合图</td>
<td align="center" width="112"><img src="docs/images/widgets/rank.svg" height="30" alt=""><br>排行榜</td>
<td align="center" width="112"><img src="docs/images/widgets/funnel.svg" height="30" alt=""><br>漏斗图</td>
<td align="center" width="112"><img src="docs/images/widgets/goal.svg" height="30" alt=""><br>目标完成率</td>
</tr>
<tr>
<td width="230"><b>构成</b><br>总数从哪来</td>
<td align="center" width="112"><img src="docs/images/widgets/stack.svg" height="30" alt=""><br>堆积柱图</td>
<td align="center" width="112"><img src="docs/images/widgets/pie.svg" height="30" alt=""><br>环图</td>
<td align="center" width="112"><img src="docs/images/widgets/treemap.svg" height="30" alt=""><br>矩形树图</td>
<td align="center" width="112"><img src="docs/images/widgets/waterfall.svg" height="30" alt=""><br>瀑布图</td>
<td colspan="1"></td>
</tr>
<tr>
<td width="230"><b>关系</b><br>哪些会一起变</td>
<td align="center" width="112"><img src="docs/images/widgets/scatter.svg" height="30" alt=""><br>散点图</td>
<td align="center" width="112"><img src="docs/images/widgets/radar.svg" height="30" alt=""><br>雷达图</td>
<td align="center" width="112"><img src="docs/images/widgets/sankey.svg" height="30" alt=""><br>桑基图</td>
<td align="center" width="112"><img src="docs/images/widgets/heat.svg" height="30" alt=""><br>热力图</td>
<td colspan="1"></td>
</tr>
<tr>
<td width="230"><b>表格</b><br>透视，或逐行查</td>
<td align="center" width="112"><img src="docs/images/widgets/cross.svg" height="30" alt=""><br>交叉表</td>
<td align="center" width="112"><img src="docs/images/widgets/detail.svg" height="30" alt=""><br>明细表</td>
<td colspan="3"></td>
</tr>
<tr>
<td width="230"><b>内容</b><br>结论和嵌入页面</td>
<td align="center" width="112"><img src="docs/images/widgets/text.svg" height="30" alt=""><br>文字</td>
<td align="center" width="112"><img src="docs/images/widgets/web.svg" height="30" alt=""><br>网页</td>
<td colspan="3"></td>
</tr>
</table>

![图表一览：趋势图、面积图、仪表盘、柱图、组合图、堆积柱图、环图、玫瑰图、矩形树图、雷达图、漏斗图、散点图、桑基图、瀑布图、热力图、排行榜、目标完成率](docs/images/charts.webp)

## 为什么做 ANBI

**AI 已经会写代码了，却还不会搭一张能用的报表。**

多数 BI 里的 AI 是个聊天框，能答问题，动不了看板。让 AI 直接写图表页面呢？口径靠它猜，权限没人管，改个标题还得再生成一遍。

ANBI 换了个做法：**界面上每个按钮都是一条命令，AI 用的就是同一批命令。** 你能做的它都能做，它做完的你随手就能改。

| | BI 加聊天框 | 让 AI 写图表页面 | **ANBI** |
|---|---|---|---|
| AI 改看板 | 多数只能问数 | 每次重新生成 | **92 条命令，和界面一样** |
| 人接着改 | 另开一套界面 | 要会写代码 | **同一张看板，拖拽就改** |
| 指标口径 | 统一 | 靠提示词 | **统一，AI 也绕不开** |
| 数据权限 | 有 | 自己写 | **按人过滤到行，AI 一样受限** |
| 改坏了 | 看产品 | 翻代码记录 | **一键撤销，每次修改都有历史** |

## 能做什么

### 编辑体验对标 Quick BI

双击组件就能改：字段拖进去，右边马上看到结果。同比、环比、占比、累计、排名，点一下就加上。

![编辑界面：左边选字段，中间配置，右边实时预览](docs/images/edit.webp)

### 同一张看板，每个人只看到自己的数

在服务端按人过滤到行。发布时选给哪些角色看；有人说“我怎么没数”，权限检查会告诉你停在哪一步。

![同一张看板，管理层看到全部大区，华东负责人只看到华东](docs/images/rights.webp)

### 深色、手机，都照顾到了

<table><tr>
<td width="77%"><img src="docs/images/dark.webp" alt="深色主题"></td>
<td width="23%"><img src="docs/images/mobile.webp" alt="手机布局"></td>
</tr></table>

### 还有

- **草稿和发布**：改的是草稿，发布后别人才看到；发布前自动检查。
- **历史和回收站**：每次修改留一版，写明是人还是 AI；能对比、恢复、整体回退。
- **查询条件**：日期、下拉、树形、数值、文字；能级联，能跨数据集。
- **数据集**：选表或写 SQL；比率、去重人数、期末值都按正确的口径汇总。
- **导出和分享**：Excel、CSV、图片、PDF；分享链接和嵌入代码，打开的人按自己的权限看。
- **空间**：每个部门一个，看板、数据集、表和成员各管各的。
- **系统设置**：产品名、配色、水印、模型，管理员在页面上改，马上生效。

## 快速开始

不想装？[打开在线试用](https://zengxiaowengit.github.io/quickbi-ai-native/)。它没有后端，整套服务跑在你的浏览器里，随便改，点“重置”就回到最初。开两个窗口就能看到实时同步。

本地运行需要 Node 24 和 pnpm 10。自带模拟数据，不用连任何数据库：

```bash
git clone https://github.com/zengxiaowengit/quickbi-ai-native.git
cd quickbi-ai-native
pnpm install
pnpm dev          # 打开 http://localhost:5181
```

接自己的数据库、登录和模型，看[从 0 开始](docs/GETTING-STARTED.md)。

## 接入 AI

`pnpm dev` 跑起来后，一条命令让 Claude Code 连上：

```bash
claude mcp add --transport http anbi http://localhost:5181/api/mcp
```

然后直接说：

> 新建一个渠道分析看板，放指标卡、走势和排行，看看哪个渠道在拖后腿。

页面开着的话，你会看着图一张张冒出来。

| 你有什么 | 怎么接 |
|---|---|
| Claude Code 等支持 MCP 的客户端 | 填 `/api/mcp` |
| Agent 平台 | 导入 `/api/openapi.json` |
| 自己写的 Agent | `GET /api/tools` 拿工具定义，`POST /api/tools/<名字>` 调用 |
| 只想在页面里用助手 | 填模型地址：通义千问、DeepSeek、智谱 GLM、Claude、Ollama 等都行 |
| 手机 App、聊天机器人 | 调 `ask` 问数，返回结论和能点的图表链接 |

AI 不会绕过规矩：它改的也是草稿，权限和你一样，删除和发布这类操作要你明确说才做。报错里写着可以填什么，它自己就能改对。

想让 AI 按“先出设计、再搭、再核对”的步骤干活，把 [skills/anbi-report](skills/anbi-report/SKILL.md) 装给它。各种接法的细节在[从 0 开始](docs/GETTING-STARTED.md#5-让外部-ai-操作-bimcp)。

## 架构

```mermaid
flowchart LR
  H["人<br/>拖拽、双击"] --> C
  A["页面助手"] --> C
  M["MCP 客户端"] --> C
  R["自己的 Agent"] --> C
  C["同一批命令<br/>同样的校验和权限"] --> D["配置库<br/>草稿 · 发布 · 历史"]
  D -->|实时推送| S["每个打开着的页面"]
  C --> Q["查询服务<br/>统一口径 · 按人过滤 · 生成 SQL"]
  Q --> W[("StarRocks")]
```

- **一切操作都是命令。** 点按钮、改筛选、发布，最后都是 `engine.run(命令, 参数, 谁)`。
- **看板是数据，不是代码。** 就是一份带版本的 JSON，AI 好写，人好比对。
- **SQL 由服务端生成。** 页面和 AI 只说要什么维度和指标，口径和权限在服务端加上。

| 目录 | 内容 |
|---|---|
| [packages/core](packages/core/src) | 引擎：命令、组件取数、口径计算、SQL 生成。纯 TypeScript，没有依赖 |
| [packages/react](packages/react/src) | 界面：看板、编辑、导出。只用 React 和 ECharts |
| [packages/ai](packages/ai/src) | 页面助手和模型适配器 |
| [packages/server](packages/server/src) | 服务端：配置库、查询、权限、MCP、分享 |
| [examples/sales-demo](examples/sales-demo/README.md) | 完整示例，也是在线试用的内容 |

设计细节看[架构说明](docs/ARCHITECTURE.md)。

## 目前支持

| | |
|---|---|
| 数据源 | StarRocks |
| 配置库 | SQLite、MySQL |
| 登录 | OIDC 统一登录 |
| 模型 | OpenAI 兼容接口、Anthropic 接口 |
| 界面语言 | 中文 |

代码有 1300 多个自动测试。

## 参与

想要这两样，欢迎认领：

- 接别的数据库
- 英文界面

提问题、出主意，直接开 [Issue](https://github.com/zengxiaowengit/quickbi-ai-native/issues)。写代码前看一眼[参与说明](CONTRIBUTING.md)。

**觉得有意思，点个 Star ⭐，让更多人看到。**

## 许可

[Apache-2.0](LICENSE)，可以商用、修改、再分发。

Quick BI 是阿里云的产品和商标。ANBI 是独立的开源项目，和阿里云没有关系，这里提到它只是说明对标的体验。
