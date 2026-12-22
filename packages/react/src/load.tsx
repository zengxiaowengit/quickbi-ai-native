// 用到时才加载的代码：编辑面板、导出。看报表的人不用下载它们。
// 系统升级后，没刷新的页面要的旧文件已经不在了，这时请用户刷新，不报看不懂的错。
import { lazy, type ComponentType } from 'react';
import { BIError } from '@anbi/core';
import { useUI } from './context';
import { Modal } from './edit/kit';

const OLD = '系统刚更新过，请刷新页面后再试';

export const load = <T,>(part: Promise<T>): Promise<T> => part.catch(() => { throw new BIError(OLD); });

function Stale({ onClose }: { onClose?(): void }) {
  const ui = useUI(), close = onClose ?? (() => ui.panel(null));
  return <Modal title="请刷新页面" size="sm" onClose={close} foot={<><span className="gap" /><button className="btn" onClick={close}>取消</button><button className="btn pri" autoFocus onClick={() => location.reload()}>刷新</button></>}>系统刚更新过。改过的内容已经保存，刷新后接着用。</Modal>;
}
const later = <P extends object>(part: () => Promise<ComponentType<P>>) => lazy(() => part().then(c => ({ default: c }), () => ({ default: Stale as ComponentType<P> })));

const panels = () => import('./edit/Panels'), controls = () => import('./edit/ControlSettings');
export const Panels = later(() => panels().then(m => m.Panels));
export const AddControl = later(() => controls().then(m => m.AddControl));
export const ControlSettings = later(() => controls().then(m => m.ControlSettings));

/** 能编辑的人：看板显示出来之后先把编辑面板取好，点开就有 */
export const warmUp = () => { const t = setTimeout(() => { panels().catch(() => {}); controls().catch(() => {}); }, 1500); return () => clearTimeout(t); };
