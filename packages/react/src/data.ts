// 组件取数：条件不变不重查；切页签、切看板回来先显示上次的结果；条件变了旧图留着，新数据到了再换；失败时说人话，能重试。
import { useCallback, useEffect, useState } from 'react';
import { hasData, type BIError, type Engine, type WidgetData, type WidgetDef } from '@anbi/core';

const EMPTY: WidgetData = { cols: [], rows: [], sql: '' };
/** 上次的结果留多久：超过后仍先显示，同时重查 */
const KEEP = 5 * 60_000, MAX_KEPT = 200;

/** 取数失败怎么说：title 是发生了什么，hint 是可以怎么办 */
export interface Fail { title: string; hint: string; retry: boolean; /** 没有权限，可以去申请 */ deny?: boolean }
export function explain(err: unknown): Fail {
  const x = err as Partial<BIError> & { message?: string }, status = x?.status ?? 0, msg = String(x?.message ?? err ?? '').trim(), said = /[一-龥]/.test(msg);
  if (/暂时读不到/.test(msg)) return { title: '暂时读不到你的权限', hint: msg.replace(/^.*?暂时读不到你的权限，所以/, ''), retry: true };
  if (/failed to fetch|连不上|networkerror/i.test(msg) || (status === 503 && !said)) return { title: '连不上数据服务', hint: /请联系/.test(msg) ? msg : '检查一下网络，或者稍后重试。', retry: true };
  if (status === 503) return { title: '暂时查不了数', hint: msg, retry: true };
  if (status === 504 || /超时|timed? ?out/i.test(msg)) return { title: '查询超时了', hint: '数据量比较大，可以缩短时间范围或加上筛选条件再试。', retry: true };
  if (status === 401) return { title: '登录已过期', hint: '刷新页面重新登录后再看。', retry: false };
  // 表没有登记过滤方式、范围太大、SQL 不能用：重试没有用，要找人改
  if (status === 422) return { title: '这份数据查不出数', hint: msg, retry: false };
  if (/没有打开明细/.test(msg)) return { title: '这个看板不能看明细', hint: msg, retry: false };
  if (status === 403 && said && !/权限|无权/.test(msg)) return { title: '不能看这份数据', hint: msg, retry: false };
  if (status === 403 || /没有权限|无权|access denied/i.test(msg)) return { title: '你没有这份数据的权限', hint: said ? msg : '需要的话请申请数据权限。', retry: true, deny: true };
  if (status >= 500) return { title: '查询没有成功', hint: msg || '数据服务返回了错误，稍后重试。', retry: true };
  return { title: '这个组件显示不出来', hint: msg || '原因不明，可以重试一次。', retry: true };
}

/** 看板用到的数据集，默认的在前 */
export const setsOf = (e: Engine) => { const d = e.board(); return [...new Set([d.dataset, ...d.widgets.filter(w => !e.types[w.type]?.still).map(w => w.dataset ?? d.dataset)])]; };

/** 这次的结果是不是空的。有行、但指标因为口径不能出数的，由组件自己显示“—”和原因 */
export const isBlank = (e: Engine, w: WidgetDef, d: WidgetData) => {
  const t = e.types[w.type];
  return !t?.still && (!d.rows.length || (w.type !== 'detail' && w.type !== 'cross' && !hasData(d) && !d.notes?.length));
};

/** 去掉“第几次刷新”以后的请求标识：只是刷新时两次相同，条件变了才不同 */
export function sameAsk(a: string, b: string) {
  if (a === b) return true;
  if (!a || !b) return false;
  const [x, y] = [a, b].map(k => { const v = JSON.parse(k) as unknown[]; v[4] = 0; return JSON.stringify(v); });
  return x === y;
}

interface Got { key: string; d: WidgetData; /** 查出这份数据时的组件定义（已套用切换项）：新数据没到之前按它画 */ def: WidgetDef; at: number }
const kept = new WeakMap<Engine, Map<string, Got>>();
const keptOf = (e: Engine) => { let m = kept.get(e); if (!m) kept.set(e, (m = new Map())); return m; };

export interface Loaded {
  d: WidgetData;
  /** 和 d 对应的组件定义 */
  def: WidgetDef;
  /** 已经有结果（成功或失败） */
  loaded: boolean;
  /** 正在查 */
  busy: boolean;
  /** 显示的还是上一个条件的结果：变淡 */
  old: boolean;
  /** 取数失败，没有可显示的结果 */
  err: Fail | null;
  /** 自动刷新没成功，显示的是上次的结果 */
  late: Fail | null;
  retry(): void;
}

/** on 为 false 时先不查（还没滚动到附近） */
export function useWidgetData(e: Engine, w: WidgetDef, on = true): Loaded {
  const key = e.requestKey(w), slot = `${e.state.dash}/${w.id}`, box = keptOf(e);
  const [s, setS] = useState<{ got: Got | null; err: Fail | null; late: Fail | null; busy: boolean }>(() => ({ got: box.get(slot) ?? null, err: null, late: null, busy: true })), [n, setN] = useState(0);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const ctrl = new AbortController(), hit = box.get(slot);
    if (hit?.key === key && Date.now() - hit.at < KEEP && !n) { setS({ got: hit, err: null, late: null, busy: false }); return; }
    setS(x => ({ ...x, busy: true }));
    const def = e.eff(w);
    e.widgetData(w, ctrl.signal).then(d => {
      const got = { key, d, def, at: Date.now() };
      // 编辑器里预览的草稿不留：它和看板上的组件是同一个 id
      if (e.hasBoard() && e.board().widgets.includes(w)) { box.delete(slot); box.set(slot, got); if (box.size > MAX_KEPT) box.delete(box.keys().next().value!); }
      if (live) setS({ got, err: null, late: null, busy: false });
    }, x => {
      if (!live) return;
      const err = explain(x);
      // 一时读不到的留着上一次的数；权限收回、数据集不能用了，就不再显示原来的
      setS(p => (p.got && !p.err && err.retry && !err.deny && sameAsk(p.got.key, key) ? { ...p, late: err, busy: false } : { got: { key, d: { ...EMPTY, error: err.title }, def, at: 0 }, err, late: null, busy: false }));
    });
    // 条件变了或者离开这个看板：旧查询不用再跑
    return () => { live = false; ctrl.abort(); };
  }, [key, on, n]); // eslint-disable-line react-hooks/exhaustive-deps
  const retry = useCallback(() => setN(x => x + 1), []), g = s.got, fresh = g?.key === key;
  return { d: g?.d ?? EMPTY, def: g && !fresh ? g.def : e.eff(w), loaded: !!g, busy: s.busy || !fresh, old: !!g && !fresh && !sameAsk(g.key, key), err: s.err, late: s.late, retry };
}
