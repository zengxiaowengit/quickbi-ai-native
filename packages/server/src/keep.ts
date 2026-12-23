// 带副本的缓存：上游（数据网关、平台字典）断了时，用上一次的结果，不让看板跟着不能用。
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface Kept<T> { v: T; /** 什么时候从上游读到的 */ at: number }
/** 副本存在哪：重启后上游正好断着，也有得用 */
export interface LocalCopy { load(key: string): Promise<Kept<unknown> | null>; save(key: string, x: Kept<unknown>): Promise<void> }

/** 每个键一个 JSON 文件。先写临时文件再改名，写到一半断电也不会留下坏文件 */
export function fileCopy(dir: string): LocalCopy {
  const at = (key: string) => join(dir, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`);
  return {
    async load(key) { try { const x = JSON.parse(await readFile(at(key), 'utf8')); return x && typeof x.at === 'number' ? { v: x.v, at: x.at } : null; } catch { return null; } },
    async save(key, x) { await mkdir(dir, { recursive: true }); const f = at(key), t = `${f}.${randomUUID()}.tmp`; await writeFile(t, JSON.stringify({ key, ...x })); await rename(t, f); }
  };
}

interface KeepOptions {
  /** 多久算过期（毫秒） */
  ttl: number;
  copy?: LocalCopy;
  /** 过期后先给旧的、后台更新；不设时等新的，拿不到才给旧的 */
  background?: boolean;
  /** 哪些错误说明上游断了，可以用旧的。业务错误（没权限、不存在）照常抛出 */
  down(e: unknown): boolean;
  onError?(e: unknown): void;
}
/** 上游断了之后，隔多久再试 */
const RETRY = 60_000, MAX = 5000;

export function createKeeper(o: KeepOptions) {
  const mem = new Map<string, Kept<unknown> & { tried: number }>(), busy = new Map<string, Promise<Kept<unknown>>>();
  function refresh<T>(key: string, load: () => Promise<T>): Promise<Kept<T>> {
    const on = busy.get(key);
    if (on) return on as Promise<Kept<T>>;
    const p = load().then(v => {
      const x = { v, at: Date.now() };
      mem.delete(key); mem.set(key, { ...x, tried: x.at });
      if (mem.size > MAX) mem.delete(mem.keys().next().value!);
      o.copy?.save(key, x).catch(e => o.onError?.(e));
      return x;
    }).finally(() => busy.delete(key));
    busy.set(key, p);
    return p;
  }
  return {
    /** stale 为 true 表示上游断了，给的是旧的 */
    async get<T>(key: string, load: () => Promise<T>): Promise<Kept<T> & { stale: boolean }> {
      const old = (mem.get(key) ?? null) as (Kept<T> & { tried: number }) | null, now = Date.now();
      if (old && now - old.at < o.ttl) return { ...old, stale: false };
      if (old && now - old.tried < RETRY) return { ...old, stale: true };
      if (old && o.background) { old.tried = now; refresh(key, load).catch(e => o.onError?.(e)); return { ...old, stale: false }; }
      try { return { ...(await refresh(key, load)), stale: false }; }
      catch (e) {
        if (!o.down(e)) throw e;
        const x = old ?? ((await o.copy?.load(key)) as Kept<T> | null | undefined);
        if (!x) throw e;
        o.onError?.(e);
        mem.set(key, { ...x, tried: now });
        return { ...x, stale: true };
      }
    }
  };
}

/**
 * 权限用的短缓存：一份结果直接用 ttl 毫秒；上游断了时用 stale 毫秒以内的上一份，再旧就按出错处理。
 * 和上面的不同：过了时间宁可不给，也不用旧的。同时来的请求只问一次上游。
 */
export function createRecent(o: { ttl?: number; stale?: number; onError?(e: unknown): void } = {}) {
  const ttl = o.ttl ?? 60_000, stale = o.stale ?? 300_000, mem = new Map<string, { at: number; tried: number; error?: unknown; v?: unknown; busy?: Promise<void> }>();
  return {
    async get<T>(key: string, load: () => Promise<T>): Promise<T> {
      let hit = mem.get(key);
      if (!hit) { mem.set(key, hit = { at: 0, tried: 0 }); if (mem.size > 10_000) mem.delete(mem.keys().next().value!); }
      const c = hit, now = Date.now();
      if (c.at && now - c.at < ttl) return c.v as T;
      // 刚失败过的几秒内不再去问
      if (c.busy || now - c.tried > 3000 || !c.error) {
        c.tried = now;
        await (c.busy ??= load().then(v => { c.v = v; c.at = Date.now(); c.error = undefined; }, e => { c.error = e ?? new Error('没有说明原因'); o.onError?.(e); }).finally(() => { c.busy = undefined; }));
      }
      if (c.at && Date.now() - c.at < stale) return c.v as T;
      throw c.error;
    },
    clear: () => mem.clear()
  };
}
