// SQL 数据集的写法检查：只能是一条 SELECT（可以带 WITH），SELECT 列表里不能有子查询，不能调用会改数据或读系统信息的语句。
// 浏览器保存前提示、服务端保存时强制，用同一份。查数时加行条件（sql-guard.ts）靠这里给出的表的位置，
// 所以能绕开 FROM 读表、让表认不准的写法，在这里就拒绝。表有没有登记、能不能裁剪分区由服务端再查。
import { fail } from './util';

interface Tok { t: 'word' | 'str' | 'num' | 'p'; v: string; at: number; end: number }

function scan(sql: string): Tok[] {
  const out: Tok[] = [];
  for (let i = 0; i < sql.length;) {
    const c = sql[i], two = sql.slice(i, i + 2);
    if (/\s/.test(c)) { i++; continue; }
    if (two === '--' || c === '#') { const j = sql.indexOf('\n', i); i = j < 0 ? sql.length : j; continue; }
    if (two === '/*') {
      if (sql[i + 2] === '+' || sql[i + 2] === '!') fail('SQL 里不能写 /*+ 提示 */ 或 /*! 条件注释 */');
      const j = sql.indexOf('*/', i + 2); if (j < 0) fail('SQL 的注释没有结束'); i = j + 2; continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      for (; j < sql.length; j++) { if (sql[j] === '\\') { j++; continue; } if (sql[j] === c) { if (sql[j + 1] === c) { j++; continue; } break; } }
      if (j >= sql.length) fail('SQL 的引号没有配对');
      out.push({ t: 'str', v: sql.slice(i, j + 1), at: i, end: j + 1 }); i = j + 1; continue;
    }
    if (c === '`') { const j = sql.indexOf('`', i + 1); if (j < 0) fail('SQL 的反引号没有配对'); out.push({ t: 'word', v: sql.slice(i + 1, j), at: i, end: j + 1 }); i = j + 1; continue; }
    const w = /^[A-Za-z_\u4e00-\u9fff][\w\u4e00-\u9fff$]*/.exec(sql.slice(i, i + 200));
    if (w) { out.push({ t: 'word', v: w[0], at: i, end: i + w[0].length }); i += w[0].length; continue; }
    const n = /^\d+(\.\d+)?/.exec(sql.slice(i, i + 60));
    if (n) { out.push({ t: 'num', v: n[0], at: i, end: i + n[0].length }); i += n[0].length; continue; }
    out.push({ t: 'p', v: c, at: i, end: i + 1 }); i++;
  }
  return out;
}
const BANNED = new Set(['insert', 'update', 'delete', 'drop', 'alter', 'create', 'truncate', 'grant', 'revoke', 'set', 'execute', 'call', 'load', 'outfile', 'kill', 'admin', 'submit', 'export', 'refresh', 'cancel', 'install', 'use', 'files', 'sleep']);
const JOINING = new Set(['join', 'left', 'right', 'inner', 'cross', 'full', 'semi', 'anti', 'natural', 'lateral', 'on', 'using']);
/** 参数里写表名就能读到数据或元数据的函数：不经过 FROM，加不上行条件 */
const READS_TABLE = /^(dict_mapping|dictionary_get|lookup_string|get_query_dump\w*|inspect_\w+)$/i;
/** 表后面的这些写法会换掉读到的内容：指定分区、分片、历史版本、抽样 */
const AFTER_TABLE = new Set(['partition', 'partitions', 'temporary', 'tablet', 'replica', 'sample', 'tablesample', 'for', 'before']);
/** 库名前面写不写 default_catalog 是同一张表 */
export const plainTable = (t: string) => t.replace(/^default_catalog\./, '');

const CLAUSE = new Set(['where', 'group', 'having', 'order', 'limit', 'union', 'intersect', 'except', 'minus', 'qualify', 'window', 'on', 'using']);

interface SqlInfo {
  /** 引用的物理表，库名.表名 */
  tables: string[];
  /** 每一处物理表在 SQL 里的位置，按出现的顺序。alias：后面写了别名 */
  refs: { table: string; at: number; end: number; alias: boolean }[];
  /** 最外层 SELECT 输出的列名；有 * 或没有别名的表达式时不全，star 为 true */
  columns: string[];
  star: boolean;
  /** 能确定来自哪张表哪一列的输出列：直接取的列，或套了一层函数的列（SUM(a.x) AS x）。确定不了的不在里面 */
  from: Record<string, { table: string; column: string; /** 外面套的函数，如 sum、count distinct */ fn?: string }>;
}

/** 检查一条 SQL，返回它用到的表和输出的列。不合规时说明哪里不行、怎么改 */
export function checkSql(sql: string): SqlInfo {
  const ts = scan(sql ?? '');
  while (ts.at(-1)?.v === ';') ts.pop();
  if (!ts.length) fail('SQL 是空的');
  if (ts.some(t => t.t === 'p' && t.v === ';')) fail('只能写一条 SELECT，不能用分号连多条语句');
  const kw = (i: number) => (ts[i]?.t === 'word' && sql[ts[i].at] !== '`' ? ts[i].v.toLowerCase() : '');
  if (kw(0) !== 'select' && kw(0) !== 'with') fail('只能写 SELECT 查询（可以用 WITH 开头）');
  ts.forEach((t, i) => {
    const k = kw(i);
    // 后面跟着点号的是别名或库名，前面是点号的是列名，不算关键字
    // INSERT()、REPLACE() 这类同名函数可以用；SLEEP()、FILES() 不行
    if (BANNED.has(k) && ts[i - 1]?.v !== '.' && ts[i + 1]?.v !== '.' && kw(i - 1) !== 'as' && (ts[i + 1]?.v !== '(' || k === 'sleep' || k === 'files')) fail(`SQL 里不能用 ${t.v.toUpperCase()}`);
    if (t.v === '@') fail('SQL 里不能用变量（@）');
    if (t.t === 'word' && ts[i + 1]?.v === '(' && READS_TABLE.test(t.v)) fail(`SQL 里不能用 ${t.v}()：它不经过 FROM 直接读表，行权限管不到。请改成 JOIN`);
    if (k === 'information_schema' || k === 'sys' || k === '_statistics_') if (ts[i + 1]?.v === '.') fail(`不能查系统库 ${t.v}`);
  });
  const ctes = new Set<string>(), tables = new Set<string>(), refs: SqlInfo['refs'] = [], inFrom = new Set<number>();
  let columns: string[] = [], star = false, outer = true, union = false;
  /** 最外层 SELECT 的输出列（名称、开始、结束）和 FROM 里的别名；子查询、WITH 的别名记成 null */
  const items: [string, number, number][] = [], alias = new Map<string, string | null>();

  /** 从 i 处的 SELECT 开始读一个查询块，返回结束位置（遇到同层右括号或结尾） */
  function select(i: number, top: boolean): number {
    if (kw(i) === 'with') {
      i++;
      if (kw(i) === 'recursive') fail('不支持递归 WITH');
      for (;;) {
        ctes.add(ts[i]?.v.toLowerCase() ?? '');
        i++;
        if (ts[i]?.v === '(') i = skip(i);
        if (kw(i) !== 'as' || ts[i + 1]?.v !== '(') fail('WITH 的写法应为 WITH 名称 AS ( SELECT … )');
        i = select(i + 2, false);
        if (ts[i]?.v !== ')') fail('WITH 里的括号没有配对');
        i++;
        if (ts[i]?.v !== ',') break;
        i++;
      }
    }
    if (ts[i]?.v === '(') { i = select(i + 1, top); if (ts[i]?.v !== ')') fail('括号没有配对'); i++; return after(i, top); }
    if (kw(i) !== 'select') fail(`这里应该是 SELECT：${ts[i]?.v ?? '（结尾）'}`);
    i++;
    if (kw(i) === 'distinct' || kw(i) === 'all') i++;
    // SELECT 列表
    let start = i, depth = 0;
    const item = (a: number, b: number) => {
      if (!top || !outer) return;
      const last = ts[b - 1];
      if (last?.v === '*') { star = true; return; }
      if (last?.t === 'word' && (b - a === 1 || ts[b - 2]?.v === '.' || kw(b - 2) === 'as' || ts[b - 2]?.v === ')' || ts[b - 2]?.t !== 'p')) { columns.push(last.v); items.push([last.v, a, b]); }
      else star = true;
    };
    for (; i < ts.length; i++) {
      const v = ts[i].v;
      if (v === '(') { depth++; if (kw(i + 1) === 'select' || kw(i + 1) === 'with') fail('SELECT 列表里不能有子查询（会绕过行权限和脱敏）。请改成 JOIN 或 WITH'); }
      else if (v === ')') { if (!depth) break; depth--; }
      else if (!depth && v === ',') { item(start, i); start = i + 1; }
      else if (!depth && (kw(i) === 'from' || kw(i) === 'union' || kw(i) === 'limit')) break;
    }
    item(start, i);
    if (kw(i) === 'from') i = from(i + 1, top && outer);
    return after(i, top);
  }
  /** FROM 后面：表、子查询、JOIN */
  function from(i: number, note = false): number {
    for (;;) {
      let table: string | null = null;
      if (kw(i) === 'lateral') i++;
      if (ts[i]?.v === '(') {
        if (kw(i + 1) === 'select' || kw(i + 1) === 'with') { i = select(i + 1, false); if (ts[i]?.v !== ')') fail('括号没有配对'); i++; }
        else { i = from(i + 1, note); if (ts[i]?.v !== ')') fail('括号没有配对'); i++; }
      } else if (ts[i]?.t === 'word') {
        const start = i, parts = [ts[i].v]; i++;
        while (ts[i]?.v === '.' && ts[i + 1]?.t === 'word') { parts.push(ts[i + 1].v); i += 2; }
        const name = parts.join('.');
        if (ts[i]?.v === '(') { if (!/^(unnest|generate_series|table)$/i.test(name)) fail(`FROM 里不能用表函数 ${name}`); i = skip(i); }
        else if (parts.length > 1 || !ctes.has(name.toLowerCase())) {
          if (parts.some(p => !/^[\w\u4e00-\u9fff$]+$/.test(p))) fail(`表名 ${name} 里有特殊字符，应写成 库名.表名`);
          if (parts.length < 2) fail(`表 ${name} 要写全：库名.表名`);
          table = plainTable(name); tables.add(table); inFrom.add(start);
          const own = kw(i) === 'as' ? i + 1 : i, alias = !AFTER_TABLE.has(kw(i)) && ts[own]?.t === 'word' && !CLAUSE.has(kw(own)) && !JOINING.has(kw(own)), next = alias ? own + 1 : i;
          if (ts[next]?.v === '[' || AFTER_TABLE.has(kw(next))) fail(`表 ${name} 后面只能写别名，不能指定分区、分片、历史版本或提示`);
          refs.push({ table, at: ts[start].at, end: ts[i - 1].end, alias });
        }
      } else fail(`FROM 后面应该是表名：${ts[i]?.v ?? '（结尾）'}`);
      if (note) { const j = kw(i) === 'as' ? i + 1 : i, k = kw(j), own = ts[j]?.t === 'word' && !CLAUSE.has(k) && !JOINING.has(k); if (own || table) alias.set((own ? ts[j].v : table!.split('.').at(-1)!).toLowerCase(), table); }
      // 走到下一个表或下一个子句
      let join = false;
      for (; i < ts.length; i++) {
        const k = kw(i), v = ts[i].v;
        if (v === ')') return i;
        if (v === ',') { i++; join = true; break; }
        if (k === 'join') { i++; if (ts[i]?.v === '[') while (ts[i++]?.v !== ']') if (i >= ts.length) fail('JOIN 提示没有结束'); join = true; break; }
        if (v === '(') { i = parens(i) - 1; continue; }
        if (k !== 'on' && k !== 'using' && CLAUSE.has(k)) return i;
      }
      if (!join) return i;
    }
  }
  /** WHERE、GROUP BY 等：里面可以有子查询（IN / EXISTS），一样要检查 */
  function after(i: number, top: boolean): number {
    for (; i < ts.length; i++) {
      if (ts[i].v === ')') return i;
      if (ts[i].v === '(') { i = parens(i) - 1; continue; }
      if (kw(i) === 'union' || kw(i) === 'intersect' || kw(i) === 'except' || kw(i) === 'minus') {
        i++;
        if (top) union = true;
        if (kw(i) === 'all' || kw(i) === 'distinct') i++;
        const keep = outer; outer = false;
        i = select(i, top) - 1;
        outer = keep;
      }
    }
    return i;
  }
  /** 括号里可能是子查询，也可能是普通表达式。返回右括号之后的位置 */
  function parens(i: number): number {
    if (kw(i + 1) === 'select' || kw(i + 1) === 'with') { const e = select(i + 1, false); if (ts[e]?.v !== ')') fail('括号没有配对'); return e + 1; }
    for (let j = i + 1; j < ts.length; j++) { if (ts[j].v === ')') return j + 1; if (ts[j].v === '(') j = parens(j) - 1; }
    return fail('括号没有配对');
  }
  function skip(i: number): number { let d = 0; for (; i < ts.length; i++) { if (ts[i].v === '(') d++; else if (ts[i].v === ')' && !--d) return i + 1; } return fail('括号没有配对'); }

  const end = select(0, true);
  if (end < ts.length) fail('括号没有配对');
  if (!tables.size) fail('SQL 里没有用到任何表');
  // 列写成 库名.表名.列名：加行条件时表换成子查询，这样的列就找不到了
  ts.forEach((t, i) => {
    if (t.t !== 'word' || ts[i - 1]?.v === '.' || inFrom.has(i)) return;
    let name = t.v; for (let j = i; ts[j + 1]?.v === '.' && ts[j + 2]?.t === 'word'; j += 2) name += `.${ts[j + 2].v}`;
    if (refs.some(r => plainTable(name).startsWith(`${r.table}.`))) fail(`列 ${name} 前面不要带库名，请给表起别名，写成 别名.列名`);
  });
  const dup = columns.filter((c, i) => columns.indexOf(c) !== i);
  if (dup.length) fail(`输出的列名重复：${[...new Set(dup)].join('、')}，请用 AS 改名`);
  /** 输出列的来源：[别名.]列，或 函数([DISTINCT] [别名.]列)。没写别名时，只有一张表才能确定 */
  const only = alias.size === 1 ? [...alias.values()][0] : null, source: SqlInfo['from'] = {};
  if (!union) for (const [name, a, b] of items) {
    const w = ts.slice(a, b), end = kw(b - 2) === 'as' ? w.length - 2 : w.length > 1 && w.at(-2)!.v !== '.' && w.at(-1)!.t === 'word' ? w.length - 1 : w.length, x = w.slice(0, end), call = x[0]?.t === 'word' && x[1]?.v === '(' && x.at(-1)?.v === ')', c = call ? x.slice(/^distinct$/i.test(x[2]?.v ?? '') ? 3 : 2, -1) : x;
    const table = c.length === 1 && c[0].t === 'word' ? only : c.length === 3 && c[1].v === '.' ? alias.get(c[0].v.toLowerCase()) : null;
    if (table && c.at(-1)!.t === 'word') source[name] = { table, column: c.at(-1)!.v, ...(call && { fn: `${x[0].v}${c.length < x.length - 3 ? ' distinct' : ''}`.toLowerCase() }) };
  }
  return { tables: [...tables], refs, columns, star, from: source };
}
/** 数据集用到的物理表 */
export const tablesOf = (ds: { table?: string; sql?: string }): string[] => { if (ds.table) return [plainTable(ds.table)]; try { return checkSql(ds.sql ?? '').tables; } catch { return []; } };
