// 助手面板里和界面无关的计算：输入 @ 时的候选、回答之后的追问建议、步骤详情的写法。
import { filterText, isTime, rangeText, type Engine, type Filter, type Problem, type Range } from '@anbi/core';
import type { AgentStep } from './agent';

export interface Mention { kind: '组件' | '看板'; id: string; title: string }
/** 光标前正在输入的 @关键词；没有时为 null */
export function mentionAt(text: string, caret: number): { from: number; q: string } | null {
  const m = /(?:^|[\s，。、；：（「」])@([^\s@「」]{0,20})$/.exec(text.slice(0, caret));
  return m ? { from: caret - m[1].length - 1, q: m[1] } : null;
}
/** 候选：当前看板的组件在前，其他看板在后 */
export function mentions(e: Engine, q: string, max = 8): Mention[] {
  const has = (s: string) => s.toLowerCase().includes(q.toLowerCase()), d = e.hasBoard() ? e.board() : null;
  return [
    ...(d?.widgets ?? []).filter(w => !e.types[w.type]?.still && has(w.title)).map(w => ({ kind: '组件' as const, id: w.id, title: w.title })),
    ...e.conf.menu.flatMap(g => g.items).filter(id => id !== e.state.dash && has(e.conf.dashboards[id].title)).map(id => ({ kind: '看板' as const, id, title: e.conf.dashboards[id].title }))
  ].slice(0, max);
}
/** 选中候选后的输入框内容和光标位置 */
export function insertMention(text: string, caret: number, from: number, title: string) {
  const s = `${text.slice(0, from)}「${title}」`;
  return { text: s + text.slice(caret), caret: s.length };
}

/** 空对话时的示例问题：按当前看板的指标、维度和组件生成，换看板就跟着变；只读的人不出现要改看板的 */
export function starters(e: Engine): string[] {
  if (!e.hasBoard()) return e.canEdit ? ['新建一个看板'] : [];
  const ds = e.dataset(), ws = e.board().widgets.filter(w => !e.types[w.type]?.still && e.dsOf(w).id === ds.id), m = ws.find(w => w.measures?.length)?.measures?.[0];
  const dim = ws.find(w => w.dims?.length && !isTime(w.dims[0]) && w.type !== 'detail')?.dims?.[0], part = Object.entries(ds.dims).find(([k, d]) => k !== dim && d.values?.length);
  const chart = ws.find(w => ['trend', 'area', 'bar', 'combo', 'stack', 'pie', 'waterfall'].includes(w.type));
  return [
    m && dim ? `哪个${ds.dims[dim].label}${e.label(m, ds)}最低？` : '',
    part ? `只看${part[1].values![1] ?? part[1].values![0]}` : '',
    chart ? `解读「${chart.title}」` : '',
    ...(e.canEdit ? ['检查一下这个看板', '新建一个看板'] : [])
  ].filter(Boolean);
}

/** 追问建议：看这一轮做了什么，接下来最可能要做什么。最多 3 条 */
export function followUps(e: Engine, steps: AgentStep[]): string[] {
  const ok = steps.filter(s => s.ok), did = (k: string) => ok.some(s => s.name === k), out: string[] = [];
  if (!e.hasBoard()) return out;
  const check = ok.findLast(s => s.name === 'check_dashboard')?.result as { problems: Problem[] } | undefined;
  if (e.canEdit && check?.problems.some(p => p.fix) && ok.at(-1)?.name === 'check_dashboard') out.push('检查并修复');
  if (did('create_dashboard')) out.push('核对数字', ...(e.board().tabs?.length ? [] : ['加一个明细页签']));
  else if (ok.some(s => s.kind === 'edit' && !['undo', 'redo', 'publish_dashboard', 'fix_dashboard', 'create_release'].includes(s.name))) out.push('检查一下这个看板');
  const q = ok.findLast(s => s.name === 'query_data')?.args as { dataset?: string; dims?: string[]; measures: string[] } | undefined;
  if (q && (!q.dataset || q.dataset === e.board().dataset)) {
    const ds = e.dataset(q.dataset), other = Object.keys(ds.dims).find(k => ds.dims[k].values?.length && !q.dims?.includes(k));
    if (other && q.measures[0]) out.push(`哪个${ds.dims[other].label}的${e.label(q.measures[0], ds)}最高？`);
    out.push('看看明细');
  }
  return [...new Set(out)].slice(0, 3);
}

const ARG: Record<string, string> = { measures: '指标', dims: '维度', range: '时间', filters: '筛选', sort: '排序', limit: '条数', q: '关键词', dataset: '数据集', dashboard: '看板', widget: '组件', widgets: '组件', tab: '页签', title: '标题', type: '类型', template: '模板', patch: '改动', controls: '筛选控件', sql: 'SQL' };
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
interface StepDetail { args: [string, string][]; sql?: string; table?: { cols: string[]; rows: string[][]; more: number }; result?: string }
/** 展开一步时看到的：参数用业务名；查出来的数列成小表；SQL 单独列；别的结果给原文 */
export function stepDetail(e: Engine, s: AgentStep): StepDetail {
  const a = s.args ?? {}, res = (s.result && typeof s.result === 'object' ? s.result : {}) as { sql?: unknown; rows?: unknown }, id = typeof a.dataset === 'string' ? a.dataset : undefined;
  const ds = id ? e.conf.datasets[id] : e.hasBoard() ? e.dataset() : undefined, name = (k: string) => (ds ? e.label(k, ds) : k);
  const say = (k: string, v: unknown): string =>
    k === 'range' ? rangeText(v as Range) : k === 'filters' ? filterText(e, v as Filter[], ds)
      : Array.isArray(v) && v.every(x => typeof x === 'string') ? v.map(name).join('、') : typeof v === 'string' ? name(v) : JSON.stringify(v);
  const sql = typeof res.sql === 'string' && res.sql ? res.sql : undefined, rows = Array.isArray(res.rows) && res.rows.length && typeof res.rows[0] === 'object' ? (res.rows as Record<string, unknown>[]) : null;
  const cols = rows ? Object.keys(rows[0]) : [], text = rows || s.result === undefined ? '' : JSON.stringify(s.result, (k, v) => (k === 'sql' ? undefined : v), 1);
  return {
    args: Object.entries(a).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)).map(([k, v]) => [ARG[k] ?? k, cut(say(k, v), 400)]),
    ...(sql && { sql }),
    ...(rows && { table: { cols: cols.map(name), rows: rows.slice(0, 10).map(r => cols.map(c => (r[c] == null ? '—' : typeof r[c] === 'number' && ds?.measures[c] ? e.fmt(r[c], c, undefined, ds) : String(r[c])))), more: Math.max(0, rows.length - 10) } }),
    ...(text && text !== '{}' && { result: cut(text, 3000) })
  };
}
