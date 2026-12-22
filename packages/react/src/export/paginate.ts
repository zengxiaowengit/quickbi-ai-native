// 打印拆页：纯计算，不碰页面。单位都是排版用的像素。
// - 左右并排、上下叠放的组件按看板上的样子合成一“排”，整排不跨页；
// - 表格和长文字按行拆，每页重复表头，最后一页带合计，不会只剩一两行孤零零的；
// - 标题和下面的内容不分开。

/** 能按行拆开的内容：top 标题的高度（每一段都有），head 每页重复的表头，foot 只在最后出现的合计和说明 */
export interface Long { top: number; head: number; rows: number[]; foot: number }
export interface Block {
  h: number;
  /** 放不下时可以压矮到多少（图表稍微矮一点比留半页空白好） */
  min?: number;
  /** 标题：不能留在页尾，要跟着下面的内容 */
  keep?: boolean;
  /** 从新的一页开始 */
  fresh?: boolean;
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
    if (b.fresh && pages.at(-1)!.length) turn();
    if (!b.long) {
      // 接连几个标题：看到第一个不是标题的为止
      let ask = b.min ?? b.h;
      for (let k = i; blocks[k]?.keep; k++) ask += gap + Math.min(need(blocks[k + 1]), room(pages.length) * 0.6);
      if (y > 0 && ask > left()) turn();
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

export interface Item { id: string; x: number; y: number; w: number; h: number; /** 能压矮（图表） */ soft?: boolean; long?: Long }
/** 一排：里面的组件保持看板上的相对位置，y 从 0 开始 */
export interface Band { items: Item[]; h: number }
/**
 * 把一个区域的组件分成一排一排。items 的高度已经换成实际高度。
 * free（自由摆放）保持原来的上下位置；否则有人变高时下面的顺着往下让。
 * 能拆的长表格单独成块：和别的组件并排放不下时，排到那一排的后面、占满整行。
 */
export function bands(items: Item[], page: number, gap: number, free = false): Band[] {
  const hit = (a: Item, b: Item) => a.x < b.x + b.w && b.x < a.x + a.w, out: Band[] = [];
  let rows: Item[] = [];
  const close = () => {
    if (!rows.length) return;
    // 长表格比同排的都高，或者独占一行：拿出来单独拆页
    const solo = rows.length === 1, tallest = Math.max(0, ...rows.filter(r => !r.long).map(r => r.y + r.h));
    const away = rows.filter(r => r.long && (solo || r.y + r.h > Math.max(tallest, page * 0.5))), stay = rows.filter(r => !away.includes(r));
    if (stay.length) {
      const top = Math.min(...stay.map(r => r.y)), h = Math.max(...stay.map(r => r.y + r.h)) - top;
      // 一整排比一页还高：拆成一个一个放
      if (h - gap > page && stay.length > 1) for (const r of stay) out.push({ items: [{ ...r, y: 0 }], h: r.h });
      else out.push({ items: stay.map(r => ({ ...r, y: r.y - top, long: undefined })), h });
    }
    for (const r of away) out.push({ items: [{ ...r, y: 0 }], h: r.h });
    rows = [];
  };
  const placed: Item[] = [];
  for (const it of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const y = free ? it.y : Math.max(0, ...placed.filter(p => hit(p, it)).map(p => p.y + p.h));
    placed.push({ ...it, y });
  }
  let bottom = -1;
  for (const it of placed.sort((a, b) => a.y - b.y || a.x - b.x)) {
    if (it.y >= bottom) close();
    rows.push(it);
    bottom = Math.max(rows.length === 1 ? 0 : bottom, it.y + it.h);
  }
  close();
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
