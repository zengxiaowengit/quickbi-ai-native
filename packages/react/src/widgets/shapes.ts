// 没有横纵轴的图：环图、矩形树图、漏斗图、仪表盘、雷达图、桑基图；以及散点图和热力图。
import { additive, type Row } from '@anbi/core';
import {
  axisWidth, calcTips, catAxis, clip, dash, extent, extraTips, finite, hit, isPct, k2, LEGEND_GAP, legendHeight, legendName, lines, mix, nameOf, nearAxis, nothing, op, pin, placeLabel, plain, readable, refValue, scrollbar, share, textWidth, tickFmt, tip,
  untilText, valAxis, widest, wrap, type ChartInput, type ChartSpec, type Rect
} from './base';
import { periodText, periodTitle, slash } from './dates';
import { measureColors, valueColors } from './palette';
import type { Cell } from './types';

const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, b) => a + (b ?? 0), 0);
/** 图下方的一行小字说明 */
const footnote = (C: ChartInput['C'], text: string) => ({ text, left: 'center', bottom: 0, textStyle: { color: C.ink2, fontSize: 12, fontWeight: 400, fontFamily: C.font } });

/** 环图：最多 6 块，超过时留前 5 项，其余合并为“其他”。rose 时画成玫瑰图：每块角度一样，半径表示大小 */
export function pie(x: ChartInput): ChartSpec {
  const { e, w, d, sel, C, f } = x, ds = e.dsOf(w), k = d.level!, m = w.measures![0], name = nameOf(d, m, ds), known = e.knownValues(k, ds.id);
  let rows: { name: string; value: number; other?: boolean; row?: Row }[] = d.rows.filter(r => r[m] > 0).map(r => ({ name: String(r[k]), value: r[m], row: r, other: !!r._other }));
  // 环图只能表示正数的构成：0 和负数不画，在下面注明
  const skipped = d.rows.filter(r => finite(r[m]) && r[m] <= 0).length, minus = d.rows.some(r => r[m] < 0);
  if (!rows.length) return nothing(skipped ? `${name}都是 0 或负数，环图画不出构成，可以换成柱图查看` : undefined);
  if (!known || rows.length > 6) rows.sort((a, b) => b.value - a.value);
  if (rows.length > 6) { const rest = rows.splice(5); rows.push({ name: `其他 ${rest.length} 项`, value: sum(rest.map(r => r.value)), other: true }); }
  // 只有一块时玫瑰图和环图没有区别，画成环图，中间能写合计
  const total = sum(rows.map(r => r.value)), one = rows.length === 1, rose = !!w.rose && !one, sums = additive(ds.measures[m]) && !rose, labels = w.style?.labels !== false && !one, legend = w.style?.legend !== 'none';
  // 颜色跟着取值走（和看板上其他图表一致），不跟名次走；“其他”用灰色
  const named = rows.filter(r => !r.other).map(r => r.name), colors = valueColors(e, C, w, k, named), note = skipped ? `另有 ${skipped} 项为 0 或负数，没有画出` : rose && additive(ds.measures[m]) ? `${name}合计 ${f(total, m)}` : '';
  const pct = (v: number) => share(v, total), tipAt = (i: number) => { const r = rows[i]; return tip(r.name, [{ c: r.other ? C.mute : colors[named.indexOf(r.name)], n: name, v: f(r.value, m), x: pct(r.value) }, ...calcTips(x, r.row), ...extraTips(x, r.row)]); };
  const lw = widest(rows.map(r => clip(r.name, 96)), 12), keyOf = (v: string) => `${clip(v, 96)} ${pct(rows.find(r => r.name === v)?.value ?? 0)}`;
  return {
    pickOf: p => (p.componentType === 'series' && !rows[p.dataIndex]?.other ? hit(k, rows[p.dataIndex].name, m) : null),
    nav: { n: rows.length, text: i => plain(tipAt(i)) },
    // 外侧标签要放得下最长的名称：按宽度收小圆环，收到太小（中间的合计放不下）时改用下方的图例
    fit: ({ width, height }) => {
      const foot = note ? 22 : 0, h = height - foot, keys = legendHeight(rows.map(r => keyOf(r.name)), width), side = Math.min(width / 2 - lw - 30, h / 2 - 34), on = labels && side >= (rose ? 48 : 58), list = !on && labels && legend, room = h - (list ? 26 + keys : 12), r = Math.max(24, Math.min(on ? side : Infinity, Math.min(width - 16, room) / 2)), cy = (list ? 6 : (h - r * 2) / 2) + r;
      return {
        legend: { show: list, bottom: foot, itemGap: LEGEND_GAP },
        title: sums ? [{ top: cy - 22, textStyle: { fontSize: Math.min(20, Math.max(13, (r * 1.24) / Math.max(4, textWidth(f(total, m), 1)))) } }] : [],
        series: [{ radius: [r * (rose ? 0.16 : 0.68), r], center: ['50%', cy], label: { show: on }, labelLine: { show: on } }]
      };
    },
    option: {
      legend: { type: 'plain', show: false, top: 'auto', bottom: 0, left: 'center', formatter: keyOf },
      title: [
        ...(sums ? [{ text: f(total, m), subtext: one ? clip(rows[0].name, 84) : clip(`${name}${minus ? '正数' : ''}合计`, 96), left: 'center', top: '46%', itemGap: 2, textStyle: { color: C.ink, fontSize: 20, fontWeight: 600, fontFamily: C.font }, subtextStyle: { color: C.ink2, fontSize: 12 } }] : []),
        ...(note ? [footnote(C, note)] : [])
      ],
      tooltip: { trigger: 'item', formatter: (p: any) => tipAt(p.dataIndex) },
      series: [{
        type: 'pie', radius: ['46%', '66%'], center: ['50%', '50%'], ...(rose && { roseType: 'area' }), avoidLabelOverlap: true, minShowLabelAngle: rose ? 0 : 4, minAngle: rose ? 0 : 1, itemStyle: { borderColor: C.card, borderWidth: one ? 0 : 2 },
        label: { show: labels, color: C.ink2, formatter: (p: any) => `${clip(p.name, 96)}\n${pct(p.value)}`, lineHeight: 16, minMargin: 4, bleedMargin: 0 },
        labelLine: { show: labels, length: 14, length2: 8, lineStyle: { color: C.mute } }, emphasis: { scaleSize: 4 },
        data: rows.map(r => ({ name: r.name, value: r.value, itemStyle: { color: r.other ? C.mute : colors[named.indexOf(r.name)], opacity: op(sel, r.name) } }))
      }]
    }
  };
}

interface Node { name: string; value: number; path: Cell[]; children?: Node[]; other?: boolean; itemStyle?: object; label?: object; upperLabel?: object }
/** 矩形树图：面积表示占比。只有一层时用同一种蓝色的深浅，有上下级时按最上级分颜色 */
export function treemap(x: ChartInput): ChartSpec {
  const { e, w, d, sel, C, f } = x, ds = e.dsOf(w), dims = w.drill ? [d.level!] : w.dims!, m = w.measures![0], name = nameOf(d, m, ds), rows = d.rows.filter(r => r[m] > 0), skipped = d.rows.filter(r => finite(r[m]) && r[m] <= 0).length;
  if (!rows.length) return nothing(skipped ? `${name}都是 0 或负数，矩形树图画不出占比，可以换成柱图查看` : undefined);
  const total = sum(rows.map(r => r[m])), deep = dims.length > 1, MAX = deep ? 24 : 60;
  const build = (xs: Row[], i: number, path: Cell[]): Node[] => {
    const by = new Map<string, Row[]>();
    for (const r of xs) { const v = String(r[dims[i]] ?? ''), g = by.get(v); g ? g.push(r) : by.set(v, [r]); }
    const out: Node[] = [...by].map(([v, g]) => { const p = [...path, { field: dims[i], value: v }]; return { name: v, value: sum(g.map(r => r[m])), path: p, other: !!g[0]._other, ...(i < dims.length - 1 && { children: build(g, i + 1, p) }) }; }).sort((a, b) => b.value - a.value);
    // 太小的格子看不见也点不到：合并成一格
    if (out.length > MAX) { const rest = out.splice(MAX - 1); out.push({ name: `其他 ${rest.length} 项`, value: sum(rest.map(n => n.value)), path, other: true }); }
    return out;
  };
  const tree = build(rows, 0, []), top = tree.filter(n => !n.other).map(n => n.name), colors = deep ? valueColors(e, C, w, dims[0], top) : [], hi = tree[0].value, labels = w.style?.labels !== false;
  const paint = (n: Node, i: number): Node => {
    const head = n.path[0]?.value, base = n.other && !n.path.length ? C.mute : deep ? colors[top.indexOf(head)] ?? C.mute : pin(w, C, n.name) ?? (n.value === hi ? C.heat[3] : mix(C.heat.slice(1, 3), n.value / hi)), ink = readable(base, C.ink, C.card), label = { color: ink };
    return { ...n, itemStyle: { color: base, borderColor: i ? mix([base, C.card], 0.35) : C.card, opacity: op(sel, head) }, label, ...(n.children && { children: n.children.map(c => paint(c, i + 1)) }) };
  };
  const tipOf = (n: Node) => { const up = n.path.slice(0, -1).map(c => c.value).join(' · '), row = rows.find(r => n.path.length === dims.length && n.path.every(c => String(r[c.field]) === c.value)); return tip(up && !n.other ? `${up} · ${n.name}` : n.name, [{ n: name, v: f(n.value, m), x: share(n.value, total) }, ...(n.other ? [] : extraTips(x, row))]); };
  return {
    pickOf: p => { const n = p.data as Node | undefined, c = n?.path?.[0]; return p.componentType === 'series' && c && !n!.other ? { ...c, where: n!.path, measure: m } : null; },
    nav: { n: tree.length, text: i => plain(tipOf(tree[i])) },
    option: {
      legend: { show: false }, title: skipped ? footnote(C, `另有 ${skipped} 项为 0 或负数，没有画出`) : undefined,
      tooltip: { trigger: 'item', formatter: (p: any) => (p.data?.path ? tipOf(p.data) : '') },
      series: [{
        type: 'treemap', left: 0, right: 0, top: 4, bottom: skipped ? 24 : 0, roam: false, nodeClick: false, breadcrumb: { show: false }, visibleMin: 60, animation: false,
        itemStyle: { gapWidth: 2, borderWidth: 0, borderRadius: 2, borderColor: C.card }, emphasis: { itemStyle: { opacity: 0.85 }, label: { show: labels } }, levels: deep ? [{ itemStyle: { gapWidth: 4, borderWidth: 0, borderColor: C.card } }, { itemStyle: { gapWidth: 1, borderWidth: 1 }, upperLabel: { show: true, height: 22, fontSize: 12, fontWeight: 600 } }, { itemStyle: { gapWidth: 1, borderWidth: dims.length > 2 ? 1 : 0 }, upperLabel: { show: dims.length > 2, height: 18, fontSize: 11 } }] : undefined,
        label: { show: labels, position: [6, 6], fontSize: 12, lineHeight: 16, overflow: 'truncate', // 一行放一样：格子窄时数值不会被省略号截断，矮时先去掉占比
        formatter: (p: any) => `${p.name}\n${f(p.value, m, 'short')}\n${share(p.value, total)}` }, upperLabel: { show: false, color: C.ink },
        // 太小的格子写不下名称，悬停看
        labelLayout: (p: any) => (p.rect.width < 48 || p.rect.height < 20 ? { x: -999, y: -999 } : {}),
        data: tree.map(n => paint(n, 0))
      }]
    }
  };
}

/** 漏斗图：左边步骤名称，中间宽度表示数量，右边是和上一步比的转化率 */
export function funnel({ e, w, d, sel, C, f }: ChartInput): ChartSpec {
  const MAX = 12, k = d.level, all = d.rows, rows = all.slice(0, MAX), ds = e.dsOf(w), max = Math.max(0, ...rows.map(r => r.value ?? 0));
  if (!rows.some(r => finite(r.value))) return nothing();
  const labels = w.style?.labels !== false, base = pin(w, C, w.measures![0]) ?? C.s[0], n = rows.length, pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
  // 第一步用全色，后面的都浅一些：深浅明显分开，上面的字也都看得清
  const color = (i: number) => pin(w, C, rows[i].step) ?? mix([base, C.card], i ? 0.42 + (0.3 * (i - 1)) / Math.max(1, n - 2) : 0), names = rows.map(r => String(r.step)), note = all.length > MAX ? `只画了前 ${MAX} 步，共 ${all.length} 步` : rows.some(r => r.value < 0) ? '有负数，漏斗图只适合逐步减少的数量' : '';
  const tipAt = (i: number) => { const r = rows[i]; return tip(names[i], [{ c: color(i), n: k ? nameOf(d, w.measures![0], ds) : '数量', v: f(r.value, r.m) }, ...(i ? [{ n: '占上一步', v: pct(r.rate) }, { n: `占第一步（${names[0]}）`, v: pct(r.all) }] : [])]); };
  return {
    pickOf: p => (k && p.componentType === 'series' ? hit(k, names[p.dataIndex], w.measures![0]) : null),
    nav: { n, text: i => plain(tipAt(i)) },
    option: {
      legend: { show: false }, title: note ? footnote(C, note) : undefined,
      tooltip: { trigger: 'item', formatter: (p: any) => tipAt(p.dataIndex) },
      series: [{
        type: 'custom', coordinateSystem: 'none', data: rows.map(r => r.value ?? 0),
        renderItem: (p: any, api: any) => {
          const i = p.dataIndex, W = api.getWidth(), H = api.getHeight() - (note ? 24 : 4), lw = Math.min(widest(names) + 4, W * 0.3), rw = labels && n > 1 ? 56 : 0, gap = 3, h = Math.min(64, (H - gap * (n - 1)) / n), y = (H - (h + gap) * n + gap) / 2 + i * (h + gap);
          const cx = lw + 8 + (W - lw - 16 - rw) / 2, half = Math.max(1, (W - lw - 16 - rw) / 2), wide = (j: number) => Math.max(1, max > 0 ? (Math.max(0, rows[j]?.value ?? 0) / max) * half : 0), a = wide(i), b = i < n - 1 ? Math.min(a, wide(i + 1)) : a * 0.86, t = dash(f(rows[i].value, rows[i].m)), inside = textWidth(t, 13) + 12 < a + b, nm = h >= 34 ? wrap(names[i], lw, 2) ?? clip(names[i], lw) : clip(names[i], lw);
          const text = (s: string, x: number, yy: number, fill: string, align: string, size = 12, bold = false) => ({ type: 'text', silent: true, style: { text: s, x, y: yy, fill, textAlign: align, textVerticalAlign: 'middle', font: `${bold ? '600 ' : ''}${size}px ${C.font}`, lineHeight: 15 } });
          return {
            type: 'group', children: [
              // 透明的整行，鼠标放在名称上也有提示
              { type: 'rect', shape: { x: 0, y, width: W, height: h }, style: { fill: 'transparent' } },
              { type: 'polygon', shape: { points: [[cx - a, y], [cx + a, y], [cx + b, y + h], [cx - b, y + h]] }, style: { fill: color(i), opacity: op(sel, names[i]) } },
              text(nm, lw, y + h / 2, C.ink, 'right'),
              ...(labels ? [text(t, inside ? cx : cx + a + 6, y + h / 2, inside ? readable(color(i), C.ink, C.card) : C.ink, inside ? 'center' : 'left', 13, true)] : []),
              // 转化率写在两步交界处
              ...(labels && i ? [text(`↓ ${pct(rows[i].rate)}`, W, y - gap / 2, C.ink2, 'right', 11)] : [])
            ]
          };
        }
      }]
    }
  };
}

/** 仪表盘：弧长是完成率，下面写清楚实际、目标和目标怎么来的 */
export function gauge({ e, w, d, C, f }: ChartInput): ChartSpec {
  const r = d.rows[0], m = w.measures![0], ds = e.dsOf(w);
  if (!r || !finite(r.value)) return nothing(d.notes?.[0]);
  const rate = isPct(ds, m) && !w.target, name = nameOf(d, 'value', ds), done = finite(r.done) ? r.done : null, over = done != null && done > 1, max = over ? done : 1, color = measureColors(e, C, w, [m])[0];
  const big = rate ? f(r.value, m) : done == null ? f(r.value, m) : `${(done * 100).toFixed(1)}%`, sub = rate || done == null ? name : over ? '完成率，已达成' : '完成率';
  const foot = rate ? [] : done == null ? [w.target ? '目标没有数值' : '没有去年同期，算不出目标'] : [`${name} ${f(r.value, m)} / 目标 ${f(r.goal, m)}`, w.target ? `目标取“${e.label(w.target, ds)}”` : `目标 = 去年同期 × ${w.growth || 1.1}`];
  const line = (text: string, i: number) => ({ text, left: 'center', bottom: (foot.length - 1 - i) * 18, textStyle: { color: i ? C.ink2 : C.ink, fontSize: 12, fontWeight: 400, fontFamily: C.font } });
  const arc = { type: 'gauge', startAngle: 210, endAngle: -30, min: 0, max, splitNumber: 1, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false }, title: { show: false }, silent: true };
  return {
    pickOf: () => null,
    nav: { n: 1, text: () => [name, big, sub, ...foot].join(' ') },
    fit: ({ width, height }) => {
      const H = height - foot.length * 18 - 6, r0 = Math.max(24, Math.min(width / 2 - 8, H / 1.5 - 2)), cy = Math.max(r0 + 4, (H - r0 * 1.5) / 2 + r0), thick = Math.max(6, r0 * 0.16), size = Math.min(32, r0 * 0.36);
      return {
        title: [{ top: cy - size * 0.8, textStyle: { fontSize: size } }],
        series: [{ radius: r0, center: ['50%', cy], progress: { width: thick }, axisLine: { lineStyle: { width: thick } } }, ...(over ? [{ radius: r0, center: ['50%', cy], pointer: { length: thick + 6, offsetCenter: [0, -(r0 - thick - 3)] } }] : [])]
      };
    },
    option: {
      legend: { show: false }, tooltip: { show: false },
      title: [{ text: big, subtext: sub, left: 'center', top: '40%', itemGap: 2, textStyle: { color: C.ink, fontSize: 28, fontWeight: 600, fontFamily: C.font }, subtextStyle: { color: C.ink2, fontSize: 12 } }, ...foot.map(line)],
      series: [
        { ...arc, progress: { show: done != null, roundCap: !over, width: 14, itemStyle: { color } }, pointer: { show: false }, anchor: { show: false }, axisLine: { roundCap: !over, lineStyle: { width: 14, color: [[1, C.line2]] } }, detail: { show: false }, data: [{ value: Math.max(0, done ?? 0) }] },
        // 超过目标时，在 100% 的位置画一条刻度
        ...(over ? [{ ...arc, axisLine: { show: false }, progress: { show: false }, detail: { show: false }, anchor: { show: false }, pointer: { icon: 'rect', width: 3, length: 20, itemStyle: { color: C.ink } }, data: [{ value: 1 }] }] : [])
      ]
    }
  };
}

/**
 * 雷达图：比较几个对象在多个方面的高低。
 * 有 series 时，方面是维度取值，对象是系列，共用一个刻度；没有时，方面是各个指标，对象是维度取值，每个指标按自己的最大值换算。
 */
export function radar(x: ChartInput): ChartSpec {
  const { e, w, d, C, f } = x, ds = e.dsOf(w), k = d.level!, s = w.series, ms = w.measures!, SIDES = 12, OBJ = s ? 8 : 5;
  const uniq = (c: string) => [...new Set(d.rows.map(r => String(r[c] ?? '')))], at = new Map(d.rows.map(r => [s ? k2(r[k], r[s]) : String(r[k]), r])), names = uniq(k);
  const sides = s ? names : ms.map(m => nameOf(d, m, ds)), got = s ? uniq(s) : names, known = s ? (e.knownValues(s, ds.id) ?? []).filter(v => got.includes(v)) : [], objs = (known.length ? known : got).slice(0, OBJ), used = sides.slice(0, SIDES);
  if (!d.rows.length) return nothing();
  if (sides.length < 3) return nothing(`雷达图至少要有 3 个方面，现在只有 ${sides.length} 个，可以换成柱图查看`);
  const val = (o: string, i: number) => (s ? at.get(k2(used[i], o))?.[ms[0]] : at.get(o)?.[ms[i]]) as number | null | undefined, mOf = (i: number) => (s ? ms[0] : ms[i]);
  const top = used.map((_, i) => Math.max(0, ...objs.map(o => val(o, i) ?? 0))), common = Math.max(...top), low = used.map((_, i) => Math.min(0, ...objs.map(o => val(o, i) ?? 0))), least = Math.min(...low);
  const colors = valueColors(e, C, w, s ?? k, objs, true), note = [got.length > OBJ && `只画了前 ${OBJ} 个${e.label(s ?? k, ds)}`, sides.length > SIDES && `只画了前 ${SIDES} 个方面`, !s && '每个方面按最大的那个换算'].filter(Boolean).join('；'), many = objs.length > 1, legend = many && w.style?.legend !== 'none', under = w.style?.legend === 'bottom';
  const tipAt = (j: number) => tip(objs[j], used.map((n, i) => ({ n, v: f(val(objs[j], i), mOf(i)) })));
  return {
    pickOf: p => (p.componentType === 'series' && objs[p.dataIndex] ? hit(s ?? k, objs[p.dataIndex], s ? ms[0] : undefined) : null),
    nav: { n: objs.length, text: j => plain(tipAt(j)) },
    fit: ({ width, height }) => {
      const lw = Math.min(width * 0.24, widest(used)), name = widest(used) > lw ? 38 : 22, keys = legend ? legendHeight(objs.map(legendName), width) + 4 : 0, t = under ? 0 : keys, b = (note ? 20 : 0) + (under ? keys : 0), r = Math.max(20, Math.min((width - lw * 2 - 20) / 2, (height - t - b - name * 2) / 2));
      return { legend: { itemGap: LEGEND_GAP }, radar: { center: ['50%', t + (height - t - b) / 2], radius: r, axisName: { formatter: (v: string) => wrap(v, lw, 2) ?? clip(v, lw) } } };
    },
    option: {
      legend: { type: 'plain', show: legend, data: objs, ...(under && { top: 'auto', bottom: note ? 20 : 0 }) }, title: footnote(C, note),
      tooltip: { trigger: 'item', formatter: (p: any) => tipAt(p.dataIndex) },
      radar: {
        indicator: used.map((name, i) => ({ name, max: (s ? common : top[i]) || 1, min: s ? least : low[i] })), splitNumber: 4, clockwise: true, axisName: { color: C.ink2, fontSize: 12, lineHeight: 15 }, axisNameGap: 8,
        splitArea: { show: false }, splitLine: { lineStyle: { color: C.line } }, axisLine: { lineStyle: { color: C.line } }
      },
      series: [{
        type: 'radar', symbol: 'circle', symbolSize: 6, emphasis: { lineStyle: { width: 3 }, areaStyle: { opacity: 0.2 } },
        data: objs.map((o, j) => ({ name: o, value: used.map((_, i) => val(o, i) ?? (s ? least : low[i])), itemStyle: { color: colors[j] }, lineStyle: { width: 2, color: colors[j], opacity: op(x.sel, o) }, areaStyle: { color: colors[j], opacity: 0.08 * op(x.sel, o) } }))
      }]
    }
  };
}

/** 桑基图：每一层最多 12 个节点，其余合并。最左边一层按取值分颜色，往右的节点用灰色，线的颜色跟着起点 */
export function sankey(x: ChartInput): ChartSpec {
  const { e, w, d, sel, C, f } = x, ds = e.dsOf(w), dims = w.dims!, m = w.measures![0], MAX = 12, rows = d.rows.filter(r => r[m] > 0), skipped = d.rows.filter(r => finite(r[m]) && r[m] <= 0).length;
  if (!rows.length) return nothing(skipped ? `${nameOf(d, m, ds)}都是 0 或负数，画不出流向，可以换成柱图查看` : undefined);
  const key = (i: number, v: string) => `${i}\u0001${v}`, total = sum(rows.map(r => r[m]));
  const layers = dims.map(k => {
    const by = new Map<string, number>();
    for (const r of rows) { const v = String(r[k] ?? ''); by.set(v, (by.get(v) ?? 0) + r[m]); }
    const all = [...by].sort((a, b) => b[1] - a[1]), keep = new Set((all.length > MAX ? all.slice(0, MAX - 1) : all).map(x => x[0])), rest = all.length - keep.size;
    return { keep, rest: `其他 ${rest} 项`, sums: rest ? [...all.slice(0, MAX - 1), [`其他 ${rest} 项`, sum(all.slice(MAX - 1).map(x => x[1]))] as [string, number]] : all };
  });
  const place = (r: Row, i: number) => { const v = String(r[dims[i]] ?? ''); return layers[i].keep.has(v) ? v : layers[i].rest; };
  const flow = new Map<string, { source: string; target: string; value: number; i: number; a: string; b: string }>();
  for (const r of rows) for (let i = 0; i < dims.length - 1; i++) { const a = place(r, i), b = place(r, i + 1), id = `${i}|${a}|${b}`, l = flow.get(id); l ? (l.value += r[m]) : flow.set(id, { source: key(i, a), target: key(i + 1, b), value: r[m], i, a, b }); }
  const first = layers[0].sums.map(x => x[0]), real = first.filter(v => layers[0].keep.has(v)), colors = valueColors(e, C, w, dims[0], real), paint = (v: string) => colors[real.indexOf(v)] ?? C.mute;
  const nodes = layers.flatMap((l, i) => l.sums.map(([v, value]) => ({ name: key(i, v), v, i, value, other: v === l.rest, depth: i, itemStyle: { color: i ? C.mute : paint(v), opacity: op(i ? null : sel, v) }, label: { position: i === dims.length - 1 ? 'left' : 'right' } })));
  const deepest = Math.max(...layers.map(l => l.sums.length)), tipNode = (n: (typeof nodes)[number]) => tip(`${e.label(dims[n.i], ds)}：${n.v}`, [{ c: n.i ? C.mute : paint(n.v), n: nameOf(d, m, ds), v: f(n.value, m), x: share(n.value, total) }]);
  return {
    pickOf: p => {
      if (p.componentType !== 'series') return null;
      if (p.dataType === 'edge') { const l = p.data, where = [{ field: dims[l.i], value: l.a }, { field: dims[l.i + 1], value: l.b }].filter((c, j) => layers[l.i + j].keep.has(c.value)); return where.length ? { ...where[0], where, measure: m } : null; }
      const n = p.data as (typeof nodes)[number];
      return n && !n.other ? hit(dims[n.i], n.v, m) : null;
    },
    nav: { n: nodes.length, text: i => plain(tipNode(nodes[i])) },
    // 节点多时间距小一些；名称放在节点旁边的空处，最后一列放在左边
    fit: ({ width, height }) => { const gap = Math.max(2, Math.min(14, (height * 0.35) / deepest)), lw = Math.max(48, width / dims.length - 40); return { series: [{ nodeGap: gap, labelLayout: { hideOverlap: true }, label: { formatter: (p: any) => clip(p.data.v, Math.min(150, lw)) } }] }; },
    option: {
      legend: { show: false }, title: skipped ? footnote(C, `另有 ${skipped} 项为 0 或负数，没有画出`) : undefined,
      tooltip: { trigger: 'item', formatter: (p: any) => (p.dataType === 'edge' ? tip(`${p.data.a} → ${p.data.b}`, [{ c: p.data.i ? C.mute : paint(p.data.a), n: nameOf(d, m, ds), v: f(p.data.value, m), x: share(p.data.value, total) }]) : tipNode(p.data)) },
      series: [{
        type: 'sankey', left: 4, right: 4, top: 8, bottom: skipped ? 28 : 8, nodeWidth: 12, nodeGap: 10, draggable: false, layoutIterations: 32, emphasis: { focus: 'adjacency' }, itemStyle: { borderWidth: 0, borderRadius: 2 },
        label: { color: C.ink, fontSize: 12 }, lineStyle: { color: 'source', opacity: 0.28, curveness: 0.5 }, data: nodes, links: [...flow.values()]
      }]
    }
  };
}

/** 散点图：前两个指标是横轴和纵轴，按平均值（或设置的参考线）分四个象限；第三个指标画成气泡大小 */
export function scatter(x: ChartInput): ChartSpec {
  const { e, w, d, sel, C, f } = x, ds = e.dsOf(w), k = d.level!, [mx, my, mz] = w.measures!, rows = d.rows.filter(r => finite(r[mx]) && finite(r[my])), X = nameOf(d, mx, ds), Y = nameOf(d, my, ds);
  // 比率指标的分母为 0 时值为空，这样的点画不出来
  if (!rows.length) return nothing(d.rows.length ? `没有同时有${X}和${Y}的数据（比率指标的分母为 0 时为空）` : undefined);
  const avg = (m: string) => { const t = ds.measures[m].ratio; return t ? (e.sumRows(rows, ds)[m] as number | null) ?? 0 : sum(rows.map(r => r[m])) / rows.length; };
  const ref = w.style?.ref, fixed = ref && ref.value !== 'avg', ax = avg(mx), ay = fixed ? refValue(w, [])! : avg(my);
  // 少于 3 个点，或某个指标全部相同时，象限没有意义：不分象限、不画平均线
  const varies = (m: string) => rows.some(r => r[m] !== rows[0][m]), quad = rows.length >= 3 && varies(mx) && varies(my);
  const Q: [string, string][] = [[`低${X} · 低${Y}`, C.s[2]], [`高${X} · 低${Y}`, C.s[3]], [`低${X} · 高${Y}`, C.s[1]], [`高${X} · 高${Y}`, C.s[0]]], q = (r: Row) => (r[mx] >= ax ? 1 : 0) + (r[my] >= ay ? 2 : 0);
  // 气泡：面积和数值成正比，最大 44、最小 6（没有数值或负数时画最小的）
  const zs = mz ? rows.map(r => Math.max(0, r[mz] ?? 0)) : [], zMax = Math.max(0, ...zs), size = (i: number) => (mz ? Math.max(6, Math.sqrt(zMax ? zs[i] / zMax : 0) * 44) : 11);
  const tx = tickFmt(f, w, ds, mx, rows.map(r => r[mx])), ty = tickFmt(f, w, ds, my, rows.map(r => r[my])), st = w.style?.axis;
  // 绘图区位置固定（不用 containLabel），象限名称才能准确放在四个角里，不压住坐标轴
  const g = { left: axisWidth(ty, rows.map(r => r[my])) + 12, right: 28, top: 30, bottom: 48 }, corner = (t: string, pos: object, i: number) => ({ type: 'text', id: `q${i}`, ...pos, silent: true, style: { text: t, fill: C.ink2, font: `11px ${C.font}`, opacity: 0.7 } });
  // 点多时默认不显示名称（满屏文字难读，悬停可看）；style.labels 明确设置时以它为准
  const names = w.style?.labels ?? rows.length <= 30, Z = mz && nameOf(d, mz, ds);
  // 两个平均值写在绘图区上方的一行说明里，不放在线的两端：线端的文字会和附近的点名称叠在一起
  const note = [quad && `虚线为平均：${X} ${f(ax, mx)}${fixed ? `；${ref.label ?? '参考线'}：` : ' · '}${Y} ${f(ay, my)}`, mz && `气泡大小：${Z}`].filter(Boolean).join('；');
  const tipAt = (i: number) => { const r = rows[i]; return tip(r[k], [{ c: colorOf(r), n: X, v: f(r[mx], mx) }, { n: Y, v: f(r[my], my) }, ...(mz ? [{ n: Z, v: f(r[mz], mz) }] : []), ...extraTips(x, r), ...(quad ? [{ n: '象限', v: Q[q(r)][0], muted: true }] : [])]); };
  // 点不贴着边画；都是正数时不为了留边把轴画到负数
  const gapOf = (m: string) => { const [lo, hi] = extent(rows.map(r => r[m])); return [lo >= 0 && lo < (hi - lo) * 0.06 ? 0 : '6%', '6%']; };
  const colorOf = (r: Row) => pin(w, C, r[k]) ?? (quad ? Q[q(r)][1] : C.s[0]);
  // 大气泡画在下面，小的不会被盖住
  const order = rows.map((_, i) => i).sort((a, b) => (mz ? size(b) - size(a) : 0));
  return {
    pickOf: p => (p.componentType === 'series' && p.seriesType === 'scatter' && !rows[order[p.dataIndex]]._other ? hit(k, rows[order[p.dataIndex]][k]) : null),
    nav: { n: rows.length, text: i => plain(tipAt(order[i])) },
    fit: ({ width, height }) => {
      // 四个角上象限名称占的位置（和 corner() 的摆放一致）
      const cw = (t: string) => widest([t], 11), ch = 14, b = height - g.bottom - 6 - ch, plot = { x: g.left, y: g.top, width: width - g.left - g.right, height: height - g.top - g.bottom };
      // 绘图区放不下左右两个象限名称时（手机、窄组件）不显示，象限仍可从平均线和悬停提示看出
      const named = quad && plot.width >= Math.max(cw(Q[2][0]) + cw(Q[3][0]), cw(Q[0][0]) + cw(Q[1][0])) + 32 && plot.height >= ch * 4;
      const corners: Rect[] = named ? [
        { x: g.left + 8, y: g.top + 6, width: cw(Q[2][0]), height: ch }, { x: width - g.right - 8 - cw(Q[3][0]), y: g.top + 6, width: cw(Q[3][0]), height: ch },
        { x: g.left + 8, y: b, width: cw(Q[0][0]), height: ch }, { x: width - g.right - 8 - cw(Q[1][0]), y: b, width: cw(Q[1][0]), height: ch }
      ] : [];
      return {
        ...(note && { title: { textStyle: { width: Math.max(60, plot.width) } } }), ...(quad && { graphic: [0, 1, 2, 3].map(i => ({ id: `q${i}`, invisible: !named })) }),
        series: [{ labelLayout: placeLabel(plot, corners, order.map(i => ({ x: rows[i][mx], y: rows[i][my], size: size(i) }))) }]
      };
    },
    option: {
      legend: { show: false }, grid: { ...g, containLabel: false },
      title: note ? { text: note, left: g.left, top: 8, textStyle: { color: C.ink2, fontSize: 11, fontWeight: 'normal', overflow: 'truncate' } } : undefined,
      tooltip: { trigger: 'item', formatter: (p: any) => (p.componentType !== 'series' || p.seriesType !== 'scatter' ? '' : tipAt(order[p.dataIndex])) },
      xAxis: valAxis(C, tx, { scale: true, boundaryGap: gapOf(mx), ...nearAxis(extent(rows.map(r => r[mx]))), name: X, nameLocation: 'middle', nameGap: 26, nameTextStyle: { color: C.ink2 }, axisLabel: { color: C.ink2, formatter: tx, hideOverlap: true } }),
      yAxis: valAxis(C, ty, { scale: true, boundaryGap: gapOf(my), ...nearAxis(extent(rows.map(r => r[my]))), ...(st?.min != null && { min: st.min }), ...(st?.max != null && { max: st.max }) }),
      graphic: quad ? [corner(Q[2][0], { left: g.left + 8, top: g.top + 6 }, 0), corner(Q[3][0], { right: g.right + 8, top: g.top + 6 }, 1), corner(Q[0][0], { left: g.left + 8, bottom: g.bottom + 6 }, 2), corner(Q[1][0], { right: g.right + 8, bottom: g.bottom + 6 }, 3)] : [],
      series: [{
        type: 'scatter', itemStyle: { borderColor: C.card, borderWidth: 1.5 }, large: rows.length > 2000 && !mz, animation: rows.length <= 500,
        label: { show: names, formatter: (p: any) => clip(p.name, 96, 11), position: 'top', color: C.ink2, fontSize: 11 }, labelLayout: { hideOverlap: true }, emphasis: { scale: 1.2 },
        markLine: quad ? { ...lines({ xAxis: ax }, { yAxis: ay }), lineStyle: { type: [6, 4], width: 1.5, color: C.ink2 } } : undefined,
        data: order.map(i => { const r = rows[i]; return { name: String(r[k]), value: [r[mx], r[my]], symbolSize: size(i), itemStyle: { color: colorOf(r), opacity: op(sel, r[k]) * (mz ? 0.72 : 1) } }; })
      }]
    }
  };
}

/** 热力图：行是维度取值，列是时间或系列。有正有负时用双向色（0 为中性灰，两端对称） */
export function heat(x: ChartInput): ChartSpec {
  const { e, w, d, sel, C, f } = x, ds = e.dsOf(w), k = w.dims![0], m = w.measures![0], s = w.series, g = d.grain, col = s ?? g!, cells = d.rows.filter(r => finite(r[m]));
  if (!cells.length) return nothing();
  const got = new Set(cells.map(r => String(r[k]))), known = e.knownValues(k, ds.id), ys = [...(known ?? []).filter(v => got.has(v)), ...[...got].filter(v => !known?.includes(v))], cols = new Set(cells.map(r => String(r[col])));
  // 列是时间时按区间补齐：没有数据的日 / 周 / 月留一列空白，不跳过；列是系列时只留有数据的
  const xs = s ? [...(d.axis ?? []).filter(v => cols.has(v)), ...[...cols].filter(v => !d.axis?.includes(v))] : d.axis ?? [...cols].sort();
  // 所有值相同时不显示色阶，格子用中间色
  const vals = cells.map(r => r[m] as number), lo = vals.reduce((a, b) => Math.min(a, b)), hi = vals.reduce((a, b) => Math.max(a, b)), same = lo === hi, div = lo < 0 && hi > 0, A = Math.max(-lo, hi), [vmin, vmax] = div ? [-A, A] : same ? [lo - 1, hi + 1] : [lo, hi];
  // 格子里的文字：按格子实际的颜色选对比度更高的那种（深浅主题的色阶方向相反，不能只看数值大小）
  const ramp = div ? C.div : C.heat, ink = (v: number) => readable(mix(ramp, (v - vmin) / (vmax - vmin || 1)), C.ink, C.card);
  // 列名：同一年内省略年份，第一格和换年的那一格写上；同一天的小时、分钟只写时刻
  const one = (n: number) => new Set(xs.map(v => v.slice(0, n))).size === 1, oneYear = !g || one(4), oneDay = !!g && one(10), text = (v: string, i: number) => (!g ? v : oneDay && v.length > 10 ? v.slice(11, 16) : g === 'week' || g === 'day' ? slash(v) : g === 'month' ? (oneYear || (i && xs[i - 1]?.slice(0, 4) === v.slice(0, 4)) ? `${+v.slice(5)}月` : `${v.slice(2, 4)}年${+v.slice(5)}月`) : periodText(v, g, !oneYear));
  const label = new Map(xs.map((v, i) => [v, text(v, i)])), yw = Math.min(widest(ys), 120), vw = widest(cells.slice(0, 2000).map(r => f(r[m], m, 'short')), 10), labels = w.style?.labels !== false, top = 8, legendH = same ? 0 : 36, xi = new Map(xs.map((v, i) => [v, i])), yi = new Map(ys.map((v, i) => [v, i]));
  const tipAt = (r: Row) => { const v = String(r[col]); return tip(`${r[k]} · ${g ? periodTitle(v, g) : v}`, [{ c: mix(ramp, (r[m] - vmin) / (vmax - vmin || 1)), n: nameOf(d, m, ds), v: f(r[m], m) }, ...extraTips(x, r)], g && v === d.partial ? untilText(e, ds) : undefined); };
  return {
    pickOf: p => { const r = cells[p.dataIndex]; return p.componentType === 'series' && r ? hit(k, r[k], m, [{ field: col, value: String(r[col]) }]) : null; },
    nav: { n: cells.length, text: i => plain(tipAt(cells[i])) },
    // 格子大小按尺寸算：高最多 40px、宽最多 120px，从左上角排起，数据少时不会撑满整个组件；
    // 每行至少 18px、每列至少 24px，放不下时出现滚动条（style.scroll=false 时挤在一屏），列的滚动条默认停在最近的时间；
    // 数据标签默认显示，格子放不下数字时自动隐藏；色阶紧跟在格子下方
    fit: ({ width, height }) => {
      const scroll = w.style?.scroll !== false, left = Math.min(yw, width * 0.3) + 16;
      let aw = width - left - 12, ah = height - top - 24 - legendH;
      const zy = scroll && ah / ys.length < 18, zx = scroll && (aw - (zy ? 14 : 0)) / xs.length < 24;
      if (zy) aw -= 14;
      if (zx) ah -= 14;
      const ny = zy ? Math.max(1, Math.floor(ah / 18)) : ys.length, nx = zx ? Math.max(1, Math.floor(aw / 24)) : xs.length, ch = Math.max(1, Math.min(40, ah / ny)), cw = Math.max(1, Math.min(120, aw / nx)), gw = Math.floor(cw * nx), gh = Math.floor(ch * ny);
      // 列名是系列取值时可能很长：先折成最多三行，折不下再省略
      const colName = (v: string) => { const t = label.get(v) ?? v; return g ? t : wrap(t, cw - 4, 3) ?? clip(t, cw - 4); }, more = g ? 0 : Math.max(...xs.map(v => colName(v).split('\n').length)) - 1, xh = 24 + more * 15, h = Math.min(gh, ah - more * 15);
      return {
        grid: { left, top, width: gw, height: h, containLabel: false },
        xAxis: { axisLabel: { formatter: colName, interval: g ? 'auto' : 0 } }, yAxis: { axisLabel: { formatter: (v: string) => clip(v, left - 16), interval: ch >= 12 ? 0 : 'auto' } },
        visualMap: { left: Math.max(0, left - widest([f(vmin, m)])), top: top + h + xh + (zx ? 14 : 0) + 4, bottom: 'auto', itemHeight: Math.min(160, width * 0.35) },
        series: [{ label: { show: labels && cw - 4 >= vw && ch >= 16 } }],
        dataZoom: [
          ...(zy ? scrollbar(C, 'yAxisIndex', 0, ny - 1, { left: left + gw + 6, top, height: h }) : []),
          ...(zx ? scrollbar(C, 'xAxisIndex', g ? xs.length - nx : 0, g ? xs.length - 1 : nx - 1, { left, width: gw, top: top + h + xh }) : [])
        ]
      };
    },
    option: {
      // 格子不做入场动画：数字一出现就是最终状态。动画进行中图表被重设（如切换主题后马上打开看板）时，格子里的数字会停在透明
      animation: false, legend: { show: false }, grid: { top, bottom: 44, left: 8, right: 12, containLabel: true },
      tooltip: { trigger: 'item', formatter: (p: any) => tipAt(cells[p.dataIndex]) },
      xAxis: catAxis(C, xs, { axisLine: { show: false } }), yAxis: catAxis(C, ys, { inverse: true, axisLine: { show: false } }),
      visualMap: { show: !same, min: vmin, max: vmax, calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemWidth: 12, itemHeight: 160, text: [f(vmax, m), f(vmin, m)], textGap: 8, textStyle: { color: C.ink2 }, inRange: { color: ramp } },
      series: [{
        type: 'heatmap', itemStyle: { borderColor: C.card, borderWidth: 2, borderRadius: 2 }, emphasis: { itemStyle: { borderColor: C.ink, borderWidth: 1 } },
        label: { show: labels, fontSize: 10, formatter: (p: any) => f(p.value[2], m, 'short') }, labelLayout: { hideOverlap: true },
        data: cells.map(r => ({ value: [xi.get(String(r[col])), yi.get(String(r[k])), r[m]], label: { color: ink(r[m]) }, itemStyle: { opacity: op(sel, r[k]) * (g && r[col] === d.partial ? 0.6 : 1) } }))
      }]
    }
  };
}
