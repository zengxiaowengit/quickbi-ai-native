// 左上角的空间名：能进几个空间时点开切换，只有一个时只显示名字。
import { ROLE_NAMES } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { openSpaces } from './model';
import { useSpaceList } from './ui';

export function SpaceSwitch() {
  const e = useEngine(), ui = useUI(), { data } = useSpaceList(), mine = openSpaces(data?.spaces ?? []), here = e.canEdit || e.hasBoard(), title = e.conf.space!.title, others = mine.some(s => s.id !== e.space);
  if (!here && !others) return null;
  if (!others) return <span className="tag sp-now" title="当前空间">{title}</span>;
  return <button className="sp-switch" aria-haspopup="menu" aria-label={here ? `当前空间：${title}，点开切换` : '进入空间'} title="切换空间" onClick={ev => ui.menu(ev.currentTarget, [{ caption: '空间' }, ...mine.map(s => ({ label: s.title, hint: ROLE_NAMES[s.role!], checked: s.id === e.space, run: () => { if (s.id !== e.space) void ui.act('switch_space', { space: s.id }); } }))])}>{here ? title : '进入空间'}</button>;
}
