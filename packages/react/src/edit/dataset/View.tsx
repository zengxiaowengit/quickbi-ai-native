// 看数方式：各看各的，还是大家看一样的。空间超管才能改，改之前把影响列清楚。
import { ownersText, tablesOf, VIEW_NAMES, type Dataset, type ViewImpact } from '@anbi/core';
import type { ReactNode } from 'react';
import { useEngine, useUI } from '../../context';
import { Choice, Notice, useRead, useRun } from '../kit';

type View = 'each' | 'same';
const DESC: Record<View, string> = { each: '按每个人的权限过滤。适合各部门只该看自己那部分的数据。', same: '能打开看板的人看到的都一样，是全部数据。适合全公司看同一个数。' };
const names = (xs: { title: string }[]) => xs.map(b => `「${b.title}」`).join('');

/** 改之前要告诉他的几件事 */
export function viewNotes(to: View, x: ViewImpact): { lines: string[]; danger: boolean } {
  const roles = [...new Set(x.boards.flatMap(b => b.roles))], who = x.people != null ? `能打开的有 ${x.people} 人${roles.length ? `（${roles.join('、')}）` : ''}` : `${roles.length ? `能打开的是${roles.join('、')}，` : '能打开的'}人数暂时查不到`, hit = x.boards.length ? `马上影响 ${x.boards.length} 个已发布的看板：${names(x.boards)}。${who}，` : '还没有已发布的看板用到它。';
  return to === 'same'
    ? { danger: x.filtered.length > 0, lines: [...x.filtered.map(t => `${t.table} 登记了按${t.labels.join('、')}过滤。改了以后，这个数据集不再过滤。`), `${hit}${x.boards.length ? '都会看到全部数据。' : ''}`, '以后新建的看板用到它，也不过滤。'] }
    : { danger: x.unregistered.length > 0, lines: [`${hit}${x.boards.length ? '每个人只看到自己范围内的数据，没有范围的人看到 0 行。' : ''}`, ...(x.unregistered.length ? [`${x.unregistered.join('、')} 没有登记过滤方式，改了以后查不出数，用到它的看板也不能发布。`] : [])] };
}

export function ViewForm({ ds }: { ds: Dataset }) {
  const e = useEngine(), ui = useUI(), cur: View = ds.view ?? 'each', { data, err, loading, reload } = useRead<ViewImpact>('check_dataset_view', { dataset: ds.id }, [ds.id, ds.view, ds.table, ds.sql]), { run, busy, err: failed } = useRun();
  const off = !e.isOwner ? `${ownersText(e.conf.space)}才能改` : !data ? (loading ? '正在读取影响' : '影响读不到，先不能改') : undefined;
  const pick = async (to: View) => {
    if (to === cur || !data || busy) return;
    const { lines, danger } = viewNotes(to, data);
    if (!(await ui.confirm({ title: `改成“${VIEW_NAMES[to]}”`, ok: `改成${VIEW_NAMES[to]}`, danger, text: <div className="ds-say">{lines.map(x => <p key={x}>{x}</p>)}</div> }))) return;
    if (await run('set_dataset_view', { dataset: ds.id, view: to })) ui.toast('已修改，马上生效');
  };
  const how = (t: string): ReactNode => { const f = data!.filtered.find(x => x.table === t); return f ? `按${f.labels.join('、')}过滤` : data!.unregistered.includes(t) ? <span className="ds-bad">没有登记过滤方式</span> : '不用过滤'; };
  return (
    <div className="ds-view">
      <Choice label="看数方式" cur={cur} onPick={v => void pick(v)} items={(['each', 'same'] as const).map(value => ({ value, title: VIEW_NAMES[value], desc: DESC[value], off: value === cur ? undefined : off }))} />
      {ds.viewBy && <p className="sub">{ds.viewBy} {ds.viewAt} 设为“{VIEW_NAMES.same}”</p>}
      {failed && <Notice tone="bad">{failed}</Notice>}
      {err ? <Notice tone="bad">{err} <button type="button" className="link" onClick={reload}>再试一次</button></Notice> : !data ? <p className="sub" role="status">正在读取用到的表…</p> : <>
        {cur === 'each' && data.unregistered.length > 0 && <Notice tone="bad">{data.unregistered.join('、')} 没有登记过滤方式，“{VIEW_NAMES.each}”查不出数，用到它的看板也不能发布。请数据平台登记。</Notice>}
        <h4>用到的表</h4>
        <ul className="ds-uses">{tablesOf(ds).map(t => <li key={t}><span className="k-mono">{t}</span><small>{how(t)}</small></li>)}</ul>
        <h4>已发布的看板</h4>
        {data.boards.length ? <ul className="ds-uses">{data.boards.map(b => <li key={b.id}><span>{b.title}</span><small>{b.roles.join('、') || '没有选用户角色'}</small></li>)}</ul> : <p className="sub">还没有已发布的看板用到它。</p>}
      </>}
    </div>
  );
}
