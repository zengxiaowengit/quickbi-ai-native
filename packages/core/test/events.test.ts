// 变更推送的长连接：后台的标签页不占连接，切回来马上接上。
import { afterEach, expect, test, vi } from 'vitest';
import { readEvents } from '../src';

/** 假的页面和服务：记下每条连接有没有断开，可以往里推消息、从服务端断开 */
const setup = (state: 'visible' | 'hidden' = 'visible') => {
  const page = Object.assign(new EventTarget(), { visibilityState: state as string }), open: { push(x: unknown): void; drop(): void; signal: AbortSignal }[] = [], got: unknown[] = [];
  vi.stubGlobal('document', page);
  const fetch = (async (_u: string, init: RequestInit) => {
    if (init.signal!.aborted) throw new DOMException('', 'AbortError');
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        open.push({ push: x => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(x)}\n\n`)), drop: () => c.close(), signal: init.signal! });
        init.signal!.addEventListener('abort', () => c.error(new DOMException('', 'AbortError')));
      }
    });
    return new Response(body, { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  const off = readEvents({ baseUrl: '/api', fetch }, '/config/events', x => got.push(x));
  return { open, got, off, show: (s: 'visible' | 'hidden') => { page.visibilityState = s; page.dispatchEvent(new Event('visibilitychange')); } };
};
afterEach(() => { vi.unstubAllGlobals(); });

test('切到后台就断开，切回来马上重连，接着收消息', async () => {
  const s = setup();
  await vi.waitFor(() => expect(s.open).toHaveLength(1));
  s.open[0].push({ revision: 1 });
  await vi.waitFor(() => expect(s.got).toEqual([{ revision: 1 }]));
  s.show('hidden');
  expect(s.open[0].signal.aborted).toBe(true);
  await new Promise(r => setTimeout(r, 30));
  expect(s.open).toHaveLength(1);
  s.show('visible');
  await vi.waitFor(() => expect(s.open).toHaveLength(2), { timeout: 500 });
  s.open[1].push({ revision: 2 });
  await vi.waitFor(() => expect(s.got).toHaveLength(2));
  s.off();
  expect(s.open[1].signal.aborted).toBe(true);
});

test('在后台打开的标签页，看到它时才连', async () => {
  const s = setup('hidden');
  await new Promise(r => setTimeout(r, 30));
  expect(s.open).toHaveLength(0);
  s.show('visible');
  await vi.waitFor(() => expect(s.open).toHaveLength(1), { timeout: 500 });
  s.off();
});

test('服务端断开时等一会再连；等的时候切走再切回来，不用等满', async () => {
  const s = setup();
  await vi.waitFor(() => expect(s.open).toHaveLength(1));
  s.open[0].drop();
  await new Promise(r => setTimeout(r, 50));
  expect(s.open).toHaveLength(1);
  s.show('hidden'); s.show('visible');
  await vi.waitFor(() => expect(s.open).toHaveLength(2), { timeout: 500 });
  s.off();
});
