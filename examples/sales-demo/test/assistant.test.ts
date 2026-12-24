// AI 助手：Claude 和 OpenAI 兼容两种适配器的工具循环（用假客户端 / 假接口，不发真实请求）和示例里的演示助手。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, createEngine, createMemoryStore, type BIConfig, type Dataset } from '@anbi/core';
import type { AgentStep } from '@anbi/ai';
import { createClaudeAgent, type ClaudeAgentOptions } from '@anbi/ai/claude';
import { createOpenAIAgent } from '@anbi/ai/openai';
import { sales, seedConfig } from '../server/seed';
import { createMockSource } from '../server/mock-warehouse';
import { createDemoAgent } from '../src/demo-agent';

const source = createMockSource(sales);
const boot = (dash = 'overview') => createEngine({ config: seedConfig, source }, dash);

type Reply = { content: any[]; stop_reason?: string };
function fakeClient(replies: Reply[]) {
  const calls: any[] = [];
  const client = {
    beta: {
      messages: {
        stream(params: any) {
          calls.push(structuredClone(params));
          const r = replies.shift() ?? { content: [{ type: 'text', text: '（没有更多回复）' }] }, on: Record<string, ((d: string) => void)[]> = {};
          return {
            on(ev: string, f: (d: string) => void) { (on[ev] ??= []).push(f); return this; },
            async finalMessage() {
              for (const b of r.content) if (b.type === 'text') on.text?.forEach(f => f(b.text));
              return { role: 'assistant', stop_reason: 'end_turn', ...r };
            }
          };
        }
      }
    }
  };
  return { client: client as unknown as NonNullable<ClaudeAgentOptions['client']>, calls };
}
const use = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });

describe('Claude 适配器', () => {
  test('工具循环：按顺序执行、错误回传、同一条消息返回全部结果', async () => {
    const e = await boot(), steps: AgentStep[] = [];
    let streamed = '';
    const { client, calls } = fakeClient([
      { content: [{ type: 'text', text: '我查一下。' }, use('t1', 'query_data', { dims: ['area'], measures: ['amount'], sort: 'amount', limit: 3 })], stop_reason: 'tool_use' },
      { content: [use('t2', 'no_such_tool', {}), use('t3', 'set_query', { filters: [{ field: 'area', values: ['华东'] }] })], stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: '华东最高。' }] }
    ]);
    const agent = createClaudeAgent(e, { client });
    const answer = await agent.send('哪个区域最高？只看它', { onText: d => { streamed += d; }, onStep: s => steps.push(s) });

    expect(answer).toBe('华东最高。');
    expect(streamed).toBe('我查一下。华东最高。');
    expect(steps.map(s => [s.name, s.ok])).toEqual([['query_data', true], ['no_such_tool', false], ['set_query', true]]);
    expect(e.state.filters).toMatchObject([{ field: 'area', values: ['华东'] }]);
    expect(e.log.filter(l => l.by === 'ai').map(l => l.name)).toEqual(['query_data', 'set_query']);

    const first = calls[0];
    expect(first.model).toBe('claude-opus-5-5');
    expect(first.thinking).toEqual({ type: 'adaptive' });
    expect(first.output_config).toEqual({ effort: 'medium' });
    expect(first.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(first.fallbacks).toBe('default');
    expect(first.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(first.tools.every((t: any) => t.eager_input_streaming && t.input_schema.type === 'object')).toBe(true);
    expect(first.messages[0].content[0].text).toContain('<current_view>');

    const r1 = calls[1].messages.at(-1).content;
    expect(r1).toHaveLength(1);
    expect(r1[0]).toMatchObject({ type: 'tool_result', tool_use_id: 't1' });
    expect(r1[0].is_error).toBeUndefined();
    expect(JSON.parse(r1[0].content).rows).toHaveLength(3);
    const r2 = calls[2].messages.at(-1).content;
    expect(r2.map((b: any) => [b.tool_use_id, !!b.is_error])).toEqual([['t2', true], ['t3', false]]);
    expect(r2[0].content).toMatch(/没有命令 no_such_tool/);
    // 历史只追加：第 3 次请求的前缀就是第 2 次请求的全部消息
    expect(calls[2].messages.slice(0, calls[1].messages.length)).toEqual(calls[1].messages);
  });

  test('拒答和截断时退回本轮，下一轮历史干净', async () => {
    const e = await boot();
    const { client, calls } = fakeClient([
      { content: [], stop_reason: 'refusal' },
      { content: [use('t1', 'refresh', {})], stop_reason: 'max_tokens' },
      { content: [{ type: 'text', text: '好的' }] }
    ]);
    const agent = createClaudeAgent(e, { client });
    expect(await agent.send('a')).toMatch(/无法处理/);
    await expect(agent.send('b')).rejects.toThrow(/截断/);
    expect(await agent.send('c')).toBe('好的');
    expect(calls[2].messages).toHaveLength(1);
    expect(e.log.some(l => l.name === 'refresh')).toBe(false);
  });

  test('可关闭服务端自动换模型', async () => {
    const e = await boot(), { client, calls } = fakeClient([{ content: [{ type: 'text', text: 'x' }] }]);
    await createClaudeAgent(e, { client, fallbacks: false, effort: 'high' }).send('hi');
    expect(calls[0].betas).toBeUndefined();
    expect(calls[0].fallbacks).toBeUndefined();
    expect(calls[0].output_config).toEqual({ effort: 'high' });
  });
});

/** 假的 Chat Completions 接口：每次请求按顺序取一个回复，流式回复按 7 字节切片发出（测试跨片拼接） */
type Chunk = Record<string, unknown>;
function fakeOpenAI(replies: ({ status: number; body: string } | Chunk[])[]) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
    const r = replies.shift() ?? [{ choices: [{ delta: { content: '（没有更多回复）' }, finish_reason: 'stop' }] }];
    if (!Array.isArray(r)) return new Response(r.body, { status: r.status });
    const text = r.map(c => `data: ${JSON.stringify(c)}\r\n\r\n`).join('') + 'data: [DONE]\n\n', bytes = new TextEncoder().encode(text);
    return new Response(new ReadableStream({
      start(ctl) { for (let i = 0; i < bytes.length; i += 7) ctl.enqueue(bytes.slice(i, i + 7)); ctl.close(); }
    }), { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}
const say = (content: string, finish_reason?: string): Chunk => ({ choices: [{ index: 0, delta: { content }, finish_reason: finish_reason ?? null }] });
const call = (index: number, id: string | undefined, name: string | undefined, args: string): Chunk =>
  ({ choices: [{ index: 0, delta: { tool_calls: [{ index, ...(id && { id, type: 'function' }), function: { ...(name && { name }), arguments: args } }] } }] });
const finish = (finish_reason: string): Chunk => ({ choices: [{ index: 0, delta: {}, finish_reason }] });

describe('OpenAI 兼容适配器（通义、DeepSeek、GLM 等）', () => {
  test('系统设置里的模型和业务说明优先；中途换了，下一句就用新的，之前的对话以文字带过去', async () => {
    const e = await boot(), { fetch, calls } = fakeOpenAI([[say('一。', 'stop')], [say('二。', 'stop')], [say('三。', 'stop')]]);
    const agent = createOpenAIAgent(e, { baseURL: '/api/llm', model: 'qwen-plus', fetch });
    await agent.send('第一问'); await agent.send('第二问');
    await e.run('update_settings', { aiModel: 'glm-4.6', aiNotes: '毛利指利润金额' });
    expect(agent.label).toBe('glm-4.6');
    await agent.send('第三问');
    expect(calls.map(c => c.body.model)).toEqual(['qwen-plus', 'qwen-plus', 'glm-4.6']);
    expect(calls[2].body.messages[0].content).toMatch(/业务说明\n毛利指利润金额$/);
    const text = JSON.stringify(calls[2].body.messages.slice(1));
    expect([calls[1].body.messages.length, calls[2].body.messages.length, text.includes('第一问'), text.includes('二。')]).toEqual([4, 2, true, true]);
  });
  test('工具循环：参数分片拼接、按顺序执行、错误回传、思考内容原样带回', async () => {
    const e = await boot(), steps: AgentStep[] = [];
    let streamed = '';
    const { fetch, calls } = fakeOpenAI([
      [{ choices: [{ index: 0, delta: { reasoning_content: '先查区域' } }] }, say('我查一下。'),
        call(0, 'c1', 'query_data', '{"dims":["area"],'), call(0, undefined, undefined, '"measures":["amount"],"sort":"amount","limit":3}'), finish('tool_calls')],
      [call(0, 'c2', 'no_such_tool', '{}'), call(1, 'c3', 'set_query', '{"filters":[{"field":"area",'), call(1, undefined, undefined, '"values":["华东"]}]}'),
        call(2, 'c4', 'refresh', '{坏的'), finish('tool_calls')],
      [say('华东'), say('最高。', 'stop')]
    ]);
    const agent = createOpenAIAgent(e, { baseURL: '/api/llm/', model: 'qwen-plus', apiKey: 'k', extraBody: { enable_thinking: false }, fetch });
    const answer = await agent.send('哪个区域最高？只看它', { onText: d => { streamed += d; }, onStep: s => steps.push(s) });

    expect(agent.label).toBe('qwen-plus');
    expect(answer).toBe('华东最高。');
    expect(streamed).toBe('我查一下。华东最高。');
    expect(steps.map(s => [s.name, s.ok])).toEqual([['query_data', true], ['no_such_tool', false], ['set_query', true], ['refresh', false]]);
    expect(steps[3].error).toMatch(/不是 JSON 对象/);
    expect(e.state.filters).toMatchObject([{ field: 'area', values: ['华东'] }]);
    expect(e.log.filter(l => l.by === 'ai').map(l => l.name)).toEqual(['query_data', 'set_query']);

    const first = calls[0];
    expect(first.url).toBe('/api/llm/chat/completions');
    expect(first.headers.authorization).toBe('Bearer k');
    expect(first.body).toMatchObject({ model: 'qwen-plus', stream: true, enable_thinking: false });
    expect(first.body.tools.every((t: any) => t.type === 'function' && t.function.parameters.type === 'object')).toBe(true);
    expect(first.body.messages[0].role).toBe('system');
    expect(first.body.messages[1]).toMatchObject({ role: 'user', content: expect.stringContaining('<current_view>') });

    const m1 = calls[1].body.messages;
    expect(m1.at(-2)).toEqual({ role: 'assistant', content: '我查一下。', reasoning_content: '先查区域',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'query_data', arguments: '{"dims":["area"],"measures":["amount"],"sort":"amount","limit":3}' } }] });
    expect(m1.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
    expect(JSON.parse(m1.at(-1).content).rows).toHaveLength(3);
    // 一次返回多个调用：一条 assistant 消息带全部 tool_calls，后面按顺序各跟一条 tool 结果
    const m2 = calls[2].body.messages.slice(-4);
    expect(m2[0].tool_calls.map((c: any) => c.id)).toEqual(['c2', 'c3', 'c4']);
    expect(m2.slice(1).map((x: any) => [x.role, x.tool_call_id, x.content.startsWith('出错')])).toEqual([['tool', 'c2', true], ['tool', 'c3', false], ['tool', 'c4', true]]);
    // 历史只追加：第 3 次请求的前缀就是第 2 次请求的全部消息
    expect(calls[2].body.messages.slice(0, m1.length)).toEqual(m1);
  });

  test('拦截和截断时退回本轮；接口报错给出能看懂的提示', async () => {
    const e = await boot();
    const { fetch, calls } = fakeOpenAI([
      [say('', 'content_filter')],
      [call(0, 'c1', 'refresh', '{}'), finish('length')],
      { status: 401, body: '{"error":{"message":"Incorrect API key"}}' },
      { status: 400, body: '{"error":{"message":"model not found","code":"model_not_found"}}' },
      [{ error: { message: 'quota exceeded' } }],
      [say('好的', 'stop')]
    ]);
    const agent = createOpenAIAgent(e, { baseURL: '/api/llm', model: 'deepseek-chat', fetch });
    expect(await agent.send('a')).toMatch(/无法处理/);
    await expect(agent.send('b')).rejects.toThrow(/截断/);
    await expect(agent.send('c')).rejects.toThrow(/认证失败/);
    await expect(agent.send('d')).rejects.toThrow('模型服务出错（400）：model not found');
    await expect(agent.send('e')).rejects.toThrow(/quota exceeded/);
    expect(await agent.send('f')).toBe('好的');
    expect(calls[5].body.messages).toHaveLength(2);
    expect(calls[0].headers.authorization).toBeUndefined();
    expect(e.log.some(l => l.name === 'refresh')).toBe(false);
  });
});

describe('长对话', () => {
  const past = [{ q: '哪个区域最高', a: '华东最高。' }];
  test('接着以前的对话：第一条消息带上摘要，之后不重复带', async () => {
    const e = await boot(), { fetch, calls } = fakeOpenAI([[say('好', 'stop')], [say('好', 'stop')]]), { client, calls: c2 } = fakeClient([{ content: [{ type: 'text', text: '好' }] }]);
    const agent = createOpenAIAgent(e, { baseURL: '/api/llm', model: 'qwen-plus', fetch, memory: { messages: [], turns: past } });
    await agent.send('那利润呢'); await agent.send('再看省份');
    expect(calls[0].body.messages[1].content).toMatch(/用户：哪个区域最高\n你：华东最高。/);
    expect(calls[1].body.messages.at(-1).content).not.toContain('earlier_conversation');
    await createClaudeAgent(e, { client, memory: { messages: [], turns: past } }).send('那利润呢');
    expect(c2[0].messages[0].content[0].text).toContain('华东最高。');
  });

  test('历史太长时换成摘要重新开始；模型说放不下时自动缩短重试', async () => {
    const e = await boot(), ok = [say('好', 'stop')], { fetch, calls } = fakeOpenAI([ok, ok, ok, { status: 400, body: '{"error":{"message":"maximum context length exceeded"}}' }, ok]);
    const agent = createOpenAIAgent(e, { baseURL: '/api/llm', model: 'qwen-plus', fetch, maxHistory: 10 });
    await agent.send('第一问'); await agent.send('第二问');
    expect(calls[1].body.messages).toHaveLength(2);
    expect(calls[1].body.messages[1].content).toContain('用户：第一问');
    const long = createOpenAIAgent(e, { baseURL: '/api/llm', model: 'qwen-plus', fetch });
    await long.send('甲');
    expect(await long.send('乙')).toBe('好');
    expect(calls[3].body.messages).toHaveLength(4);
    expect(calls[4].body.messages).toHaveLength(2);
    expect(calls[4].body.messages[1].content).toContain('用户：甲');
  });
});

describe('演示助手', () => {
  test('回答数据问题：先查数，再给结论', async () => {
    const e = await boot(), agent = createDemoAgent(e, { pace: 0 }), steps: AgentStep[] = [];
    const a = await agent.send('今年哪个区域销售额最高？利润率呢？', { onStep: s => steps.push(s) });
    expect(steps.map(s => s.name)).toEqual(['query_data']);
    expect(a).toMatch(/订单金额最高的是(华东|华南|华北|华中|西南|西北|东北)/);
    expect(a).toMatch(/利润率最高的是/);
    expect(a.indexOf('订单金额')).toBeLessThan(a.indexOf('利润率'));
    const b = await agent.send('华东哪个省份利润最高', { onStep: s => steps.push(s) });
    expect(b).toMatch(/^\d{4}-\d\d-\d\d 至 \d{4}-\d\d-\d\d，区域=华东，\d+ 个省份中/);
    expect(b).toMatch(/省份/);
  });

  test('按月问数；加一个图：类型、指标、维度按说到的来', async () => {
    const e = await boot('overview'), agent = createDemoAgent(e, { pace: 0 });
    expect(await agent.send('华东今年每个月的订单金额')).toMatch(/\| 2026-02 \|/);
    for (const [q, w] of [['加一个各省份利润率排行', { type: 'rank', dims: ['province'], measures: ['rate'], title: '各省份利润率排行' }], ['再加一张订单数量走势', { type: 'trend', measures: ['qty'] }], ['加个各渠道订单金额占比', { type: 'pie', dims: ['channel'], measures: ['amount'] }]] as const) {
      await agent.send(q);
      expect(e.board().widgets.at(-1), q).toMatchObject(w);
    }
  });
  test('筛选、切换粒度、新建看板、撤销', async () => {
    const e = await boot('overview'), agent = createDemoAgent(e, { pace: 0 });
    await agent.send('只看华东的线上商城');
    expect(e.state.filters).toMatchObject([{ field: 'area', values: ['华东'] }, { field: 'channel', values: ['线上商城'] }]);
    await agent.send('按月看趋势');
    expect(e.vs('trend').grain).toBe('month');

    const before = Object.keys(e.conf.dashboards).length;
    await agent.send('新建一个渠道分析看板');
    expect(e.board().title).toBe('渠道分析');
    expect(e.board().widgets).toHaveLength(6);
    for (const w of e.board().widgets) expect((await e.widgetData(w)).rows.length, w.title).toBeGreaterThan(0);
    await agent.send('撤销');
    expect(Object.keys(e.conf.dashboards)).toHaveLength(before);
  });

  test('配置类说法：提示信息、目录、检查、版本历史、快照', async () => {
    const e = await createEngine({ store: createMemoryStore(seedConfig, { types: builtinWidgets }), source }, 'overview'), agent = createDemoAgent(e, { pace: 0 }), steps: AgentStep[] = [];
    expect(await agent.send('柱图提示里加上利润率', { onStep: s => steps.push(s) })).toMatch(/区域订单销售情况.+利润率/);
    expect(e.widget('area').tips).toEqual(['rate']);
    expect(await agent.send('新建一个运营专题目录')).toMatch(/运营专题/);
    expect(e.conf.menu.at(-1)).toMatchObject({ title: '运营专题', items: [] });
    expect(await agent.send('检查一下这个看板')).toMatch(/检查了 \d+ 个组件/);
    await e.whenSaved();
    expect(await agent.send('这个看板谁改过')).toMatch(/v2 .+（AI）.+提示信息/);
    expect(await agent.send('存个快照')).toMatch(/已存快照/);
    expect(steps.every(s => s.ok)).toBe(true);
  });

  test('用模板建看板、加页签、检查并修复、发布、核对、看明细', async () => {
    const e = await createEngine({ store: createMemoryStore(seedConfig, { types: builtinWidgets }), source }, 'overview'), agent = createDemoAgent(e, { pace: 0 }), steps: AgentStep[] = [], ask = (q: string) => { steps.length = 0; return agent.send(q, { onStep: s => steps.push(s) }); };
    expect(await ask('用模板建一个经营总览看板')).toMatch(/已新建“.+总览”.+没有问题.+草稿/s);
    expect(steps.map(s => s.name)).toEqual(['describe_data', 'create_dashboard', 'check_dashboard']);
    expect(await ask('加一个明细页签')).toMatch(/明细表/);
    expect(e.board().tabs!.map(t => t.title)).toEqual(['分析', '明细']);
    expect(e.board().widgets.filter(w => w.tab === e.board().tabs![1].id).map(w => w.type)).toEqual(['detail']);
    await e.run('update_widget', { widget: 'bar', patch: { w: 3 } });
    expect(await ask('检查一下')).toMatch(/右边留空.+修复/s);
    expect(await ask('检查并修复')).toMatch(/改了 1 处/);
    expect(await ask('核对数字')).toMatch(/总数一致/);
    expect(await ask('看看华东的明细')).toMatch(/华东一共 \d+ 行/);
    expect(e.state.dialog).toMatchObject({ mode: 'rows', filters: [{ field: 'area', values: ['华东'] }] });
    expect(await ask('发布')).toMatch(/已发布/);
    expect(e.publishState()).toBe('published');
    expect(await ask('换成「客户资金」')).toMatch(/对不上|换成/);
  });

  test('新数据集也能问：按名称认指标，解读组件，分析一项并联动看板', async () => {
    const wecom: Dataset = {
      id: 'wecom', title: '企微私域运营', table: 'demo.ads_wecom_private_d', dateField: 'stat_date',
      dims: { area: { label: '区域', values: ['华东', '华南', '华北', '华中', '西南', '西北', '东北'] }, province: { label: '省份' }, channel: { label: '销售渠道', values: ['线上商城', '直营门店', '经销商', '企业直购'] } },
      measures: {
        members: { label: '会员人天' }, wecom_friends: { label: '企微好友人天' }, buyers: { label: '成交客户' }, wecom_buyers: { label: '好友成交客户' },
        gmv: { label: '成交金额', unit: '元' }, wecom_gmv: { label: '企微成交金额', unit: '元' },
        friend_rate: { label: '企微好友渗透率', ratio: ['wecom_friends', 'members'], format: 'percent' },
        buyer_rate: { label: '成交客户渗透率', ratio: ['wecom_buyers', 'buyers'], format: 'percent' }
      }
    };
    const config: BIConfig = {
      ...seedConfig, datasets: { ...seedConfig.datasets, wecom },
      menu: [...seedConfig.menu, { id: 'pd', title: '私域运营', items: ['wp'] }],
      dashboards: { ...seedConfig.dashboards, wp: { title: '企微私域渗透率', dataset: 'wecom', widgets: [
        { id: 'k', type: 'kpi', title: '核心渗透指标', w: 12, measures: ['friend_rate', 'buyer_rate'] },
        { id: 'ch', type: 'bar', title: '各渠道渗透率对比', w: 6, h: 300, dims: ['channel'], measures: ['friend_rate', 'buyer_rate'], link: true },
        { id: 'q', type: 'scatter', title: '省份：成交规模 × 好友渗透率', w: 6, h: 300, dims: ['province'], measures: ['gmv', 'friend_rate'] }
      ] } }
    };
    const src = createMockSource(id => (id === 'wecom' ? wecom : sales));
    const e = await createEngine({ config, source: src }, 'wp'), agent = createDemoAgent(e, { pace: 0 }), steps: AgentStep[] = [];
    // “好友渗透率”是“企微好友渗透率”的简称；没说维度时按区域
    expect(await agent.send('哪个渠道好友渗透率最高')).toMatch(/企微好友渗透率最高的是直营门店/);
    expect(await agent.send('哪个区域成交客户渗透率最低？')).toMatch(/7 个区域中：\n\n- 成交客户渗透率最低的是/);
    // 解读：读组件当前的数据，按组件类型讲
    const a = await agent.send('解读「各渠道渗透率对比」', { onStep: s => steps.push(s) });
    expect(steps.map(s => s.name)).toEqual(['get_widget_data']);
    expect(a).toMatch(/企微好友渗透率：最高直营门店（\d+\.\d%）.+最低经销商/);
    expect(await agent.send('解读「核心渗透指标」')).toMatch(/企微好友渗透率 \d+\.\d%，同比 [+-]\d+\.\dpp/);
    expect(await agent.send('解读「省份：成交规模 × 好友渗透率」')).toMatch(/成交金额高于平均、企微好友渗透率低于平均的|没有“成交金额高、企微好友渗透率低”/);
    // 分析一项：和整体对比，并把看板联动到这一项（AI → BI）
    steps.length = 0;
    const b = await agent.send('分析一下销售渠道「经销商」', { onStep: s => steps.push(s) });
    expect(b).toMatch(/企微好友渗透率：\d+\.\d%，整体 \d+\.\d%（低 \d+\.\dpp）/);
    expect(steps.map(s => s.name)).toEqual(['query_data', 'query_data', 'query_data', 'link_widget']);
    expect(e.state.link).toMatchObject({ widget: 'ch', field: 'channel', value: '经销商' });
    expect(steps.every(s => s.ok)).toBe(true);
  });
});
