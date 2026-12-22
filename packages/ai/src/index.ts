export { ASK_PROMPT, engineToolset, recap, SYSTEM_PROMPT, turnContext, type Agent, type AgentStep, type Memory, type SendOptions, type Turn } from './agent';
// 模型适配器各有入口，按需动态加载，不用的不打包：
//   @anbi/ai/openai  OpenAI 兼容格式（通义千问、DeepSeek、智谱 GLM、Kimi、vLLM、Ollama、多数模型网关），不依赖 SDK
//   @anbi/ai/claude  Anthropic Messages API（Claude）
// 其他接口格式：实现 Agent 接口（send / reset / label），工具和提示词用 engineToolset、SYSTEM_PROMPT、turnContext
export type { OpenAIAgentOptions } from './openai';
export type { ClaudeAgentOptions } from './claude';
export { Assistant, type AssistantProps } from './Assistant';
