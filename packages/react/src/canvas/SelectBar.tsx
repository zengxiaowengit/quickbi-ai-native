// 选中组件后，画布下方的工具条：对齐、等宽等高、移到页签、复制、层次、删除。
import type { MouseEvent, ReactNode } from 'react';
import { keyHint, useArranging, useEngine, useUI, type MenuEntry } from '../context';
import { Icon } from '../icons';
import { align, type Align } from './geometry';
import { useStage } from './stage';

export function SelectBar() {
  const e = useEngine(), ui = useUI(), stage = useStage()!, edit = useArranging(), ids = e.state.selected, d = e.board(), n = ids.length;
  if (!edit || !n) return null;
  const w = d.widgets.find(x => x.id === ids[0]), free = d.canvas === 'free', area = w?.tab && d.tabs?.length ? w.tab : null, rs = e.rects(area), mine = ids.filter(id => rs.has(id));
  const arrange = (how: Align) => () => void ui.act('arrange_widgets', { items: [...align(rs, mine, how)].map(([widget, r]) => ({ widget, ...r })) });
  const menu = (items: MenuEntry[]) => (ev: MouseEvent<HTMLElement>) => ui.menu(ev.currentTarget, items);
  const how = (l: string, k: Align, hint?: string) => ({ label: l, hint, run: arrange(k) });
  const aligns: MenuEntry[] = [
    how('排成一行', 'row', '平分宽度'), how('同样宽', 'width', '和第一个一样'), how('同样高', 'height', '和第一个一样'),
    ...(free ? ['-' as const, how('左边对齐', 'left'), how('左右居中', 'center'), how('右边对齐', 'right'), how('上边对齐', 'top'), how('下边对齐', 'bottom')] : [])
  ];
  const tabs = d.tabs ?? [], move = (tab: string) => () => void ui.act('move_widget', { widgets: ids, tab });
  const all = d.widgets.filter(x => ids.includes(x.id)), here = (t: string) => all.every(x => (x.tab ?? '') === t);
  return (
    <div className="sb" role="toolbar" aria-label="选中的组件" data-nodrag="">
      <span className="sb-n">{n > 1 ? `已选 ${n} 个` : w?.title}</span>
      {n === 1 && <Btn icon={<Icon.edit />} label="编辑" title="编辑（双击组件）" onClick={() => ui.panel({ kind: 'widget', id: ids[0] })} />}
      {n > 1 && <Btn icon={<Icon.edit />} label="批量修改" title="一起改这几个组件" onClick={() => ui.panel({ kind: 'widgets', ids })} />}
      {mine.length > 1 && <Btn icon={<Icon.align />} label="对齐" menu onClick={menu(aligns)} />}
      {tabs.length > 0 && <Btn icon={<Icon.tab />} label="移到" menu onClick={menu([{ caption: '移到页签' }, ...tabs.map(t => ({ label: t.title, disabled: here(t.id), run: move(t.id) })), { label: '页签上方（一直显示）', disabled: here(''), run: move('') }])} />}
      {free && <><Btn icon={<Icon.front />} label="置前" title="放到最上层" onClick={() => void ui.act('move_widget', { widgets: ids, layer: 'front' })} /><Btn icon={<Icon.back />} label="置后" title="放到最下层" onClick={() => void ui.act('move_widget', { widgets: ids, layer: 'back' })} /></>}
      <Btn icon={<Icon.copy />} label="复制" menu onClick={menu([
        { label: '在旁边复制一份', hint: keyHint('⌘D'), run: () => void ui.act('copy_widget', { widgets: ids }) },
        { label: '复制，到别的看板粘贴', hint: keyHint('⌘C'), run: () => void stage.copy(ids) }
      ])} />
      <Btn icon={<Icon.trash />} label="删除" title="删除（Delete）" onClick={() => void ui.act('remove_widget', { widgets: ids })} />
      <button className="icon" aria-label="取消选中" title="取消选中（Esc）" onClick={() => void ui.act('select_widgets', { widgets: [] })}><Icon.close /></button>
    </div>
  );
}
function Btn({ icon, label, title, menu, onClick }: { icon: ReactNode; label: string; title?: string; menu?: boolean; onClick(ev: MouseEvent<HTMLElement>): void }) {
  return <button className="sb-b" title={title ?? label} aria-haspopup={menu || undefined} onClick={onClick}>{icon}<span>{label}</span></button>;
}
