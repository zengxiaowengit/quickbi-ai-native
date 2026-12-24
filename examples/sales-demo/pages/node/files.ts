// 演示的配置库存在浏览器的 IndexedDB 里。键里带构建编号：预览站更新后从初始内容重新开始。
const open = () => new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open('anbi-preview', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const key = (name: string) => `${__BUILD__}/${name}`;
async function on<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  // 无痕窗口可能不让用：那就只存在内存里
  try { const db = await open(); return await new Promise((ok, no) => { const r = f(db.transaction('files', mode).objectStore('files')); r.onsuccess = () => { db.close(); ok(r.result); }; r.onerror = () => no(r.error); }); } catch { return undefined; }
}
export const loadFile = (name: string) => on<Uint8Array>('readonly', s => s.get(key(name)));
export const saveFile = (name: string, body: Uint8Array) => on('readwrite', s => s.put(body, key(name)));
export const clearFiles = () => on('readwrite', s => s.clear());
