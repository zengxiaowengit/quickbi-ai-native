// 助手：对话长到模型放不下时的处理，业务说明和空间说明，换空间后接着聊。用假客户端，不发真实请求。
import Anthropic from '@anthropic-ai/sdk';
import { expect, test } from 'vitest';
import { createEngine, createMemoryStore, type DataSource, type Settings, type SpaceDoc, type SpaceService } from '@anbi/core';
import { brainOf, engineToolset, type Agent } from '../src/agent';
import { chatOf } from '../src/chat';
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

const spaceDoc = (title: string, notes?: string): SpaceDoc => ({ title, kind: 'dept', account: 'a', on: true, members: [{ user: 'u', name: '甲', role: 'owner' }], tables: [], ...(notes && { notes }) });
const listed = [{ id: 's1', title: '一号', on: true, role: 'owner' }, { id: 's2', title: '二号', on: true, role: 'owner' }];
async function boot(id: string, space: SpaceDoc, settings: Partial<Settings> = {}) {
  const user = { id: 'u', name: '甲' }, store = createMemoryStore({ datasets: {}, dashboards: {}, menu: [], published: {}, settings, space }, { spaces: { list: async () => listed } as unknown as SpaceService }).as(user);
  return createEngine({ store: { ...store, load: async () => ({ ...(await store.load()), space: id }) }, source: {} as DataSource, user });
}

test('业务说明后面接空间的说明，写法和给外部 AI 的一致；空间说明改了，前面的对话换成摘要', async () => {
  const say = async (space: SpaceDoc, settings?: Partial<Settings>) => brainOf(await boot('s1', space, settings), 'x', { system: '规则' });
  expect((await say(spaceDoc('一号', '口径甲'), { aiNotes: '平台口径' })).system).toBe('规则\n\n业务说明\n平台口径\n\n「一号」的说明\n口径甲');
  expect((await say(spaceDoc('一号', '口径甲'))).system).toBe('规则\n\n「一号」的说明\n口径甲');
  expect((await say(spaceDoc('一号'))).system).toBe('规则');
  expect((await say(spaceDoc('一号', '口径甲'))).by).not.toBe((await say(spaceDoc('一号', '口径乙'))).by);
});

test('AI 换空间：等页面把新空间的引擎交过来，后面几步在新空间里做，说明也换成新的；对话留着', async () => {
  const a = await boot('s1', spaceDoc('一号', '口径甲')), b = await boot('s2', spaceDoc('二号', '口径乙')), calls: { system: { text: string }[]; messages: { role: string; content: any }[] }[] = [], replies = [[{ type: 'tool_use', id: 't1', name: 'run_command', input: { command: 'switch_space', args: { space: 's2' } } }], [{ type: 'text', text: '到了' }], [{ type: 'text', text: '好' }]];
  const stream = (params: (typeof calls)[number]) => ({ on() { return this; }, async finalMessage() { calls.push(structuredClone(params)); const content = replies.shift()!; return { role: 'assistant', stop_reason: content[0].type === 'tool_use' ? 'tool_use' : 'end_turn', content }; } });
  const agent = createClaudeAgent(a, { client: { beta: { messages: { stream } } } as unknown as ClaudeAgentOptions['client'] }), chat = chatOf(agent);
  chat.use(a);
  // 页面收到 space 事件后连上新空间，重新渲染面板
  a.on((type, id) => { if (type === 'space') { expect(id).toBe('s2'); setTimeout(() => chatOf(agent).use(b), 5); } });
  await chat.send('去二号空间');
  expect(calls.map(c => /「(.+?)」的说明/.exec(c.system[0].text)?.[1])).toEqual(['一号', '二号']);
  expect(JSON.stringify(calls[1].messages.at(-1))).toContain('二号');
  expect(chat.state).toMatchObject({ busy: false, turns: [{ ask: '去二号空间', done: true, parts: [{ t: 'steps' }, { t: 'text', text: '到了' }] }] });
  // 接着问：前面的原文还在，不用从头来
  await chat.send('继续');
  expect(calls[2].messages.length).toBeGreaterThan(3);
  expect(chat.state.turns).toHaveLength(2);
});

test('页面没有换过去时不继续操作；只有服务端会话不等页面', async () => {
  const a = await boot('s1', spaceDoc('一号')), run = (o: Parameters<typeof engineToolset>[1]) => engineToolset(a, o).run('run_command', { command: 'switch_space', args: { space: 's2' } });
  expect(await run({ wait: 5 })).toMatchObject({ isError: true, content: expect.stringContaining('没有换到新的空间') });
  expect(await run({ headless: true })).toMatchObject({ isError: false });
});

test('面板重新建不影响正在进行的回答；停止后可以重试', async () => {
  const e = await boot('s1', spaceDoc('一号')); let end!: () => void;
  const agent: Agent = { label: 'x', reset() {}, send: (_t, o) => new Promise((ok, no) => { o?.onText?.('正'); end = () => ok('正在算'); o?.signal?.addEventListener('abort', () => no(new Error('停'))); }) }, chat = chatOf(agent);
  chat.use(e);
  const one = chat.send('问');
  expect(chatOf(agent)).toBe(chat);
  expect(chat.state).toMatchObject({ busy: true, turns: [{ done: false, parts: [{ text: '正' }] }] });
  end(); await one;
  expect(chat.state.turns[0]).toMatchObject({ done: true, stopped: false });
  const two = chat.send('再问'); chat.stop(); await two;
  expect(chat.state).toMatchObject({ busy: false, turns: [{}, { stopped: true }] });
});
