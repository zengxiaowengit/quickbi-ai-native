// 打印拆页：纯计算，不碰页面。单位都是排版用的像素。
// - 左右并排、上下叠放的组件按看板上的样子合成一“排”，整排不跨页；
// - 表格和长文字按行拆，每页重复表头，最后一页带合计，不会只剩一两行孤零零的；
// - 标题和下面的内容不分开。

/** 能按行拆开的内容：top 标题的高度（每一段都有），head 每页重复的表头，foot 只在最后出现的合计和说明 */
export interface Long { top: number; head: number; rows: number[]; foot: number }
export interface Block {
  h: number;
  /** 放不下时可以压矮到多少：同一页的几排图表一起矮一点，比整排换页、留半页空白好 */
  min?: number;
  /** 标题：不能留在页尾，要跟着下面的内容 */
  keep?: boolean;
  long?: Long;
}
/** 一页里的一块：第几个 block、从上往下的位置、高度；拆开的带上第 from 到 to 行，last 是最后一段 */
export interface Piece { block: number; y: number; h: number; from?: number; to?: number; last?: boolean }

const MIN_ROWS = 3;
const sum = (xs: number[], a = 0, b = xs.length) => { let s = 0; for (let i = a; i < b; i++) s += xs[i]; return s; };
/** 至少要留出多高才值得从这里开始 */
const need = (b: Block | undefined) => (!b ? 0 : b.long ? b.long.top + b.long.head + sum(b.long.rows, 0, MIN_ROWS) + (b.long.rows.length <= MIN_ROWS ? b.long.foot : 0) : b.min ?? b.h);

/** room(p) 是第 p 页（从 0 开始）能用的高度，gap 是两块之间的空隙 */
export function paginate(blocks: Block[], room: (p: number) => number, gap: number): Piece[][] {
  const pages: Piece[][] = [[]];
  let y = 0;
  const left = () => room(pages.length - 1) - y;
  const turn = () => { pages.push([]); y = 0; };
  const put = (p: Omit<Piece, 'y'>) => { pages.at(-1)!.push({ ...p, y }); y += p.h + gap; };
  blocks.forEach((b, i) => {
    if (!b.long) {
      // 接连几个标题：看到第一个不是标题的为止
      let ask = b.min ?? b.h;
      for (let k = i; blocks[k]?.keep; k++) ask += gap + Math.min(need(blocks[k + 1]), room(pages.length) * 0.6);
      const page = pages.at(-1)!, slack = (p: Piece) => p.h - (blocks[p.block].min ?? p.h), spare = page.reduce((n, p) => n + slack(p), 0);
      if (y > 0 && ask > left() + spare) turn();
      else if (y > 0 && b.h > left()) {
        // 差的高度由这一页能压矮的图表平摊
        const k = Math.min(1, (b.h - left()) / (spare + b.h - (b.min ?? b.h) || 1));
        y = 0;
        for (const p of page) { p.y = y; p.h -= slack(p) * k; y += p.h + gap; }
      }
      // 比一整页还高的只能缩小（由画的一方按高度缩放）
      return put({ block: i, h: Math.min(b.h, left()) });
    }
    const { top, head, rows, foot } = b.long;
    let at = 0;
    for (;;) {
      const fixed = top + head, free = left() - fixed, rest = rows.length - at;
      let n = 0, used = 0;
      while (n < rest && used + rows[at + n] <= free) used += rows[at + n++];
      const end = n === rest && used + foot <= free;
      // 行都放得下、合计放不下：留几行和合计一起放到下一页
      if (!end && n === rest) { const back = Math.min(MIN_ROWS, Math.max(0, n - 1)); used -= sum(rows, at + n - back, at + n); n -= back; }
      if (y > 0 && !end && n < Math.min(MIN_ROWS, rest)) { turn(); continue; }
      // 一行就比一页高，或者一页放不下表头：硬放一行，不然永远翻不完
      if (!end && n === 0 && rest) { n = 1; used = rows[at]; }
      const last = at + n >= rows.length && (end || rest === 0 || n === rest);
      put({ block: i, h: Math.min(fixed + used + (last ? foot : 0), room(pages.length - 1)), from: at, to: at + n, last });
      at += n;
      if (last) break;
      turn();
    }
  });
  return pages.filter((p, i) => p.length || !i);
}

/** 看板上的一个组件：x、w 是栅格；y、was 是看板上的位置和高度，h 是全部展开后的高度（都含下方的空隙） */
export interface Item { id: string; x: number; y: number; w: number; was: number; h: number; long?: boolean }
/** 一排：里面的组件保持看板上的左右关系，y 从 0 开始。solo 是单独拿出来占满整行、可以拆页的长内容 */
export interface Band { items: { id: string; y: number; h: number }[]; h: number; solo?: boolean }
/**
 * 把一个区域的组件分成一排一排：看板上高度有重叠的算同一排，打印时还在一起。
 * 排内有人展开后变高，它下面的往下让；free（自由摆放、可以叠放）保持原来的上下位置。
 * 长表格比旁边的高出很多时，拿到这一排后面单独占满整行，不让旁边空出一大截。
 */
export function bands(items: Item[], page: number, free = false): Band[] {
  const hit = (a: Item, b: Item) => a.x < b.x + b.w && b.x < a.x + a.w, out: Band[] = [];
  const close = (row: Item[]) => {
    const short = row.filter(r => !r.long), tall = Math.max(0, ...short.map(r => Math.max(r.h, r.was)));
    const away = row.filter(r => r.long && (row.length === 1 || r.h > Math.max(tall * 1.4, page * 0.45))), stay = row.filter(r => !away.includes(r)), done: Item[] = [];
    const top = Math.min(...stay.map(r => r.y));
    for (const r of stay) done.push({ ...r, y: free ? r.y - top : Math.max(0, ...done.filter(d => hit(d, r)).map(d => d.y + d.h)) });
    const h = Math.max(0, ...done.map(r => r.y + r.h));
    // 一整排比一页还高：拆成一个一个放
    if (h > page && done.length > 1) for (const r of done) out.push({ items: [{ id: r.id, y: 0, h: r.h }], h: r.h, ...(r.long && { solo: true }) });
    // 下面没有别的组件时，拉到和这一排一样高，底边对齐
    else if (done.length) out.push({ items: done.map(r => ({ id: r.id, y: r.y, h: free || done.some(d => d.y > r.y && hit(d, r)) ? r.h : h - r.y })), h });
    for (const r of away) out.push({ items: [{ id: r.id, y: 0, h: r.h }], h: r.h, solo: true });
  };
  let row: Item[] = [], bottom = 0;
  for (const it of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    if (row.length && it.y >= bottom) { close(row); row = []; bottom = 0; }
    row.push(it);
    bottom = Math.max(bottom, it.y + it.was);
  }
  if (row.length) close(row);
  return out;
}

/** 列太多一页放不下时分成几组：每组最前面都重复前 lead 列。max 是一组最宽多少 */
export function splitCols(widths: number[], lead: number, max: number): number[][] {
  const fixed = sum(widths, 0, lead), heads = widths.map((_, i) => i).slice(0, lead);
  // 重复的列就占了一大半时不重复，不然每组只剩一两列
  if (fixed > max * 0.5) return lead ? splitCols(widths, 0, max) : [heads];
  const out: number[][] = [];
  let cur: number[] = [], w = fixed;
  for (let i = lead; i < widths.length; i++) {
    if (cur.length && w + widths[i] > max) { out.push([...heads, ...cur]); cur = []; w = fixed; }
    cur.push(i); w += widths[i];
  }
  if (cur.length || !out.length) out.push([...heads, ...cur]);
  return out;
}
