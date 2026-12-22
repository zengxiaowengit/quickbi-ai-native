// 检查看板：按“要修、建议修、可以更好”分组列出问题，能自动改的给“修复”，也能一次全部修复（算一步，能一次撤销）。面板开在右边，不挡看板：点一条就定位到那张图，改完再查一遍。
import { useState } from 'react';
import type { BoardCheck, Problem } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { Drawer, Notice, useRead, useRun } from './kit';

/** 怎么改：能自动改的看按钮就行；带命令名、属性名的是写给 AI 的，不显示给人 */
const hint = (p: Problem) => !p.fix && p.how && !/[a-z]{2,}/i.test(p.how) ? p.how : '';
const LEVELS = [['error', '要修', '不改的话，看的人会看到错误或误会'], ['warn', '建议修', '能看，但容易看错或不好看'], ['tip', '可以更好', '']] as const;

export function CheckPanel({ onClose }: { onClose(): void }) {
  const e = useEngine(), ui = useUI(), r = useRead<BoardCheck>('check_dashboard', {}, [e.state.dash]), { run, busy, err } = useRun(), [at, setAt] = useState(-1);
  const ps = r.data?.problems ?? [], fixable = ps.filter(p => p.fix).length, rest = ps.filter(p => p.level !== 'tip');
  const go = async (p: Problem, i: number) => {
    setAt(i);
    if (p.tab && p.tab !== e.tab()) await ui.act('set_tab', { tab: p.tab });
    if (!p.widget) return;
    if (e.state.layout.edit) await ui.act('select_widgets', { widgets: [p.widget] });
    document.getElementById(`anbi-w-${p.widget}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  const fix = async (name: string, args: Record<string, unknown>) => { if (await run(name, args)) r.reload(); };
  return (
    <Drawer title="检查看板" onClose={onClose} foot={<>
      {e.canEdit && ui.ask && rest.length > 0 && <button type="button" className="btn" onClick={() => ui.ask!(`检查这个看板发现了这些问题，请逐个修好，再检查一遍：\n${rest.map(p => `- ${p.text}`).join('\n')}`)}>让 AI 修</button>}
      {e.canEdit && fixable > 0 && <button type="button" className="btn" disabled={busy} onClick={() => fix('fix_dashboard', {})}>全部修复（{fixable}）</button>}
      <span className="gap" /><button type="button" className="btn" onClick={r.reload} disabled={r.loading}>{r.loading ? '正在检查…' : '重新检查'}</button>
    </>}>
      {err && <Notice tone="bad">{err}</Notice>}
      {r.err ? <Notice tone="bad">{r.err}</Notice> : !r.data ? <p className="ds-none">正在按当前条件逐个运行组件…</p> : !ps.length ? <Notice tone="good">{r.data.widgets.length} 个组件都正常，没有发现问题。</Notice> : (
        <div className="ck-list">{LEVELS.map(([lv, name, why]) => { const xs = ps.map((p, i) => [p, i] as const).filter(([p]) => p.level === lv); return xs.length > 0 && (
          <section key={lv} className={`ck-${lv}`} aria-label={name}>
            <h3><i aria-hidden="true">{{ error: '×', warn: '!', tip: 'i' }[lv]}</i>{name} {xs.length}<small>{why}</small></h3>
            <ul>{xs.map(([p, i]) => (
              <li key={i} aria-current={at === i || undefined}>
                <button type="button" onClick={() => void go(p, i)}>{p.text}{hint(p) && <small>{hint(p)}</small>}</button>
                {e.canEdit && (p.fix || p.widget || p.dataset) && <div>
                  {p.fix && <button type="button" className="link" disabled={busy} onClick={() => fix(p.fix!.command, p.fix!.args)}>修复：{p.fix.label}</button>}
                  {p.dataset && <button type="button" className="link" onClick={() => ui.panel({ kind: 'datasets', id: p.dataset })}>改数据集</button>}
                  {p.widget && <button type="button" className="link" onClick={() => ui.panel({ kind: 'widget', id: p.widget })}>改这张图</button>}
                </div>}
              </li>
            ))}</ul>
          </section>
        ); })}</div>
      )}
    </Drawer>
  );
}
