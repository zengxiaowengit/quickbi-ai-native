// 导出成图片：在页面外按卡片的宽度重新画一遍（浅色、表格展开），带上标题、条件、数据截至，再变成 PNG。
// 办法是把画好的 HTML 连同样式放进 SVG 的 foreignObject，画到 canvas 上。全部在浏览器里完成，不联网。
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { BIError, type Engine, type ExportResult, type WidgetDef } from '@anbi/core';
import type { Download } from '../exporter';
import { readColors, type Colors } from '../theme';
import { chartInstances } from '../widgets/EChart';
import { asOf, count, fileName, load, stamp, titleOf, watermarkText, widgetConditions, type Got } from './content';
import { limitOf } from './files';
import { breathe, type Job } from './job';
import { Watermark } from './pages';
import { notesOf } from './sheets';
import { chartHeight, isBare, isTable, StaticBody, StaticContext } from './Static';
import { tableOf } from './table';

/** 表格最多画多少行：再长就看不清了，完整数据用 Excel */
const ROWS = 60;
const DENSITY = 2, MAX_SIDE = 16_000;

function Shot({ e, g, C, width, height, now }: { e: Engine; g: Got; C: Colors; width: number; height: number; now: Date }) {
  const bare = isBare(g.x), still = !!e.types[g.x.type]?.still, t = isTable(g) ? tableOf(e, g) : undefined, cut = t && t.rows.length > ROWS, note = notesOf(e, g);
  return (
    <div className={`prt-shot${bare ? ' bare' : ''}`} style={t ? { minWidth: width, width: 'max-content' } : { width }}>
      {!bare && <header><h3>{titleOf(e, g.w)}</h3>{!still && <p className="sub">{widgetConditions(e, g.w)}</p>}{note && <p className="sub">{note}</p>}</header>}
      <StaticBody e={e} g={g} C={C} width={width - (bare ? 0 : 40)} height={height} table={t && { t, p: { from: 0, to: Math.min(ROWS, t.rows.length), foot: true } }} />
      {cut && <p className="sub prt-more">共 {count(t.rows.length)} 行，图片里是前 {ROWS} 行，完整数据请导出 Excel</p>}
      {!still && <footer><span>数据截至 {asOf(e, e.dsOf(g.x).id)}</span><span>{e.user.name} 导出于 {stamp(now)}</span></footer>}
    </div>
  );
}

export async function saveImage(e: Engine, w: WidgetDef, o: { dl: Download; job: Job }): Promise<ExportResult> {
  const g = await load(e, w, Math.min(limitOf(e), 1000), o.job), now = new Date(), el = document.createElement('div'), card = document.getElementById(`anbi-w-${w.id}`);
  // 和屏幕上的卡片一样宽；太窄（手机）时放宽，图例和坐标才摆得开
  const width = Math.min(1400, Math.max(480, card?.offsetWidth || 720)), plot = card?.querySelector<HTMLElement>('.plot')?.offsetHeight || Math.max(240, (w.h ?? 336) - 60);
  el.className = 'anbi prt';
  el.dataset.theme = 'light';
  el.setAttribute('aria-hidden', 'true');
  el.inert = true;
  document.body.append(el);
  const root = createRoot(el), file = fileName(titleOf(e, w), 'png', now), mark = watermarkText(e, now);
  try {
    const C = readColors(el), render = (size?: { w: number; h: number }) => flushSync(() => root.render(<StaticContext e={e} colors={C}><Shot e={e} g={g} C={C} width={width} height={chartHeight(g, plot, 1600)} now={now} />{size && mark && <Watermark text={mark} {...size} />}</StaticContext>));
    render();
    await Promise.race([Promise.all([document.fonts?.ready, ...[...el.querySelectorAll('img')].map(i => i.decode().catch(() => {}))]), new Promise(r => setTimeout(r, 5000))]);
    const box = el.firstElementChild as HTMLElement, size = { w: Math.ceil(box.offsetWidth), h: Math.ceil(box.offsetHeight) };
    render(size);
    await breathe(o.job);
    const png = await toPng(el, size).catch(async err => {
      // 有的浏览器不允许把网页内容读成图片：图表退回到直接截画布，至少能拿到图
      const c = chartInstances.get(w.id);
      if (!c) throw new BIError(`这个浏览器生成不了图片，请用新版的 Chrome 或 Edge，或者导出 Excel（${(err as Error).message}）`);
      return (await fetch(c.getDataURL({ type: 'png', pixelRatio: DENSITY, backgroundColor: C.card }))).blob();
    });
    await breathe(o.job);
    await o.dl(file, png);
    return { file };
  } finally { root.unmount(); el.remove(); }
}

const dataUrl = (b: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => no(r.error); r.readAsDataURL(b); });

/** 页面用到的样式。图片里没有窗口大小、触屏这些条件，所以按现在是否成立展开；跨域的样式表读不到，跳过 */
async function css(fonts: string): Promise<string> {
  const out: string[] = [], faces: Promise<void>[] = [];
  const walk = (rules: CSSRuleList) => {
    for (const r of rules) {
      if (r instanceof CSSMediaRule) { if (matchMedia(r.conditionText).matches) walk(r.cssRules); }
      else if (r instanceof CSSImportRule) { try { if (r.styleSheet) walk(r.styleSheet.cssRules); } catch { /* 跨域 */ } }
      else if (r instanceof CSSFontFaceRule) {
        // 图片里不能再去下载字体，用到的先读进来
        const name = r.style.getPropertyValue('font-family').replace(/["']/g, ''), url = r.cssText.match(/url\("?([^")]+)"?\)/)?.[1];
        if (url && fonts.includes(name)) faces.push(fetch(new URL(url, r.parentStyleSheet?.href ?? location.href)).then(x => x.blob()).then(dataUrl).then(d => { out.push(r.cssText.replace(/url\([^)]*\)/, `url(${d})`)); }).catch(() => {}));
      } else out.push(r.cssText);
    }
  };
  for (const s of document.styleSheets) { try { walk(s.cssRules); } catch { /* 跨域 */ } }
  await Promise.all(faces);
  return out.join('\n');
}

async function toPng(el: HTMLElement, { w, h }: { w: number; h: number }): Promise<Blob> {
  const copy = el.cloneNode(true) as HTMLElement, style = document.createElement('style');
  // 画布和图片换成数据地址：图片里不能再引用外面的东西
  const from = el.querySelectorAll('canvas'), pics = el.querySelectorAll('img');
  copy.querySelectorAll('canvas').forEach((c, i) => { const m = document.createElement('img'); m.src = from[i].toDataURL(); m.style.cssText = c.style.cssText; c.replaceWith(m); });
  await Promise.all([...copy.querySelectorAll('img')].map(async (m, i) => { if (!m.src.startsWith('data:')) m.src = await fetch(pics[i].src).then(r => r.blob()).then(dataUrl).catch(() => ''); }));
  copy.removeAttribute('inert');
  copy.style.cssText = `position:relative;left:0;top:0;width:${w}px;height:${h}px`;
  style.textContent = await css(getComputedStyle(el).fontFamily);
  copy.prepend(style);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(copy)}</foreignObject></svg>`;
  const img = new Image(), k = Math.min(DENSITY, MAX_SIDE / Math.max(w, h)), canvas = document.createElement('canvas');
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#fff';
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.scale(k, k);
  c.drawImage(img, 0, 0, w, h);
  return new Promise((ok, no) => canvas.toBlob(b => (b ? ok(b) : no(new Error('图片太大'))), 'image/png'));
}
