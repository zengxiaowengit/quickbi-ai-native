# 项目约定

人和 AI 改这个仓库都按这里做。怎么提 PR 看 [CONTRIBUTING.md](CONTRIBUTING.md)，怎么设计的看 [架构说明](docs/ARCHITECTURE.md)。

## 命令

- `pnpm dev`：示例，http://localhost:5181 ，自带模拟数据。
- `pnpm test`、`pnpm typecheck`：提交前都要通过。
- `pnpm pages:dev`：在线试用的本地版，http://localhost:5182 。

## 原则

- **AI 和人用同一批命令。** 页面上能做的操作都是一条命令（`packages/core/src/commands/`）。加了按钮没有命令，不算做完。
- **只做可视化和轻量汇总。** 数据加工归数据平台；数据权限读已有的权限表，不另建一套。
- **不绑定模型。** 新模型走 `packages/ai` 的适配器。
- **会变的值做成系统设置**（`packages/core/src/settings.ts`），管理员在页面上改。环境变量只放地址、账号和密钥。
- **能推出来的不让人填**；同一类事情只有一套做法；没用的代码直接删。
- `packages/` 里不出现具体业务的名词，例子和演示数据放 `examples/`。
- 尽量不加依赖。要加先在 Issue 里说明理由。

## 代码

- 包之间的方向：`core` 不依赖别人；`react`、`ai`、`server` 依赖 `core`。
- 报错写清楚可以填什么，AI 靠它自己改正。
- 加组件：`core/src/widgets.ts` 写查什么数，`react/src/widgets/` 写怎么画，再放一张到示例的“图表一览”。
- 示例的服务端要能在浏览器里跑：用到新的 Node 模块时，在 `examples/sales-demo/pages/node/` 补上替身。

## 文字

- 界面、注释、文档用中文，句子短，先说结论。同一个概念全产品一个词。
- 不写真实的客户数据、账号、密码。
