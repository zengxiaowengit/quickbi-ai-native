// 文字组件：Markdown，{{指标}} 已经由内核换成数值（d.text）。外观由 style.look 决定：通栏标题、提示条、不要底色、普通卡片。
import { MarkdownOptions, Blocks } from '../text/Markdown';
import { parse, type Block } from '../text/parse';
import { useMemo } from 'react';
import type { WidgetDef } from '@anbi/core';
import type { RenderProps } from './types';

/** 通栏标题、提示条、不要底色的文字：没有卡片的边框、内边距和标题。图表选“无底色”只去掉底色，标题和操作还在 */
export const isBare = (w: WidgetDef) => w.type === 'text' && !!w.style?.look && w.style.look !== 'card';

/** 通栏标题：第一个一级标题是大标题，后面的文字是副标题 */
export function TextBody({ look, blocks }: { look?: string; blocks: Block[] }) {
  const banner = look === 'banner';
  return (
    <div className={`tx tx-${look ?? 'card'}`}>
      {look === 'note' && <svg className="tx-i" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor" stroke="none" /><path d="M8 7.2v4" /><circle cx="8" cy="4.8" r=".95" fill="var(--tx-dot)" stroke="none" /></svg>}
      <div className={`rich${banner ? ' md-banner' : ''}`}><Blocks blocks={blocks} /></div>
    </div>
  );
}
export function Text({ e, w, d }: RenderProps) {
  const blocks = useMemo(() => parse(d.text ?? ''), [d.text]), { embedHosts: hosts, trendColor } = e.settings, opt = useMemo(() => ({ hosts, trendColor }), [hosts, trendColor]);
  if (!blocks.length) return <div className="none">还没有写内容</div>;
  return <MarkdownOptions value={opt}><TextBody look={w.style?.look} blocks={blocks} /></MarkdownOptions>;
}
