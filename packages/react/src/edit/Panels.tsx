// 编辑面板的入口：顶栏、目录、看板标题栏、组件菜单都通过 ui.panel(...) 打开这里的弹窗。
import type { Panel } from '../context';
import { useEngine, useUI } from '../context';
import { BatchEditor } from './BatchEditor';
import { BoardForm, DeleteFolder, FolderForm } from './BoardForms';
import { DatasetPanel } from './DatasetPanel';
import { CheckPanel } from './CheckPanel';
import { HistoryPanel } from './HistoryPanel';
import { ConnectPanel } from '../Connect';
import { SettingsPanel } from './SettingsPanel';
import { SharePanel } from './SharePanel';
import { deleteBoard } from './kit';
import { WidgetEditor } from './WidgetEditor';

export function Panels({ panel }: { panel: Panel }) {
  const e = useEngine(), ui = useUI(), close = () => ui.panel(null);
  switch (panel.kind) {
    case 'widget': return e.hasBoard() ? <WidgetEditor key={panel.id ?? '_new'} id={panel.id} onClose={close} /> : null;
    case 'widgets': return e.hasBoard() ? <BatchEditor ids={panel.ids} onClose={close} /> : null;
    case 'board': return <BoardForm key={panel.id ?? '_new'} id={panel.id && e.conf.dashboards[panel.id] ? panel.id : undefined} folder={panel.folder} dataset={panel.dataset} onClose={close} onDelete={id => { close(); void deleteBoard(ui, e.conf.dashboards[id]?.title ?? id, id); }} />;
    case 'folder': return <FolderForm id={panel.id} onClose={close} />;
    case 'deleteFolder': return <DeleteFolder id={panel.id} onClose={close} />;
    case 'datasets': return <DatasetPanel id={panel.id} onClose={close} onUse={id => ui.panel({ kind: 'board', dataset: id })} />;
    case 'history': return <HistoryPanel tab={panel.tab} doc={panel.doc} onClose={close} />;
    case 'check': return e.hasBoard() ? <CheckPanel onClose={close} /> : null;
    case 'connect': return ui.connect ? <ConnectPanel o={ui.connect} onClose={close} /> : null;
    case 'settings': return e.canAdmin ? <SettingsPanel group={panel.group} onClose={close} /> : null;
    case 'share': return e.hasBoard() && e.store.createShare ? <SharePanel widget={panel.widget} onClose={close} /> : null;
  }
}
