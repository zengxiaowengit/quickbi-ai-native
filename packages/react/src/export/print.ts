// 用户直接按浏览器的打印快捷键时，没有机会先排版，只能把当前页面尽量完整地打出来（样式在 print.css）：
// printing 变成 true，懒加载的卡片据此全部画出来。“导出 PDF”走 pages.tsx，自己重新排版，和页面上的卡片无关，不会触发它。
type Fn = () => void;
let on = false;
const fns = new Set<Fn>(), set = (v: boolean) => { if (v !== on) { on = v; for (const f of [...fns]) f(); } };
/** 正在打印当前页面时为 true：useSyncExternalStore(printing.subscribe, printing.get) */
export const printing = { get: () => on, subscribe(fn: Fn) { fns.add(fn); return () => { fns.delete(fn); }; } };
if (typeof addEventListener !== 'undefined') {
  addEventListener('beforeprint', () => set(!document.querySelector('.anbi.prt')));
  addEventListener('afterprint', () => set(false));
}
