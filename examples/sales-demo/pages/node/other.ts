// 其余的 Node 模块：演示用不到，或者给个最简单的替身。
const no = (name: string) => (): never => { throw new Error(`在线预览里不支持 ${name}`); };
// node:fs、node:fs/promises、node:http、node:zlib、node:util
export const mkdirSync = () => {}, readFile = no('readFile'), writeFile = no('writeFile'), rename = no('rename'), mkdir = no('mkdir');
export const createServer = no('createServer'), gzip = no('gzip'), promisify = (f: unknown) => f;
// node:path
export const sep = '/', dirname = (p: string) => p.replace(/\/?[^/]*$/, '') || '.', join = (...p: string[]) => p.join('/'), normalize = (p: string) => p, extname = (p: string) => /\.[^./]*$/.exec(p)?.[0] ?? '';
/**
 * node:async_hooks。浏览器没有对应的能力，这里只记“现在是哪一次”：run 开始时换上，异步做完再换回来。
 * 前提是请求一个一个处理，worker.ts 里排了队。
 */
export class AsyncLocalStorage<T> {
  #now?: T;
  getStore() { return this.#now; }
  run<R>(store: T, fn: () => R): R {
    const before = this.#now, back = () => { this.#now = before; };
    this.#now = store;
    let r: R;
    try { r = fn(); } catch (e) { back(); throw e; }
    if (r instanceof Promise) return r.finally(back) as R;
    back();
    return r;
  }
}
