// 画布的计算：拉大小、平移、框选、键盘、对齐、快捷键；组件库的默认内容对每个数据集都能保存。
import { describe, expect, test } from 'vitest';
import { builtinWidgets, checkWidget, moveRects, type BIConfig, type Rect, type Rects } from '@anbi/core';
import { seedConfig } from '../../../examples/sales-demo/server/seed';
import { align, autoScroll, boxOf, colWidth, dropIndex, flowHeight, grow, guides, inBox, keyCommand, modeOf, movedIndex, narrowSpans, nudge, resizeRect, shiftRects, slide } from '../src/canvas/geometry';
import { starter } from '../src/canvas/starter';

const R = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const map = (o: Record<string, Rect>): Rects => new Map(Object.entries(o));

describe('位置计算', () => {
  test('中等宽度排两列：窄的两两并排，落单的和宽的占满一行', () => {
    const spans = (...ws: number[]) => [...narrowSpans(ws.map((w, i) => ({ id: `${i}`, w }))).values()];
    expect(spans(4, 4, 4)).toEqual([1, 1, 2]);
    expect(spans(3, 8, 6, 6)).toEqual([2, 2, 1, 1]);
  });
  test('手机上：文字和指标卡按内容撑开，图表不会太矮或太高', () => {
    expect(flowHeight('tiles', 'kpi', 152, 'phone')).toBeNull();
    expect(flowHeight('chart', 'bar', 120, 'phone')).toBe(240);
    expect(flowHeight('chart', 'bar', 900, 'phone')).toBe(340);
    expect(flowHeight('table', 'detail', 900, 'phone')).toBe(460);
    // 排行在手机上按条目数定高，不留空白
    expect([flowHeight('list', 'rank', 400, 'phone'), flowHeight('list', 'rank', 400, 'narrow')]).toEqual([null, 400]);
  });
  test('12 栅格铺满画布宽度，空隙在格子里', () => {
    const cw = colWidth(1188);
    expect(boxOf(R(0, 0, 12, 200), cw)).toEqual({ left: 0, top: 0, width: 1188, height: 188 });
    const a = boxOf(R(0, 0, 6, 200), cw), b = boxOf(R(6, 0, 6, 200), cw);
    expect(b.left - a.width).toBe(12);
  });
  test('拉大小：对面的边不动，不出边界，不小于最小尺寸', () => {
    const r = R(4, 100, 4, 200);
    expect(resizeRect(r, 'e', 1.3, 0)).toEqual(R(4, 100, 5.5, 200));
    expect(resizeRect(r, 'e', 99, 0)).toEqual(R(4, 100, 8, 200));
    expect(resizeRect(r, 'w', -1, 0)).toEqual(R(3, 100, 5, 200));
    expect(resizeRect(r, 'w', 99, 0)).toEqual(R(7, 100, 1, 200));
    expect(resizeRect({ ...r, y: 104 }, 'nw', -2, 50)).toEqual(R(2, 152, 6, 152));
    expect(resizeRect(r, 's', 0, -999).h).toBe(48);
  });
  test('平移：一起动，整体不出边界', () => {
    const to = shiftRects(map({ a: R(0, 0, 4, 100), b: R(6, 80, 4, 100) }), 5, -40);
    expect(to.get('a')).toEqual(R(2, 0, 4, 100));
    expect(to.get('b')).toEqual(R(8, 80, 4, 100));
  });
  test('框选：碰到就算选中', () => {
    const rs = map({ a: R(0, 0, 6, 100), b: R(6, 0, 6, 100), c: R(0, 100, 12, 100) }), cw = colWidth(1188);
    expect(inBox(rs, { left: 580, top: 50, width: 40, height: 10 }, cw)).toEqual(['a', 'b']);
    expect(inBox(rs, { left: 589, top: 10, width: 6, height: 10 }, cw)).toEqual([]);
  });
  test('宽度决定摆法；编辑时除了手机都按真实位置', () => {
    expect([modeOf(390, true), modeOf(700, false), modeOf(700, true), modeOf(1100, false)]).toEqual(['phone', 'narrow', 'wide', 'wide']);
  });
  test('靠近视口边缘才滚动，越近越快', () => {
    expect(autoScroll(400, 100, 800)).toBe(0);
    expect(autoScroll(110, 100, 800)).toBeLessThan(autoScroll(150, 100, 800));
    expect(autoScroll(830, 100, 800)).toBe(20);
  });
});

describe('键盘和对齐', () => {
  const rs = map({ a: R(0, 0, 6, 200), b: R(6, 0, 6, 200), c: R(0, 200, 12, 200) });
  const go = (id: string, dir: 'left' | 'right' | 'up' | 'down') => { const to = nudge(rs, [id], dir, 'grid'); return to && moveRects(rs, to); };
  test('左右键和旁边的组件换位，上下键跳到能换位的地方', () => {
    const r = go('a', 'right')!;
    expect([r.get('a')!.x, r.get('b')!.x, r.get('c')!.y]).toEqual([6, 0, 200]);
    const d = go('c', 'up')!;
    expect([d.get('c')!.y, d.get('a')!.y]).toEqual([0, 200]);
    expect(go('c', 'down')).toBeNull();
    expect(go('a', 'left')).toBeNull();
  });
  test('旁边有空时挪半格；自由摆放按 8 像素', () => {
    const half = map({ a: R(0, 0, 4, 200) });
    expect(nudge(half, ['a'], 'right', 'grid')!.get('a')!.x).toBe(0.5);
    expect(nudge(half, ['a'], 'down', 'free')!.get('a')!.y).toBe(8);
    expect(nudge(half, ['a'], 'up', 'free')).toBeNull();
  });
  test('同一行里左右拖：过了中线才换位，没过就贴着停；右边叠两张小图一起换', () => {
    const wide = map({ a: R(0, 0, 8, 400), b: R(8, 0, 4, 200), c: R(8, 200, 4, 200) }), at = (x: number, y = 0) => slide(wide, new Map([['a', R(x, y, 8, 400)]]), 'grid');
    expect([...at(1.5)]).toEqual([['a', R(0, 0, 8, 400)]]);
    expect([...at(2.5, 40)]).toEqual([['a', R(4, 0, 8, 400)], ['b', R(0, 0, 4, 200)], ['c', R(0, 200, 4, 200)]]);
    // 往下拖过半个身位：不算同一行
    expect(at(2.5, 240).size).toBe(1);
    // 小图往左换不了：大图挪过去会压住另一张小图，由 moveRects 让开
    expect([...slide(wide, new Map([['b', R(0, 0, 4, 200)]]), 'grid').keys()]).toEqual(['b']);
    const three = map({ a: R(0, 0, 4, 200), b: R(4, 0, 4, 200), c: R(8, 0, 4, 200) });
    expect([...slide(three, new Map([['c', R(0.5, 0, 4, 200)]]), 'grid')]).toEqual([['c', R(0, 0, 4, 200)], ['a', R(4, 0, 4, 200)], ['b', R(8, 0, 4, 200)]]);
  });
  test('Shift + 方向键改大小', () => {
    expect(grow(rs, ['a'], 'left')!.get('a')).toEqual(R(0, 0, 5.5, 200));
    expect(grow(rs, ['c'], 'right')).toBeNull();
    expect(grow(rs, ['a', 'b'], 'down')!.get('b')!.h).toBe(208);
  });
  test('对齐、等高、排成一行', () => {
    const p = map({ a: R(1, 0, 3, 200), b: R(6, 40, 4, 120), c: R(2, 300, 5, 160) });
    expect([...align(p, ['b', 'a'], 'left').values()].map(r => r.x)).toEqual([1, 1]);
    expect([...align(p, ['b', 'a'], 'height').values()].map(r => r.h)).toEqual([120, 120]);
    expect([...align(p, ['a', 'b', 'c'], 'row')].map(([id, r]) => [id, r.x, r.y, r.w, r.h])).toEqual([['a', 0, 0, 4, 200], ['c', 4, 0, 4, 200], ['b', 8, 0, 4, 200]]);
  });
  test('对齐线只画对上的边', () => {
    const g = guides(map({ a: R(0, 0, 4, 100), b: R(0, 200, 6, 104) }), ['a'], 100);
    expect(g).toEqual({ x: [0], y: [] });
  });
  test('拖动排序的落点', () => {
    expect([dropIndex([50, 150, 250], 10), dropIndex([50, 150, 250], 160), movedIndex(0, 2), movedIndex(2, 0), movedIndex(1, 1)]).toEqual([0, 2, 1, 0, 1]);
  });
  test('快捷键：没选中时方向键、删除键留给页面', () => {
    expect(keyCommand({ key: 'ArrowDown' }, 0)).toBeNull();
    expect(keyCommand({ key: 'ArrowDown' }, 1)).toEqual({ do: 'move', dir: 'down' });
    expect(keyCommand({ key: 'ArrowDown', shiftKey: true }, 1)).toEqual({ do: 'size', dir: 'down' });
    expect(keyCommand({ key: 'Z', metaKey: true, shiftKey: true }, 0)).toEqual({ do: 'redo' });
    expect(keyCommand({ key: 'z', ctrlKey: true }, 0)).toEqual({ do: 'undo' });
    expect(keyCommand({ key: 'c', metaKey: true }, 0)).toBeNull();
    expect(keyCommand({ key: 'd', metaKey: true }, 2)).toEqual({ do: 'duplicate' });
    expect(keyCommand({ key: 'Backspace' }, 1)).toEqual({ do: 'delete' });
    expect(keyCommand({ key: 'x' }, 1)).toBeNull();
  });
});

describe('组件库', () => {
  const conf: BIConfig = seedConfig;
  test.each(Object.keys(conf.datasets))('数据集 %s：每种类型要么能直接保存，要么说明原因', id => {
    const made: string[] = [];
    for (const type of Object.keys(builtinWidgets)) {
      const s = starter(type, conf.datasets[id], builtinWidgets);
      if ('why' in s) { expect(s.why).toMatch(/\S/); continue; }
      expect(() => checkWidget({ id: 'x', ...s.def }, { types: builtinWidgets, conf }, id), `${id} / ${type}`).not.toThrow();
      made.push(type);
    }
    expect(made).toEqual(expect.arrayContaining(['kpi', 'trend', 'bar', 'pie', 'rank', 'cross', 'detail', 'text']));
  });
});
