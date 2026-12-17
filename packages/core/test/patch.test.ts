// 组件修改的合并规则：update_widget、组件编辑器、显示设置共用
import { describe, expect, test } from 'vitest';
import { patchWidget, widgetPatch, type WidgetDef } from '../src';

const bar = (style?: WidgetDef['style'], more: Partial<WidgetDef> = {}): WidgetDef => ({ id: 'b', type: 'bar', title: '柱图', w: 6, dims: ['area'], measures: ['amount'], ...(style && { style }), ...more });
const norm = (v: unknown) => JSON.parse(JSON.stringify(v));

describe('patchWidget', () => {
  test('只传一项样式：其他样式不变（加平均线不会去掉数据标签）', () => {
    expect(patchWidget(bar({ labels: true }), { style: { ref: { value: 'avg' } } }).style).toEqual({ labels: true, ref: { value: 'avg' } });
  });

  test('null 去掉这项设置；全部去掉后没有 style；style: null 清空样式', () => {
    expect(patchWidget(bar({ labels: true, scroll: false }), { style: { scroll: null } }).style).toEqual({ labels: true });
    expect('style' in patchWidget(bar({ labels: true }), { style: { labels: null } })).toBe(false);
    expect('style' in patchWidget(bar({ labels: true, ref: { value: 'avg' } }), { style: null })).toBe(false);
  });

  test('辅助线整体替换：换成平均线时不留下原来的标签', () => {
    expect(patchWidget(bar({ ref: { value: 1000, label: '目标' } }), { style: { ref: { value: 'avg' } } }).style).toEqual({ ref: { value: 'avg' } });
  });

  test('固定颜色按取值合并，数值格式按指标合并；某个指标的格式整体替换', () => {
    const w = bar({ colors: { 华东: 1, 华南: 2 }, formats: { amount: { decimals: 0, scale: '万' }, profit: { decimals: 1 } } });
    const n = patchWidget(w, { style: { colors: { 华北: 3, 华南: null }, formats: { amount: { decimals: 2 } } } });
    expect(n.style).toEqual({ colors: { 华东: 1, 华北: 3 }, formats: { amount: { decimals: 2 }, profit: { decimals: 1 } } });
    expect('colors' in patchWidget(w, { style: { colors: { 华东: null, 华南: null } } }).style!).toBe(false);
  });

  test('数组整体替换：条件格式、提示信息、快速计算、筛选', () => {
    const w = bar({ rules: [{ m: 'amount', op: '<', value: 0, tone: 'bad' }] }, { tips: ['profit'], calc: [{ fn: 'share' }], filters: [{ field: 'channel', values: ['线上商城'] }] });
    const n = patchWidget(w, { style: { rules: [{ m: 'amount', op: '>', value: 1, tone: 'good' }] }, tips: ['qty'], calc: [{ fn: 'yoy' }], filters: [] });
    expect(n.style!.rules).toEqual([{ m: 'amount', op: '>', value: 1, tone: 'good' }]);
    expect([n.tips, n.calc, n.filters]).toEqual([['qty'], [{ fn: 'yoy' }], []]);
  });

  test('组件属性：没传的不变，null 删除，undefined 等于没传；不改动传入的对象', () => {
    const w = bar({ labels: true }, { top: 5, other: true }), before = norm(w);
    const n = patchWidget(w, { title: '新标题', other: null, top: undefined, style: { labels: undefined, legend: 'bottom' } });
    expect(n).toEqual({ ...before, title: '新标题', other: undefined, style: { labels: true, legend: 'bottom' } } as unknown as WidgetDef);
    expect('other' in n).toBe(false);
    expect(norm(w)).toEqual(before);
  });
});

describe('widgetPatch：组件编辑器只交出改动', () => {
  test('只包含改动的属性和样式项，去掉的项是 null', () => {
    expect(widgetPatch(bar({ labels: true }), bar({ labels: true }))).toEqual({});
    expect(widgetPatch(bar({ labels: true, ref: { value: 'avg' } }), bar({ ref: { value: 'avg' } }))).toEqual({ style: { labels: null } });
    expect(widgetPatch(bar({ colors: { 华东: 1, 华南: 2 } }), bar({ colors: { 华东: 3, 华南: 2 } }))).toEqual({ style: { colors: { 华东: 3 } } });
    expect(widgetPatch(bar({ labels: true }), bar(undefined, { top: 5 }))).toEqual({ style: null, top: 5 });
    expect(widgetPatch(bar(), bar({ scroll: false }))).toEqual({ style: { scroll: false } });
  });

  test('任意两个定义之间：按交出的改动合并后和目标一致', () => {
    const pool: WidgetDef[] = [
      bar(),
      bar({ labels: true }),
      bar({ labels: false, scroll: false, legend: 'none' }),
      bar({ ref: { value: 1000, label: '目标' }, colors: { 华东: 1 } }),
      bar({ ref: { value: 'avg' }, colors: { 华东: 2, 华南: 5 }, formats: { amount: { decimals: 1, scale: '万' } } }),
      bar({ formats: { amount: { decimals: 0 }, profit: { decimals: 2 } }, rules: [{ m: 'amount', op: '<', value: 0, tone: 'bad' }] }),
      bar({ note: '说明' }, { type: 'stack', series: 'channel', top: 5, other: true, tips: ['profit'] }),
      bar(undefined, { title: '别的标题', measures: ['amount', 'profit'], calc: [{ m: 'amount', fn: 'yoy' }], filters: [{ field: 'area', values: ['华东'] }] })
    ];
    for (const a of pool) for (const b of pool) expect(patchWidget(a, widgetPatch(a, b))).toEqual(norm(b));
  });
});
