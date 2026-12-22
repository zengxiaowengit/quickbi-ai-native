// Markdown 解析：把文字变成一棵树，由 Markdown.tsx 画成 React 节点。文字组件和助手的回答共用。
// 安全：只认下面这些写法，HTML 标签原样当文字；链接只留 http、https、mailto 和站内的 #；从不拼 HTML。
// 内容可能是还没说完的一半（助手边说边显示），没有配对的符号当普通文字。
// 每一步都不会反复从头扫描，恶意构造的长文本也只花和长度成正比的时间。

/** 强调的写法 :up[文字]。trend 按数字的正负自动选涨跌色，用于会变的数值，如 :trend[{{amount:yoy}}] */
export const TONES = ['up', 'down', 'trend', 'good', 'warn', 'bad', 'pri', 'mute'] as const;
export type Tone = (typeof TONES)[number];
export type Inline =
  | { t: 'text'; s: string } | { t: 'br' } | { t: 'code'; s: string }
  | { t: 'b' | 'i' | 'del'; c: Inline[] } | { t: 'tone'; tone: Tone; c: Inline[] }
  | { t: 'a'; href: string; c: Inline[] } | { t: 'img'; src: string; alt: string };
export interface Item { /** 任务列表：做完了没有 */ done?: boolean; c: Block[] }
export type Align = 'left' | 'center' | 'right' | undefined;
export type Block =
  | { t: 'h'; n: number; c: Inline[] } | { t: 'p'; c: Inline[] } | { t: 'hr' } | { t: 'pre'; lang: string; s: string }
  | { t: 'list'; from: number | null; items: Item[] } | { t: 'quote'; c: Block[] } | { t: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] };

/** 能点的地址：http、https、mailto 和站内的 #。中间的空白和控制字符会被浏览器忽略，先去掉再判断，java\nscript: 这种写法混不过去 */
export function safeHref(s: string): string | null {
  const u = s.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028-\u202f\ufeff]/g, '');
  return /^(https?:\/\/[^/]|mailto:[^/]|#)/i.test(u) ? u : null;
}

const DEPTH = 8;
const ALNUM = /[A-Za-z0-9]/;
const isTone = (s: string): s is Tone => (TONES as readonly string[]).includes(s);

// ———————————————————— 行内 ————————————————————

/** 找配对的右括号：跳过转义和里层成对的括号 */
function closing(s: string, at: number, open: string, close: string): number {
  let n = 0;
  for (let i = at; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === open) n++;
    else if (c === close && --n === 0) return i;
    // 太长就不是括号里的内容了，也避免一长串左括号反复扫描
    if (i - at > 2000 || n > 32) return -1;
  }
  return -1;
}
/** 去掉反斜杠转义 */
const plain = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');

export function inline(s: string, depth = 0): Inline[] {
  const out: Inline[] = [], none = new Set<string>();
  let buf = '';
  const flush = () => { if (buf) { out.push({ t: 'text', s: buf }); buf = ''; } };
  const add = (x: Inline) => { flush(); out.push(x); };
  const inner = (x: string): Inline[] => (depth >= DEPTH ? [{ t: 'text', s: plain(x) }] : inline(x, depth + 1));
  /** 成对的符号：从 at 开始找右边那个，它前面不能是空白。找不到就记下来，后面不再找 */
  const mate = (mark: string, at: number): number => {
    if (none.has(mark)) return -1;
    for (let i = s.indexOf(mark, at); i >= 0; i = s.indexOf(mark, i + 1)) {
      if (i === at || s[i - 1] === '\\' || /\s/.test(s[i - 1])) continue;
      if (mark.length === 1) {
        // 单个 * 不能是 ** 的一半；_ 后面接着字母数字时是名称的一部分（net_deposit）
        if (s[i + 1] === mark) { while (s[i + 1] === mark) i++; continue; }
        if (mark === '_' && ALNUM.test(s[i + 1] ?? '')) continue;
        return i;
      }
      // *** 收尾：粗体用最后两个，前一个留给里面的斜体
      while (s[i + mark.length] === mark[0]) i++;
      return i;
    }
    none.add(mark);
    return -1;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i], next = s[i + 1];
    if (c === '\\' && next && /[!-/:-@[-`{-~]/.test(next)) { buf += next; i++; continue; }
    if (c === '\n') { buf = buf.trimEnd(); add({ t: 'br' }); continue; }
    if (c === '`') {
      let n = 1;
      while (s[i + n] === '`') n++;
      const mark = '`'.repeat(n), end = none.has(mark) ? -1 : s.indexOf(mark, i + n);
      if (end < 0) { none.add(mark); buf += mark; i += n - 1; continue; }
      const code = s.slice(i + n, end).replace(/\n/g, ' ');
      add({ t: 'code', s: code.startsWith(' ') && code.endsWith(' ') && code.trim() ? code.slice(1, -1) : code });
      i = end + n - 1;
      continue;
    }
    if ((c === '*' || c === '_' || c === '~') && next) {
      const two = next === c, mark = two ? c + c : c, from = i + mark.length, prev = s[i - 1] ?? '';
      // 2*3*4 是乘法，a_b 是名称，都不是斜体
      const word = c === '_' ? ALNUM.test(prev) : !two && /\d/.test(prev) && /\d/.test(next);
      if (!(c === '~' && !two) && !word && s[from] && !/\s/.test(s[from])) {
        const end = mate(mark, from);
        if (end > 0) { add({ t: c === '~' ? 'del' : two ? 'b' : 'i', c: inner(s.slice(from, end)) }); i = end + mark.length - 1; continue; }
      }
      buf += mark; i = from - 1;
      continue;
    }
    if (c === '[' || (c === '!' && next === '[')) {
      const at = c === '!' ? i + 1 : i, mid = closing(s, at, '[', ']'), end = mid > 0 && s[mid + 1] === '(' ? closing(s, mid + 1, '(', ')') : -1;
      if (end > 0) {
        const label = s.slice(at + 1, mid), url = plain(s.slice(mid + 2, end).trim().replace(/\s+["'(].*$/s, '').replace(/^<(.*)>$/, '$1')), href = c === '!' ? null : safeHref(url);
        if (c === '!') add({ t: 'img', src: url, alt: plain(label) });
        // 不能点的地址只留文字
        else if (href) add({ t: 'a', href, c: inner(label) });
        else { flush(); out.push(...inner(label)); }
        i = end;
        continue;
      }
    }
    if (c === ':' && next && /[a-z]/.test(next)) {
      const m = s.slice(i + 1, i + 8).match(/^([a-z]+)\[/), end = m && isTone(m[1]) ? closing(s, i + 1 + m[1].length, '[', ']') : -1;
      if (m && end > 0) { add({ t: 'tone', tone: m[1] as Tone, c: inner(s.slice(i + 2 + m[1].length, end)) }); i = end; continue; }
    }
    if (c === '<') {
      const m = s.slice(i, i + 8).match(/^<br ?\/?>/i);
      if (m) { add({ t: 'br' }); i += m[0].length - 1; continue; }
    }
    if (c === 'h' && !ALNUM.test(s[i - 1] ?? '') && /^https?:\/\//.test(s.slice(i, i + 8))) {
      // 直接写出来的网址：到空白、中文标点为止，去掉结尾的标点
      const m = s.slice(i, i + 2000).match(/^https?:\/\/[^\s<>"'`，。；：、！？（）【】《》“”‘’|]+/), u = m?.[0].replace(/[.,;:!?)\]*_~]+$/, '');
      if (u && u.length > 8) { add({ t: 'a', href: u, c: [{ t: 'text', s: u }] }); i += u.length - 1; continue; }
    }
    buf += c;
  }
  flush();
  return out;
}

// ———————————————————— 分块 ————————————————————

// 正则都写成不回溯的：同一段空白不会被两个部分抢，几万个空格也是一遍扫完
const FENCE = /^ {0,3}(`{3,}|~{3,}(?!~))([^`]*)$/, HEAD = /^ {0,3}(#{1,6})(?:\s(.*))?$/, HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/, QUOTE = /^ {0,3}>\s?(.*)$/, ITEM = /^(\s*)([-*+•]|\d{1,9}[.)、])(\s+)(.*)$/;
/** 表头下面那一行：| --- | :--: | */
const dashes = (s: string) => /^\|?:?-+:?(\|:?-+:?)*\|?$/.test(s.replace(/\s/g, ''));
/** 去掉标题结尾的 ### */
const headText = (s: string) => { const x = s.trim(); let i = x.length; while (x[i - 1] === '#') i--; return i === x.length ? x : i === 0 ? '' : /\s/.test(x[i - 1]) ? x.slice(0, i).trimEnd() : x; };
const indent = (s: string) => { let n = 0; for (const c of s) { if (c === ' ') n++; else if (c === '\t') n += 4 - (n % 4); else break; } return n; };
/** 去掉最多 n 个空格的缩进 */
const dedent = (s: string, n: number) => { let i = 0, k = 0; while (k < n && (s[i] === ' ' || s[i] === '\t')) { k += s[i] === '\t' ? 4 - (k % 4) : 1; i++; } return s.slice(i); };
/** 表格的一行 → 各个单元格；\| 是普通的竖线 */
function cells(s: string): string[] {
  const out: string[] = [], x = s.trim().replace(/^\|/, '');
  let buf = '';
  for (let i = 0; i < x.length; i++) { if (x[i] === '\\' && x[i + 1] === '|') { buf += '|'; i++; } else if (x[i] === '|') { out.push(buf.trim()); buf = ''; } else buf += x[i]; }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

export function parse(src: string, depth = 0): Block[] {
  const ls = depth ? src.split('\n') : src.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').split('\n'), out: Block[] = [];
  const nest = (s: string): Block[] => (depth >= DEPTH ? [{ t: 'p', c: [{ t: 'text', s }] }] : parse(s, depth + 1));
  /** 这一行会不会另起一块，会的话段落到此为止 */
  const starts = (i: number) => { const l = ls[i], m = l.match(ITEM); return FENCE.test(l) || HEAD.test(l) || HR.test(l) || QUOTE.test(l) || (!!m && indent(l) < 4 && (!/^\d/.test(m[2]) || /^1\D/.test(m[2]))) || isTable(i); };
  const isTable = (i: number) => ls[i].includes('|') && ls[i + 1] != null && ls[i + 1].includes('-') && (ls[i + 1].includes('|') || ls[i + 1].includes(':')) && dashes(ls[i + 1]) && cells(ls[i]).length === cells(ls[i + 1]).length;
  for (let i = 0; i < ls.length;) {
    const l = ls[i];
    if (!l.trim()) { i++; continue; }
    let m = l.match(FENCE);
    if (m) {
      const end = new RegExp(`^ {0,3}${m[1][0]}{${m[1].length},}\\s*$`), body: string[] = [];
      for (i++; i < ls.length && !end.test(ls[i]); i++) body.push(ls[i]);
      i++;
      out.push({ t: 'pre', lang: m[2].trim().split(/\s/)[0], s: body.join('\n') });
      continue;
    }
    if ((m = l.match(HEAD))) { out.push({ t: 'h', n: m[1].length, c: inline(headText(m[2] ?? '')) }); i++; continue; }
    if (HR.test(l)) { out.push({ t: 'hr' }); i++; continue; }
    if (QUOTE.test(l)) {
      const body: string[] = [];
      for (; i < ls.length && ls[i].trim(); i++) { const q = ls[i].match(QUOTE); if (!q && starts(i)) break; body.push(q ? q[1] : ls[i]); }
      out.push({ t: 'quote', c: nest(body.join('\n')) });
      continue;
    }
    if (isTable(i)) {
      const head = cells(l), align = cells(ls[i + 1]).map((x): Align => (/^:-+:$/.test(x) ? 'center' : /-:$/.test(x) ? 'right' : /^:/.test(x) ? 'left' : undefined)), rows: Inline[][][] = [];
      for (i += 2; i < ls.length && ls[i].trim() && ls[i].includes('|'); i++) { const r = cells(ls[i]); rows.push(head.map((_, k) => inline(r[k] ?? ''))); }
      out.push({ t: 'table', align, head: head.map(x => inline(x)), rows });
      continue;
    }
    if ((m = l.match(ITEM))) {
      const base = indent(l), num = /^\d/.test(m[2]), items: Item[] = [];
      // 同一层、同一类的项连着算一个列表；缩进更深的行是上一项里面的内容
      while (i < ls.length) {
        const x = ls[i].match(ITEM), at = indent(ls[i]);
        if (!x || at > base + 1 || at < base || /^\d/.test(x[2]) !== num || HR.test(ls[i])) break;
        const body = [x[4]], pad = Math.min(at + x[2].length + x[3].length, at + 5);
        let blank = false;
        for (i++; i < ls.length; i++) {
          const y = ls[i];
          if (!y.trim()) { blank = true; body.push(''); continue; }
          const inside = indent(y) >= Math.min(pad, base + 2);
          if (!inside && (blank || starts(i) || ITEM.test(y))) break;
          body.push(dedent(y, pad)); blank = false;
        }
        while (body.length && !body.at(-1)!.trim()) body.pop();
        const task = body[0]?.match(/^\[([ xX])\]\s+/);
        if (task) body[0] = body[0].slice(task[0].length);
        items.push({ ...(task && { done: task[1] !== ' ' }), c: nest(body.join('\n')) });
      }
      out.push({ t: 'list', from: num ? parseInt(m[2]) : null, items });
      continue;
    }
    const body = [l.trim()];
    for (i++; i < ls.length && ls[i].trim() && !starts(i); i++) body.push(ls[i].trim());
    out.push({ t: 'p', c: inline(body.join('\n')) });
  }
  return out;
}

/** 只要文字：写进 Excel 的说明、给看不见画面的人 */
export function toText(xs: (Block | Inline)[]): string {
  return xs.map(x => {
    switch (x.t) {
      case 'text': case 'code': return x.s;
      case 'br': return '\n';
      case 'pre': return x.s + '\n';
      case 'hr': return '';
      case 'img': return x.alt ? `[图片：${x.alt}]` : '';
      case 'list': return x.items.map((it, i) => `${x.from == null ? '·' : `${x.from + i}.`} ${toText(it.c).trim()}\n`).join('');
      case 'table': return [x.head, ...x.rows].map(r => r.map(c => toText(c)).join('  ') + '\n').join('');
      case 'h': case 'p': return toText(x.c) + '\n';
      default: return toText(x.c);
    }
  }).join('');
}
