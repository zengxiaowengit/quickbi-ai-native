// Claude 适配器：对话长到模型放不下时的处理。用假客户端，不发真实请求。
import Anthropic from '@anthropic-ai/sdk';
import { expect, test } from 'vitest';
import { createEngine, type DataSource } from '@anbi/core';
import { createClaudeAgent, type ClaudeAgentOptions } from '../src/claude';

test('还没有看板也能对话；放不下时换成摘要重试一次；第一问就放不下则说清楚怎么办', async () => {
  const e = await createEngine({ config: { datasets: {}, dashboards: {}, menu: [], published: {} }, source: {} as DataSource });
  const calls: { messages: { content: { text: string }[] }[] }[] = [];
  let fail = 0;
  const stream = (params: (typeof calls)[number]) => ({
    on() { return this; },
    async finalMessage() {
      if (fail-- > 0) throw new Anthropic.BadRequestError(400, { error: { message: 'prompt is too long' } }, 'prompt is too long', new Headers());
      calls.push(structuredClone(params));
      return { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '好' }] };
    }
  });
  const agent = createClaudeAgent(e, { client: { beta: { messages: { stream } } } as unknown as ClaudeAgentOptions['client'] });
  await agent.send('甲');
  fail = 1;
  expect(await agent.send('乙')).toBe('好');
  expect(calls[1].messages).toHaveLength(1);
  expect(calls[1].messages[0].content[0].text).toContain('用户：甲');
  agent.reset();
  fail = 1;
  await expect(agent.send('丙')).rejects.toThrow(/内容太多/);
});
