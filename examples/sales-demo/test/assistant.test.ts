// AI 助手：Claude 适配器的工具循环（用假客户端，不发真实请求）和示例里的演示助手。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, createEngine, createMemoryStore, type BIConfig, type Dataset } from '@litebi/core';
import type { AgentStep } from '@litebi/ai';
import { createClaudeAgent, type ClaudeAgentOptions } from '@litebi/ai/claude';
import { sales, seedConfig } from '../server/seed';
import { createMockSource } from '../server/mock-warehouse';
import { createDemoAgent } from '../src/demo-agent';

const source = createMockSource(sales);
const boot = (dash?: string) => createEngine({ config: seedConfig, source }, dash);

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
    expect(e.state.filters).toEqual([{ field: 'area', values: ['华东'] }]);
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

  test('筛选、切换粒度、新建看板、撤销', async () => {
    const e = await boot('overview'), agent = createDemoAgent(e, { pace: 0 });
    await agent.send('只看华东的线上商城');
    expect(e.state.filters).toEqual([{ field: 'area', values: ['华东'] }, { field: 'channel', values: ['线上商城'] }]);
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

  test('配置类说法：提示信息、目录、检查、版本历史、发布标签', async () => {
    const e = await createEngine({ store: createMemoryStore(seedConfig, { types: builtinWidgets }), source }, 'overview'), agent = createDemoAgent(e, { pace: 0 }), steps: AgentStep[] = [];
    expect(await agent.send('柱图提示里加上利润率', { onStep: s => steps.push(s) })).toMatch(/区域订单销售情况.+利润率/);
    expect(e.widget('area').tips).toEqual(['rate']);
    expect(await agent.send('新建一个运营专题目录')).toMatch(/运营专题/);
    expect(e.conf.menu.at(-1)).toMatchObject({ title: '运营专题', items: [] });
    expect(await agent.send('检查一下这个看板')).toMatch(/检查了 \d+ 个组件/);
    await e.whenSaved();
    expect(await agent.send('这个看板谁改过')).toMatch(/v2 .+（AI）.+提示信息/);
    expect(await agent.send('打个发布标签')).toMatch(/发布标签 #1/);
    expect(steps.every(s => s.ok)).toBe(true);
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
    expect(await agent.send('哪个区域成交客户渗透率最低？')).toMatch(/7 个区域中：\n· 成交客户渗透率最低的是/);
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
