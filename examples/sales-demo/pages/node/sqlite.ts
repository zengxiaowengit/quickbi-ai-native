// node:sqlite 的浏览器版：用 sql.js（编译成 WebAssembly 的 SQLite）实现服务端用到的那几个方法。
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import wasm from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { loadFile, saveFile } from './files';

let SQL: SqlJsStatic;
const files = new Map<string, Uint8Array | undefined>();
/** 打开数据库之前先等它：加载 WebAssembly，读出上次存的库 */
export async function ready(...names: string[]) {
  SQL = await initSqlJs({ locateFile: () => wasm });
  for (const n of names) files.set(n, await loadFile(n));
}

let frozen = false;
/** 重置时先停下来，免得把旧内容又存回去 */
export const stopSaving = () => { frozen = true; };

type Args = (string | number | null)[];
/** 服务端靠错误码认出主键重复：1555 主键、2067 唯一约束 */
const coded = (e: unknown) => { const x = e as Error & { errcode?: number }; if (/UNIQUE constraint failed/.test(x.message)) x.errcode = 2067; return x; };
const sized = <F extends (...a: any[]) => unknown>(f: F, length: number) => Object.defineProperty(f, 'length', { value: length });

export class DatabaseSync {
  #db: Database; #file: string; #open = false; #timer?: ReturnType<typeof setTimeout>;
  constructor(file: string) { this.#file = file; this.#db = new SQL.Database(files.get(file)); }
  get isTransaction() { return this.#open; }
  exec(sql: string) {
    try { this.#db.exec(sql); } catch (e) { throw coded(e); }
    if (/^\s*BEGIN/i.test(sql)) this.#open = true; else if (/^\s*(COMMIT|ROLLBACK)/i.test(sql)) this.#open = false;
    this.#changed();
  }
  prepare(sql: string) {
    const db = this.#db;
    let s: ReturnType<Database['prepare']> | undefined;
    const use = <T>(f: (s: ReturnType<Database['prepare']>) => T, args: Args): T => { try { s ??= db.prepare(sql); s.bind(args); return f(s); } catch (e) { throw coded(e); } finally { s?.reset(); } };
    return {
      all: (...args: Args) => { try { return use(x => { const out: Record<string, unknown>[] = []; while (x.step()) out.push(x.getAsObject()); return out; }, args); } finally { s?.free(); s = undefined; } },
      run: (...args: Args) => { use(x => x.step(), args); const changes = db.getRowsModified(); this.#changed(); return { changes }; }
    };
  }
  /** 参数个数写成 -1：SQLite 按不定参数注册 */
  function(name: string, _o: unknown, f: (...a: any[]) => any) { this.#db.create_function(name, sized((...a: any[]) => f(...a) ?? null, -1)); }
  aggregate(name: string, x: { start(): any; step(...a: any[]): any; result(s: any): any }) {
    // 类型声明里漏了这个方法
    (this.#db as unknown as { create_aggregate(name: string, f: object): void }).create_aggregate(name, { init: x.start, step: sized((...a: any[]) => x.step(...a), 0), finalize: x.result });
  }
  close() { clearTimeout(this.#timer); this.#db.close(); }
  /** 有名字的库改动后存进浏览器，刷新还在；事务没结束时先不存 */
  #changed() {
    if (this.#file === ':memory:') return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { if (frozen) return; if (this.#open) return this.#changed(); void saveFile(this.#file, this.#db.export()); }, 200);
  }
}
