# 参与说明

欢迎提问题、出主意、写代码。中文英文都可以。English is welcome too.

## 提问题

- 出错了：写清怎么操作、看到什么、本来应该怎样。能在[在线试用](https://zengxiaowengit.github.io/quickbi-ai-native/)里重现最好。
- 想要新功能：先说你要解决什么问题，再说想怎么做。
- 安全问题不要开公开的 Issue，用仓库 Security 页的 “Report a vulnerability”。

## 写代码

需要 Node 24、pnpm 10。

```bash
pnpm install
pnpm dev          # 示例，http://localhost:5181
pnpm check        # 类型检查和全部测试，提交前跑一遍
```

1. 大一点的改动先开 Issue 说说思路，免得白做。小改动直接提 PR。
2. 从 `main` 拉分支。一个 PR 只做一件事，带上测试。
3. 改了功能，文档在同一个 PR 里改。测试会核对文档里的链接、文件名和数字。
4. 写代码要守的几条约定在 [CLAUDE.md](CLAUDE.md)，人和 AI 都按它做。

提交说明写成 `类型(范围): 做了什么`，例如 `fix(react): 环图图例不再遮住标题`。类型用 `feat`、`fix`、`docs`、`refactor`、`test`、`chore`。

## 改了界面

- `pnpm pages:dev` 打开在线试用的本地版，确认它也没坏。
- README 里的图用 `pnpm pages && node scripts/shots.mjs` 重拍，需要本机有 Chrome；录动图还要 ffmpeg。

提交代码就表示同意按 [Apache-2.0](LICENSE) 发布。
