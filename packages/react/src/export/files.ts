// 导出成数据文件：一个组件的 xlsx / csv，整张看板的 xlsx。
import type { Engine, ExportResult, RowsQuery, WidgetDef } from '@anbi/core';
import type { Download } from '../exporter';
import { count, fileName, load, loadAll, sections, titleOf, type Got } from './content';
import { csvBlob } from './csv';
import type { Job } from './job';
import { bookOf } from './sheets';
import { writeXlsx } from './xlsx';

interface Out { dl: Download; job?: Job }
/** 一次最多导出多少行。Excel 一张表放得下 1048576 行，要给表头和合计留位置 */
export const limitOf = (e: Engine) => Math.max(1, Math.min(1_000_000, Math.floor(e.settings.exportLimit ?? 50_000)));
const rowsOf = (gs: Got[]) => gs.reduce((n, g) => n + g.d.rows.filter(r => !r._sub).length, 0);
const cutNote = (g: Got, name = '') => (g.total ? `${name}共 ${count(g.total)} 行，一次最多导出 ${count(g.d.rows.length)} 行，文件里是前 ${count(g.d.rows.length)} 行。要全部的话，缩小时间范围或加上条件分几次导` : '');

export async function saveWidget(e: Engine, w: WidgetDef, format: 'xlsx' | 'csv', o: Out, rows?: RowsQuery): Promise<ExportResult> {
  const g = await load(e, w, limitOf(e), { job: o.job, rows }), now = new Date(), file = fileName(titleOf(e, g.w), format, now), tab = e.board().tabs?.find(t => t.id === w.tab);
  // 页签有自己的条件时，第一页连同页签的条件一起写上
  const blob = format === 'csv' ? await csvBlob(e, g, o.job) : await writeXlsx(await bookOf(e, [{ g, tab: tab?.title ?? '' }], tab ? [null, tab.id] : [null], now, { one: true, job: o.job }), { job: o.job });
  await o.dl(file, blob);
  const note = cutNote(g);
  return { file, rows: rowsOf([g]), ...(note && { note }) };
}

export async function saveBook(e: Engine, o: Out & { job: Job }): Promise<ExportResult> {
  const now = new Date(), title = e.board().title, all = sections(e), items = all.flatMap(s => s.widgets.map(x => ({ w: x.w, tab: s.title }))), max = limitOf(e);
  const got = await loadAll(e, items.map(x => x.w), () => max, o.job);
  const book = await bookOf(e, items.map((x, i) => ({ g: got[i], tab: x.tab })), [null, ...all.filter(s => s.tab).map(s => s.tab)], now, { job: o.job });
  const file = fileName(title, 'xlsx', now);
  await o.dl(file, await writeXlsx(book, { job: o.job }));
  const bad = got.filter(g => g.error), cut = got.filter(g => g.total);
  const note = [bad.length && `「${bad.slice(0, 3).map(g => titleOf(e, g.w)).join('」「')}」${bad.length > 3 ? `等 ${bad.length} 个组件` : ''}没有导出，原因写在第一页`, cut.length === 1 ? cutNote(cut[0], `「${titleOf(e, cut[0].w)}」`) : cut.length && `有 ${cut.length} 个组件超过 ${count(max)} 行没导全，第一页写明了各导出多少`].filter(Boolean).join('；');
  return { file, rows: rowsOf(got), ...(note && { note }) };
}
