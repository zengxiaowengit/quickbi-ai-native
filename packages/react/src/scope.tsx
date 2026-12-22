// 数据范围：告诉看的人“你能看哪些数据、按谁的账号查、去哪申请”。只在接了数据权限说明时显示。
import { useEffect, useState, type MouseEvent } from 'react';
import type { Engine, ScopeInfo } from '@anbi/core';
import { useEngine } from './context';
import { Icon } from './icons';
import { Popover } from './Popover';

export type Scope = ScopeInfo & { dataset: string; title: string };
const cache = new WeakMap<Engine, Map<string, { at: number; p: Promise<Scope[]> }>>();
const KEEP = 10 * 60_000;

/** 当前看板的数据范围；还没拿到时为 null */
export function useScope(want = true): Scope[] | null {
  const e = useEngine(), key = `${e.state.dash}|${e.drafting}|${e.hasBoard() ? [e.board().dataset, ...e.board().widgets.map(w => w.dataset ?? '')].join() : ''}`, [s, setS] = useState<{ key: string; sets: Scope[] } | null>(null), ok = want && !!e.source.scope && e.hasBoard();
  useEffect(() => {
    if (!ok) return;
    let live = true, m = cache.get(e);
    if (!m) cache.set(e, (m = new Map()));
    let hit = m.get(key);
    if (!hit || Date.now() - hit.at > KEEP) m.set(key, (hit = { at: Date.now(), p: e.run('get_data_scope', {}, 'user').then(r => r.datasets as Scope[]) }));
    hit.p.then(sets => { if (live) setS({ key, sets }); }, () => { m.delete(key); if (live) setS({ key, sets: [] }); });
    return () => { live = false; };
  }, [e, key, ok]);
  return ok && s?.key === key ? s.sets : null;
}

/** 一句话说明范围。none：有数据一点都看不到；part：只能看一部分 */
export function scopeBrief(sets: Scope[]): { text: string; level: 'none' | 'part' | 'all' } {
  const rules = sets.flatMap(s => s.rules), by = new Map(rules.flatMap(r => (r.values === 'all' ? [] : [[r.label, r.values] as const])));
  const none = [...by].filter(([, v]) => !v.length).map(([l]) => l);
  if (none.length) return { text: `没有${none.join('、')}的数据权限`, level: 'none' };
  if (by.size) return { text: [...by].map(([l, v]) => `${l}：${v.slice(0, 2).join('、')}${v.length > 2 ? ` 等 ${v.length} 个` : ''}`).join('，'), level: 'part' };
  return { text: sets.length && sets.every(s => s.by === 'platform') ? '大家看到的都一样' : '全部', level: 'all' };
}

export function ScopeChip() {
  const sets = useScope(), [el, setEl] = useState<HTMLElement | null>(null);
  if (!sets?.length || sets.every(s => s.error)) return null;
  const b = scopeBrief(sets.filter(s => !s.error));
  return (
    <>
      <button className={`hd-chip${b.level === 'none' ? ' bad' : ''}`} aria-haspopup="true" aria-expanded={!!el} title="你在这个看板里能看到哪些数据" onClick={(ev: MouseEvent<HTMLElement>) => { const t = ev.currentTarget; setEl(x => (x ? null : t)); }}><Icon.lock /><span>数据范围 {b.text}</span></button>
      {el && <Popover anchor={el} label="数据范围" onClose={r => { if (r) el.focus(); setEl(null); }}><ScopeDetail sets={sets} /></Popover>}
    </>
  );
}

export function ScopeDetail({ sets }: { sets: Scope[] }) {
  const apply = sets.find(s => s.applyUrl)?.applyUrl;
  return (
    <div className="hd-scope">
      <p className="lead">同一个看板，不同的人看到的数可能不一样，由数据权限决定。</p>
      {sets.map(s => (
        <section key={s.dataset}>
          <h4>{s.title}</h4>
          {s.error ? <p className="sub">{s.error}</p> : <>
            <p className="sub">{s.by === 'platform' ? `用公共账号查，能打开看板的人看到的都一样` : `用你的账号查`}{s.account && `（${s.account}）`}</p>
            {s.rules.length ? <dl>{s.rules.map((r, i) => (
              <div key={i}><dt title={r.table}>{r.label}</dt><dd>
                {r.values === 'all' ? '全部' : r.values.length ? r.values.join('、') : <b className="bad">没有权限，看不到</b>}
                {r.expires && <i>有效期到 {r.expires.slice(0, 10)}</i>}{r.pending && <i>有申请正在审批</i>}
              </dd></div>
            ))}</dl> : <p className="sub">没有按行限制，能看全部数据。</p>}
            {!!s.masked?.length && <p className="sub">这些字段打了码：{s.masked.join('、')}</p>}
          </>}
        </section>
      ))}
      {apply && /^(https?:\/\/|\/(?!\/)|\.\/)/i.test(apply) && <a className="btn" href={apply} target="_blank" rel="noopener noreferrer">申请数据权限</a>}
    </div>
  );
}
