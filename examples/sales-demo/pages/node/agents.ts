// 模型适配器的替身：在线预览没有配置模型，只有演示助手。
const no = (): never => { throw new Error('在线预览里没有接模型'); };
export const createClaudeAgent = no, createOpenAIAgent = no;
