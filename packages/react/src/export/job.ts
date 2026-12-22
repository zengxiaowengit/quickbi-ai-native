// 导出任务共用：取消、进度、让出主线程。几万行的文件要做好几秒，期间页面要能滚动、能点“取消”。
import { BIError } from '@anbi/core';

export interface Job {
  signal: AbortSignal;
  /** done / total 用来画进度条；text 说明正在做什么 */
  step(done: number, total: number, text?: string): void;
}
/** 点了取消就停在这里 */
export const check = (j?: Job) => { if (j?.signal.aborted) throw new BIError('已取消导出'); };

let last = 0;
/**
 * 连续算了 12 毫秒以上就让页面喘口气。用 MessageChannel 而不是 setTimeout：
 * 切到别的标签页时 setTimeout 会被限制成一秒一次，几十次就是几十秒。
 */
export async function breathe(j?: Job) {
  check(j);
  if (performance.now() - last < 12) return;
  await new Promise<void>(r => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });
  last = performance.now();
  check(j);
}

/** 最多 n 个同时进行，结果按原来的顺序 */
export async function pool<T, R>(xs: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let at = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (at < xs.length) { const i = at++; out[i] = await fn(xs[i], i); } }));
  return out;
}
/** 等一个可能很久的操作，期间点了取消就不再等 */
export const orCancel = <T>(p: Promise<T>, j?: Job): Promise<T> => !j ? p : new Promise<T>((ok, no) => {
  const stop = () => no(new BIError('已取消导出'));
  if (j.signal.aborted) return stop();
  j.signal.addEventListener('abort', stop, { once: true });
  p.then(ok, no).finally(() => j.signal.removeEventListener('abort', stop));
});

/**
 * 进度条：贴在页面下方，过 0.4 秒还没做完才出现，很快的导出不会闪一下。
 * 直接操作 DOM，不依赖外框组件；root 是 .anbi，这样才有主题颜色。
 */
export function startJob(root: Element | null | undefined, title: string): Job & { end(): void } {
  const stop = new AbortController(), el = document.createElement('div');
  el.className = 'job';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', title);
  const make = (tag: string, cls: string, text = '') => { const x = document.createElement(tag); x.className = cls; x.textContent = text; return x; };
  const text = make('p', 'job-t', title), bar = make('div', 'job-b'), fill = make('i', ''), cancel = make('button', 'btn', '取消') as HTMLButtonElement;
  text.setAttribute('aria-live', 'polite');
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', title);
  bar.append(fill);
  cancel.type = 'button';
  cancel.onclick = () => { stop.abort(); text.textContent = '正在取消…'; cancel.disabled = true; };
  el.append(text, bar, cancel);
  const show = setTimeout(() => (root ?? document.body).append(el), 400);
  return {
    signal: stop.signal,
    step(done, total, t) {
      if (stop.signal.aborted) return;
      const p = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      fill.style.width = `${p}%`;
      bar.setAttribute('aria-valuenow', String(p));
      if (t) text.textContent = t;
    },
    end() { clearTimeout(show); el.remove(); }
  };
}
