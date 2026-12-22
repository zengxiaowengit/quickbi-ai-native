// 血缘：哪张表的哪个字段 → 哪个数据集（谁负责）→ 哪些看板的哪些图在用。
// ANBI 只如实列出自己这一段，给人、AI 和中台查“改这张表会影响谁”；跨系统的血缘和影响评估由中台做。
import { boardControls, controlLabel } from './controls';
import { expandMeasures } from './measure';
import { checkSql, tablesOf } from './sql-check';
import type { BIConfig, Control, Dashboard, Dataset, Filter, WidgetDef } from './types';
import { isTime } from './validate';

interface LineageField { /** 库表里的列名；SQL 数据集里确定不了时为 null，只能到表这一级 */ column: string | null; key: string; label: string; /** date、time 是数据集的日期列、时间列 */ kind: 'dim' | 'measure' | 'date' | 'time' }
interface LineageWidget { id: string; title: string; type: string; /** 用到的数据集字段 key */ fields: string[] }
interface LineageBoard { id: string; title: string; /** 已发布的内容在用；false 表示只有草稿在用 */ published: boolean; widgets: LineageWidget[]; /** 查询条件 */ controls: { id: string; label: string; fields: string[] }[] }
interface LineageDataset { id: string; title: string; owner: string | null; /** column 字段都能对到列；table 有字段只能确定到表 */ level: 'column' | 'table'; fields: LineageField[]; boards: LineageBoard[] }
/** 结构固定；以后有不兼容的改动时 version 加一 */
export interface Lineage { version: 1; tables: { table: string; datasets: LineageDataset[] }[] }
export interface LineageQuery { table?: string; column?: string; dataset?: string }

/** 一个组件用到的字段（公式指标展开到基础指标） */
export function widgetFields(w: WidgetDef, ds: Dataset): string[] {
  const out = new Set<string>(), add = (ks?: (string | undefined)[]) => ks?.forEach(k => k && out.add(k)), filter = (f: Filter) => add([f.field, ...(f.levels ?? [])]);
  const text = [...(w.text ?? '').matchAll(/\{\{\s*([A-Za-z_]\w*)/g)].map(m => m[1]).filter(k => ds.measures[k]);
  const ms = [...(w.measures ?? []), ...(w.tips ?? []), w.target, ...(w.variants ?? []).flatMap(v => v.measures ?? []), ...text].filter((k): k is string => !!k);
  add([...(w.dims ?? []), w.series, w.cols, ...(w.drill ?? []), ...(w.variants ?? []).flatMap(v => v.dims ?? []), ...expandMeasures(ds, ms)]);
  w.filters?.forEach(filter);
  return [...out];
}
/** 一个查询条件落到某个数据集上用到的字段 */
export function controlFields(c: Control, d: Dashboard, ds: Dataset): string[] {
  const own = [c.field, ...(c.levels ?? [])].filter((k): k is string => !!k);
  if (d.dataset === ds.id) return own;
  const m = c.map?.[ds.id];
  return m ? [m] : m === null ? [] : own.filter(k => ds.dims[k] || ds.measures[k]);
}

export function lineage(conf: BIConfig, q: LineageQuery = {}): Lineage {
  const tables = new Map<string, LineageDataset[]>(), same = (a: string, b: string) => a.toLowerCase().replace(/^default_catalog\./, '') === b.toLowerCase().replace(/^default_catalog\./, '');
  for (const ds of Object.values(conf.datasets)) {
    if (q.dataset && ds.id !== q.dataset) continue;
    let from: ReturnType<typeof checkSql>['from'] = {};
    if (ds.sql) try { from = checkSql(ds.sql).from; } catch { /* 保存时检查过；万一不合规就只到表 */ }
    const all: (Omit<LineageField, 'column'> & { col: string })[] = [
      { col: ds.dateField, key: 'date', label: '日期', kind: 'date' }, ...(ds.timeField ? [{ col: ds.timeField, key: 'time', label: '时间', kind: 'time' as const }] : []),
      ...Object.entries(ds.dims).map(([key, d]) => ({ col: d.column ?? key, key, label: d.label, kind: 'dim' as const })),
      ...Object.entries(ds.measures).filter(([, m]) => !m.ratio && !m.expr).map(([key, m]) => ({ col: m.column ?? key, key, label: m.label, kind: 'measure' as const }))
    ];
    for (const table of tablesOf(ds)) {
      if (q.table && !same(q.table, table)) continue;
      const fields = all.flatMap(({ col, ...f }): LineageField[] => {
        if (ds.table) return [{ column: col, ...f }];
        const s = Object.entries(from).find(([n]) => n.toLowerCase() === col.toLowerCase())?.[1];
        // 能确定来自别的表的，不算在这张表头上
        return s ? (s.table === table ? [{ column: s.column, ...f }] : []) : [{ column: null, ...f }];
      }).filter(f => !q.column || f.column == null || f.column.toLowerCase() === q.column.toLowerCase());
      if (q.column && !fields.length) continue;
      const keys = new Set(fields.map(f => f.key)), every = fields.some(f => f.kind === 'date' || f.kind === 'time');
      const boards = [...new Set([...Object.keys(conf.dashboards), ...Object.keys(conf.published)])].flatMap(id => boardOf(conf, id, ds, k => expandMeasures(ds, [k]).some(x => keys.has(x)), every || !q.column));
      const item: LineageDataset = { id: ds.id, title: ds.title, owner: ds.owner ?? null, level: fields.some(f => f.column == null) ? 'table' : 'column', fields, boards };
      tables.set(table, [...(tables.get(table) ?? []), item]);
    }
  }
  return { version: 1, tables: [...tables].sort(([a], [b]) => (a < b ? -1 : 1)).map(([table, datasets]) => ({ table, datasets })) };
}
/** 看板里哪些图、哪些条件用到了这个数据集的这些字段，公式里用到的也算，公式指标自己也列出来。every：日期列变了，用这个数据集的图都受影响 */
function boardOf(conf: BIConfig, id: string, ds: Dataset, use: (k: string) => boolean, every: boolean): LineageBoard[] {
  const live = conf.published[id], draft = conf.dashboards[id], widgets = new Map<string, LineageWidget>(), controls = new Map<string, LineageBoard['controls'][number]>();
  let published = false, main = false;
  for (const d of [draft, live]) if (d) {
    // 默认数据集是它的，还没放图也算在用
    if (every && d.dataset === ds.id) { main = true; if (d === live) published = true; }
    for (const w of d.widgets) {
      if ((w.dataset ?? d.dataset) !== ds.id || w.type === 'web') continue;
      const all = widgetFields(w, ds), fields = all.filter(k => use(k) || (every && isTime(k)));
      if (!fields.length && !(every && (all.length || w.type !== 'text'))) continue;
      widgets.set(w.id, { id: w.id, title: w.title, type: w.type, fields: [...new Set([...(widgets.get(w.id)?.fields ?? []), ...fields])] });
      if (d === live) published = true;
    }
    for (const c of boardControls(d, ['date'], conf.datasets[d.dataset])) {
      const fields = controlFields(c, d, ds).filter(use);
      if (!fields.length || (!d.widgets.some(w => (w.dataset ?? d.dataset) === ds.id))) continue;
      controls.set(c.id, { id: c.id, label: controlLabel(c, conf.datasets[d.dataset]), fields });
      if (d === live) published = true;
    }
  }
  return main || widgets.size || controls.size ? [{ id, title: (live ?? draft).title, published, widgets: [...widgets.values()], controls: [...controls.values()] }] : [];
}
