import { useEffect, useState } from 'react';

/**
 * 画布图表需要具体颜色值：从 CSS 变量读取，主题切换时重新读取。
 * s 分类色（填色）；t 同一组颜色的细线版（浅色主题里琥珀、天蓝加深）；up / down 只表示涨跌；
 * heat 单向色阶（低 → 高，5 档）；div 双向色阶（负 → 0 → 正），0 为中性灰
 */
export interface Colors { s: string[]; t: string[]; ink: string; ink2: string; line: string; line2: string; card: string; mute: string; pri: string; up: string; down: string; heat: string[]; div: string[]; font: string }

/** v 按变量名（不带 --）取值 */
export function colorsFrom(v: (k: string) => string, font: string): Colors {
  const eight = (k: string) => [1, 2, 3, 4, 5, 6, 7, 8].map(i => v(k + i));
  return {
    s: eight('s'), t: eight('t'), ink: v('ink'), ink2: v('ink2'), line: v('line'), line2: v('line2'), card: v('card'), mute: v('mute'), pri: v('pri'), up: v('up'), down: v('down'),
    heat: [0, 1, 2, 3, 4].map(i => v('h' + i)), div: [v('hn'), v('hz'), v('h3')], font
  };
}
export function readColors(el: Element | null): Colors {
  const s = el ? getComputedStyle(el) : null;
  return colorsFrom(k => s?.getPropertyValue('--' + k).trim() || '#888', s?.fontFamily || 'sans-serif');
}

/** look：主题和配色的设置，变了就重新读 */
export function useColors(el: HTMLElement | null, look?: string): Colors {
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
  }, [el, look]);
  return c;
}
