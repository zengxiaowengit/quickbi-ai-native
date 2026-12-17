// 示例前端：连示例服务端（/api）。配置存在服务端数据库里，数据由服务端查询；人在界面上的操作和 AI 的操作走同一批命令。
import { createRoot } from 'react-dom/client';
import { createEngine, createHttpSource, createHttpStore, type Engine, type Settings, type User } from '@dc-bi/core';
import { DcBI } from '@dc-bi/react';
import { Assistant, type Agent } from '@dc-bi/ai';
import '@dc-bi/react/styles.css';
import '@dc-bi/ai/styles.css';
import { createDemoAgent } from './demo-agent';

/** 演示用：地址加 ?user=viewer（只读）或 ?user=analyst 切换身份。生产环境由登录态决定，不需要这个头 */
const who = new URLSearchParams(location.search).get('user');
const headers = (): Record<string, string> => (who ? { 'x-dcbi-user': who } : {});

type AssistantInfo = { protocol: 'openai' | 'anthropic'; path: string; model: string | null; fallbacks: boolean } | null;
const INSTRUCTIONS = '“销售额”指订单金额（amount），“毛利”指利润金额（profit），“毛利率”指利润率（rate）。';
/**
 * 选助手：服务端配置了模型（/api/me 的 assistant 不为空）就按上游格式选适配器，请求经 /api/llm 转发，浏览器里没有 Key；
 * 没配置时用只认关键词的演示助手。适配器按需加载。
 */
async function makeAgent(engine: Engine, info: AssistantInfo): Promise<Agent> {
  if (!info) return createDemoAgent(engine);
  const baseURL = new URL(`./api${info.path}`, location.href).href;
  if (info.protocol === 'openai') {
    const { createOpenAIAgent } = await import('@dc-bi/ai/openai');
    return createOpenAIAgent(engine, { baseURL, model: info.model ?? '', headers: headers(), instructions: INSTRUCTIONS });
  }
  const { createClaudeAgent } = await import('@dc-bi/ai/claude');
  return createClaudeAgent(engine, { baseURL, defaultHeaders: headers(), model: info.model ?? undefined, fallbacks: info.fallbacks, instructions: INSTRUCTIONS });
}

/** 助手的示例问题：按当前看板的数据集和组件生成，换看板就跟着变 */
function suggest(e: Engine): string[] {
  if (!e.hasBoard()) return ['新建一个渠道分析看板'];
  const ds = e.dataset(), ws = e.board().widgets, m = ws.find(w => w.measures?.length)?.measures?.[0];
  const dim = ds.dims.area ? 'area' : Object.keys(ds.dims)[0], seg = Object.entries(ds.dims).find(([k, d]) => k !== dim && d.values?.length);
  const chart = ws.find(w => w.type !== 'kpi' && w.type !== 'detail'), tip = ws.find(w => w.type === 'bar');
  // 提示里加一个看板上别处用到、这个柱图还没有的指标
  const extra = tip && ws.flatMap(w => w.measures ?? []).find(k => !tip.measures?.includes(k) && !tip.tips?.includes(k));
  return [
    m ? `哪个${ds.dims[dim].label}${e.label(m)}最低？` : '',
    seg ? `只看${seg[1].values![1] ?? seg[1].values![0]}` : '',
    chart ? `解读「${chart.title}」` : '',
    tip && extra ? `给「${tip.title}」的提示加上${e.label(extra)}` : '',
    '检查一下这个看板'
  ].filter(Boolean);
}

async function main() {
  let dash = '';
  try { dash = decodeURIComponent(location.hash.slice(1)); } catch { /* 忽略 */ }
  const res = await fetch('./api/me', { headers: headers() }).catch(() => null);
  if (!res?.ok) throw new Error(res ? `服务返回 ${res.status}` : '连不上服务端，请确认已经启动（pnpm dev）');
  const me: { user: User; canEdit: boolean; canAi: boolean; settings: Partial<Settings>; assistant?: AssistantInfo } = await res.json();
  const engine = await createEngine({
    store: createHttpStore({ baseUrl: './api', headers }),
    source: createHttpSource({ baseUrl: './api/data', headers }),
    user: me.user, canEdit: me.canEdit, settings: me.settings,
    layout: { sidebar: innerWidth > 900, assistant: innerWidth > 1280 }
  }, dash);
  // 浏览器里的自动化入口：浏览器类智能体或调试时可直接 dcbi.run('set_query', {...}, 'ai')
  Object.assign(window, { dcbi: engine });
  const assistant = (
    <Assistant
      agent={await makeAgent(engine, me.assistant ?? null)}
      suggestions={suggest}
    />
  );
  // connect：目录底部“AI 接入”里给出 MCP、OpenAPI、工具接口的地址和一键复制的命令
  createRoot(document.getElementById('root')!).render(<DcBI engine={engine} brand="数据可视化" tag="示例数据" assistant={assistant} connect={me.canAi ? { api: './api' } : undefined} />);
}

main().catch(e => {
  document.getElementById('root')!.textContent = `启动失败：${e.message}`;
  console.error(e);
});
