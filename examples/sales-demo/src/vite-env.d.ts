/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** 模型网关地址，如 /api/llm。不填则使用演示助手 */
  readonly VITE_LLM_BASE_URL?: string;
  /** 模型 id，默认 claude-opus-5-5 */
  readonly VITE_LLM_MODEL?: string;
  /** 设为 off 关闭服务端自动换模型（网关不支持 beta 参数时） */
  readonly VITE_LLM_FALLBACKS?: string;
}
