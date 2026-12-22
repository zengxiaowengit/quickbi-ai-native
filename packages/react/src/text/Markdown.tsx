// 把解析好的 Markdown 画成 React 节点。文字都是 React 的文本节点，不会执行里面的任何标签或脚本。
import { createContext, Fragment, useContext, useMemo, type ReactNode } from 'react';
import { hostAllowed } from '@anbi/core';
import { parse, toText, type Block, type Inline } from './parse';

export interface MarkdownProps {
  text: string;
  /** 图片除了同源的，还允许哪些网站，写法同 settings.embedHosts */
  hosts?: string[];
  /** 涨跌颜色，默认红涨绿跌 */
  trendColor?: 'cn' | 'intl';
  className?: string;
}
type Opt = Pick<MarkdownProps, 'hosts' | 'trendColor'>;
const Options = createContext<Opt>({});

// 颜色之外都有符号，不只靠颜色区分
const GLYPH: Record<string, string> = { up: '▲', down: '▼', good: '✓', warn: '!', bad: '✕' };

/** 图片能不能显示：同源的，或在允许的网站里 */
export function imageUrl(src: string, hosts?: string[]): string | null {
  try {
    const here = typeof location === 'undefined' ? 'http://localhost/' : location.href, u = new URL(src, here);
    return (u.origin === new URL(here).origin && /^https?:$/.test(u.protocol)) || hostAllowed(u.href, hosts) ? u.href : null;
  } catch { return null; }
}

function Img({ src, alt }: { src: string; alt: string }) {
  const url = imageUrl(src, useContext(Options).hosts);
  if (!url) return <span className="md-noimg" title="只能显示本系统或允许的网站上的图片">图片{alt && `：${alt}`}（地址不在允许的网站里）</span>;
  return <img src={url} alt={alt} referrerPolicy="no-referrer" />;
}
function Tone({ tone, c }: { tone: string; c: Inline[] }) {
  const cn = useContext(Options).trendColor !== 'intl', s = toText(c).trim();
  // trend：按数字的正负定。没有数字或是 0 时不上色
  const k = tone !== 'trend' ? tone : /^[-−]\s*\d*\.?\d*[1-9]/.test(s) ? 'down' : /^\+?\s*[\d,.]*[1-9]/.test(s) ? 'up' : '';
  if (!k) return <Kids c={c} />;
  const color = k === 'up' ? (cn ? 'up' : 'down') : k === 'down' ? (cn ? 'down' : 'up') : k, glyph = GLYPH[k];
  return <span className={`md-t ${color}`}>{glyph && <i aria-hidden="true">{glyph}</i>}<Kids c={c} /></span>;
}
function Kids({ c }: { c: Inline[] }): ReactNode {
  return c.map((x, i) => {
    switch (x.t) {
      case 'text': return <Fragment key={i}>{x.s}</Fragment>;
      case 'br': return <br key={i} />;
      case 'code': return <code key={i}>{x.s}</code>;
      case 'b': return <strong key={i}><Kids c={x.c} /></strong>;
      case 'i': return <em key={i}><Kids c={x.c} /></em>;
      case 'del': return <del key={i}><Kids c={x.c} /></del>;
      case 'tone': return <Tone key={i} tone={x.tone} c={x.c} />;
      case 'img': return <Img key={i} src={x.src} alt={x.alt} />;
      case 'a': return x.href.startsWith('#') ? <a key={i} href={x.href}><Kids c={x.c} /></a> : <a key={i} href={x.href} target="_blank" rel="noopener noreferrer"><Kids c={x.c} /></a>;
    }
  });
}

function One({ b }: { b: Block }): ReactNode {
  switch (b.t) {
    // 看板名是页面的一级标题，文字里的标题从二级开始，读屏软件的层级才对
    case 'h': { const H = `h${Math.min(6, b.n + 1)}` as 'h2'; return <H className={`md-h${b.n}`}><Kids c={b.c} /></H>; }
    case 'p': return <p><Kids c={b.c} /></p>;
    case 'hr': return <hr />;
    case 'pre': return <pre><code>{b.s}</code></pre>;
    case 'quote': return <blockquote><Blocks blocks={b.c} /></blockquote>;
    case 'list': {
      const items = b.items.map((it, i) => (
        <li key={i} className={it.done == null ? undefined : 'md-task'}>
          {it.done != null && <span className={`md-box${it.done ? ' on' : ''}`} role="img" aria-label={it.done ? '已完成' : '未完成'} />}
          {/* 只有一段文字时不套段落，行距紧凑 */}
          {it.c.length && it.c[0].t === 'p' ? <><Kids c={it.c[0].c} /><Blocks blocks={it.c.slice(1)} /></> : <Blocks blocks={it.c} />}
        </li>
      ));
      return b.from == null ? <ul>{items}</ul> : <ol start={b.from}>{items}</ol>;
    }
    case 'table': return (
      <div className="md-table"><table>
        <thead><tr>{b.head.map((c, i) => <th key={i} style={{ textAlign: b.align[i] }}><Kids c={c} /></th>)}</tr></thead>
        <tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k} style={{ textAlign: b.align[k] }}><Kids c={c} /></td>)}</tr>)}</tbody>
      </table></div>
    );
  }
}
/** 已经解析好的几块；打印时一页放不下，会分成几段画 */
export function Blocks({ blocks }: { blocks: Block[] }): ReactNode { return blocks.map((b, i) => <One key={i} b={b} />); }

/** 安全的 Markdown 显示。放在 .anbi 里面使用，样式在 styles/text.css */
export function Markdown({ text, hosts, trendColor, className }: MarkdownProps) {
  const blocks = useMemo(() => parse(text), [text]), opt = useMemo(() => ({ hosts, trendColor }), [hosts, trendColor]);
  return <Options.Provider value={opt}><div className={`rich${className ? ` ${className}` : ''}`}><Blocks blocks={blocks} /></div></Options.Provider>;
}
export const MarkdownOptions = Options.Provider;
