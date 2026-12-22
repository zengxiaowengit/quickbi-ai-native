// 打印的开关：printing 告诉页面“正在打印”，懒加载的卡片据此全部展开。真正排版的代码在 pages.tsx，用到时才加载。
type Fn = () => void;
let on = false;
const fns = new Set<Fn>();
/** 正在准备打印或打印窗口开着时为 true。可直接给 useSyncExternalStore 用：useSyncExternalStore(printing.subscribe, printing.get) */
export const printing = {
  get: () => on,
  subscribe(fn: Fn) { fns.add(fn); return () => { fns.delete(fn); }; },
  set(v: boolean) { if (v !== on) { on = v; for (const f of [...fns]) f(); } }
};
// 用户直接按浏览器的打印快捷键时，没有机会先排版，只能把当前页面尽量完整地打出来（样式在 print.css）
if (typeof addEventListener !== 'undefined') {
  addEventListener('beforeprint', () => printing.set(true));
  addEventListener('afterprint', () => printing.set(false));
}
