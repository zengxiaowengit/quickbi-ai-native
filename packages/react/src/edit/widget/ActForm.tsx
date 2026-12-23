// 交互页：点一下图里的内容会发生什么。
import { useRef } from 'react';
import { hostAllowed, isTime, type Dataset, type WidgetDef, type WidgetType } from '@anbi/core';
import { useEngine } from '../../context';
import { below, dimOpts, fieldName, levelChains } from '../fields';
import { Combo, Notice, Picker, Section, Seg, Switch } from '../kit';
import { prune } from './model';

export function ActForm({ w, ds, t, set }: { w: WidgetDef; ds: Dataset; t: WidgetType; set(w: WidgetDef): void }) {
  const e = useEngine(), box = useRef<HTMLTextAreaElement>(null), p = (x: Partial<WidgetDef>) => set(prune({ ...w, ...x })), d0 = w.dims?.[0], clickable = !!(w.dims?.some(k => !isTime(k)) || w.series || w.cols), go = w.href != null ? 'href' : w.jump != null ? 'jump' : '';
  if (t.still) return <Notice>文字和网页组件没有点击操作。文字里可以写链接。</Notice>;
  if (!clickable) return <Notice>放了维度的图才能点。现在只有指标或时间，先在“数据”页加一个维度。</Notice>;
  const canDrill = t.dims?.[1] === 1 && d0 && !isTime(d0), path = d0 ? below(ds, d0) : [], boards = Object.entries(e.conf.dashboards).filter(([b]) => b !== e.state.dash), used = [...new Set([...(w.dims ?? []), ...(w.series ? [w.series] : []), ...(w.cols ? [w.cols] : []), ...(w.drill ?? [])])].filter(k => !isTime(k));
  const insert = (k: string) => { const el = box.current, cur = w.href ?? '', at = el?.selectionStart ?? cur.length, to = el?.selectionEnd ?? at; p({ href: `${cur.slice(0, at)}{${k}}${cur.slice(to)}` }); };
  const bad = w.href && !/^https?:\/\//.test(w.href) ? '地址要以 http:// 或 https:// 开头' : '';
  return <>
    <Section title="联动" brief={w.link ? '开' : '关'}>
      <Switch label="点一下，其他图只看这一项" hint="再点一次取消。只影响这个看板里有同名字段的图。" checked={!!w.link} onChange={v => p({ link: v || undefined })} />
    </Section>
    <Section title="下钻" brief={w.drill?.map(k => fieldName(ds, k)).join(' → ')}>
      {!canDrill ? <p className="we-n">{w.type === 'cross' ? '交叉表放多个行维度就能逐层展开，不用设下钻。' : t.dims?.[1] !== 1 ? '这种图不支持下钻。' : '第一个维度是时间时不用下钻，改时间粒度就能看更细。'}</p> : <>
        <Switch label="点一下，看下一级" hint="例如：大区 → 省份 → 城市。图上会显示现在在哪一级，可以一级级返回。" checked={!!w.drill} onChange={v => p({ drill: v ? (path.length > 1 ? path : [d0, ...Object.keys(ds.dims).filter(k => k !== d0).slice(0, 1)]) : undefined })} />
        {w.drill && <Picker label="下钻路径" max={6} locked={1} value={w.drill} options={dimOpts(ds)} onChange={v => p({ drill: v.length > 1 ? v : undefined })} />}
        {w.drill && path.length < 2 && <p className="we-n">数据集里没有登记「{fieldName(ds, d0)}」的下级，路径要自己排。{levelChains(ds).length > 0 ? '' : '在数据集的字段里填“上级”以后，会自动带出来。'}</p>}
      </>}
    </Section>
    <Section title="跳转" brief={w.jump ? e.conf.dashboards[w.jump]?.title ?? w.jump : w.href}>
      <Seg label="点击后跳转" items={[['', '不跳转'], ['jump', '打开看板'], ['href', '打开网页']] as const} cur={go} onPick={v => p({ jump: v === 'jump' ? boards[0]?.[0] : undefined, href: v === 'href' ? 'https://' : undefined })} />
      {go === 'jump' && <><Combo label="跳到哪个看板" value={w.jump} options={boards.map(([b, d]) => ({ value: b, label: d.title, group: e.folderOf(b)?.title, hint: d.desc }))} onChange={v => p({ jump: v })} /><p className="we-n">点中的内容和现在的查询条件会一起带过去。</p></>}
      {go === 'jump' && !boards.length && <Notice>还没有别的看板可以跳。</Notice>}
      {go === 'href' && <>
        <textarea ref={box} className="inp k-mono" rows={3} aria-label="网页地址" placeholder="https://crm.example.com/customer?id={cust_id}" value={w.href} onChange={ev => p({ href: ev.target.value })} />
        <div className="we-ins"><span>插入点中的取值</span>{used.map(k => <button key={k} type="button" onClick={() => insert(k)}>{fieldName(ds, k)}</button>)}</div>
        {bad ? <Notice tone="bad">{bad}</Notice> : w.href && w.href.length > 8 && !hostAllowed(w.href.replace(/\{[^}]*\}/g, 'x'), e.settings.embedHosts) && <Notice tone="warn">这个网站没有登记，点了打不开。{e.settings.embedHosts.length ? `可以用的网站：${e.settings.embedHosts.join('、')}` : '请管理员在「系统设置 → 链接和嵌入」里登记。'}</Notice>}
        <p className="we-n">在新窗口打开。{'{字段}'}会换成点中的那一项。</p>
      </>}
    </Section>
    {[w.link, w.drill, go].filter(Boolean).length > 1 && <Notice>开了多种操作，点一下会弹出菜单，由看的人选要做哪一种。</Notice>}
  </>;
}
