import { expect, test } from 'vitest';
import { bands, paginate, splitCols, type Block, type Item } from '../src/export/paginate';

const room = () => 700;
const long = (n: number, top = 40, head = 30, foot = 30): Block => ({ h: top + head + n * 30 + foot, long: { top, head, rows: Array(n).fill(30), foot } });

test('整块不跨页：放不下就换页；图表可以压矮一点留在这一页', () => {
  const pages = paginate([{ h: 300 }, { h: 300 }, { h: 300 }], room, 12);
  expect(pages.map(p => p.map(x => x.block))).toEqual([[0, 1], [2]]);
  expect(pages[0][1].y).toBe(312);
  const soft = paginate([{ h: 400 }, { h: 320, min: 260 }], room, 12);
  expect(soft).toHaveLength(1);
  expect(soft[0][1]).toMatchObject({ y: 412, h: 288 });
  // 几排图表平摊，不是只压最后一排
  const both = paginate([{ h: 100 }, { h: 340, min: 240 }, { h: 340, min: 240 }], room, 12);
  expect(both).toHaveLength(1);
  expect(both[0].map(p => p.h)).toEqual([100, 288, 288]);
  expect(both[0][2].y + both[0][2].h).toBe(700);
  expect(paginate([{ h: 300 }, { h: 340, min: 240 }, { h: 340, min: 240 }], room, 12)).toHaveLength(2);
  // 比一页还高：独占一页，按一页的高度缩放
  expect(paginate([{ h: 100 }, { h: 2000 }, { h: 50 }], room, 12).map(p => p.map(x => x.h))).toEqual([[100], [700], [50]]);
});
test('标题跟着下面的内容，不会孤零零留在页尾', () => {
  expect(paginate([{ h: 500 }, { h: 40, keep: true }, { h: 300 }], room, 12).map(p => p.map(x => x.block))).toEqual([[0], [1, 2]]);
  expect(paginate([{ h: 500 }, { h: 40, keep: true }, long(50)], room, 12)[0].map(x => x.block)).toEqual([0]);
  expect(paginate([{ h: 100 }, { h: 40, keep: true }, { h: 100 }], room, 12)).toHaveLength(1);
});
test('长表格按行拆：每一段都有表头的位置，行不重复不遗漏，合计只在最后', () => {
  for (const n of [0, 1, 2, 3, 19, 20, 21, 22, 40, 100, 333]) {
    const pages = paginate([{ h: 200 }, long(n), { h: 50 }], room, 12), ps = pages.flat().filter(p => p.block === 1);
    expect(ps[0].from).toBe(0);
    ps.forEach((p, i) => { if (i) expect(p.from).toBe(ps[i - 1].to); });
    expect(ps.at(-1)!.to).toBe(n);
    expect(ps.map(p => p.last)).toEqual(ps.map((_, i) => i === ps.length - 1));
    for (const p of pages) for (const x of p) expect(x.y + x.h).toBeLessThanOrEqual(700);
    // 不会在页尾只留一两行，也不会最后一页只剩合计
    if (n > 3) for (const p of ps) expect(p.to! - p.from!).toBeGreaterThanOrEqual(2);
  }
});
test('一行比一页还高也能翻完', () => {
  const b: Block = { h: 3000, long: { top: 40, head: 30, rows: [900, 900, 30], foot: 0 } };
  const ps = paginate([b], room, 12).flat();
  expect(ps.at(-1)!.to).toBe(3);
  expect(ps.length).toBeLessThan(5);
});

const it = (id: string, x: number, y: number, w: number, was: number, o: Partial<Item> = {}): Item => ({ id, x, y, w, was, h: was, ...o });
const ids = (bs: ReturnType<typeof bands>) => bs.map(b => b.items.map(i => i.id));
test('分排：左边一张大图、右边叠两张小图是一排，保持相对位置', () => {
  const bs = bands([it('kpi', 0, 0, 12, 120), it('big', 0, 120, 8, 400), it('a', 8, 120, 4, 200), it('b', 8, 320, 4, 200), it('t', 0, 520, 6, 300), it('u', 6, 520, 6, 300)], 700);
  expect(ids(bs)).toEqual([['kpi'], ['big', 'a', 'b'], ['t', 'u']]);
  expect(bs[1].items.map(i => i.y)).toEqual([0, 0, 200]);
  expect(bs[1].h).toBe(400);
});
test('展开后变高：同一排的底边对齐，下面的往下让，不会和下一排混在一起；自由摆放时保持原位', () => {
  const bs = bands([it('chart', 0, 0, 6, 300), it('list', 6, 0, 6, 300, { h: 420 }), it('c', 0, 300, 6, 300), it('d', 6, 300, 6, 300)], 700);
  expect(ids(bs)).toEqual([['chart', 'list'], ['c', 'd']]);
  expect(bs[0].items.map(i => i.h)).toEqual([420, 420]);
  const stack = bands([it('big', 0, 0, 8, 400), it('a', 8, 0, 4, 200, { h: 260 }), it('b', 8, 200, 4, 200)], 700);
  expect(stack[0].items.map(i => [i.y, i.h])).toEqual([[0, 460], [0, 260], [260, 200]]);
  expect(bands([it('a', 0, 0, 12, 200), it('b', 0, 100, 12, 100)], 700, true)[0].items.map(i => i.y)).toEqual([0, 100]);
});
test('长表格单独占满整行，同排的图留在原位；比旁边高不了多少的留在一排；一整排太高时逐个放', () => {
  expect(bands([it('chart', 0, 0, 8, 344), it('table', 8, 0, 4, 344, { h: 1600, long: true }), it('next', 0, 344, 12, 100)], 700).map(b => [b.items[0].id, !!b.solo])).toEqual([['chart', false], ['table', true], ['next', false]]);
  expect(ids(bands([it('chart', 0, 0, 8, 344), it('table', 8, 0, 4, 344, { h: 420, long: true })], 700))).toEqual([['chart', 'table']]);
  expect(ids(bands([it('a', 0, 0, 6, 600), it('b', 6, 0, 6, 300), it('c', 6, 300, 6, 500)], 700))).toEqual([['a'], ['b'], ['c']]);
});
test('列太多时分组，每组重复行头', () => {
  expect(splitCols([100, 100, 100, 100, 100, 100], 1, 300)).toEqual([[0, 1, 2], [0, 3, 4], [0, 5]]);
  expect(splitCols([100, 100], 1, 300)).toEqual([[0, 1]]);
  // 行头占了一大半：不重复，不然每组只剩一列
  expect(splitCols([200, 100, 100, 100], 1, 300)).toEqual([[0, 1], [2, 3]]);
  expect(splitCols([500, 100], 0, 300)).toEqual([[0], [1]]);
});
