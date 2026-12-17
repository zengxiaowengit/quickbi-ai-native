import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { Engine } from '@litebi/core';
import type { Colors } from './theme';

export const EngineContext = createContext<Engine | null>(null);

/** 取引擎并订阅它的变化：任何命令执行后，用到它的组件都会重新渲染 */
export function useEngine(): Engine {
  const e = useContext(EngineContext);
  if (!e) throw new Error('useEngine 需要放在 <LiteBI> 内');
  useSyncExternalStore(e.subscribe, e.getVersion, e.getVersion);
  return e;
}

/** checked 不为 undefined 时是单选项（如主题），显示当前选中的一项 */
export interface MenuItem { label: string; run(): void; checked?: boolean }
export type MenuEntry = MenuItem | { caption: string } | '-';
export type Anchor = HTMLElement | { x: number; y: number };

/** 编辑弹窗。打开它们不改变引擎状态；里面的保存、删除、恢复都是命令 */
export type Panel =
  | { kind: 'widget'; id?: string }
  | { kind: 'board'; id?: string; folder?: string }
  | { kind: 'folder'; id?: string }
  | { kind: 'deleteFolder'; id: string }
  | { kind: 'datasets'; id?: string }
  | { kind: 'history'; tab?: 'versions' | 'deleted' | 'releases' }
  | { kind: 'check' };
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
  /** 弹出层挂载点（在 .lb 内，才能拿到主题变量） */
  root: HTMLElement | null;
  colors: Colors;
}
export const UIContext = createContext<UI | null>(null);
export function useUI(): UI {
  const u = useContext(UIContext);
  if (!u) throw new Error('useUI 需要放在 <LiteBI> 内');
  return u;
}
