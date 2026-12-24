// 重拍 README 里的图：先 pnpm pages 打包在线预览，再 node scripts/shots.mjs [只拍哪几张…]
// 图存在 docs/images。要本机有 Chrome；录动图还要 ffmpeg。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChrome, sleep } from './chrome.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), DIST = join(ROOT, 'examples/sales-demo/dist-pages'), OUT = join(ROOT, 'docs/images'), TMP = mkdtempSync(join(tmpdir(), 'anbi-shots-'));
if (!existsSync(DIST)) throw new Error('先运行 pnpm pages');
mkdirSync(OUT, { recursive: true });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const server = createServer((q, r) => {
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname).slice(1), f = p.startsWith('tmp/') ? join(TMP, p.slice(4)) : join(DIST, p || 'index.html');
  if (!existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-store' }); r.end(readFileSync(f));
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const URL0 = `http://127.0.0.1:${server.address().port}/`, chrome = await openChrome(), out = f => join(OUT, f), logo = `data:image/svg+xml;base64,${readFileSync(join(ROOT, 'examples/sales-demo/src/logo.svg')).toString('base64')}`;

/** 打开一个看板，等图画完。每个场景从初始内容开始 */
async function open(hash, { query = '', charts = 1, ...o } = {}) {
  const p = await chrome.page(o);
  await p.goto(`${URL0}${query}#${hash}`);
  await p.until(`window.anbi && document.querySelectorAll('canvas').length >= ${charts}`);
  await sleep(1800);
  return p;
}
const reset = async () => { const p = await chrome.page(); await p.goto(`${URL0}?reset`); await p.until('window.anbi'); await p.close(); };
const box = (p, sel) => p.run(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
/** 几张图拼成一张：每张图套一个窗口框，上面写一句话 */
const frame = (html, bg = 'linear-gradient(120deg,#e9f0ff,#f3ecff)') => `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box;margin:0}body{font:15px/1.5 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#1e2a47;background:${bg};padding:26px 28px}.row{display:flex;gap:24px}.win{flex:1;min-width:0}.cap{font-size:19px;font-weight:600;margin:0 2px 12px;display:flex;gap:9px;align-items:center}.cap i{font-style:normal;font-size:14px;padding:2px 10px;border-radius:20px;color:#fff;background:#2f5bdb}.cap i.b{background:#f59e0b}.w{position:relative;border-radius:12px;overflow:hidden;background:#fff;box-shadow:0 14px 40px rgb(30 42 71/.18)}.bar{height:26px;background:#eef1f7;display:flex;gap:6px;align-items:center;padding:0 11px}.bar b{width:9px;height:9px;border-radius:9px;background:#cfd6e4}.w img{display:block;width:100%}.cur{position:absolute;width:22px;height:22px;margin:-2px 0 0 -4px;z-index:2}</style>${html}`;
const win = (id, cap, src = '') => `<div class="win"><div class="cap">${cap}</div><div class="w"><div class="bar"><b></b><b></b><b></b></div><div style="position:relative"><img id="${id}" ${src && `src="${src}"`}><svg id="c${id}" class="cur" style="display:none" viewBox="0 0 24 24"><path d="M4 2v18l5-4.600L12.200 22l3.300-1.400L12.400 14H19Z" fill="#111" stroke="#fff" stroke-width="1.500"/></svg></div></div></div>`;
async function compose(file, html, { width, scale = 1.5, height }) {
  writeFileSync(join(TMP, 'c.html'), html);
  const p = await chrome.page({ width, height: height ?? 800, scale });
  await p.goto(`${URL0}tmp/c.html`); await sleep(300);
  await p.shot(file, height ? undefined : { x: 0, y: 0, width, height: await p.run('document.documentElement.getBoundingClientRect().height') });
  await p.close();
}
const ask = async (p, text, each) => { await p.run("document.querySelector('textarea').focus()"); for (const c of text) { await p.send('Input.insertText', { text: c }); await sleep(each ?? 0); } await sleep(300); for (const type of ['keyDown', 'keyUp']) await p.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' && { text: '\r' }) }); };

const SHOTS = {
  async dark() { const p = await open('overview', { charts: 3, dark: true }); await p.shot(out('dark.webp')); await p.close(); },
  async charts() {
    const p = await open('charts', { charts: 14, height: 2700, scale: 1.5 }), a = await box(p, '[data-id="text"]'), z = await box(p, '[data-id="goal"]');
    await p.shot(out('charts.webp'), { x: a.x - 14, y: a.y - 14, width: a.width + 28, height: z.y + z.height - a.y + 28 }); await p.close();
  },
  async edit() {
    const p = await open('overview', { charts: 3 });
    await p.run("anbi.run('set_layout', { edit: true })"); await sleep(900);
    await p.run("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '组件库')?.click()"); await sleep(400);
    const b = await box(p, '[data-id="area"] h3'); await p.click(b.x + 20, b.y + 8, 2); await sleep(2200);
    await p.shot(out('edit.webp')); await p.close();
  },
  /** 同一个看板，两个人看到的不一样 */
  async rights() {
    for (const [u, f] of [['viewer', 'v'], ['east', 'e']]) { const p = await open('overview', { query: `?user=${u}`, charts: 3, width: 1180, height: 700, scale: 1.5 }); await p.shot(join(TMP, `${f}.png`)); await p.close(); }
    await compose(out('rights.webp'), frame(`<div class="row">${win('v', '<i>管理层</i>看到全部大区', 'v.png')}${win('e', '<i class="b">华东负责人</i>同一个看板，只有华东的数', 'e.png')}</div>`), { width: 1560 });
  },
  async mobile() { const p = await open('overview', { width: 390, height: 844, mobile: true, charts: 1 }); await p.shot(out('mobile.webp')); await p.close(); },
  /** 组件库里的图标，每种组件一个 svg，README 的组件表用 */
  async icons() {
    const p = await open('overview', { charts: 1 }), dir = join(OUT, 'widgets');
    await p.run("anbi.run('set_layout', { edit: true })"); await sleep(600);
    await p.run("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '组件库').click()"); await sleep(500);
    // 颜色写在样式表里，存成文件前先算出来写进图里
    const icons = await p.run(`(() => { const type = Object.fromEntries(Object.entries(anbi.types).map(([k, t]) => [t.label, k]));
      return [...document.querySelectorAll('.lib-i')].map(b => { const from = b.querySelector('svg'), to = from.cloneNode(true), a = [from, ...from.querySelectorAll('*')], z = [to, ...to.querySelectorAll('*')];
        a.forEach((x, i) => { const c = getComputedStyle(x), y = z[i]; y.removeAttribute('class'); y.removeAttribute('aria-hidden'); y.removeAttribute('style'); for (const k of ['fill', 'stroke', 'stroke-width', 'opacity', 'fill-opacity', 'stroke-linecap', 'stroke-linejoin']) if (i && c[k] !== (a[0] === x ? '' : getComputedStyle(x.parentElement)[k]) || (!i && ['fill', 'stroke', 'stroke-width'].includes(k))) y.setAttribute(k, c[k].replace('px', '')); });
        to.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); return [type[b.textContent.trim()], to.outerHTML]; }); })()`);
    mkdirSync(dir, { recursive: true }); for (const [k, svg] of icons) writeFileSync(join(dir, `${k}.svg`), svg);
    console.log(`${icons.length} 个图标：${icons.map(x => x[0]).join(' ')}`); await p.close();
  },
  /** GitHub 仓库设置里的 Social preview，1280 × 640 */
  async social() {
    const p = await open('charts', { charts: 6, width: 1300, height: 1200, scale: 1.5 }), a = await box(p, '[data-id="kpi"]');
    await p.shot(join(TMP, 's.png'), { x: a.x, y: a.y, width: a.width, height: 1200 - a.y }); await p.close();
    await compose(out('social.png'), frame(`<div style="display:flex;height:100%;align-items:center;gap:44px;padding:0 0 0 38px"><div style="width:500px;flex:none"><div style="display:flex;align-items:center;gap:18px"><img src="${logo}" width="104"><b style="font:800 84px/1 'Avenir Next',sans-serif;letter-spacing:1px">ANBI</b></div><p style="font-size:35px;font-weight:700;line-height:1.35;margin-top:30px">AI 和人一起搭看板<br>改动实时同步</p><p style="font-size:21px;margin-top:18px;color:#50608a">The AI-native open-source BI.<br>Humans and agents edit the same dashboard, live.</p></div><div style="width:900px;flex:none;border-radius:16px;overflow:hidden;box-shadow:0 20px 60px rgb(30 42 71/.25);transform:rotate(-3deg)"><img src="s.png" style="display:block;width:100%"></div></div>`).replace('padding:26px 28px', 'padding:0;height:640px;overflow:hidden'), { width: 1280, height: 640, scale: 1 });
  },
  /** 左边跟 AI 说一句，右边另一个人的窗口跟着变；他把图拖到别处，AI 再接着加 */
  async live() {
    const W = 1080, H = 760, a = await open('overview', { width: W, height: H, scale: 1 });
    await a.run(`anbi.run('create_dashboard', { id: 'promo', title: '大促复盘', dataset: 'sales', controls: ['date', 'area', 'channel'], widgets: [{ id: 'kpi', type: 'kpi', title: '核心指标', w: 12, measures: ['amount', 'profit', 'rate', 'qty'] }, { id: 'trend', type: 'trend', title: '订单金额走势', w: 8, h: 330, measures: ['amount'] }] })`);
    await sleep(900); await a.close();
    const l = await open('promo', { query: '?draft=1', width: 1500, height: H + 93, scale: 1 }), r = await open('promo', { query: '?user=analyst&draft=1', width: W, height: H, scale: 1 });
    for (const p of [l, r]) await p.run("anbi.run('set_layout', { preview: 'off', edit: true, sidebar: false })");
    await l.run("anbi.run('set_layout', { assistant: true })"); await l.until("document.querySelector('textarea')"); await sleep(1200);
    // 左边只留对话面板
    const pane = await l.run("(() => { let e = document.querySelector('textarea'); while (e.parentElement.getBoundingClientRect().width < 500) e = e.parentElement; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height, scale: 1 }; })()");
    const c = await chrome.page({ width: 1600, height: 900, scale: 1 });
    const html = frame(`<div class="row">${win('l', '<i>窗口 A</i>跟 AI 说一句')}${win('r', '<i class="b">窗口 B</i>同事的屏幕马上变，他也能接着拖')}</div>`).replace('</style>', `.win:first-child{flex:${pane.width}}.win:last-child{flex:${W}}</style>`);
    writeFileSync(join(TMP, 'live.html'), html); await c.goto(`${URL0}tmp/live.html`);
    // 一边操作一边存帧：两个窗口同时截，拼好再截一张
    let n = 0, on = true, cur = null, clip; const times = [], start = Date.now();
    const roll = (async () => {
      while (on) {
        times.push(Date.now() - start);
        const at = cur, [x, y] = await Promise.all([[l, { clip: pane }], [r, {}]].map(async ([p, o]) => (await p.send('Page.captureScreenshot', { format: 'jpeg', quality: 94, ...o })).data));
        await c.run(`Promise.all([['l', ${JSON.stringify(x)}], ['r', ${JSON.stringify(y)}]].map(([id, d]) => { const i = document.getElementById(id); i.src = 'data:image/jpeg;base64,' + d; return i.decode(); })).then(() => { const m = document.getElementById('cr'), at = ${JSON.stringify(at)}; m.style.display = at ? '' : 'none'; if (at) { m.style.left = at[0] / ${W} * 100 + '%'; m.style.top = at[1] / ${H} * 100 + '%'; } })`);
        clip ??= { x: 0, y: 0, width: 1600, height: await c.run('document.querySelector(".row").getBoundingClientRect().bottom + 30') };
        await c.shot(join(TMP, `f${String(n++).padStart(4, '0')}.png`), clip);
      }
    })();
    await sleep(500); await ask(l, '加一个产品类型环图', 60); await r.until("anbi.board().widgets.some(x => x.type === 'pie')"); await sleep(2400);
    const pie = await r.run("(() => { const w = anbi.board().widgets.find(x => x.type === 'pie'), b = document.querySelector(`[data-id=\"${w.id}\"] h3`).getBoundingClientRect(); return [b.x + 40, b.y + 8]; })()");
    const go = async (x, y, down) => { cur = [x, y]; await r.mouse('mouseMoved', x, y, { down }); };
    for (let i = 0; i <= 8; i++) { await go(960 + (pie[0] - 960) * i / 8, 700 + (pie[1] - 700) * i / 8); await sleep(40); }
    await r.mouse('mousePressed', ...pie, { down: true });
    for (let i = 1; i <= 20; i++) { await go(pie[0] + (90 - pie[0]) * i / 20, pie[1] + 4 * Math.sin(i / 20 * 3), true); await sleep(50); }
    await sleep(500); await r.mouse('mouseReleased', ...cur); await sleep(1300); cur = null;
    await ask(l, '画一张各区域订单金额柱图', 60); await r.until("anbi.board().widgets.some(x => x.type === 'bar')"); await sleep(2800);
    on = false; await roll;
    console.log('最后的排版', await l.run('JSON.stringify(anbi.board().widgets.map(w => [w.type, w.x, w.y, w.w]))'));
    writeFileSync(join(TMP, 'list.txt'), times.map((t, i) => `file 'f${String(i).padStart(4, '0')}.png'\nduration ${(((times[i + 1] ?? t + 1500) - t) / 1000).toFixed(3)}`).join('\n'));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(TMP, 'list.txt'), '-vf', 'fps=9,scale=1400:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=200:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', out('live.gif')]);
    console.log(`动图 ${n} 帧，${((Date.now() - start) / 1000).toFixed(1)} 秒`);
    for (const p of [l, r, c]) { if (p.errors.length) console.log(p.errors); await p.close(); }
  }
};
const want = process.argv.slice(2), names = want.length ? want : Object.keys(SHOTS);
try { for (const k of names) { await reset(); await SHOTS[k](); console.log('拍好了', k); } } finally { await chrome.close(); server.close(); rmSync(TMP, { recursive: true, force: true }); }
