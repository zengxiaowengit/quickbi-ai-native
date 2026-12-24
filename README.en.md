<div align="center">

<img src="examples/sales-demo/src/logo.svg" width="112" alt="ANBI logo: an owl with donut-chart eyes">

# ANBI

### Humans and AI agents, editing the same dashboard

The open-source, AI-native BI. Ask, and an agent builds the dashboard. Not quite right? Just drag it.<br>
Every change shows up live on everyone's screen, can be undone, and says who made it.

[**Live demo**](https://zengxiaowengit.github.io/quickbi-ai-native/) · [Widgets](#21-widget-types-ready-to-drop-in) · [Quick start](#quick-start) · [Connect your AI](#connect-your-ai) · [Architecture](#architecture) · [中文](README.md)

[![Tests](https://github.com/zengxiaowengit/quickbi-ai-native/actions/workflows/ci.yml/badge.svg)](https://github.com/zengxiaowengit/quickbi-ai-native/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/live_demo-no_install-2f5bdb)](https://zengxiaowengit.github.io/quickbi-ai-native/)
[![MCP](https://img.shields.io/badge/MCP-built_in-f59e0b)](#connect-your-ai)
[![Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-green)](LICENSE)

</div>

![An AI adds a chart in one window, it appears in a colleague's window, the colleague drags it, the AI adds another](docs/images/live.gif)

<p align="center"><sub>Two windows, two people. Ask the AI on the left and the chart appears on the right. Drag it, and the AI keeps going.</sub></p>

## 21 widget types, ready to drop in

Drag one from the library and its fields are filled in for you, or just tell the AI "add a sankey". Click any part of a chart to cross-filter, drill down or see the underlying rows.

<table>
<tr>
<td width="230"><b>Metrics</b><br>How far from target?</td>
<td align="center" width="112"><img src="docs/images/widgets/kpi.svg" height="30" alt=""><br>KPI cards</td>
<td align="center" width="112"><img src="docs/images/widgets/gauge.svg" height="30" alt=""><br>Gauge</td>
<td colspan="3"></td>
</tr>
<tr>
<td width="230"><b>Trends</b><br>Up or down on last year?</td>
<td align="center" width="112"><img src="docs/images/widgets/trend.svg" height="30" alt=""><br>Trend</td>
<td align="center" width="112"><img src="docs/images/widgets/area.svg" height="30" alt=""><br>Area</td>
<td colspan="3"></td>
</tr>
<tr>
<td width="230"><b>Comparison</b><br>Who leads, who lags?</td>
<td align="center" width="112"><img src="docs/images/widgets/bar.svg" height="30" alt=""><br>Bar</td>
<td align="center" width="112"><img src="docs/images/widgets/combo.svg" height="30" alt=""><br>Combo</td>
<td align="center" width="112"><img src="docs/images/widgets/rank.svg" height="30" alt=""><br>Ranking</td>
<td align="center" width="112"><img src="docs/images/widgets/funnel.svg" height="30" alt=""><br>Funnel</td>
<td align="center" width="112"><img src="docs/images/widgets/goal.svg" height="30" alt=""><br>Goal progress</td>
</tr>
<tr>
<td width="230"><b>Composition</b><br>What is it made of?</td>
<td align="center" width="112"><img src="docs/images/widgets/stack.svg" height="30" alt=""><br>Stacked bar</td>
<td align="center" width="112"><img src="docs/images/widgets/pie.svg" height="30" alt=""><br>Donut</td>
<td align="center" width="112"><img src="docs/images/widgets/treemap.svg" height="30" alt=""><br>Treemap</td>
<td align="center" width="112"><img src="docs/images/widgets/waterfall.svg" height="30" alt=""><br>Waterfall</td>
<td colspan="1"></td>
</tr>
<tr>
<td width="230"><b>Relationships</b><br>What moves together?</td>
<td align="center" width="112"><img src="docs/images/widgets/scatter.svg" height="30" alt=""><br>Scatter</td>
<td align="center" width="112"><img src="docs/images/widgets/radar.svg" height="30" alt=""><br>Radar</td>
<td align="center" width="112"><img src="docs/images/widgets/sankey.svg" height="30" alt=""><br>Sankey</td>
<td align="center" width="112"><img src="docs/images/widgets/heat.svg" height="30" alt=""><br>Heatmap</td>
<td colspan="1"></td>
</tr>
<tr>
<td width="230"><b>Tables</b><br>Pivot, or row by row</td>
<td align="center" width="112"><img src="docs/images/widgets/cross.svg" height="30" alt=""><br>Pivot table</td>
<td align="center" width="112"><img src="docs/images/widgets/detail.svg" height="30" alt=""><br>Detail table</td>
<td colspan="3"></td>
</tr>
<tr>
<td width="230"><b>Content</b><br>Notes and embeds</td>
<td align="center" width="112"><img src="docs/images/widgets/text.svg" height="30" alt=""><br>Text</td>
<td align="center" width="112"><img src="docs/images/widgets/web.svg" height="30" alt=""><br>Web page</td>
<td colspan="3"></td>
</tr>
</table>

![Chart gallery: trend, area, gauge, bar, combo, stacked, donut, rose, treemap, radar, funnel, scatter, sankey, waterfall, heatmap, ranking, goal](docs/images/charts.webp)

## Why

**AI can write code, but it still can't build a dashboard you would actually keep.**

In most BI tools, the AI is a chat box: it answers questions but can't touch the dashboard. Ask an AI to code the charts instead, and it guesses your metrics, ignores permissions, and regenerates everything to change a title.

In ANBI, **every button in the UI is a command, and agents use the very same commands.** Whatever you can do, they can do. Whatever they build, you can edit by hand.

| | BI + chat box | AI-generated chart pages | **ANBI** |
|---|---|---|---|
| AI edits dashboards | Mostly Q&A only | Regenerates each time | **92 commands, same as the UI** |
| Humans take over | Separate UI | Need to code | **Same dashboard, drag and drop** |
| Metric definitions | Shared | In the prompt | **Shared, for agents too** |
| Data permissions | Yes | Build your own | **Row-level per user, for agents too** |
| Something broke | Depends | Dig through diffs | **One-click undo, full history** |

## What you get

**An editor your analysts already know how to use.** Drop fields in, see the result right away. Year-over-year, share, running total and rank are one click.

![Editor: fields on the left, settings in the middle, live preview on the right](docs/images/edit.webp)

**One dashboard, and everyone sees only their own data.** Rows are filtered per user on the server.

![The same dashboard for an executive and for a regional manager](docs/images/rights.webp)

**Also:** drafts and publishing, version history and a recycle bin, workspaces, Excel / CSV / image / PDF export, share links and embeds, dark mode, and a mobile layout.

## Quick start

Nothing to install: [open the live demo](https://zengxiaowengit.github.io/quickbi-ai-native/). It has no backend. The whole server runs inside your browser, so change anything you like. Open two windows to watch them sync.

To run it locally you need Node 24 and pnpm 10. Sample data is included and no database is required:

```bash
git clone https://github.com/zengxiaowengit/quickbi-ai-native.git
cd quickbi-ai-native
pnpm install
pnpm dev          # http://localhost:5181
```

## Connect your AI

With `pnpm dev` running, one command connects Claude Code:

```bash
claude mcp add --transport http anbi http://localhost:5181/api/mcp
```

Then just ask:

> Build a channel dashboard with KPIs, a trend and a ranking. Which channel is dragging us down?

Keep the page open and watch the charts appear.

| You have | How to connect |
|---|---|
| Any MCP client | Point it at `/api/mcp` |
| An agent platform | Import `/api/openapi.json` |
| Your own agent | `GET /api/tools` for definitions, `POST /api/tools/<name>` to call |
| Just the in-page assistant | Set a model URL: Qwen, DeepSeek, GLM, Claude, Ollama and others |
| A mobile app or chat bot | Call `ask`: it returns an answer plus links to interactive charts |

Agents play by the rules: they work on drafts, have exactly your permissions, and are told to delete or publish only when you explicitly ask. Error messages list the valid values, so they can fix their own mistakes.

## Architecture

```mermaid
flowchart LR
  H["Humans<br/>drag and drop"] --> C
  A["In-page assistant"] --> C
  M["MCP clients"] --> C
  R["Your own agent"] --> C
  C["One set of commands<br/>same checks, same permissions"] --> D["Config store<br/>drafts · releases · history"]
  D -->|live push| S["Every open page"]
  C --> Q["Query service<br/>metrics · row filters · SQL"]
  Q --> W[("StarRocks")]
```

- **Everything is a command.** Clicks, filters and publishing all end up as `engine.run(command, args, actor)`.
- **Dashboards are data, not code.** Versioned JSON that agents write easily and humans can diff.
- **SQL is generated on the server.** Pages and agents ask for dimensions and measures; definitions and permissions are applied for them.

The code is four TypeScript packages: [core](packages/core/src) (zero dependencies), [react](packages/react/src), [ai](packages/ai/src) and [server](packages/server/src). The detailed docs are in Chinese for now: [getting started](docs/GETTING-STARTED.md), [architecture](docs/ARCHITECTURE.md).

## What's supported

| | |
|---|---|
| Data source | StarRocks |
| Config store | SQLite, MySQL |
| Sign-in | OIDC single sign-on |
| Models | OpenAI-compatible and Anthropic APIs |
| UI language | Chinese |

The code is covered by more than 1,300 automated tests.

More databases and an English UI are the two things we'd most like help with. Open an [issue](https://github.com/zengxiaowengit/quickbi-ai-native/issues), or read [how to contribute](CONTRIBUTING.md).

**If you like the idea, a star ⭐ helps other people find it.**

## License

[Apache-2.0](LICENSE).

Quick BI is a product and trademark of Alibaba Cloud. ANBI is an independent open-source project and is not affiliated with Alibaba Cloud.
