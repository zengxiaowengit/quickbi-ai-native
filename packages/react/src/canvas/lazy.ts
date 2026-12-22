// 懒加载：组件快滚动到时才取数、画图；离开很远一会儿后收起图表，看板再长也不占内存。打印和导出整个看板时用 forceRender 让全部组件都画出来。
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';

/** 可订阅的开关：set(true) 以后所有组件都视为看得见 */
export const forceRender = (() => {
  let on = false;
  const subs = new Set<() => void>();
  return { get: () => on, set(v: boolean) { if (v !== on) { on = v; subs.forEach(f => f()); } }, subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; } };
})();

/** 提前多少像素开始准备；离开后多久收起 */
const AHEAD = 500, LEAVE = 12_000;
type Seen = (on: boolean) => void;
const watchers = new WeakMap<Element, { io: IntersectionObserver; subs: Map<Element, Seen> }>();
function watch(el: Element, fn: Seen): () => void {
  // 滚动的容器：主区，或预览手机时的手机框。提前量只对滚动容器有效，不能用整个窗口
  const root = el.closest('[data-scroll]'), key = root ?? document.documentElement;
  let w = watchers.get(key);
  if (!w) {
    const subs = new Map<Element, Seen>();
    watchers.set(key, (w = { subs, io: new IntersectionObserver(es => es.forEach(x => subs.get(x.target)?.(x.isIntersecting)), { root, rootMargin: `${AHEAD}px 0px` }) }));
  }
  const { io, subs } = w;
  subs.set(el, fn);
  io.observe(el);
  return () => { subs.delete(el); io.unobserve(el); if (!subs.size) { io.disconnect(); watchers.delete(key); } };
}

/** 'no' 还没到附近；'yes' 看得见或快看见了；'left' 看过、已经离开一会儿 */
export function useNear(ref: RefObject<Element | null>): 'no' | 'yes' | 'left' {
  const [s, setS] = useState<'no' | 'yes' | 'left'>('no'), force = useSyncExternalStore(forceRender.subscribe, forceRender.get, forceRender.get);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const stop = watch(ref.current!, on => { clearTimeout(t); if (on) setS('yes'); else t = setTimeout(() => setS(x => (x === 'yes' ? 'left' : x)), LEAVE); });
    return () => { clearTimeout(t); stop(); };
  }, [ref]);
  return force ? 'yes' : s;
}
