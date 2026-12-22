import type { Engine } from '@anbi/core';
import type { Got } from './content';
import { breathe, type Job } from './job';
import { colLabel, dimCells, tableOf } from './table';
import { looksFormula } from './xlsx';

/** CSV 单元格：引号转义；以 = + - @ 开头的文本加单引号，防止在 Excel 里被当成公式 */
export function csvCell(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'number') return isFinite(v) ? String(+v.toFixed(6)) : '';
  const s = looksFormula(String(v)) ? `'${v}` : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** 带 BOM 的 UTF-8，Excel 双击打开中文不乱码。数字保留原值，方便再计算 */
export async function csvBlob(e: Engine, g: Got, j?: Job): Promise<Blob> {
  const t = tableOf(e, g.x, g.d, { all: true }), cells = dimCells(t), parts: string[] = ['\ufeff'], line = (xs: unknown[]) => xs.map(csvCell).join(',') + '\r\n';
  // 透视的列名带上列取值，一行表头就能看懂
  let buf = line(t.cols.map(c => (t.groups && c.head ? c.label : colLabel(t, c))));
  for (let i = 0; i < t.rows.length; i++) {
    const r = t.rows[i];
    buf += line(t.cols.map((c, k) => (r._sub && k < t.dims && k >= r._sub ? cells[i][k].text : r[c.key])));
    if (buf.length > 65536) { parts.push(buf); buf = ''; j?.step(i, t.rows.length, '正在写文件'); await breathe(j); }
  }
  if (t.foot) buf += line(t.cols.map((c, i) => (i ? t.foot![c.key] : '总计')));
  return new Blob([...parts, buf], { type: 'text/csv;charset=utf-8' });
}
