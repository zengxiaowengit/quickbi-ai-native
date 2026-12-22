// 看板检查：逐个运行组件，找出错误、没有数据、图表选择和排版上的问题。人在编辑器里点“检查”和 AI 搭完看板后自查用的是同一份结果。
import type { Engine } from './engine';
import { areaWidgets, layoutRects } from './layout';
import type { WidgetDef } from './types';
import { isTime } from './validate';
import { hasData } from './widgets';

/** error 要修；warn 建议修；tip 供参考 */
export interface Problem { level: 'error' | 'warn' | 'tip'; text: string; widget?: string; tab?: string }
export interface BoardCheck {
  ok: boolean;
  problems: Problem[];
  widgets: { id: string; type: string; title: string; ok: boolean; rows?: number; sample?: unknown[]; sql?: string }[];
}

export async function checkBoard(e: Engine, brief: (r: Record<string, unknown>) => unknown = r => r): Promise<BoardCheck> {
  const d = e.board(), problems: Problem[] = [], widgets: BoardCheck['widgets'] = [];
  const add = (level: Problem['level'], text: string, w?: WidgetDef) => problems.push({ level, text: w ? `「${w.title}」${text}` : text, ...(w && { widget: w.id, ...(w.tab && { tab: w.tab }) }) });
  await Promise.all(d.widgets.map(async (w, i) => {
    try {
      const x = await e.widgetData(w), n = x.total ?? x.rows.length;
      if (!hasData(x) && !e.types[w.type].still) add('warn', '当前条件下没有数据', w);
      if (['bar', 'stack'].includes(w.type) && !w.top && !w.series && !isTime(w.dims?.[0]) && x.rows.length > 30) add('warn', `有 ${x.rows.length} 个类别，太挤；建议设置 top 或改用排行榜 rank`, w);
      if (w.type === 'pie' && x.rows.length > 6) add('tip', '超过 6 项，其余会合并成“其他”', w);
      x.notes?.forEach(t => add('warn', t, w));
      widgets[i] = { id: w.id, type: w.type, title: w.title, ok: true, rows: n, sample: x.rows.slice(0, 3).map(brief), sql: x.sql.replace(/\s+/g, ' ').slice(0, 300) };
    } catch (err) {
      add('error', `取数失败：${(err as Error).message}`, w);
      widgets[i] = { id: w.id, type: w.type, title: w.title, ok: false };
    }
  }));
  for (const t of [null, ...(d.tabs ?? []).map(x => x.id)]) {
    const rs = [...layoutRects(areaWidgets(d, t), e.types, d.canvas).values()], where = t ? `页签「${d.tabs!.find(x => x.id === t)!.title}」` : '';
    if (t && !rs.length) { add('warn', `${where}里还没有组件`); continue; }
    // 每个组件所在的横条，右边有没有空着一截
    const gaps = rs.filter(r => r.x + r.w < 12 && !rs.some(o => o !== r && o.x >= r.x + r.w && o.y < r.y + r.h && r.y < o.y + o.h));
    if (gaps.length && d.canvas !== 'free') add('tip', `${where}有 ${gaps.length} 处右边留空，可以用 auto_layout 重新排版，或把同一行的宽度调到合计 12`);
  }
  if (!d.widgets.length) add('warn', '看板还没有组件，用 add_widget 添加');
  const order = { error: 0, warn: 1, tip: 2 };
  return { ok: !problems.some(p => p.level === 'error'), problems: problems.sort((a, b) => order[a.level] - order[b.level]), widgets };
}
