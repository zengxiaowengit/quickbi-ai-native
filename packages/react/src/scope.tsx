// 数据范围：现在看到的是谁的范围、能看哪些值、哪天到期、想多看找谁。查不出数时说清是没有权限、暂时读不到权限，还是表没有登记。
// 句子由服务端给（和真正查数时用的是同一段判断），这里只管怎么摆。没接数据权限说明时都不显示。
import { useEffect, useState, type MouseEvent } from 'react';
import { ownersText, VIEW_NAMES, type AccessResult, type Engine, type ScopeInfo, type ScopeRule, type ScopeValue } from '@anbi/core';
import { useEditing, useEngine, useUI, type UI } from './context';
import { explain, setsOf } from './data';
import { Modal } from './edit/kit';
import { Icon } from './icons';
import { Popover } from './Popover';

export type Scope = ScopeInfo & { dataset: string; title: string };
interface Kept { at: number; nonce: number; p: Promise<Scope[]> }
const cache = new WeakMap<Engine, Map<string, Kept>>();
/** 和服务端的权限缓存一样长 */
const KEEP = 5 * 60_000;

/** 当前看板每份数据的范围；还没拿到时为 null。刷新时先留着上一次的 */
export function useScope(): Scope[] | null {
  const e = useEngine(), ok = !!e.source.scope && e.hasBoard(), ids = ok ? setsOf(e) : [], nonce = e.state.nonce, [s, setS] = useState<{ key: string; sets: Scope[] } | null>(null);
  // 换了看板、预览身份，或者数据集、空间成员改过，都要重新读
  const key = JSON.stringify([e.state.dash, e.state.mine, e.meta['space:main']?.version, ...ids.map(id => [id, e.meta[`dataset:${id}`]?.version])]);
  // 页面自己读的，不走命令，免得混进操作记录
  useEffect(() => {
    if (!ok) return;
    let live = true, m = cache.get(e);
    if (!m) cache.set(e, (m = new Map()));
    const box = m;
    let hit = box.get(key);
    if (!hit || hit.nonce !== nonce || Date.now() - hit.at > KEEP) box.set(key, (hit = {
      at: Date.now(), nonce, p: Promise.all(ids.map(id => e.source.scope!(id, e.via(id)).then((x): Scope => ({ ...x, dataset: id, title: e.dataset(id).title }), () => null))).then(xs => { if (xs.includes(null)) box.delete(key); return xs.filter(x => x != null); })
    }));
    void hit.p.then(sets => { if (live) setS({ key, sets }); });
    return () => { live = false; };
  }, [e, key, nonce, ok]); // eslint-disable-line react-hooks/exhaustive-deps
  return ok && s?.key === key ? s.sets : null;
}

/** 给人看的那句话 */
export const saidOf = (s: Scope): string => s.error ?? s.summary ?? (s.by === 'space' ? '能打开这个看板的人，看到的都一样' : '按你的数据权限显示');
/** 只能看到一部分：有一种过滤字段不是“全部” */
export const isPart = (s: Scope) => !s.error && s.rules.some(r => r.values !== 'all');
/** none 一个值都没有，0 行；bad 不出数，不知道能看多少 */
type Level = 'info' | 'none' | 'bad';
export interface Line { level: Level; text: string; sets: Scope[] }
/** 看板标题下面写哪几句：说法一样的合成一句；有要过滤的，就不提“大家看一样的”（每张图上都标着） */
export function scopeLines(sets: Scope[]): Line[] {
  const out = new Map<string, Line>(), some = sets.some(s => s.by !== 'space' || s.error);
  for (const s of sets) {
    if (some && s.by === 'space' && !s.error) continue;
    const text = saidOf(s), x = out.get(text);
    if (x) x.sets.push(s); else out.set(text, { level: s.error ? 'bad' : s.zero ? 'none' : 'info', text, sets: [s] });
  }
  // 查不出数的写在前面
  const rank: Record<Level, number> = { bad: 0, none: 1, info: 2 };
  return [...out.values()].sort((a, b) => rank[a.level] - rank[b.level]);
}
/** 同一个过滤字段在几张表上都有时只说一次 */
export const dimsOf = (rules: ScopeRule[]): ScopeRule[] => [...new Map(rules.map(r => [r.dim, r])).values()];
export const ownersOf = (s: Scope): string[] => [...new Set(s.tables.flatMap(t => t.owner ?? []))];

/** 看板标题下面：现在看的是什么范围。平时一句话；没有权限、查不出数时换成提示和下一步 */
export function ScopeLine() {
  const e = useEngine(), ui = useUI(), edit = useEditing(), sets = useScope() ?? [], [el, setEl] = useState<HTMLElement | null>(null);
  // 用空间账号看全部时，预览身份的按钮已经写明，不再说一遍；编辑时按钮在工具栏上
  const all = scopeLines(sets), many = all.length > 1, tell = all.filter(l => l.level !== 'info'), pv = !edit && hasPreview(e, ui), info = all.filter(l => l.level === 'info' && (!(edit || pv) || l.sets.some(s => s.by === 'rules' || (pv && s.by === 'self'))));
  const more = <button className="link" aria-haspopup="true" aria-expanded={!!el} onClick={(ev: MouseEvent<HTMLElement>) => { const t = ev.currentTarget; setEl(x => (x ? null : t)); }}>数据范围</button>, row = info.length > 0 || pv;
  if (!all.length && !pv) return null;
  return <>
    {tell.map((l, i) => (
      <div key={l.text} className="notice" role="status">
        {l.level === 'none' ? <Icon.lock /> : <Icon.warn />}
        <span>{many && <b>{l.sets.map(s => `「${s.title}」`).join('')}</b>}{l.text}</span>
        {l.level === 'none' ? <Apply s={l.sets[0]} /> : <button className="btn" onClick={() => void ui.act('refresh')}>重试</button>}
        {!row && !i && more}
      </div>
    ))}
    {row && (
      <div className="hd-said">
        {pv && <PreviewScope />}
        {info.map(l => <span key={l.text}>{many && `${l.sets.map(s => `「${s.title}」`).join('')}`}{l.sets[0].by === 'self' ? '能看多少由 SR 决定。发布后，看的人按他们自己的范围看' : l.text}</span>)}
        {sets.length > 0 && more}
      </div>
    )}
    {el && <Popover anchor={el} label="数据范围" onClose={r => { if (r) el.focus(); setEl(null); }}><ScopeDetail sets={sets} /></Popover>}
  </>;
}

/** 搭报表的人才有预览身份 */
const hasPreview = (e: Engine, ui: Pick<UI, 'share'>) => e.canEdit && !!e.conf.space && !!e.source.scope && !ui.share;
/** 搭报表时用谁的身份看数，一直看得见。空间超管可以切换；搭建人固定用自己的账号 */
export function PreviewScope() {
  const e = useEngine(), ui = useUI(), mine = e.state.mine;
  if (!hasPreview(e, ui)) return null;
  if (!e.isOwner) return <span className="hd-acct" title="搭建人预览时用自己的 SR 账号，能看多少由 SR 决定。发布以后，看的人按他们自己的范围看"><Icon.lock /><span>预览用我自己的账号</span></span>;
  const to = (scope: 'all' | 'mine') => () => void ui.act('set_preview_scope', { scope });
  return (
    <button className={`hd-acct${mine ? ' on' : ''}`} aria-haspopup="true" title="预览时看哪些数据。只影响你自己，不影响别人" onClick={ev => ui.menu(ev.currentTarget, [
      { caption: '预览时看哪些数据' }, { label: '全部数据', hint: '用空间账号', checked: !mine, run: to('all') }, { label: '按我的权限', hint: '和看的人一样过滤', checked: mine, run: to('mine') }
    ])}><Icon.eye /><span>{mine ? '按我的权限' : '全部数据'}</span><Icon.down /></button>
  );
}

/** 每张图右上角：点开看这张图用的范围。看板里两种看数方式都有时写出是哪一种；只有一种时标题下面已经说清，不逐张写，和“更多”一样指到才显示 */
export function CardScope({ id, brief }: { id: string; /** 图窄，只留图标 */ brief?: boolean }) {
  const sets = useScope(), s = sets?.find(x => x.dataset === id), [el, setEl] = useState<HTMLElement | null>(null);
  if (!sets || !s) return null;
  const mix = sets.some(x => x.view !== s.view), bad = s.error || s.zero;
  return <>
    <button className={`cd-scope${bad ? ' bad' : mix ? '' : ' quiet'}`} aria-haspopup="true" aria-expanded={!!el} aria-label={`数据范围：${VIEW_NAMES[s.view]}`} title={`数据范围：${saidOf(s)}`} onClick={ev => { const t = ev.currentTarget; setEl(x => (x ? null : t)); }}><Icon.lock />{mix && !brief && <span>{VIEW_NAMES[s.view]}</span>}</button>
    {el && <Popover anchor={el} label="数据范围" onClose={r => { if (r) el.focus(); setEl(null); }}><ScopeDetail sets={[s]} /></Popover>}
  </>;
}

/** 一次最多列多少个值，再多没有人看 */
const SHOW = 30;
function Values({ r }: { r: ScopeRule }) {
  const vs = r.values === 'all' ? [] : r.values, from = (v: ScopeValue, end: string) => [v.source, v.until && `${v.until} ${end}`].filter(Boolean).join('，');
  return (
    <div className="hd-vals"><h5>{r.label}</h5>
      {r.values === 'all' ? <p>全部</p> : !vs.length && <p>没有能看的</p>}
      <ul>
        {vs.slice(0, SHOW).map(v => <li key={v.value}><span>{v.label}</span><small>{from(v, '到期')}</small></li>)}
        {vs.length > SHOW && <li><small>还有 {vs.length - SHOW} 个</small></li>}
        {r.expired?.map(v => <li key={v.value} className="gone"><span>{v.label}</span><small>{from(v, '已到期')}</small></li>)}
      </ul>
    </div>
  );
}
function ScopeDetail({ sets }: { sets: Scope[] }) {
  const e = useEngine(), day = (id: string) => { try { const d = e.dataRange(id) as { to: string; error?: string }; return d.error ? '' : `，数据到 ${d.to}`; } catch { return ''; } };
  return (
    <div className="hd-scope">
      {sets.map(s => { const who = ownersOf(s), no = e.noRows(s.dataset); return (
        <section key={s.dataset}>
          <h4>{s.title}<small>{VIEW_NAMES[s.view]}</small></h4>
          {/* 能看的值下面逐个列着，不再用一句话重复 */}
          {(s.error || s.zero || s.by !== 'rules' || !s.rules.length) && <p className={s.error ? 'bad' : undefined}>{saidOf(s)}</p>}
          {!s.error && dimsOf(s.rules).map(r => <Values key={r.dim} r={r} />)}
          {!!s.masked?.length && <p className="sub">这些字段打了码：{s.masked.join('、')}</p>}
          {no && <p className="sub">不能看明细和导出。需要的话请联系{ownersText(e.conf.space)}</p>}
          {s.by === 'rules' && !s.error && isPart(s) && <p className="sub">想看更多，可以申请{who.length ? `，由${who.join('、')}审批` : ''}。批准后最多 5 分钟生效。</p>}
          {s.tables.length > 0 && <p className="sub">来源：{s.tables.map(t => t.title ?? t.name).join('、')}{day(s.dataset)}</p>}
          {isPart(s) && !s.zero && <Apply s={s} />}
        </section>
      ); })}
    </div>
  );
}

/** 去申请数据权限：接入方给了申请页就打开它，否则在这里填单子 */
export function Apply({ s }: { s?: Scope }) {
  const e = useEngine(), ui = useUI(), url = s?.applyUrl;
  if (!s || s.by === 'space') return null;
  if (url && /^(https?:\/\/|\/(?!\/)|\.\/)/i.test(url)) return <a className="btn" href={url} target="_blank" rel="noopener noreferrer">申请数据权限</a>;
  return e.source.requestAccess ? <button className="btn" onClick={() => ui.panel({ kind: 'access', dataset: s.dataset })}>申请数据权限</button> : null;
}

/** 图里不出数的原因：是权限的事时这样说，和空数据、连不上分得清。没有这回事时返回 null */
export function Blocked({ id }: { id: string }) {
  const ui = useUI(), s = useScope()?.find(x => x.dataset === id);
  if (s?.zero) return <div className="cd-state"><Icon.lock /><b>没有数据权限</b><p>{saidOf(s)}</p></div>;
  if (!s?.error) return null;
  const x = explain({ status: 422, message: s.error });
  return <div className="cd-state" role="alert"><Icon.warn /><b>{x.title}</b><p>{x.hint}</p>{x.retry && <button className="btn" onClick={() => void ui.act('refresh')}>重试</button>}</div>;
}

const DAYS = [[30, '30 天'], [90, '90 天'], [180, '半年'], [365, '一年'], [0, '长期']] as const;
export function AccessDialog({ dataset, onClose }: { dataset: string; onClose(): void }) {
  const e = useEngine(), ds = e.dataset(dataset), s = useScope()?.find(x => x.dataset === dataset), rules = dimsOf(s?.rules ?? []).filter(r => r.values !== 'all'), tables = s?.tables.map(t => t.name) ?? [], [tb, setTb] = useState('');
  const [at, setAt] = useState(0), [want, setWant] = useState(''), [purpose, setPurpose] = useState(''), [days, setDays] = useState(90), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [done, setDone] = useState<AccessResult | null>(null);
  const rule = rules[at], values = want.split(/[、,，;；\s]+/).filter(Boolean), table = rule?.table ?? (tb || tables[0] || ds.table || ''), ready = !!table && !!purpose.trim() && (!rule || values.length > 0);
  const go = async () => {
    setBusy(true); setErr('');
    try { setDone(await e.run('request_access', { table, purpose: purpose.trim(), days, ...(rule && { dim: rule.dim, values }) }, 'user')); }
    catch (x) { setErr((x as Error).message); }
    setBusy(false);
  };
  if (done) return (
    <Modal title="申请数据权限" size="sm" onClose={onClose} foot={<><span className="gap" /><button className="btn pri" onClick={onClose}>知道了</button></>}>
      <div className="ask"><p><b>{done.message}</b></p><p className="sub">{done.status === 'pending' ? '审批通过后刷新看板就能看到。' : '刷新看板再看一下；还是空的话，请联系数据平台。'}</p>{done.url && /^https?:\/\//i.test(done.url) && <p><a href={done.url} target="_blank" rel="noopener noreferrer">查看申请进度</a></p>}</div>
    </Modal>
  );
  return (
    <Modal title="申请数据权限" sub={<span className="sub">{ds.title}</span>} size="sm" onClose={onClose} foot={<><span className="pub-err" role="alert">{err}</span><span className="gap" /><button className="btn" onClick={onClose}>取消</button><button className="btn pri" disabled={busy || !ready} onClick={() => void go()}>{busy ? '正在提交…' : '提交申请'}</button></>}>
      <div className="ask">
        {!rule && tables.length > 1 && <label><span>申请哪张表</span><select value={table} onChange={ev => setTb(ev.target.value)}>{s!.tables.map(t => <option key={t.name} value={t.name}>{t.title ?? t.name}</option>)}</select></label>}
        {rules.length > 1 && <label><span>按什么申请</span><select value={at} onChange={ev => { setAt(+ev.target.value); setWant(''); }}>{rules.map((r, i) => <option key={i} value={i}>{r.label}</option>)}</select></label>}
        {rule && <label><span>想看哪些{rule.label}（多个用顿号隔开）</span><input value={want} onChange={ev => setWant(ev.target.value)} />{rule.values.length > 0 && <small>现在能看：{(rule.values as ScopeValue[]).slice(0, SHOW).map(v => v.label).join('、')}{rule.values.length > SHOW && ` 等 ${rule.values.length} 个`}</small>}</label>}
        <label><span>用来做什么（审批人据此判断）</span><textarea rows={3} maxLength={500} value={purpose} onChange={ev => setPurpose(ev.target.value)} /></label>
        <label><span>有效期</span><select value={days} onChange={ev => setDays(+ev.target.value)}>{DAYS.map(([n, t]) => <option key={n} value={n}>{t}</option>)}</select></label>
      </div>
    </Modal>
  );
}
