// 纸面上的组件：打印和导出图片共用。不能滚动、不能点，所以要把内容全部展开：表格不分页，图表不出滚动条，按给定的大小重新画。
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import type { Col, Engine, Row, WidgetDef } from '@anbi/core';
import { EngineContext, UIContext, type UI } from '../context';
import type { Colors } from '../theme';
import { LEGEND_GAP, legendHeight, widest } from '../widgets/base';
import { cellText, Diff, exactText, Glyph, toneOf } from '../widgets/bits';
import { measureVar } from '../widgets/palette';
import { chartOption, renderers } from '../widgets/registry';
import { barMeasure, barsOf, dimText } from '../widgets/rows';
import type { Got } from './content';
import { colLabel, dimCells, isNum, type Table } from './table';

// 用 SVG 画：放大、打印都清晰，也能直接放进图片里
echarts.use([SVGRenderer]);

/** 纸面上点不了，界面操作都是空的 */
export function StaticContext({ e, colors, children }: { e: Engine; colors: Colors; children: ReactNode }) {
  const ui = { act: async () => null, toast() {}, menu() {}, panel() {}, confirm: async () => false, root: null, colors } as UI;
  return <EngineContext.Provider value={e}><UIContext.Provider value={ui}>{children}</UIContext.Provider></EngineContext.Provider>;
}

/** 通栏标题、提示条、不要底色的文字：没有卡片的边框和标题 */
export const isBare = (w: WidgetDef) => w.type === 'text' && !!w.style?.look && w.style.look !== 'card';
const kindOf = (w: WidgetDef) => renderers[w.type]?.kind;
export const isTable = (g: Got) => !g.error && kindOf(g.x) === 'table' && g.d.rows.length > 0;
/** 大小可以随意调的图表 */
export const isChart = (g: Got) => !g.error && kindOf(g.x) === 'chart' && g.d.rows.length > 0;
/** 横向柱图条目多时要更高，不然名称挤在一起被隐藏。堆积图一个条目有好几行，按条目数，不按行数 */
export const chartHeight = (g: Got, h: number, max: number) => (g.x.horizontal ? Math.max(h, Math.min(max, new Set(g.d.rows.map(r => r[g.d.level ?? g.x.dims![0]])).size * 20 + 110)) : h);

/** 纸面上的图例翻不了页：全部列出来，一行放不下时绘图区让出地方 */
function fullLegend(o: ReturnType<typeof chartOption>, width: number) {
  const l = o.legend;
  if (!l.show || l.type !== 'scroll') return o;
  const names: string[] = l.data ?? [...new Set(o.series.map((s: { name?: string }) => s.name).filter(Boolean))], extra = legendHeight(names.map(l.formatter), width) - legendHeight([], width), side = l.bottom == null ? 'top' : 'bottom';
  return { ...o, legend: { ...l, type: 'plain', itemGap: LEGEND_GAP }, grid: { ...o.grid, [side]: o.grid[side] + extra } };
}
function StaticChart({ e, g, C, width, height }: { e: Engine; g: Got; C: Colors; width: number; height: number }) {
  const ref = useRef<HTMLDivElement>(null), w: WidgetDef = { ...g.x, style: { ...g.x.style, scroll: false, zoom: false } }, link = e.state.link;
  const spec = renderers[w.type].build!({ e, w, d: g.d, sel: link?.widget === g.w.id ? link.value : null, C, f: e.formatter(w) });
  useLayoutEffect(() => {
    if (spec.empty) return;
    const c = echarts.init(ref.current!, undefined, { renderer: 'svg', width, height });
    c.setOption({ ...fullLegend(chartOption(spec, C, { width, height }), width), animation: false });
    return () => c.dispose();
  });
  return spec.empty ? <div className="none">{spec.empty}</div> : <div ref={ref} style={{ width, height }} role="img" aria-label={g.x.title} />;
}

/** 表格的一段：第 from 到 to 行、cols 这几列。widths 是量好的列宽，拆成几页后每页的列才对得齐；zoom 是缩小的比例 */
export interface TablePart { from: number; to: number; cols?: number[]; widths?: number[]; zoom?: number; foot: boolean }
function StaticTable({ e, g, t, p }: { e: Engine; g: Got; t: Table; p: TablePart }) {
  const w = g.x, f = e.formatter(w), ds = e.dsOf(w), tone = toneOf(e, w, f), bar = barsOf(w, g.d), cols = p.cols ?? t.cols.map((_, i) => i), rows = t.rows.slice(p.from, p.to), heads = dimCells(t, p.from, p.to), exact = w.type === 'detail';
  const num = (c: Col, i: number, r: Row) => {
    const v = r[c.key], t = tone(c.ref, v), len = bar(c, r);
    return (
      <td key={i} className={`n${t ? ` ${t.cls}` : ''}${len ? ` db${v < 0 ? ' minus' : ''}` : ''}`} style={len ? ({ '--p': `${len * 100}%`, '--c': measureVar(e, w, barMeasure(w)) } as CSSProperties) : undefined}>
        <Glyph t={t} />{c.diff ? <Diff e={e} ds={ds} v={v} m={c.m ?? r.m} /> : exact ? exactText(f, c, r) : cellText(e, ds, f, c, r)}
      </td>
    );
  };
  // 列很多时文字列不能被挤成一行两三个字：名称短的不折行，长的至少留 240
  const least = (c: Col) => (p.widths || isNum(c) ? undefined : { minWidth: Math.min(240, widest(rows.slice(0, 200).map(r => (t.dims ? dimText(c.key, r[c.key]) : exactText(f, c, r))), 13)) + 20 });
  const th = (i: number, span?: boolean) => <th key={i} rowSpan={span ? 2 : undefined} className={isNum(t.cols[i]) ? 'n' : undefined} style={least(t.cols[i])}>{colLabel(t, t.cols[i])}</th>;
  // 只显示一部分列时，上一层表头跟着这些列重新合并
  const groups: { label: string; n: number }[] = [], at = new Map(t.groups?.flatMap(x => Array.from({ length: x.n }, (_, k) => [x.from + k, x.label] as const)));
  let prev = -2;
  for (const i of cols) { const l = at.get(i); if (l == null) continue; const last = groups.at(-1); if (last && last.label === l && prev === i - 1) last.n++; else groups.push({ label: l, n: 1 }); prev = i; }
  const lead = cols.filter(i => i < t.dims).length;
  return (
    <table className="prt-table" style={{ ...(p.widths && { tableLayout: 'fixed', width: p.widths.reduce((a, b) => a + b, 0) }), ...(p.zoom && p.zoom < 1 && { zoom: p.zoom }) }}>
      {p.widths && <colgroup>{p.widths.map((x, i) => <col key={i} style={{ width: x }} />)}</colgroup>}
      <thead className={t.groups ? 'two' : undefined}>
        {t.groups
          ? <><tr>{cols.filter(i => !at.has(i)).map(i => th(i, true))}{groups.map((x, i) => <th key={`g${i}`} className="c" colSpan={x.n}>{x.label}</th>)}</tr><tr>{cols.filter(i => at.has(i)).map(i => th(i))}</tr></>
          : <tr>{cols.map(i => th(i))}</tr>}
      </thead>
      <tbody>
        {rows.map((r, k) => (
          <tr key={k} className={r._sub ? 'subt' : undefined}>
            {cols.map(i => {
              const c = t.cols[i];
              if (i < t.dims) { const x = heads[k][i]; return x.n ? <td key={i} rowSpan={x.n > 1 ? x.n : undefined}>{x.sub ? x.text : dimText(c.key, x.text)}</td> : null; }
              return isNum(c) ? num(c, i, r) : <td key={i}>{exactText(f, c, r)}</td>;
            })}
          </tr>
        ))}
      </tbody>
      {p.foot && t.foot && <tfoot><tr>{lead > 0 && <td colSpan={lead}>总计</td>}{cols.slice(lead).map((i, k) => (isNum(t.cols[i]) ? num(t.cols[i], i, t.foot!) : <td key={i}>{!lead && !k ? '总计' : ''}</td>))}</tr></tfoot>}
    </table>
  );
}

/** 组件的内容。表格由调用方决定画哪几行；图表要给出大小；其余按宽度自然展开 */
export function StaticBody({ e, g, C, width, height, table, children }: { e: Engine; g: Got; C: Colors; width: number; height?: number; table?: { t: Table; p: TablePart }; /** 代替组件内容（拆开的长文字） */ children?: ReactNode }) {
  const w = g.x, r = renderers[w.type];
  if (children) return children;
  if (g.error) return <div className="none">没有取到数据：{g.error}</div>;
  if (!r) return <div className="none">没有注册组件类型 {w.type} 的渲染</div>;
  if (w.type === 'web') return <p className="prt-web">这里是一个网页，纸面上不显示。地址：{g.d.text ?? w.url}</p>;
  if (!g.d.rows.length && !g.d.text) return <div className="none">{w.type === 'text' ? '还没有写内容' : '当前条件下没有数据'}</div>;
  if (table) return <StaticTable e={e} g={g} t={table.t} p={table.p} />;
  if (r.build) return <StaticChart e={e} g={g} C={C} width={width} height={height ?? 300} />;
  const link = e.state.link, body = <r.component e={e} w={w} d={g.d} sel={link?.widget === g.w.id ? link.value : null} clickable={false} pick={() => {}} C={C} f={e.formatter(w)} />;
  // 接入方自己注册的图表靠外层给高度
  return r.kind === 'chart' ? <div style={{ height: height ?? 300 }}>{body}</div> : body;
}
