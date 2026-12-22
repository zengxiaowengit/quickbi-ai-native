// 网页组件：只嵌入接入方允许的网站（settings.embedHosts）。
// 浏览器不会告诉页面“嵌入的网页打不开”，只能自己判断：先试着连一下，再看多久没打开；拿不准时只给提示，不挡住网页。
import { useEffect, useState } from 'react';
import { hostAllowed } from '@anbi/core';
import type { RenderProps } from './types';

const host = (url: string) => { try { return new URL(url).host; } catch { return url; } };
/** 不能嵌入的原因；可以嵌入时为 null */
export function webProblem(url: string, hosts: string[] | undefined, page: { protocol: string }): string | null {
  if (!hosts?.length) return '还没有设置可以嵌入哪些网站，请联系管理员。';
  if (!hostAllowed(url, hosts)) return `${host(url)} 不在允许嵌入的网站里。需要的话请联系管理员添加。`;
  if (page.protocol === 'https:' && url.startsWith('http:')) return `本系统用的是 https，浏览器不允许嵌入 http 的网页（${host(url)}）。`;
  return null;
}
export function Web({ e, w, d }: RenderProps) {
  const url = d.text ?? w.url ?? '', bad = webProblem(url, e.settings.embedHosts, location), [n, setN] = useState(0), [state, setState] = useState<'wait' | 'open' | 'slow' | 'down'>('wait');
  useEffect(() => {
    if (bad) return;
    setState('wait');
    let live = true;
    const slow = setTimeout(() => setState(s => (s === 'wait' ? 'slow' : s)), 12_000);
    // 只看连不连得上，读不到内容，也不带登录信息
    fetch(url, { mode: 'no-cors', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' }).catch(() => { if (live) setState('down'); });
    return () => { live = false; clearTimeout(slow); };
  }, [url, bad, n]);
  const open = <a className="link" href={url} target="_blank" rel="noopener noreferrer">在新窗口打开</a>;
  if (bad) return <div className="none"><div><p className="web-t">这个网页没有显示</p><p className="sub">{bad}</p></div></div>;
  // 和本系统同源的网页不给 allow-same-origin：两个都给时，里面的页面能把限制去掉
  const same = new URL(url).origin === location.origin;
  return (
    <div className="web">
      {(state === 'down' || state === 'slow') && (
        <div className="web-warn" role="status">
          <span>{state === 'down' ? `连不上 ${host(url)}，请检查网络，或者这个网站不允许嵌入。` : `${host(url)} 很久没有打开。`}</span>
          <button className="link" onClick={() => setN(x => x + 1)}>重试</button>{open}
        </div>
      )}
      {state === 'wait' && <div className="web-wait">正在打开 {host(url)}…</div>}
      <iframe key={`${url}#${n}`} src={url} title={w.title} loading="lazy" referrerPolicy="no-referrer" allow="fullscreen"
        sandbox={`allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads${same ? '' : ' allow-same-origin'}`}
        onLoad={() => setState(s => (s === 'down' ? s : 'open'))} />
      <div className="web-foot">{host(url)} · 显示不出来时{open}</div>
    </div>
  );
}
