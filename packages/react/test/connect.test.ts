// “AI 接入”面板给出的命令和配置
import { describe, expect, test } from 'vitest';
import { connectSnippets } from '../src/Connect';

describe('AI 接入', () => {
  const by = (o: Parameters<typeof connectSnippets>[0], href = 'https://bi.example.com/board/') => Object.fromEntries(connectSnippets(o, href).map(s => [s.id, s.text]));

  test('相对地址按页面地址换成完整地址；Claude Code 一条命令', () => {
    const s = by({ api: '../api' });
    expect(s.claude).toBe('claude mcp add --transport http --scope user dc-bi https://bi.example.com/api/mcp');
    expect(s.mcp).toBe('https://bi.example.com/api/mcp');
    expect(s.openapi).toBe('https://bi.example.com/api/openapi.json');
    expect(JSON.parse(s.project)).toEqual({ mcpServers: { 'dc-bi': { type: 'http', url: 'https://bi.example.com/api/mcp' } } });
    expect(s.tools).toContain('"https://bi.example.com/api/tools?format=openai"');
    expect(connectSnippets({ api: '/api' }, 'https://bi.example.com/').map(x => x.id)).toEqual(['mcp', 'claude', 'project', 'openapi', 'tools']);
    // 服务端配置了模型时多一项问数
    const ask = connectSnippets({ api: '/api', ask: true }, 'https://bi.example.com/').find(x => x.id === 'ask')!;
    expect(ask.text).toBe(`curl -X POST "https://bi.example.com/api/tools/ask" -H "content-type: application/json" -d '{"question":"今年华东各省销售额怎么样"}'`);
  });

  test('需要认证头时写进每一种配置', () => {
    const s = by({ api: 'https://x.example.com/api/', header: 'Authorization: Bearer <令牌>', name: 'bi' });
    expect(s.claude).toBe('claude mcp add --transport http --scope user bi https://x.example.com/api/mcp --header "Authorization: Bearer <令牌>"');
    expect(JSON.parse(s.project).mcpServers.bi.headers).toEqual({ Authorization: 'Bearer <令牌>' });
    expect(s.tools.split('\n').every(l => l.includes('-H "Authorization: Bearer <令牌>"'))).toBe(true);
  });
});
