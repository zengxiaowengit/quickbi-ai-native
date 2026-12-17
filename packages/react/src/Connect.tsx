// “AI 接入”面板：外部 AI 连本系统要用的地址和命令，一键复制。打开它不改变引擎状态。
// 外部 AI 没有浏览器里的登录态：接口要登录时，接入方用 header 把认证头写进这些命令。
import { useEffect, useRef, useState } from 'react';
import { copyText } from './clipboard';
import type { ConnectOptions } from './context';
import { Modal } from './edit/kit';

export interface Snippet { id: string; title: string; note: string; text: string }

/** 按接口地址生成各种接入方式的配置（面板显示它们，也方便接入方在自己的页面或文档里复用） */
export function connectSnippets(o: ConnectOptions, href = location.href): Snippet[] {
  const api = new URL(o.api.replace(/\/?$/, '/'), href).href.replace(/\/$/, ''), mcp = `${api}/mcp`, name = o.name ?? 'dc-bi', h = o.header;
  const at = h?.indexOf(':') ?? -1, hk = h && at > 0 ? h.slice(0, at).trim() : '', hv = h && at > 0 ? h.slice(at + 1).trim() : '';
  const H = h ? ` -H "${h}"` : '';
  return [
    { id: 'mcp', title: 'MCP 地址', note: '任何支持 MCP（Streamable HTTP）的 AI 客户端或 Agent 平台，填这个地址就能用。', text: mcp },
    { id: 'claude', title: 'Claude Code', note: '在终端执行一次，之后在所有项目里都能用。', text: `claude mcp add --transport http --scope user ${name} ${mcp}${h ? ` --header "${h}"` : ''}` },
    { id: 'project', title: '团队共享（.mcp.json）', note: '放在代码仓库根目录，支持项目级 MCP 配置的客户端（如 Claude Code）打开项目时会提示启用。', text: JSON.stringify({ mcpServers: { [name]: { type: 'http', url: mcp, ...(hk && { headers: { [hk]: hv } }) } } }, null, 2) },
    { id: 'openapi', title: 'Agent 平台', note: '在平台里选“从 URL 导入 OpenAPI”，每条命令是一个工具。', text: `${api}/openapi.json` },
    ...(o.ask ? [{
      id: 'ask', title: '问数（手机 App、其他系统）',
      note: '把问题交给本系统的 AI 回答：返回结论 text 和结果页 shares（url 用浏览器或 WebView 打开，embed 是 iframe 嵌入代码；打开时按打开人的权限实时查数）。MCP 客户端直接调 ask 工具。追问时带上返回的 conversation；expires_days 设链接有效天数，不传为永久。',
      text: `curl${H} -X POST "${api}/tools/ask" -H "content-type: application/json" -d '{"question":"今年华东各省销售额怎么样"}'`
    }] : []),
    {
      id: 'tools', title: '自己写的 Agent', note: '第一行拿到工具定义，直接放进模型请求的 tools：format=openai 适用于通义千问、DeepSeek、GLM 等 OpenAI 兼容模型，format=anthropic 适用于 Claude，不填是 MCP 的写法。模型要调用某个工具时，按第二行 POST 到对应的命令，请求体就是工具参数。同一个 x-dcbi-session 保留当前看板和条件。',
      text: `curl${H} "${api}/tools?format=openai"\ncurl${H} -X POST "${api}/tools/list_datasets" -H "content-type: application/json" -H "x-dcbi-session: my-agent" -d '{}'`
    }
  ];
}

/** 复制按钮：结果直接显示在按钮上（页面底部的提示会被弹窗挡住） */
export function Copy({ text, what }: { text: string; what: string }) {
  const [done, setDone] = useState<boolean | null>(null), t = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(t.current), []);
  const run = async () => { setDone(await copyText(text)); clearTimeout(t.current); t.current = setTimeout(() => setDone(null), 2000); };
  return <button className="btn" aria-label={`复制：${what}`} onClick={run}><span role="status">{done == null ? '复制' : done ? '已复制' : '请手动复制'}</span></button>;
}

export function ConnectPanel({ o, onClose }: { o: ConnectOptions; onClose(): void }) {
  return (
    <Modal title="AI 接入" onClose={onClose}>
      <div className="conn">
        <p className="note">让外部 AI 查数、建看板、改看板。它们用的是和界面上一样的命令，能做什么由调用时的登录用户决定；做的修改实时出现在所有人的页面上，在版本历史里标为 AI。</p>
        {connectSnippets(o).map(s => (
          <section key={s.id} aria-label={s.title}>
            <h3>{s.title}</h3>
            <p className="note">{s.note}</p>
            <div className="cbox"><pre><code>{s.text}</code></pre><Copy text={s.text} what={s.title} /></div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
