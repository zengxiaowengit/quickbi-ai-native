// 文字和网页组件的内容。文字写 Markdown，工具条帮不熟悉语法的人；数值写成 {{指标}}，显示时换成当前条件下的数。
import { useRef, useState } from 'react';
import { hostAllowed, type Dataset, type WidgetDef } from '@anbi/core';
import { useEngine } from '../../context';
import { measureOpts } from '../fields';
import { Combo, Field, Notice, Section, Seg, TextBox } from '../kit';
import { withStyle } from './model';

type Set = (w: WidgetDef) => void;
const LOOKS = [['card', '普通'], ['plain', '无底色'], ['banner', '通栏标题'], ['note', '提示条']] as const;
/** 按钮名称、在选中的文字前后加什么、没选文字时的示例；line 表示加在每行开头 */
const MARKS: [string, string, string, string, boolean?][] = [
  ['标题', '## ', '', '标题', true], ['小标题', '### ', '', '小标题', true], ['加粗', '**', '**', '重点'], ['列表', '- ', '', '一条', true], ['编号', '1. ', '', '第一步', true], ['引用', '> ', '', '引用的话', true],
  ['链接', '[', '](https://)', '链接文字'], ['图片', '![', '](https://)', '图片说明'], ['表格', '\n| 名称 | 说明 |\n| --- | --- |\n| ', ' | 说明 |\n', '名称'],
  ['好 ✓', ':good[', ']', '达到目标'], ['注意 !', ':warn[', ']', '需要关注'], ['差 ✕', ':bad[', ']', '低于目标'], ['涨跌', ':trend[', ']', '+3.2%']
];

export function TextForm({ w, ds, set, onDataset }: { w: WidgetDef; ds: Dataset; set: Set; onDataset(id: string): void }) {
  const e = useEngine(), box = useRef<HTMLTextAreaElement>(null), text = w.text ?? '', [fn, setFn] = useState<'' | ':yoy' | ':pop'>('');
  /** 改选中的一段，改完选中新的内容，接着能继续改 */
  const wrap = (a: string, b: string, sample: string, line?: boolean) => {
    const el = box.current!; let from = el.selectionStart, to = el.selectionEnd;
    if (line) from = text.lastIndexOf('\n', from - 1) + 1;
    const picked = text.slice(from, to) || sample, body = line ? picked.split('\n').map(l => a + l.replace(/^(#{1,6} |- |\d+\. |> )/, '')).join('\n') : a + picked + b;
    set({ ...w, text: text.slice(0, from) + body + text.slice(to) });
    requestAnimationFrame(() => { el.focus(); if (line) el.setSelectionRange(from + a.length, from + body.length); else el.setSelectionRange(from + a.length, from + a.length + picked.length); });
  };
  const put = (s: string) => { const el = box.current!, at = el.selectionStart; set({ ...w, text: text.slice(0, at) + s + text.slice(el.selectionEnd) }); requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at + s.length, at + s.length); }); };
  return <>
    <Section title="内容">
      <div className="we-md"><div role="toolbar" aria-label="格式">{MARKS.map(([n, a, b, sample, line]) => <button key={n} type="button" onMouseDown={ev => ev.preventDefault()} onClick={() => wrap(a, b, sample, line)}>{n}</button>)}</div>
        <textarea ref={box} className="inp" rows={11} aria-label="文字内容" placeholder={'## 本月经营小结\n\n客户权益 {{equity}}，同比 {{equity:yoy}}'} value={text} onChange={ev => set({ ...w, text: ev.target.value })} />
      </div>
      <p className="we-n">空一行分段。选中文字再点上面的按钮，就加到这段文字上。图片只显示本系统和系统登记过的网站里的。</p>
    </Section>
    <Section title="插入数据">
      <Combo label="数据集" value={ds.id} options={Object.values(e.conf.datasets).map(d => ({ value: d.id, label: d.title, tag: d.id === e.board().dataset ? '看板默认' : undefined }))} onChange={onDataset} />
      <Seg label="插入什么" items={[['', '数值'], [':yoy', '同比'], [':pop', '环比']] as [typeof fn, string][]} cur={fn} onPick={v => setFn(v)} />
      <Combo label="选指标插入" placeholder="选一个指标，插到光标处" options={measureOpts(ds)} onChange={k => put(`{{${k}${fn}}}`)} />
      <button type="button" className="link" onClick={() => put('{{日期}}')}>+ 插入当前日期范围</button>
      <p className="we-n">显示的是当前查询条件下的数，条件变了数也会变。写成 {'{{指标}}'}，不用自己改数字。</p>
    </Section>
    <Section title="外观"><Seg label="外观" items={LOOKS} cur={w.style?.look ?? 'card'} onPick={v => set(withStyle(w, { look: v === 'card' ? undefined : v }))} /></Section>
  </>;
}

export function WebForm({ w, set }: { w: WidgetDef; set: Set }) {
  const e = useEngine(), hosts = e.settings.embedHosts ?? [], url = w.url ?? '', ok = !url || hostAllowed(url, hosts);
  return (
    <Section title="网页">
      <Field label="网页地址" hint="在看板里直接显示这个网页。"><TextBox mono label="网页地址" placeholder="https://" value={url} onChange={v => set({ ...w, url: v.trim() })} /></Field>
      {!hosts.length ? <Notice tone="warn">系统还没有登记可以嵌入的网站，网页显示不出来。请管理员在系统设置里登记网站域名。</Notice>
        : !ok ? <Notice tone="bad">这个网站没有登记，显示不出来。可以用的网站：{hosts.join('、')}</Notice>
        : <Notice>可以嵌入的网站：{hosts.join('、')}。有的网站自己不允许被嵌入，这时会显示一个打开链接。</Notice>}
    </Section>
  );
}
