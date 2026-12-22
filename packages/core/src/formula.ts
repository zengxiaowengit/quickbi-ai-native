// 公式指标：(amount - cost) / qty 这样的四则运算，引用其他指标的 key。
// 只有加减乘除、括号、数字和指标 key，没有函数，也没有 SQL；先把每个指标汇总好，再按公式计算，所以小计和合计也是对的。
import { fail } from './util';

export type Expr = { n: number } | { ref: string } | { op: '+' | '-' | '*' | '/'; a: Expr; b: Expr } | { neg: Expr };

const cache = new Map<string, Expr>();

/** 解析公式。写错时说明错在哪 */
export function parseExpr(src: string): Expr {
  const hit = cache.get(src);
  if (hit) return hit;
  // 允许写中文输入法常见的符号
  const text = src.replace(/[×＊]/g, '*').replace(/[÷／]/g, '/').replace(/[＋]/g, '+').replace(/[－−–]/g, '-').replace(/（/g, '(').replace(/）/g, ')');
  const toks = [...text.matchAll(/\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_]\w*)|(.))/gsy)].map(m => ({ n: m[1], id: m[2], p: m[3] })).filter(t => t.n || t.id || t.p?.trim());
  let i = 0;
  const bad = (what: string): never => fail(`公式「${src}」${what}。只能用指标 key、数字、+ - * / 和括号，如 (amount - cost) / qty`);
  const atom = (): Expr => {
    const t = toks[i++] ?? bad('没有写完');
    if (t.n) return { n: +t.n };
    if (t.id) return { ref: t.id };
    if (t.p === '-') return { neg: atom() };
    if (t.p === '(') { const e = sum(); if (toks[i++]?.p !== ')') bad('少了右括号'); return e; }
    return bad(`里的 ${t.p} 不认识`);
  };
  const chain = (next: () => Expr, ops: string) => (): Expr => {
    let a = next();
    while (toks[i]?.p && ops.includes(toks[i].p!)) { const op = toks[i++].p as '+'; a = { op, a, b: next() }; }
    return a;
  };
  const sum: () => Expr = chain(chain(atom, '*/'), '+-');
  if (!toks.length) bad('是空的');
  const e = sum();
  if (i < toks.length) bad(`在 ${toks[i].p ?? toks[i].id ?? toks[i].n} 处多了内容`);
  if (cache.size > 2000) cache.clear();
  cache.set(src, e);
  return e;
}
export const exprRefs = (e: Expr): string[] => ('ref' in e ? [e.ref] : 'n' in e ? [] : 'neg' in e ? exprRefs(e.neg) : [...exprRefs(e.a), ...exprRefs(e.b)]);

/** 算出结果。任何一个指标没有数、或者除数为 0，结果为空 */
export function evalExpr(e: Expr, get: (k: string) => number | null | undefined): number | null {
  if ('n' in e) return e.n;
  if ('ref' in e) return get(e.ref) ?? null;
  if ('neg' in e) { const v = evalExpr(e.neg, get); return v == null ? null : -v; }
  const a = evalExpr(e.a, get), b = evalExpr(e.b, get);
  if (a == null || b == null) return null;
  return e.op === '+' ? a + b : e.op === '-' ? a - b : e.op === '*' ? a * b : b === 0 ? null : a / b;
}
/** 生成 SQL 表达式，除法防止除以 0 */
export function exprSql(e: Expr, ref: (k: string) => string): string {
  if ('n' in e) return String(e.n);
  if ('ref' in e) return ref(e.ref);
  if ('neg' in e) return `-(${exprSql(e.neg, ref)})`;
  const a = exprSql(e.a, ref), b = exprSql(e.b, ref);
  // 1.0 * 防止整数相除被截断
  return e.op === '/' ? `(1.0 * ${a} / NULLIF(${b}, 0))` : `(${a} ${e.op} ${b})`;
}
