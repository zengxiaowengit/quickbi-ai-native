// 命令：界面上每一个操作都对应一条命令，AI 用同一份定义调用（engine.tools() 导出，服务端也通过 MCP / HTTP 暴露）。
// 返回值约定：字符串 = 要发出的事件；{ page } = 重画整页；{ widget } = 只重画一个组件；read 命令直接返回数据。
import { editCommands } from './edit';
import { readCommands } from './read';
import type { CommandDef } from './shared';
import { spaceCommands } from './space';
import { viewCommands } from './view';

export { ftxt as filterText, rtxt as rangeText, LEVEL_NAME, levelOf, type CommandDef, type ToolLevel } from './shared';
export const builtinCommands: Record<string, CommandDef> = { ...readCommands, ...viewCommands, ...editCommands, ...spaceCommands };
