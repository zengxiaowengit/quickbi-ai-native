// 导出：CSV 数据和 PNG 图片。下载方式可由接入方替换（例如在 Claude 工件里用 downloads 能力）。
import type { Col, Engine, Host, Row, WidgetDef } from '@anbi/core';
import { chartInstances } from './widgets/EChart';
import { readColors } from './theme';

export type Download = (filename: string, blob: Blob) => Promise<void>;

export const browserDownload: Download = async (filename, blob) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

/** CSV 单元格：引号转义；以 = + - @ 开头的文本加引号前缀，防止在 Excel 里被当成公式 */
const csvCell = (v: unknown) => {
  if (v == null) return '';
  if (typeof v === 'number') return String(+v.toFixed(6));
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const stamp = () => new Date().toISOString().slice(0, 10).replace(/-/g, '');

export function createHost(e: Engine, o: { toast(m: string): void; download?: Download; root?: Element | null }): Host {
  const dl = o.download ?? browserDownload;
  return {
    async save(w: WidgetDef, format) {
      const name = `${w.title}-${stamp()}`.replace(/[\\/:*?"<>|]/g, '_');
      if (format === 'png') {
        const ch = chartInstances.get(w.id);
        if (!ch) throw new Error('这个组件不是图表，请导出 CSV');
        const url = ch.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: readColors(o.root ?? null).card });
        return dl(name + '.png', await (await fetch(url)).blob());
      }
      let cols: Col[], rows: Row[];
      const x = e.eff(w);
      if (w.type === 'detail') {
        const ds = e.dataset(), r = await e.source.detail({ dataset: ds.id, range: e.state.range, filters: e.filtersFor(w), dims: x.dims!, measures: x.measures!, sort: e.vs(w.id).sort, offset: 0, limit: 50_000 });
        cols = [...(ds.rowKey ? [{ key: ds.rowKey.field, label: ds.rowKey.label }] : []), ...x.dims!.map(k => ({ key: k, label: e.label(k) })), ...x.measures!.map(k => ({ key: k, label: e.label(k) }))];
        rows = r.rows;
        if (r.total > 50_000) o.toast(`共 ${r.total} 条，已导出前 50000 条`);
      } else {
        const d = await e.widgetData(w);
        cols = d.cols;
        rows = d.foot ? [...d.rows, { ...d.foot, [cols[0].key]: '总计' }] : d.rows;
      }
      const csv = [cols.map(c => csvCell(c.label)), ...rows.map(r => cols.map(c => csvCell(r[c.key])))].map(l => l.join(',')).join('\r\n');
      return dl(name + '.csv', new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    },
    async saveBoard() { throw new Error('还不支持导出整个看板'); }
  };
}
