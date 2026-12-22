// 各种组件类型的小图示：组件库、空卡片用。颜色取主题变量：a 是主色，b 是浅色
const box = 'M3 3h26v18H3z';
const SHAPES: Record<string, { a?: string; b?: string; line?: string; lb?: string }> = {
  kpi: { b: 'M3 4h12v7H3zM17 4h12v7H17z', a: 'M3 14h12v7H3zM17 14h12v7H17z' },
  gauge: { lb: 'M5 19a11 11 0 0 1 22 0', line: 'M5 19a11 11 0 0 1 15-10.3M16 19l4.5-6' },
  trend: { lb: 'M3 18l6-3 6 1 7-5 7 1', line: 'M3 14l6-5 6 4 7-8 7 3' },
  area: { b: 'M3 21v-6l6-5 6 4 7-8 7 3v12z', line: 'M3 15l6-5 6 4 7-8 7 3' },
  bar: { a: 'M4 11h5v10H4zM18 5h5v16h-5z', b: 'M11 14h5v7h-5zM25 9h4v12h-4z' },
  combo: { b: 'M4 12h5v9H4zM13 9h5v12h-5zM22 14h5v7h-5z', line: 'M4 9l10-5 13 4' },
  stack: { a: 'M4 13h5v8H4zM13 10h5v11h-5zM22 15h5v6h-5z', b: 'M4 7h5v5H4zM13 3h5v6h-5zM22 9h5v5h-5z' },
  pie: { line: 'M16 3a9 9 0 1 1-8.6 6.3', lb: 'M7.4 9.3A9 9 0 0 1 16 3' },
  treemap: { a: 'M3 3h13v18H3z', b: 'M18 3h11v10H18zM18 15h5v6h-5zM25 15h4v6h-4z' },
  rank: { a: 'M3 3h26v4H3z', b: 'M3 9.5h19v4H3zM3 16h12v4H3z' },
  funnel: { a: 'M3 3h26l-3 5H6z', b: 'M7 10h18l-3 5H10zM11 17h10l-2 4h-6z' },
  waterfall: { a: 'M3 12h5v9H3zM25 5h4v16h-4z', b: 'M10 8h5v5h-5zM17 5h5v4h-5z' },
  scatter: { a: 'M8 14a2.3 2.3 0 1 0 .1 0zM22 5a3 3 0 1 0 .1 0z', b: 'M14 9a1.8 1.8 0 1 0 .1 0zM25 15a2 2 0 1 0 .1 0zM16 17a1.5 1.5 0 1 0 .1 0z' },
  radar: { lb: 'M16 2.5l9.5 7-3.6 11.3H10.1L6.5 9.5z', line: 'M16 6l6 5-3 7-7-1-1.5-6z' },
  sankey: { a: 'M3 3h2.5v9H3zM3 14h2.5v7H3zM26.5 3H29v6h-2.5zM26.5 11H29v10h-2.5z', b: 'M6.5 3c10 0 10 8 19 8v5c-9 0-9-4-19-4zM6.5 14c10 0 10-11 19-11v5c-9 0-9 13-19 13z' },
  heat: { a: 'M3 3h7v5H3zM21 9.5h7v5h-7zM12 16h7v5h-7z', b: 'M12 3h7v5h-7zM21 3h7v5h-7zM3 9.5h7v5H3zM12 9.5h7v5h-7zM3 16h7v5H3zM21 16h7v5h-7z' },
  goal: { a: 'M3 4h17v4H3zM3 10h22v4H3zM3 16h11v4H3z', b: 'M20 4h9v4h-9zM25 10h4v4h-4zM14 16h15v4H14z' },
  cross: { a: 'M3 3h26v4.5H3z', lb: 'M3 3h26v18H3zM11 3v18M20 7.5V21M3 14h26' },
  detail: { b: 'M3 3h26v4.5H3z', lb: 'M3 3h26v18H3zM3 12h26M3 16.5h26' },
  text: { line: 'M8 5h16M16 5v14', lb: 'M4 21h24' },
  web: { lb: box, line: 'M3 8h26M6 5.5h2M10 5.5h2' }
};

export function TypeIcon({ type }: { type: string }) {
  const s = SHAPES[type] ?? { lb: box, line: 'M9 12h14M16 7v10' };
  return (
    <svg className="ti" viewBox="0 0 32 24" aria-hidden="true">
      {s.b && <path className="b" d={s.b} />}{s.a && <path className="a" d={s.a} />}
      {s.lb && <path className="lb" d={s.lb} />}{s.line && <path className="l" d={s.line} />}
    </svg>
  );
}
