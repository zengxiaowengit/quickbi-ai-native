import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { DocKey, Engine, SettingGroup } from '@anbi/core';
import type { Colors } from './theme';

export const EngineContext = createContext<Engine | null>(null);

/** 取引擎并订阅它的变化：任何命令执行后，用到它的组件都会重新渲染 */
export function useEngine(): Engine {
  const e = useContext(EngineContext);
  if (!e) throw new Error('useEngine 需要放在 <Anbi> 内');
  useSyncExternalStore(e.subscribe, e.getVersion, e.getVersion);
  return e;
}

/** 现在能不能改看板：在编辑模式里，并且不是在预览 */
export function useEditing(): boolean {
  const e = useEngine(), l = e.state.layout;
  return e.canEdit && l.edit && !l.preview;
}

/** 现在能不能动正在看的这个看板：还要用到的数据集都能用。不能时只能看，原因写在编辑工具栏上 */
export function useArranging(): boolean {
  const e = useEngine();
  return useEditing() && !e.notEditable();
}

/** checked 不为 undefined 时是单选项（如主题），显示当前选中的一项。hint 是右侧的灰色小字（快捷键、个数） */
interface MenuItem { label: string; run(): void; checked?: boolean; hint?: string; disabled?: boolean; /** 不能点的原因：有它就不能点，停在上面时显示 */ why?: string; danger?: boolean }
export type MenuEntry = MenuItem | { caption: string } | '-';
export type Anchor = HTMLElement | { x: number; y: number };

/** 编辑弹窗。打开它们不改变引擎状态；里面的保存、删除、恢复都是命令 */
export type Panel =
  | { kind: 'widget'; id?: string }
  | { kind: 'widgets'; ids: string[] }
  | { kind: 'board'; id?: string; folder?: string; dataset?: string }
  | { kind: 'folder'; id?: string }
  | { kind: 'deleteFolder'; id: string }
  | { kind: 'datasets'; id?: string }
  | { kind: 'history'; tab?: 'versions' | 'published' | 'deleted' | 'releases'; /** 一打开就看哪一个的历史，不写时是当前看板 */ doc?: DocKey }
  | { kind: 'check' }
  | { kind: 'publish' }
  | { kind: 'access'; dataset: string }
  | { kind: 'connect' }
  | { kind: 'settings'; group?: SettingGroup }
  | { kind: 'share'; widget?: string };

/** 分享页：打开分享链接时传给 <Anbi share>。只有一个只读看板，不显示目录、编辑、收藏和助手 */
export interface ShareView {
  /** 结论，显示在标题下面 */
  text?: string;
  /** 过期时间，null 为永久有效 */
  expiresAt?: string | null;
  /** 嵌入模式（链接带 embed=1）：不显示顶栏，内容高度变化时通知宿主页面 */
  embed?: boolean;
  /** “在 BI 里打开”的地址（分享的是已有看板时） */
  open?: string;
}

/** “AI 接入”面板的参数：外部 AI（MCP 客户端、Agent 平台、脚本）连本系统用的地址 */
export interface ConnectOptions {
  /** 接口的挂载地址，如 ./api 或 https://bi.example.com/api */
  api: string;
  /** 系统外调用时要带的认证头，会写进给出的命令里，如 'Authorization: Bearer <你的令牌>'。不填表示沿用当前的登录方式 */
  header?: string;
  /** MCP 服务名，默认 anbi */
  name?: string;
  /** 服务端配置了模型、提供问数（ask）时为 true，面板里多一项“问数” */
  ask?: boolean;
}
export interface ConfirmRequest { title: string; text: ReactNode; ok?: string; danger?: boolean }

export interface UI {
  /** 以“用户”身份执行命令，出错时提示 */
  act(name: string, args?: Record<string, unknown>): Promise<any>;
  toast(message: string, action?: { label: string; run(): void }): void;
  menu(anchor: Anchor, items: MenuEntry[]): void;
  /** 打开编辑弹窗，null 关闭 */
  panel(p: Panel | null): void;
  confirm(o: ConfirmRequest): Promise<boolean>;
  /** 把一个问题交给页面里的 AI 助手（打开面板并发送）。没有放助手时没有这一项 */
  ask?(question: string): void;
  /** 助手面板订阅界面发来的问题，返回取消订阅 */
  onAsk?(fn: (question: string) => void): () => void;
  /** 弹出层挂载点（在 .anbi 内，才能拿到主题变量） */
  root: HTMLElement | null;
  colors: Colors;
  /** “AI 接入”面板的参数，接入方没传时不显示入口 */
  connect?: ConnectOptions;
  /** 分享页模式 */
  share?: ShareView;
}
/** 编辑时左侧显示什么：boards 看板目录，library 组件库 */
export interface Side { side: 'boards' | 'library'; setSide(s: Side['side']): void }
export const SideContext = createContext<Side>({ side: 'boards', setSide() {} });
export const useSide = () => useContext(SideContext);
export const UIContext = createContext<UI | null>(null);
export function useUI(): UI {
  const u = useContext(UIContext);
  if (!u) throw new Error('useUI 需要放在 <Anbi> 内');
  return u;
}

/** 菜单右边的快捷键：Windows 上写 Ctrl；触屏上没有键盘，不写 */
export const keyHint = (k: string) => (matchMedia('(pointer:coarse)').matches ? undefined : /mac/i.test(navigator.platform) ? k : k.replace('⌘', 'Ctrl+'));
