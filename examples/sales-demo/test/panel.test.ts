// 助手面板里不涉及界面的部分：@ 候选、追问建议、步骤详情。
import { describe, expect, test } from 'vitest';
import { createEngine } from '@anbi/core';
import { engineToolset, type AgentStep } from '@anbi/ai';
import { followUps, insertMention, mentionAt, mentions, stepDetail } from '../../../packages/ai/src/panel';
import { sales, seedConfig } from '../server/seed';
import { createMockSource } from '../server/mock-warehouse';

const boot = (dash = 'overview') => createEngine({ config: seedConfig, source: createMockSource(sales) }, dash);
const run = async (e: Awaited<ReturnType<typeof boot>>, name: string, args = {}): Promise<AgentStep> => (await engineToolset(e).run(name, args)).step;

describe('@ 选组件或看板', () => {
  test('只在行首、空格或标点后的 @ 才弹候选，选完替换成名称', () => {
    expect(mentionAt('解读 @销', 5)).toEqual({ from: 3, q: '销' });
    expect(mentionAt('a@b.com', 7)).toBeNull();
    expect(mentionAt('解读 @销售 然后', 9)).toBeNull();
    expect(insertMention('解读 @销，谢谢', 5, 3, '销售趋势')).toEqual({ text: '解读 「销售趋势」，谢谢', caret: 9 });
  });
  test('当前看板的组件在前，其他看板在后，不含当前看板', async () => {
    const e = await boot(), all = mentions(e, '', 99);
    expect(all.findIndex(m => m.kind === '看板')).toBe(e.board().widgets.filter(w => !e.types[w.type].still).length);
    expect(all.some(m => m.id === 'overview')).toBe(false);
    expect(mentions(e, '趋势').map(m => m.title)).toContain('销售趋势');
  });
});

describe('追问建议', () => {
  test('查完数建议换个维度看或看明细；检查出能自动修的问题就建议修复', async () => {
    const e = await boot(), q = await run(e, 'query_data', { dims: ['area'], measures: ['amount'] });
    expect(followUps(e, [q])).toEqual([expect.stringMatching(/^哪个.+的订单金额最高？$/), '看看明细']);
    await e.run('update_widget', { widget: e.board().widgets[1].id, patch: { h: 100 } });
    const c = await run(e, 'check_dashboard');
    expect(followUps(e, [c])).toEqual(['检查并修复']);
    expect(followUps(e, [{ ...c, ok: false }])).toEqual([]);
  });
});

describe('步骤详情', () => {
  test('参数用业务名，空参数不列；数据列成小表，SQL 单独放', async () => {
    const e = await boot(), d = stepDetail(e, await run(e, 'query_data', { dims: ['area'], measures: ['amount', 'rate'], range: { preset: 'year' }, filters: [] }));
    expect(d.args).toEqual([['维度', '区域'], ['指标', '订单金额、利润率'], ['时间', '本年']]);
    expect(d.table!.cols).toEqual(['区域', '订单金额', '利润率']);
    expect(d.table!.rows[0][2]).toMatch(/%$/);
    expect(d.sql).toMatch(/^SELECT/);
    expect(d.result).toBeUndefined();
  });
  test('失败的一步也能展开', async () => {
    const e = await boot(), s = await run(e, 'open_dashboard', { dashboard: 'nope' });
    expect(s.ok).toBe(false);
    expect(stepDetail(e, s).args).toEqual([['看板', 'nope']]);
  });
});
