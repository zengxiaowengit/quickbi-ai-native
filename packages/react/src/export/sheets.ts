// 把组件的数据变成 Excel 工作表：数字是真数字（按原值，单位写在表头）、日期是真日期，交叉表的多级表头和行头合并，小计和合计加粗。
import type { Col, Dataset, Engine, Row, WidgetDef } from '@anbi/core';
import { asOf, boardConditions, count, joinNotes, scopeText, stamp, titleOf, widgetConditions, type Got } from './content';
import { setsOf } from '../data';
import type { Job } from './job';
import { colLabel, dimCells, isNum, tableOf, timeKind, type Table } from './table';
import { cellRef, colName, dateSerial, looksFormula, sheetNames, Styles, type XBook, type XCell, type XRow, type XSheet, type XStyle } from './xlsx';

const HEAD: XStyle = { bold: true, fill: 'E9EFFE', line: '9DB8F5', wrap: true }, SUB = 'F3F6FB', TOTAL = 'E8ECF3';
const DATE_FMT: Record<string, string> = { minute: 'yyyy-mm-dd hh:mm', hour: 'yyyy-mm-dd hh:mm', day: 'yyyy-mm-dd', week: 'yyyy-mm-dd', month: 'yyyy-mm' };
const TONES = { good: ['08703A', 'E3F4EA'], warn: ['8F5200', 'FDF1DC'], bad: ['C0282A', 'FCE8E8'] } as const;

const isPct = (ds: Dataset, m?: string) => !!m && ds.measures[m]?.format === 'percent';
/** 百分比指标的同比、环比是相差几个百分点，换成 1.2 这样的数，不然会被看成涨了 1.2% */
const isPp = (ds: Dataset, c: Col, r?: Row) => !!c.diff && isPct(ds, c.self ? r?.m : c.m);

/** 数字格式：按原值写，不换算成万、亿；小数位跟着组件的设置和指标定义 */
function numFmt(e: Engine, w: WidgetDef, c: Col, r?: Row): string {
  const ds = e.dsOf(w), m = c.self ? (r?.m as string | undefined) : c.m, own = m ? w.style?.formats?.[m]?.decimals : undefined;
  if (c.rank) return '0';
  if (c.diff) return isPp(ds, c, r) ? '0.00' : '0.0%';
  if (c.pct) return '0.0%';
  if (isPct(ds, m)) return `0.${'0'.repeat(Math.max(1, own ?? 2))}%`;
  const d = own ?? (m ? ds.measures[m]?.decimals : undefined) ?? 2;
  return d ? `#,##0.${'0'.repeat(d)}` : '#,##0';
}
/** 表头：带上单位 */
function headText(e: Engine, w: WidgetDef, t: Table, c: Col): string {
  const ds = e.dsOf(w), l = colLabel(t, c);
  if (timeKind(e, w, c) === 'week') return `${l}（周一的日期）`;
  if (c.self || c.pct || c.rank || !isNum(c)) return l;
  if (c.diff) return isPp(ds, c) ? `${l}（百分点）` : l;
  const u = c.m ? ds.measures[c.m]?.unit : '';
  return u && !isPct(ds, c.m) && !l.includes(`（${u}）`) ? `${l}（${u}）` : l;
}
/** 大致占几个字符宽：中文算两个 */
const wide = (s: string) => { let n = 0; for (const ch of s) n += ch.charCodeAt(0) > 0x2e7f ? 2 : 1; return n; };

/** 组件 → 工作表。每行用到时才生成，几万行不会先占一遍内存 */
function sheetOf(e: Engine, g: Got, name: string, styles: Styles): XSheet {
  const { x: w } = g, ds = e.dsOf(w), t = tableOf(e, g, { all: true }), two = !!t.groups?.length, hr = two ? 2 : 1;
  // 指标卡、漏斗图一行一个指标，单位各不相同，单独放一列
  const unitAt = t.cols.some(c => c.self) ? 1 : -1, units = (r: Row) => { const m = ds.measures[r.m]; return m?.format === 'percent' ? '%' : m?.unit ?? ''; };
  const cells = dimCells(t), kinds = t.cols.map(c => timeKind(e, w, c)), num = t.cols.map(isNum);
  const put = <T>(xs: T[], v: T) => (unitAt < 0 ? xs : [...xs.slice(0, unitAt), v, ...xs.slice(unitAt)]);
  /** 每列、每种行（普通、小计、合计）的样式编号先算好；一行一个指标的列按指标算 */
  const memo = new Map<string, number>(), style = (i: number, r: Row, k: '' | 'sub' | 'foot', quote: boolean) => {
    const c = t.cols[i], key = `${i}|${k}|${quote ? 1 : 0}|${c.self ? r.m : ''}`;
    let id = memo.get(key);
    if (id == null) memo.set(key, id = styles.id({ ...(num[i] && { num: numFmt(e, w, c, r), align: 'right' }), ...(kinds[i] && DATE_FMT[kinds[i]!] && !k && { num: DATE_FMT[kinds[i]!], align: 'left' }), ...(i < t.dims && !k && { top: true }), ...(k && { bold: true, fill: k === 'sub' ? SUB : TOTAL }), ...(quote && { quote }) }));
    return id;
  };
  const value = (i: number, r: Row, k: '' | 'sub' | 'foot'): XCell => {
    const c = t.cols[i], v = r[c.key];
    if (num[i]) { const n = typeof v === 'number' && isFinite(v) ? (isPp(ds, c, r) ? v * 100 : v) : null; return [n == null ? null : +n.toPrecision(15), style(i, r, k, false)]; }
    const day = kinds[i] ? dateSerial(kinds[i] === 'year' ? null : v) : null, s = v == null ? '' : typeof v === 'number' ? v : String(v), quote = typeof s === 'string' && looksFormula(s);
    return [day ?? s, style(i, r, k, quote)];
  };
  const head = styles.id(HEAD), headNum = styles.id({ ...HEAD, align: 'right' }), headMid = styles.id({ ...HEAD, align: 'center', line: 'C9D6F5' }), unitStyle = styles.id({ color: '5F6672' });
  const group = new Map(t.groups?.map(x => [x.from, x.label])), pick = (i: number) => (num[i] ? headNum : head);
  const heads: XRow[] = [
    ...(two ? [{ h: 20, cells: t.cols.map((c, i): XCell => (i < t.dims ? [headText(e, w, t, c), head] : [group.get(i) ?? null, headMid])) }] : []),
    // 上下合并的行头，两格都写上文字：筛选按钮在下面那一格
    { h: 20, cells: put(t.cols.map((c, i): XCell => [headText(e, w, t, c), pick(i)]), ['单位', head]) }
  ];
  const total = t.rows.length, foot = t.foot, colAt = (i: number) => (unitAt >= 0 && i >= unitAt ? i + 1 : i);
  const row = (i: number): XRow => {
    if (i < hr) return heads[i];
    const r = i - hr < total ? t.rows[i - hr] : foot!, k = r === foot ? 'foot' : r._sub ? 'sub' : '';
    const cs = t.cols.map((_, j): XCell => {
      if (k === 'foot' && j < Math.max(1, t.dims)) return [j ? null : '总计', style(j, r, k, false)];
      if (k === 'sub' && j >= (r._sub as number) && j < t.dims) return [cells[i - hr][j].text, style(j, r, k, false)];
      return value(j, r, k);
    });
    // 小计下面的行可以收起。小计自己在上一层
    const level = k === 'foot' ? 0 : r._sub ? (r._sub as number) - 1 : r._path ? t.dims - 1 : 0;
    return { cells: put(cs, [units(r), unitStyle]), ...(level && { level: Math.min(7, level) }) };
  };
  const merges: string[] = [];
  if (two) {
    for (let j = 0; j < t.dims; j++) merges.push(`${cellRef(0, j)}:${cellRef(1, j)}`);
    for (const x of t.groups!) if (x.n > 1) merges.push(`${cellRef(0, x.from)}:${cellRef(0, x.from + x.n - 1)}`);
  }
  // 合并的行头每一格仍写着自己的值（只是看不见），按它筛选时每一行都能筛到
  cells.forEach((xs, i) => xs.forEach((c, j) => { if (c.n > 1) merges.push(`${cellRef(hr + i, j)}:${cellRef(hr + i + c.n - 1, j)}`); }));
  const widths = put(t.cols.map((c, i) => {
    let n = wide(headText(e, w, t, c)) + 3;
    const f = (v: number, r: Row) => { const s = numFmt(e, w, c, r), dec = s.match(/\.(0+)/)?.[1].length ?? 0; return s.endsWith('%') ? (v * 100).toFixed(dec).length + 1 : Math.round(Math.abs(v)).toString().length * (s[0] === '#' ? 1.34 : 1) + dec + 2; };
    const see = (r: Row | null) => { const v = r?.[c.key]; if (v == null) return; n = Math.max(n, typeof v === 'number' ? f(v, r!) : wide(String(v))); };
    const step = Math.max(1, Math.floor(total / 800));
    for (let k = 0; k < total; k += step) see(t.rows[k]);
    see(foot);
    if (kinds[i] === 'hour' || kinds[i] === 'minute') n = Math.max(n, 17);
    return Math.min(46, Math.max(9, Math.ceil(n) + 2));
  }), 8);
  const rules: NonNullable<XSheet['rules']> = [];
  if (total) for (const r of w.style?.rules ?? []) t.cols.forEach((c, i) => {
    if (c.ref !== r.m || !num[i]) return;
    const [color, fill] = TONES[r.tone];
    rules.push({ ref: `${cellRef(hr, colAt(i))}:${cellRef(hr + total - 1, colAt(i))}`, op: r.op, value: isPp(ds, c) ? +(r.value * 100).toPrecision(12) : r.value, dxf: styles.tone(color, fill) });
  });
  const freeze = w.freeze ?? t.dims;
  return {
    name, widths, count: hr + total + (foot ? 1 : 0), row, merges, repeat: hr, rules,
    freeze: { rows: hr, cols: Math.min(freeze, 4, t.cols.length - 1) },
    ...(total && { filter: `A${hr}:${colName(widths.length - 1)}${hr + total}` })
  };
}

/** 每个工作表的说明：没导全、口径提示、哪些条件不起作用 */
export function notesOf(e: Engine, g: Got, cut = (n: string) => `只导出了前 ${n} 行`): string {
  if (g.error) return `没有导出：${g.error}`;
  const t = e.types[g.w.type], c = t?.still ? null : e.conditions(g.x);
  return joinNotes([
    g.total && `共 ${count(g.total)} 行，${cut(count(g.d.rows.length))}`, t?.still && g.x.type === 'web' && g.x.url, ...(g.d.notes ?? []),
    c?.skipped.length && `不受「${c.skipped.join('、')}」影响`, g.d.partial && `${g.d.partial} 还没过完`, g.w.style?.note
  ]);
}

/** 第一个工作表：这份文件是什么、按什么条件、谁在什么时候导的 */
function cover(e: Engine, items: { g: Got; tab: string; sheet: string }[], tabs: { title: string; conds: [string, string][] }[], scope: string, now: Date, styles: Styles): XSheet {
  const b = e.board(), ids = setsOf(e), rows: XRow[] = [], merges: string[] = [], links: XSheet['links'] = [], W = 6;
  const big = styles.id({ bold: true, size: 16 }), key = styles.id({ color: '5F6672', top: true }), val = styles.id({ wrap: true, top: true }), cap = styles.id({ bold: true, size: 11 }), th = styles.id(HEAD), td = styles.id({ wrap: true, top: true, line: 'EEF0F2' }), link = styles.id({ color: '2F64E8', top: true, line: 'EEF0F2' }), n = styles.id({ num: '#,##0', align: 'right', top: true, line: 'EEF0F2' });
  /** 按宽度估算换几行，合并的单元格 Excel 不会自动调行高 */
  const high = (parts: [string, number][]) => Math.max(1, ...parts.map(([s, w]) => s.split('\n').reduce((k, l) => k + Math.max(1, Math.ceil(wide(l) / (w * 0.95))), 0))) * 15 + 4;
  const line = (k: string, v: string) => { const r = rows.length; merges.push(`${cellRef(r, 1)}:${cellRef(r, W - 1)}`); rows.push({ h: high([[v, 110]]), cells: [[k, key], [v, val]] }); };
  const caption = (s: string) => { rows.push({ cells: [] }, { h: 22, cells: [[s, cap]] }); };
  merges.push(`A1:${colName(W - 1)}1`);
  rows.push({ h: 30, cells: [[b.title, big]] });
  if (b.desc) line('说明', b.desc);
  line('数据截至', ids.length > 1 ? ids.map(id => `${e.dataset(id).title}：${asOf(e, id)}`).join('；') : asOf(e, ids[0] ?? b.dataset));
  line('数据范围', scope);
  line('导出人', e.user.name);
  line('导出时间', stamp(now));
  for (const t of tabs) { caption(t.title ? `查询条件 · ${t.title}` : '查询条件'); t.conds.forEach(([k, v]) => line(k, v)); }
  caption('这份文件里有');
  rows.push({ h: 20, cells: ['工作表', '页签', '类型', '行数', '实际条件', '说明'].map((s, i): XCell => [s, i === 3 ? styles.id({ ...HEAD, align: 'right' }) : th]) });
  for (const { g, tab, sheet } of items) {
    const still = !!e.types[g.w.type]?.still, cond = still || g.error ? '' : widgetConditions(e, g.w), text = notesOf(e, g);
    if (sheet) links.push({ ref: cellRef(rows.length, 0), to: sheet });
    rows.push({ h: high([[sheet || titleOf(e, g.w), 28], [cond, 44], [text, 44]]), cells: [[sheet || titleOf(e, g.w), sheet ? link : td], [tab, td], [e.types[g.w.type]?.label ?? g.w.type, td], [sheet ? g.d.rows.filter(r => !r._sub).length : null, n], [cond, td], [text, td]] });
  }
  // 用到的指标口径
  const seen = new Map<string, [string, string, string]>();
  for (const { g, sheet } of items) if (sheet) { const ds = e.dsOf(g.x); for (const k of [...(g.x.measures ?? []), ...(g.x.tips ?? [])]) { const m = ds.measures[k]; if (m && (m.desc || m.unit) && !seen.has(`${ds.id}.${k}`)) seen.set(`${ds.id}.${k}`, [m.label, m.format === 'percent' ? '%' : m.unit ?? '', m.desc ?? '']); } }
  if (seen.size) {
    caption('指标口径');
    merges.push(`${cellRef(rows.length, 2)}:${cellRef(rows.length, W - 1)}`);
    rows.push({ h: 20, cells: ['指标', '单位', '口径', '', '', ''].map((s): XCell => [s, th]) });
    for (const [a, u, s] of seen.values()) { merges.push(`${cellRef(rows.length, 2)}:${cellRef(rows.length, W - 1)}`); rows.push({ h: high([[s, 98]]), cells: [[a, td], [u, td], [s, td], ['', td], ['', td], ['', td]] }); }
  }
  return { name: '说明', widths: [28, 14, 14, 11, 44, 44], count: rows.length, row: i => rows[i], merges, links, plain: true };
}

/**
 * 组件的数据 → 一个 Excel 文件。items 是要导出的组件和它所在的页签；没有数据的（文字、网页、出错的）只列在第一页。
 * one：只导出一个组件，打开时直接停在数据上。
 */
export async function bookOf(e: Engine, items: { g: Got; tab: string; title?: string }[], tabs: (string | null)[], now: Date, o: { one?: boolean; job?: Job } = {}): Promise<XBook> {
  const styles = new Styles(), has = items.filter(x => !x.g.error && !e.types[x.g.w.type]?.still), names = sheetNames(['说明', ...has.map(x => x.title ?? titleOf(e, x.g.w))]).slice(1), of = new Map(has.map((x, i) => [x, names[i]]));
  const scope = await scopeText(e, setsOf(e), o.job), title = (t: string | null) => (t == null ? '' : e.board().tabs?.find(x => x.id === t)?.title ?? '');
  const first = cover(e, items.map(x => ({ ...x, sheet: of.get(x) ?? '' })), tabs.map(t => ({ title: title(t), conds: boardConditions(e, t) })).filter(t => t.conds.length), scope, now, styles);
  return { title: e.board().title, author: e.user.name, now, styles, sheets: [first, ...has.map(x => sheetOf(e, x.g, of.get(x)!, styles))], active: o.one && has.length ? 1 : 0 };
}
