// 查询结果缓存：同样的查询同时只发一次；所有等的人都走了才取消；按格子数限制总量，超过时先丢最早的。
import { QueryError } from './query-error';

/** 最多留多少个格子（行 × 列） */
const MAX_CELLS = 3_000_000, MAX_ENTRIES = 5000;
interface Hit { at: number; v: Promise<unknown>; ctrl: AbortController; /** 还在等结果的人；有人没带取消信号时不会取消 */ waiting: number; done: boolean; cells: number }
export const cancelled = () => new QueryError('cancelled', '查询已取消');

/** ttl：默认留多久（毫秒），每次用时取 */
export function createCache(ttl: () => number) {
  const cache = new Map<string, Hit>();
  let cells = 0;
  const drop = (key: string) => { const h = cache.get(key); if (h) { cells -= h.cells; cache.delete(key); } };
  return {
    get<T>(key: string, fn: (signal: AbortSignal) => Promise<T>, max = ttl(), signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) return Promise.reject(cancelled());
      let hit = cache.get(key);
      if (!hit || Date.now() - hit.at >= max || hit.ctrl.signal.aborted) {
        const ctrl = new AbortController(), h: Hit = { at: Date.now(), v: fn(ctrl.signal), ctrl, waiting: 0, done: false, cells: 1 };
        drop(key); cache.set(key, h); cells++;
        h.v.then(v => {
          h.done = true;
          const rows = Array.isArray(v) ? v : (v as { rows?: unknown[] } | null)?.rows, size = rows ? rows.length * Math.max(1, Object.keys((rows[0] as object) ?? {}).length) : 1;
          if (cache.get(key) === h) { cells += size - h.cells; h.cells = size; }
          while (cache.size > MAX_ENTRIES || (cells > MAX_CELLS && cache.size > 1)) drop(cache.keys().next().value!);
        }, () => { h.done = true; if (cache.get(key) === h) drop(key); });
        hit = h;
      }
      const h = hit;
      if (h.done || !signal) { if (!signal) h.waiting = Infinity; return h.v as Promise<T>; }
      h.waiting++;
      return new Promise<T>((ok, no) => {
        const stop = () => { if (--h.waiting <= 0 && !h.done) { h.ctrl.abort(); if (cache.get(key) === h) drop(key); } no(cancelled()); };
        signal.addEventListener('abort', stop, { once: true });
        (h.v as Promise<T>).then(ok, no).finally(() => signal.removeEventListener('abort', stop));
      });
    },
    clear() { cache.clear(); cells = 0; },
    stats: () => ({ entries: cache.size, cells })
  };
}
