// 数据范围：告诉看的人能看哪些数据、按谁的账号查、去哪申请。只在接了数据权限说明时显示。
import { useEffect, useState, type MouseEvent } from 'react';
import type { AccessResult, Engine, ScopeInfo } from '@anbi/core';
import { useEngine, useUI } from './context';
import { setsOf } from './data';
import { Modal } from './edit/kit';
import { Icon } from './icons';
import { Popover } from './Popover';

export type Scope = ScopeInfo & { dataset: string; title: string };
const cache = new WeakMap<Engine, Map<string, { at: number; p: Promise<Scope[]> }>>();
const KEEP = 10 * 60_000;

/** 当前看板的数据范围；还没拿到时为 null */
export function useScope(): Scope[] | null {
  const e = useEngine(), key = `${e.state.dash}|${e.drafting}|${e.hasBoard() ? setsOf(e).join() : ''}`, [s, setS] = useState<{ key: string; sets: Scope[] } | null>(null), ok = !!e.source.scope && e.hasBoard();
  // 页面自己读的，不走命令，免得混进操作记录
  useEffect(() => {
    if (!ok) return;
    let live = true, m = cache.get(e);
    if (!m) cache.set(e, (m = new Map()));
    let hit = m.get(key);
    if (!hit || Date.now() - hit.at > KEEP) m.set(key, (hit = { at: Date.now(), p: Promise.all(setsOf(e).map(async id => ({ dataset: id, title: e.dataset(id).title, ...(await e.source.scope!(id, e.state.dash)) }))) }));
    hit.p.then(sets => { if (live) setS({ key, sets }); }, () => { m.delete(key); if (live) setS({ key, sets: [] }); });
    return () => { live = false; };
  }, [e, key, ok]);
  return ok && s?.key === key ? s.sets : null;
}

/** 一句话说明范围。none：有数据一点都看不到；part：只能看一部分 */
export function scopeBrief(sets: Scope[]): { text: string; level: 'none' | 'part' | 'all' } {
  const rules = sets.flatMap(s => s.rules), by = new Map(rules.flatMap(r => (r.values === 'all' ? [] : [[r.label, r.values] as const])));
  const none = [...by].filter(([, v]) => !v.length).map(([l]) => l);
  if (none.length) return { text: `还没给你开通能看哪些${none.join('、')}`, level: 'none' };
  if (by.size) return { text: [...by].map(([l, v]) => `${l}：${v.slice(0, 2).join('、')}${v.length > 2 ? ` 等 ${v.length} 个` : ''}`).join('，'), level: 'part' };
  return { text: sets.length && sets.every(s => s.by === 'platform') ? '大家看到的都一样' : '全部', level: 'all' };
}

/** 一点都看不到的数据集 */
export const denied = (sets: Scope[] | null): Scope[] => (sets ?? []).filter(s => !s.error && scopeBrief([s]).level === 'none');

export function ScopeChip() {
  const all = useScope(), none = denied(all), sets = (all ?? []).filter(s => !s.error && !none.includes(s)), [el, setEl] = useState<HTMLElement | null>(null);
  if (!sets.length) return null;
  return (
    <>
      <button className="hd-chip" aria-haspopup="true" aria-expanded={!!el} title="你在这个看板里能看到哪些数据" onClick={(ev: MouseEvent<HTMLElement>) => { const t = ev.currentTarget; setEl(x => (x ? null : t)); }}><Icon.lock /><span>数据范围 {scopeBrief(sets).text}</span></button>
      {el && <Popover anchor={el} label="数据范围" onClose={r => { if (r) el.focus(); setEl(null); }}><ScopeDetail sets={sets} /></Popover>}
    </>
  );
}

/** 有的数据一点都看不到：放在标题下面，说清楚为什么是空的、去哪申请 */
export function NoAccess() {
  const none = denied(useScope());
  if (!none.length) return null;
  return (
    <div className="notice" role="status">
      <Icon.lock /><span><b>你还没有「{none.map(s => s.title).join('」「')}」的数据权限</b>，{scopeBrief(none).text}，用到它的组件都是空的</span>
      <Apply dataset={none[0].dataset} />
    </div>
  );
}

function ScopeDetail({ sets }: { sets: Scope[] }) {
  return (
    <div className="hd-scope">
      {sets.some(s => s.by === 'self') && <p className="lead">同一个看板，不同的人看到的数可能不一样，由数据权限决定。</p>}
      {sets.map(s => (
        <section key={s.dataset}>
          <h4>{s.title}</h4>
          <p className="sub">{s.by === 'platform' ? '用公共账号查，能打开看板的人看到的都一样' : '用你的账号查'}</p>
          {s.rules.length ? <dl>{s.rules.map((r, i) => (
            <div key={i}><dt title={r.table}>{r.label}</dt><dd>
              {r.values === 'all' ? '全部' : r.values.join('、')}
              {r.expires && <i>有效期到 {r.expires}</i>}{r.pending && <i>规则刚改过，还没生效</i>}
            </dd></div>
          ))}</dl> : <p className="sub">没有按行限制，能看全部数据。</p>}
          {!!s.masked?.length && <p className="sub">这些字段打了码：{s.masked.join('、')}</p>}
          {s.by === 'self' && scopeBrief([s]).level === 'part' && <Apply dataset={s.dataset} />}
        </section>
      ))}
    </div>
  );
}

/** 去申请数据权限：接入方给了申请页就打开它，否则在这里填单子 */
export function Apply({ dataset }: { dataset: string }) {
  const e = useEngine(), ui = useUI(), s = useScope()?.find(x => x.dataset === dataset), url = s?.applyUrl;
  if (url && /^(https?:\/\/|\/(?!\/)|\.\/)/i.test(url)) return <a className="btn" href={url} target="_blank" rel="noopener noreferrer">申请数据权限</a>;
  return e.source.requestAccess && s?.by !== 'platform' ? <button className="btn" onClick={() => ui.panel({ kind: 'access', dataset })}>申请数据权限</button> : null;
}

const DAYS = [[30, '30 天'], [90, '90 天'], [180, '半年'], [365, '一年'], [0, '长期']] as const;
export function AccessDialog({ dataset, onClose }: { dataset: string; onClose(): void }) {
  const e = useEngine(), ds = e.dataset(dataset), rules = (useScope()?.find(s => s.dataset === dataset)?.rules ?? []).filter(r => r.values !== 'all');
  const [at, setAt] = useState(0), [want, setWant] = useState(''), [purpose, setPurpose] = useState(''), [days, setDays] = useState(90), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [done, setDone] = useState<AccessResult | null>(null);
  const rule = rules[at], values = want.split(/[、,，;；\s]+/).filter(Boolean), table = rule?.table ?? ds.table ?? '', ready = !!table && !!purpose.trim() && (!rule || values.length > 0);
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
        {rules.length > 1 && <label><span>按什么申请</span><select value={at} onChange={ev => { setAt(+ev.target.value); setWant(''); }}>{rules.map((r, i) => <option key={i} value={i}>{r.label}</option>)}</select></label>}
        {rule && <label><span>想看哪些{rule.label}（多个用顿号隔开）</span><input value={want} onChange={ev => setWant(ev.target.value)} />{rule.values.length > 0 && <small>现在能看：{(rule.values as string[]).join('、')}</small>}</label>}
        <label><span>用来做什么（审批人据此判断）</span><textarea rows={3} maxLength={500} value={purpose} onChange={ev => setPurpose(ev.target.value)} /></label>
        <label><span>有效期</span><select value={days} onChange={ev => setDays(+ev.target.value)}>{DAYS.map(([n, t]) => <option key={n} value={n}>{t}</option>)}</select></label>
      </div>
    </Modal>
  );
}
