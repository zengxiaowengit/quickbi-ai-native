// 命令给模型用时的样子：页面助手和 MCP 共用。
//   清单：常用命令各是一个工具，用得少的合成一个 run_command，清单短一半，模型也不容易选错
//   结果：一组同样字段的行写成 { cols, rows: [[…]] }，字段名只出现一次；太长时截掉多余的行，并说明怎么取剩下的
//   报错：原因后面接上下一步怎么做，模型不用猜
import { LEVEL_NAME } from './commands';
import type { Engine, Tool } from './engine';
import type { Schema } from './schema';
import { fail } from './util';

/** 一个工具结果最多这么多字符，约 8 千 token */
const MAX_RESULT = 24_000;
/** 查数的 SQL 只是给人看依据，留个开头就够 */
const MAX_SQL = 400;

/** 各命令的结果太长时，剩下的怎么取 */
const MORE: Record<string, string> = {
  query_data: '减少维度、加 filters 或用 limit 只取前几名',
  query_detail: '用 offset 接着往后取，或加 filters',
  get_widget_data: '用 query_data 带上更小的范围查',
  get_state: '用 widgets 只要其中几个组件',
  list_dashboards: '用 q 按关键词找',
  describe_data: '某个维度的全部取值用 query_data 按它查',
  describe_widget: '一次少查几种类型',
  check_dashboard: '先用 fix_dashboard 改掉能自动改的再查'
};

type Obj = Record<string, unknown>;
const flat = (v: unknown) => v == null || typeof v !== 'object';
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** 几行以上、每个值都是数字或文字的数组写成表格 */
function table(v: unknown): unknown {
  if (Array.isArray(v)) {
    if (v.length < 4 || !v.every(x => isObj(x) && Object.values(x).every(flat))) return v.map(table);
    const cols = [...new Set(v.flatMap(x => Object.keys(x)))];
    return { cols, rows: v.map(x => cols.map(k => (x as Obj)[k] ?? null)) };
  }
  if (!isObj(v)) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'sql' && typeof x === 'string' ? x.replace(/\s+/g, ' ').slice(0, MAX_SQL) + (x.length > MAX_SQL ? '…' : '') : table(x)]));
}
/** 结果里最占地方的一组行 */
function biggest(v: unknown, best: { list: unknown[]; size: number } = { list: [], size: 0 }) {
  if (Array.isArray(v)) { const size = JSON.stringify(v).length; if (v.length > 5 && size > best.size) { best.list = v; best.size = size; } }
  if (v && typeof v === 'object') for (const x of Object.values(v)) biggest(x, best);
  return best;
}

export function forModel(name: string, result: unknown, max = MAX_RESULT): string {
  const v = table(result ?? { ok: true });
  let text = JSON.stringify(v);
  if (text.length <= max || !isObj(v)) return text.length <= max ? text : JSON.stringify({ truncated: `结果太长，只给了开头。${MORE[name] ?? '缩小范围再查'}`, head: text.slice(0, max) });
  const how = MORE[name] ?? '缩小范围再查', cut: string[] = [];
  // 每次砍最大的一组行，直到放得下
  for (let i = 0; i < 6 && text.length > max; i++) {
    const { list, size } = biggest(v), n = list.length;
    if (n <= 5) break;
    list.splice(Math.max(5, Math.floor(n * Math.max(0, 1 - (text.length - max + 200) / size))));
    cut.push(`共 ${n} 项，只给了前 ${list.length} 项`);
    text = JSON.stringify({ truncated: `${cut.join('；')}。要剩下的：${how}`, ...v });
  }
  return text.length <= max ? text : JSON.stringify({ truncated: `结果太长，只给了开头。${how}`, head: text.slice(0, max) });
}

/** 参数写成一行说明：widget*（组件 id）、limit（行数）。带星号的必填 */
const paramsText = (s: Schema): string => Object.entries(s.properties ?? {}).map(([k, p]) => `${k}${s.required?.includes(k) ? '*' : ''}${p.enum ? `=${p.enum.join('|')}` : ''}${p.description ? `（${p.description.slice(0, 80)}）` : ''}`).join('、') || '没有参数';

/** 出错时接上下一步怎么做。原因里已经写了的不重复 */
export function errorForModel(e: Pick<Engine, 'commands' | 'types'>, name: string, args: unknown, err: unknown): string {
  const msg = (err as Error)?.message ?? String(err), status = (err as { status?: number })?.status, c = Object.hasOwn(e.commands, name) ? e.commands[name] : undefined, end = /[。！？]$/.test(msg) ? '' : '。';
  const tip = (() => {
    if (status === 409 || /刚被别人修改/.test(msg)) return '先用 get_state 重新读取，再按最新内容改';
    if (status === 403 || /没有.*权限/.test(msg)) return '这是权限限制，直接告诉用户，不要换别的命令绕过';
    if (status === 504 || /超时/.test(msg)) return '缩短时间范围或加条件再查，不要原样重试';
    if (c && /^(缺少参数|不支持的参数|参数 )|应为 (string|number|integer|boolean|object|array)/.test(msg)) return `${name} 的参数：${paramsText(c.params)}`;
    const a = (args ?? {}) as Obj, w = (isObj(a.widget) ? a.widget : isObj(a.patch) ? a.patch : null), type = typeof w?.type === 'string' && Object.hasOwn(e.types, w.type) ? w.type : null;
    if (/^组件「/.test(msg) && !/可用：|支持：/.test(msg)) return `用 describe_widget${type ? ` { types: ["${type}"] }` : ''} 看写法，字段用 describe_data 里的 key`;
    return '';
  })();
  return tip ? `${msg}${end}${tip}` : msg;
}

/** 常用的直接列，用得少的合成 run_command：说明里列出名称和级别，参数要用时再查 */
export function layerTools(all: Tool[]): Tool[] {
  const rare = all.filter(t => t.rare);
  return [...all.filter(t => !t.rare), ...(rare.length ? [{
    name: 'run_command', title: '执行其他命令', level: 'danger' as const,
    description: `执行用得少的命令。不清楚参数时先传 help: true，返回说明和参数，不执行。\n${rare.map(t => `${t.name} ${t.title}${t.level === 'read' ? '' : `（${LEVEL_NAME[t.level]}）`}`).join('；')}`,
    inputSchema: { type: 'object' as const, properties: { command: { type: 'string' as const, description: '命令名' }, args: { type: 'object' as const, description: '命令参数' }, help: { type: 'boolean' as const, description: '只看说明' } }, required: ['command'] }
  }] : [])];
}
/** 把 run_command 还原成真正的命令；只看说明时返回 help，不执行 */
export function unwrapCall(e: Pick<Engine, 'commands'>, name: string, args: Obj): { name: string; args: Obj; help?: Obj } {
  if (name !== 'run_command') return { name, args };
  const k = args.command, c = typeof k === 'string' && Object.hasOwn(e.commands, k) ? e.commands[k] : fail(`没有命令 ${String(k ?? '')}。命令名见 run_command 的说明`);
  if (args.help === true) return { name, args, help: { command: k, title: c.title, desc: c.desc, args: paramsText(c.params) } };
  return { name: k as string, args: args.args == null ? {} : isObj(args.args) ? args.args : fail('args 应为 JSON 对象') };
}
