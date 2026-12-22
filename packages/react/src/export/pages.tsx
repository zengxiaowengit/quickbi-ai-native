// 打印整张看板（浏览器的打印窗口里选“另存为 PDF”就是 PDF）。
// 不截屏幕：在页面外另建一个容器，把每个组件按纸张大小重新画一遍，排成一页一页，打印完再拿掉，正在看的页面不受影响。
// 过程：取数 → 按最终宽度画一遍量出高度 → 分排、拆页（paginate.ts）→ 画出每一页 → 打开打印窗口。
import { memo, useMemo, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { BIError, COLS, GAP, type Engine, type ExportResult, type Rect, type WidgetDef } from '@anbi/core';
import { readColors, type Colors } from '../theme';
import { Blocks, MarkdownOptions } from '../text/Markdown';
import { parse, type Block as TextBlock } from '../text/parse';
import { asOf, boardConditions, count, fileName, loadAll, sections, stamp, titleOf, watermarkText, type Got } from './content';
import { setsOf } from '../data';
import { limitOf } from './files';
import { breathe, type Job } from './job';
import { bands, paginate, splitCols, type Block, type Item, type Piece } from './paginate';
import { notesOf } from './sheets';
import { chartHeight, isChart, isTable, StaticBody, StaticContext, type TablePart } from './Static';
import { isBare } from '../widgets/text';
import { tableOf, type Table } from './table';

/** 一张表最多打印多少行：明细一百行已经是三四页，再多没人在纸上看，完整数据用 Excel */
const ROWS = { detail: 100, other: 300 };
/** 纸张（毫米）和排版宽度（像素）：先按看板的习惯宽度排好，再整体缩小到纸上，看到的比例和屏幕一致 */
const PAPER = { landscape: { w: 297, h: 210, design: 1240 }, portrait: { w: 210, h: 297, design: 960 } };
const MARGIN = 10, PX = 96 / 25.4, HEAD = 34, FOOT = 26;
/** 表格缩小到这个比例还放不下时，按列拆成几张 */
const MIN_ZOOM = 0.68;

/** 图表、列表、文字等一块内容；表格和长文字带上要画的那一段 */
interface Unit { g: Got; title: string; note: string; bare: boolean; /** 列太多时拆成的第几张 */ sub?: string; t?: Table; cols?: number[]; widths?: number[]; zoom?: number; text?: TextBlock[] }
type Row = { kind: 'tab'; title: string; conds: [string, string][] } | { kind: 'band'; items: { u: Unit; x: number; y: number; w: number; h: number }[]; h: number } | { kind: 'long'; u: Unit };

function Card({ e, u, C, width, height, scale, piece, blank }: { e: Engine; u: Unit; C: Colors; width: number; height?: number; scale?: number; piece?: Piece; /** 只量高度时不用真的画图 */ blank?: number }) {
  const { g, t } = u, pad = u.bare ? 0 : 32, more = piece && (piece.from || !piece.last), head = u.bare ? 0 : 36 + (u.note ? 20 : 0);
  const part: TablePart | undefined = t && { from: piece?.from ?? 0, to: piece?.to ?? t.rows.length, foot: piece ? !!piece.last : true, cols: u.cols, widths: u.widths, zoom: u.zoom };
  const opt = useMemo(() => ({ hosts: e.settings.embedHosts, trendColor: e.settings.trendColor }), [e]);
  return (
    <section className={`prt-card${u.bare ? ' bare' : ''}`} style={{ width, height, ...(scale && scale < 1 && { transform: `scale(${scale})`, transformOrigin: '0 0' }) }}>
      {!u.bare && <header><h3>{u.title}{u.sub && <small>{u.sub}</small>}{more && piece.from ? <small>续</small> : null}</h3>{more && t && <span className="sub">第 {count(piece.from! + 1)}–{count(piece.to!)} 行，共 {count(t.rows.length)} 行</span>}</header>}
      {!u.bare && u.note && <p className="prt-note">{u.note}</p>}
      <div className="prt-body">
        {blank != null ? <div style={{ height: blank }} />
          : <StaticBody e={e} g={g} C={C} width={width - pad} height={height != null ? height - head - 24 : undefined} table={t && { t, p: part! }}>
            {u.text && <MarkdownOptions value={opt}><div className="tx tx-card"><div className="rich"><Blocks blocks={u.text.slice(piece?.from, piece?.to)} /></div></div></MarkdownOptions>}
          </StaticBody>}
      </div>
    </section>
  );
}

interface Info { title: string; desc?: string; /** 看板第一个组件就是通栏标题，不再写一遍看板名 */ banner: boolean; conds: [string, string][]; asOf: string; by: string; mark: string }
function Conds({ xs }: { xs: [string, string][] }) { return <p className="prt-conds">{xs.map(([k, v]) => <span key={k}><b>{k}</b>{v}</span>)}</p>; }
function TopBlock({ i }: { i: Info }) {
  return <div className="prt-top">{!i.banner && <><h1>{i.title}</h1>{i.desc && <p className="prt-desc">{i.desc}</p>}</>}<Conds xs={[...i.conds, ['数据截至', i.asOf]]} /></div>;
}
function TabBlock({ r }: { r: Row & { kind: 'tab' } }) { return <div className="prt-tab"><h2>{r.title}</h2>{r.conds.length > 0 && <Conds xs={r.conds} />}</div>; }

/** 水印：浅灰斜排，铺满一页。写成图形而不是背景图，关掉“打印背景”也在 */
export function Watermark({ text, w, h }: { text: string; w: number; h: number }) {
  const at: [number, number][] = [];
  for (let y = 60, k = 0; y < h + 100; y += 190, k++) for (let x = k % 2 ? 40 : 230; x < w + 100; x += 380) at.push([x, y]);
  return <svg className="prt-mark" width={w} height={h} aria-hidden="true">{at.map(([x, y]) => <text key={`${x},${y}`} transform={`translate(${x} ${y}) rotate(-22)`} textAnchor="middle">{text}</text>)}</svg>;
}

type Size = { w: number; h: number; design: number; scale: number; inner: number };
/** 一页。内容不变就不重画：几十页的看板一页一页加上去时，前面的图不会反复重画 */
const Page = memo(function Page({ e, C, n, total, pieces, rows, info, size, topH }: { e: Engine; C: Colors; n: number; total: number; pieces: Piece[]; rows: Row[]; info: Info; size: Size; topH: number }) {
  const y0 = n ? HEAD : topH, tab = tabAt(rows, pieces[0]?.block ?? 0);
  return (
    <div className="prt-page" style={{ width: `${size.w}mm`, height: `${size.h}mm` }}>
      <div className="prt-in" style={{ left: `${MARGIN}mm`, top: `${MARGIN}mm`, width: size.design, height: size.inner, transform: `scale(${size.scale})` }}>
        {n ? <div className="prt-run"><b>{info.title}</b>{tab && <span>{tab}</span>}</div> : <TopBlock i={info} />}
        {pieces.map(p => {
          const r = rows[p.block], k = r.kind === 'band' ? p.h / r.h : 1;
          return (
            <div key={`${p.block}/${p.from ?? 0}`} className="prt-at" style={{ top: y0 + p.y, height: p.h }}>
              {r.kind === 'tab' ? <TabBlock r={r} /> : r.kind === 'long' ? <Card e={e} C={C} u={r.u} width={size.design} height={p.h} piece={p} />
                : r.items.map((it, i) => (
                  <div key={i} className="prt-at" style={{ left: it.x, top: it.y * k }}>
                    {/* 图表压矮后重新画，不变形；别的内容只能整体缩小 */}
                    {k < 1 && !isChart(it.u.g) ? <Card e={e} C={C} u={it.u} width={it.w} height={it.h} scale={k} /> : <Card e={e} C={C} u={it.u} width={it.w} height={it.h * k} />}
                  </div>
                ))}
            </div>
          );
        })}
        <div className="prt-foot"><span>{info.by}</span><span>第 {n + 1} / {total} 页</span></div>
      </div>
      {info.mark && <Watermark text={info.mark} w={size.w * PX} h={size.h * PX} />}
    </div>
  );
});
/** 这一页属于哪个页签：往前找最近的页签标题 */
function tabAt(rows: Row[], from: number) { for (let i = from; i >= 0; i--) { const r = rows[i]; if (r?.kind === 'tab') return r.title; } return ''; }

const names = (e: Engine, gs: Got[]) => `「${gs.slice(0, 3).map(g => titleOf(e, g.w)).join('」「')}」${gs.length > 3 ? `等 ${gs.length} 个组件` : ''}`;

let clean: (() => void) | undefined;
/** 打印用的容器。固定浅色，不管现在是什么主题：深色底打出来费墨也看不清 */
function stage(css: string) {
  clean?.();
  const el = document.createElement('div'), style = document.createElement('style'), title = document.title;
  el.className = 'anbi prt';
  el.dataset.theme = 'light';
  el.setAttribute('aria-hidden', 'true');
  el.inert = true;
  style.textContent = css;
  document.head.append(style);
  document.body.append(el);
  const root = createRoot(el);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    removeEventListener('afterprint', close);
    root.unmount();
    el.remove(); style.remove();
    document.title = title;
    if (clean === close) clean = undefined;
  };
  clean = close;
  return { el, root, close };
}
const draw = (root: Root, x: ReactNode) => flushSync(() => root.render(x));
/** 等字体和图片，最多 5 秒 */
const settle = (el: Element) => Promise.race([Promise.all([document.fonts?.ready, ...[...el.querySelectorAll('img')].map(i => i.decode().catch(() => {}))]), new Promise(r => setTimeout(r, 5000))]);

/** 画一遍看看多高：返回每个卡片的高度，表格还有每行的高度和每列的宽度 */
async function measure(e: Engine, C: Colors, st: ReturnType<typeof stage>, xs: { u: Unit; width: number; blank?: number }[]) {
  draw(st.root, <StaticContext e={e} colors={C}>{xs.map((x, i) => <div key={i} className="prt-try"><Card e={e} C={C} {...x} /></div>)}</StaticContext>);
  await settle(st.el);
  return [...st.el.querySelectorAll('.prt-try')].map((d, i) => {
    const card = d.firstElementChild as HTMLElement, tb = card.querySelector('.prt-table'), md = xs[i].u.text && card.querySelector('.rich'), h = card.offsetHeight, z = xs[i].u.zoom ?? 1, top = (y: Element) => y.getBoundingClientRect().top - card.getBoundingClientRect().top;
    if (tb) {
      const rows = [...tb.querySelectorAll('tbody>tr')].map(r => r.getBoundingClientRect().height), head = tb.querySelector('thead')!.getBoundingClientRect().height, foot = tb.querySelector('tfoot')?.getBoundingClientRect().height ?? 0;
      // 每列的宽度从第一行里没有合并的单元格上量：两级表头时，行头在第一层、数值在第二层
      const widths = xs[i].u.widths ?? [...tb.querySelectorAll('thead th:not(.c)')].map(c => c.getBoundingClientRect().width / z);
      return { h, widths, table: (tb as HTMLElement).getBoundingClientRect().width, long: { top: h - head - foot - rows.reduce((a, b) => a + b, 0), head, rows, foot } };
    }
    if (md) { const ks = [...md.children], ys = ks.map(top), end = top(md) + md.getBoundingClientRect().height; return { h, long: { top: h - (end - (ys[0] ?? end)), head: 0, rows: ks.map((_, k) => (ys[k + 1] ?? end) - ys[k]), foot: 0 } }; }
    return { h };
  });
}

/** 排版：看板的每一段 → 一行一行的内容和它们的高度 */
async function compose(e: Engine, C: Colors, st: ReturnType<typeof stage>, got: Map<string, Got>, design: number, page: number, job: Job) {
  const rows: Row[] = [], blocks: Block[] = [], col = (design + GAP) / COLS, wide = (r: Rect) => Math.round(r.w * col - GAP);
  const unit = (g: Got): Unit => ({ g, title: titleOf(e, g.w), note: isBare(g.x) || g.error ? '' : notesOf(e, g, n => `只打印前 ${n} 行，全部请导出 Excel`), bare: isBare(g.x), ...(isTable(g) && { t: tableOf(e, g) }) });
  for (const s of sections(e)) {
    if (s.tab != null) {
      const r: Row = { kind: 'tab', title: s.title, conds: boardConditions(e, s.tab) };
      draw(st.root, <StaticContext e={e} colors={C}><TabBlock r={r} /></StaticContext>);
      rows.push(r);
      blocks.push({ h: (st.el.firstElementChild as HTMLElement).offsetHeight, keep: true });
    }
    const xs = s.widgets.map(({ w, r }) => { const g = got.get(w.id)!, h = r.h - GAP, tall = isChart(g) ? chartHeight(g, h, page * 0.9) : 0; return { u: unit(g), r, width: wide(r), tall, blank: tall ? tall - (isBare(g.x) ? 0 : 60) : undefined }; });
    // 一页放不下时图表能压矮到几成：矮于 250 就看不清了；按条目数加高的横向柱图不压，不然名称放不下
    const squeeze = ({ tall, r }: { tall: number; r: Rect }) => (tall > r.h - GAP ? 1 : Math.max(0.72, Math.min(1, 250 / tall)));
    // 图表的高度由看板决定，其余看展开后有多高
    const ms = await measure(e, C, st, xs);
    await breathe(job);
    const items = xs.map((x, i): Item => ({ id: x.u.g.w.id, x: x.r.x, y: x.r.y, w: x.r.w, was: x.r.h, h: (x.tall || ms[i].h) + GAP, long: !!x.u.t || (x.u.g.x.type === 'text' && ms[i].h > page * 0.9) }));
    const by = new Map(xs.map((x, i) => [x.u.g.w.id, { ...x, m: ms[i] }]));
    for (const b of bands(items, page, e.board().canvas === 'free')) {
      const first = by.get(b.items[0].id)!;
      if (!b.solo) {
        // 排行这类列表条目太多、一页放不下：换成表格，可以拆页
        const g = first.u.g, kind = g.x.type;
        if (b.items.length === 1 && b.h - GAP > page && g.d.rows.length > 12 && kind !== 'text' && !first.tall) first.u = { ...first.u, t: tableOf(e, g) };
        else {
          const hs = b.items.map(i => ({ u: by.get(i.id)!.u, x: Math.round(by.get(i.id)!.r.x * col), y: i.y, w: by.get(i.id)!.width, h: i.h - GAP }));
          rows.push({ kind: 'band', items: hs, h: b.h - GAP });
          blocks.push({ h: b.h - GAP, ...(b.items.every(i => by.get(i.id)!.tall) && { min: (b.h - GAP) * Math.max(...b.items.map(i => squeeze(by.get(i.id)!))) }) });
          continue;
        }
      }
      // 单独占满整行，宽度变了，重新量一遍
      const u = first.u.t ? first.u : { ...first.u, text: parse(first.u.g.d.text ?? '') }, [m] = await measure(e, C, st, [{ u, width: design }]);
      const room = design - 32, parts: Unit[] = [];
      if (u.t && m.table! > room + 1) {
        const zoom = room / m.table!;
        // 列宽按内容来，不受卡片宽度影响，所以可以直接按量到的宽度分
        if (zoom >= MIN_ZOOM) parts.push({ ...u, widths: m.widths, zoom });
        else splitCols(m.widths!, Math.max(1, u.t.dims), room / 0.85).forEach((cols, i, all) => parts.push({ ...u, cols, widths: cols.map(c => m.widths![c]), zoom: Math.min(1, room / cols.reduce((a, c) => a + m.widths![c], 0)), ...(all.length > 1 && { sub: `列 ${i + 1} / ${all.length}` }) }));
      } else parts.push({ ...u, ...(m.widths && { widths: m.widths }) });
      const zs = parts.length > 1 || parts[0].zoom ? await measure(e, C, st, parts.map(p => ({ u: p, width: design }))) : [m];
      parts.forEach((p, i) => { rows.push({ kind: 'long', u: p }); blocks.push({ h: zs[i].h, long: zs[i].long }); });
    }
    await breathe(job);
  }
  return { rows, blocks };
}

export async function printBoard(e: Engine, o: { portrait?: boolean; job: Job }): Promise<ExportResult> {
  const now = new Date(), board = e.board(), ws = sections(e).flatMap(s => s.widgets.map(x => x.w)), max = (w: WidgetDef) => Math.min(ROWS[w.type === 'detail' ? 'detail' : 'other'], limitOf(e)), paper = PAPER[o.portrait ? 'portrait' : 'landscape'], { job } = o;
  const got = await loadAll(e, ws, max, job, true), ids = setsOf(e), file = fileName(board.title, 'pdf', now);
  const scale = ((paper.w - MARGIN * 2) * PX) / paper.design, size: Size = { ...paper, scale, inner: Math.floor(((paper.h - MARGIN * 2) * PX) / scale) };
  const by = `${e.user.name} 导出于 ${stamp(now)}`;
  const info: Info = { title: board.title, desc: board.desc, banner: ws[0]?.style?.look === 'banner', conds: boardConditions(e, null), asOf: ids.length > 1 ? ids.map(id => `${e.dataset(id).title} ${asOf(e, id)}`).join('，') : asOf(e, ids[0] ?? board.dataset), by, mark: watermarkText(e, now) };
  // 页边距自己留，@page 设为 0：浏览器就不会再加上网址和日期的页眉
  const st = stage(`@page{size:A4 ${o.portrait ? 'portrait' : 'landscape'};margin:0}@media print{html,body{height:auto!important;overflow:visible!important;margin:0!important;padding:0!important;background:#fff!important}body>:not(.prt){display:none!important}}`);
  try {
    const C = readColors(st.el);
    job.step(0, 1, '正在排版');
    draw(st.root, <TopBlock i={info} />);
    const topH = (st.el.firstElementChild as HTMLElement).offsetHeight, room = (p: number) => size.inner - FOOT - (p ? HEAD : topH);
    const { rows, blocks } = await compose(e, C, st, new Map(ws.map((w, i) => [w.id, got[i]])), size.design, room(1), job);
    const pages = paginate(blocks, room, GAP);
    for (let k = 1; k <= pages.length; k++) {
      draw(st.root, <StaticContext e={e} colors={C}>{pages.slice(0, k).map((p, i) => <Page key={i} e={e} C={C} n={i} total={pages.length} pieces={p} rows={rows} info={info} size={size} topH={topH} />)}</StaticContext>);
      job.step(k, pages.length, `正在排版：第 ${k} / ${pages.length} 页`);
      await breathe(job);
    }
    await settle(st.el);
    job.step(1, 1, '请在打印窗口里选打印机，或者选“另存为 PDF”');
    // 让上面这句话先显示出来：打印窗口开着时页面是停住的
    await new Promise(r => setTimeout(r, 60));
    if (job.signal.aborted) throw new BIError('已取消导出');
    document.title = file.replace(/\.pdf$/, '');
    let started = false;
    const start = () => { started = true; };
    addEventListener('beforeprint', start, { once: true });
    addEventListener('afterprint', st.close);
    window.print();
    // 有的浏览器过一会儿才打开窗口；嵌在别的系统的沙箱里时可能根本不让打印，不能让用户干等
    for (let i = 0; !started && i < 30; i++) await new Promise(r => setTimeout(r, 100));
    removeEventListener('beforeprint', start);
    if (!started) throw new BIError('浏览器没有打开打印窗口。看板嵌在别的系统里时，要在外层允许弹窗（iframe 的 sandbox 加 allow-modals）');
    const cut = got.filter(g => g.total), bad = got.filter(g => g.error);
    const note = [cut.length && `${names(e, cut)}行数太多，只打印了前面一部分，全部请导出 Excel`, bad.length && `${names(e, bad)}没有取到数据，纸面上写明了原因`].filter(Boolean).join('；');
    return { file, ...(note && { note }) };
  } catch (err) { st.close(); throw err; }
}
