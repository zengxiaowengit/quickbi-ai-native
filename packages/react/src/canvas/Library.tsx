// 组件库：按分组列出全部组件类型。点击加在最后，拖到画布上放在想放的位置；默认按当前数据集挑好字段，加上就有图。
import { useMemo, useState, type ReactNode } from 'react';
import { starter } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { setOpts } from '../edit/fields';
import { Icon } from '../icons';
import { useStage } from './stage';
import { TypeIcon } from './TypeIcon';

const GROUPS = ['指标', '趋势', '比较', '构成', '关系', '表格', '内容'];

export function Library() {
  const e = useEngine(), ui = useUI(), stage = useStage()!, d = e.board(), [set, setSet] = useState(''), dsId = e.conf.datasets[set] ? set : d.dataset, ds = e.dataset(dsId), [web, setWeb] = useState(false), [q, setQ] = useState('');
  const list = useMemo(() => Object.entries(e.types).map(([type, t]) => ({ type, label: t.label, group: t.group && GROUPS.includes(t.group) ? t.group : '其他', hint: t.hint?.split(/[。；]/)[0], s: starter(type, ds, e.types) })), [e.types, ds]);
  const k = q.trim(), shown = list.filter(x => !k || x.label.includes(k) || x.group.includes(k)), other = dsId !== d.dataset ? { dataset: dsId } : {};
  const add = async (widget: object) => {
    const r = await ui.act('add_widget', { widget });
    if (!r) return false;
    await ui.act('select_widgets', { widgets: [r.widget] });
    // 焦点跟到新组件上：接着就能用方向键挪、Delete 删
    requestAnimationFrame(() => stage.items.get(r.widget)?.focus({ preventScroll: true }));
    return true;
  };
  const entry = (x: (typeof list)[number]): ReactNode => {
    const def = 'def' in x.s && x.type !== 'web' ? { ...x.s.def, ...other } : null, pick = () => (x.type === 'web' ? setWeb(true) : def && void add({ ...def, w: undefined }));
    return (
      <button key={x.type} className="lib-i" aria-disabled={!def && x.type !== 'web'} title={def ? x.hint : 'why' in x.s ? x.s.why : '填好网页地址再添加'}
        onPointerDown={def ? ev => { ev.preventDefault(); ev.currentTarget.focus(); stage.create(ev.nativeEvent, def, x.label, pick); } : undefined}
        // 键盘触发的点击没有指针事件（detail 为 0）；鼠标点击由 stage 判断是点还是拖
        onClick={ev => { if ('why' in x.s) ui.toast(x.s.why); else if (!def || ev.detail === 0) pick(); }}>
        <TypeIcon type={x.type} /><span>{x.label}</span>
      </button>
    );
  };
  return (
    <div className="lib">
      <input type="search" placeholder="搜索组件" aria-label="搜索组件" value={q} onChange={ev => setQ(ev.target.value)} />
      <label className="lib-ds"><span>用哪份数据</span>
        <select value={dsId} onChange={ev => setSet(ev.target.value)}>{setOpts(e).filter(o => !o.off || o.value === dsId).map(o => <option key={o.value} value={o.value}>{o.label}{o.value === d.dataset ? '（看板默认）' : ''}</option>)}</select>
      </label>
      <p className="sub lib-tip">拖到画布上，或点一下直接添加</p>
      {[...GROUPS, '其他'].map(g => { const xs = shown.filter(x => x.group === g); return xs.length > 0 && <section key={g}><h3>{g}</h3><div className="lib-g">{xs.map(entry)}</div>{g === '内容' && web && <WebForm onAdd={async url => { if (await add({ type: 'web', title: '网页', w: 6, url })) setWeb(false); }} onClose={() => setWeb(false)} />}</section>; })}
      {!shown.length && <p className="sub lib-tip">没有叫「{k}」的组件</p>}
      <button className="btn lib-new" onClick={() => ui.panel({ kind: 'widget' })}><Icon.edit />自己挑字段新建</button>
    </div>
  );
}

function WebForm({ onAdd, onClose }: { onAdd(url: string): void; onClose(): void }) {
  const e = useEngine(), [url, setUrl] = useState('https://'), ui = useUI(), hosts = e.settings.embedHosts;
  return (
    <form className="lib-web" onSubmit={ev => { ev.preventDefault(); onAdd(url.trim()); }}>
      <input autoFocus type="url" required aria-label="网页地址" value={url} onChange={ev => setUrl(ev.target.value)} />
      <p className="sub">{hosts.length ? `只能放这些网站：${hosts.join('、')}` : '管理员还没有设置允许嵌入的网站。'}{e.canAdmin && <button type="button" className="link" onClick={() => ui.panel({ kind: 'settings', group: 'link' })}>去设置</button>}</p>
      <p className="row"><button className="btn pri" disabled={!hosts.length}>添加</button><button type="button" className="btn" onClick={onClose}>取消</button></p>
    </form>
  );
}
