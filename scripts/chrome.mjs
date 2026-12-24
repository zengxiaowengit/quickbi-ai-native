// 用本机 Chrome 打开页面、操作、截图。只用 Node 自带模块，走 Chrome 的调试协议，不装别的依赖。
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FOUND = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(p => p && existsSync(p));
export const sleep = ms => new Promise(r => setTimeout(r, ms));

const connect = async url => { const ws = new WebSocket(url); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; }); return ws; };

export async function openChrome() {
  if (!FOUND) throw new Error('没找到 Chrome，用环境变量 CHROME 写明路径');
  const dir = mkdtempSync(join(tmpdir(), 'anbi-chrome-')), file = join(dir, 'DevToolsActivePort');
  const proc = spawn(FOUND, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--no-first-run', '--force-color-profile=srgb', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; !existsSync(file) || !readFileSync(file, 'utf8').includes('\n'); i++) { if (i > 100) throw new Error('Chrome 没有启动'); await sleep(100); }
  const port = readFileSync(file, 'utf8').split('\n')[0];

  async function page({ width = 1440, height = 900, scale = 2, dark = false, mobile = false } = {}) {
    // 每个页面开独立窗口：放在同一个窗口里时，被挡住的标签页不画图
    const top = await connect((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
    const id = await new Promise(ok => { top.onmessage = e => ok(JSON.parse(e.data).result.targetId); top.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank', newWindow: true } })); });
    top.close();
    const ws = await connect(`ws://127.0.0.1:${port}/devtools/page/${id}`);
    let n = 0;
    const wait = new Map(), errors = [];
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.no(new Error(m.error.message)) : w.ok(m.result); }
      else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value ?? a.description).join(' '));
    };
    const send = (method, params = {}) => new Promise((ok, no) => { wait.set(++n, { ok, no }); ws.send(JSON.stringify({ id: n, method, params })); });
    await send('Page.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
    const run = async js => {
      const r = await send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    const until = async (js, ms = 15_000) => { for (const end = Date.now() + ms; !(await run(`!!(${js})`).catch(() => false)); await sleep(100)) if (Date.now() > end) throw new Error(`等不到：${js}`); };
    const mouse = (type, x, y, o = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !o.down ? 'none' : 'left', buttons: o.down ? 1 : 0, clickCount: o.count ?? 1 });
    return {
      send, run, until, errors, mouse,
      goto: async url => { await send('Page.navigate', { url }); await sleep(300); await until('document.readyState === "complete"'); },
      click: async (x, y, count = 1) => { await mouse('mouseMoved', x, y); for (let i = 1; i <= count; i++) { await mouse('mousePressed', x, y, { count: i, down: true }); await mouse('mouseReleased', x, y, { count: i }); } },
      /** 截图存成文件。clip 是页面上的范围，不写时截整个窗口 */
      shot: async (path, clip) => {
        const type = path.endsWith('.jpg') ? 'jpeg' : path.endsWith('.webp') ? 'webp' : 'png';
        const { data } = await send('Page.captureScreenshot', { format: type, ...(type !== 'png' && { quality: 86 }), ...(clip && { clip: { scale: 1, ...clip } }) });
        writeFileSync(path, Buffer.from(data, 'base64'));
      },
      close: async () => { await send('Page.close').catch(() => {}); ws.close(); }
    };
  }
  return { page, close: async () => { const gone = new Promise(r => proc.once('exit', r)); proc.kill(); await gone; rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } };
}
