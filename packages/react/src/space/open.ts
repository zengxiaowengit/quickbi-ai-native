// 连到一个空间，和在空间之间切换。人点左上角、AI 调 switch_space，走的是同一条路：引擎发出 space 事件，这里按新的空间重新连一遍。
import { useEffect, useRef, useState } from 'react';
import { createHttpSource, createHttpStore, type ConfigStore, type DataSource, type Engine, type HttpOptions } from '@anbi/core';
import { boardIn, spaceIn } from './page';

/**
 * 连服务端的配置库和取数服务，取数接口在 baseUrl 下面的 /data。
 * space 不写时由服务端决定进哪个，第一次读到配置后就固定下来，后面每个请求都带上：同一个人在另一个标签页里换了空间，这里不会跟着变
 */
export function connectSpace(o: HttpOptions): { store: ConfigStore; source: DataSource } {
  let space = o.space;
  const at = (path: string): HttpOptions => ({ ...o, baseUrl: o.baseUrl.replace(/\/$/, '') + path, get space() { return space; } }), store = createHttpStore(at(''));
  return { store: { ...store, load: async () => { const s = await store.load(); space ??= s.space; return s; } }, source: createHttpSource(at('/data')) };
}

/** 现在开着的空间。open 按空间（和要打开的看板）重新建引擎；接入方用返回的引擎渲染 <Anbi key={engine.space}> */
export function useSpaces<T extends { engine: Engine }>(first: T, open: (space: string, dashboard?: string) => Promise<T>): T {
  const [now, setNow] = useState(first), make = useRef(open), turn = useRef(0);
  make.current = open;
  useEffect(() => now.engine.on((type, id) => {
    if (type !== 'space' || id === now.engine.space) return;
    // 连着换两次时，只认最后一次
    const n = ++turn.current, { sidebar, assistant } = now.engine.state.layout;
    make.current(id, spaceIn(location.search) === id ? boardIn(location.hash) : undefined).then(next => {
      if (n !== turn.current) return next.engine.dispose();
      Object.assign(next.engine.state.layout, { sidebar, assistant });
      now.engine.dispose();
      setNow(next);
    }, e => { if (n === turn.current) now.engine.emit('error', `没有换成：${(e as Error).message}`); });
  }), [now]);
  return now;
}
