import { useEffect, useState } from 'react';

/** 画布图表需要具体颜色值：从 CSS 变量读取，主题切换时重新读取 */
/** heat：单向色阶（浅 → 深）；div：双向色阶（负 → 0 → 正），0 为中性灰 */
export interface Colors { s: string[]; ink: string; ink2: string; line: string; line2: string; card: string; mute: string; heat: string[]; div: string[]; font: string }

export function readColors(el: Element | null): Colors {
  const s = el ? getComputedStyle(el) : null, v = (k: string) => s?.getPropertyValue('--' + k).trim() || '#888';
  return {
    s: [1, 2, 3, 4, 5, 6, 7, 8].map(i => v('s' + i)), ink: v('ink'), ink2: v('ink2'), line: v('line'), line2: v('line2'), card: v('card'), mute: v('mute'),
    heat: [v('h0'), v('h1'), v('h2')], div: [v('hn'), v('hz'), v('h2')], font: s?.fontFamily || 'sans-serif'
  };
}

export function useColors(el: HTMLElement | null, theme?: string): Colors {
  const [c, setC] = useState(() => readColors(el));
  useEffect(() => {
    // 外框的 class、style 变化很频繁（进出编辑模式、全屏等）：颜色没变时沿用原来的对象，图表不用重画
    const update = () => setC(prev => { const next = readColors(el); return JSON.stringify(next) === JSON.stringify(prev) ? prev : next; });
    update();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', update);
    const mo = el ? new MutationObserver(update) : null;
    mo?.observe(el!, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
    return () => { mq.removeEventListener('change', update); mo?.disconnect(); };
  }, [el, theme]);
  return c;
}
