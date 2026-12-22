// 页面这边的登录：没登录时跳到登录页，登录完回到原来的地址；用着用着登录过期了，在页面上方提示，不打断手上的修改。
const KEY = 'anbi.login';
const url = (login: string) => `./api${login}?to=${encodeURIComponent(location.href)}`;

/** 打开页面时没有登录：跳到登录页，返回 true。刚登录回来还是没登录就不再跳，免得来回转 */
export async function goLogin(res: Response): Promise<boolean> {
  const login = res.status === 401 && (await res.clone().json().catch(() => null))?.login;
  if (!login) return false;
  const last = Number(sessionStorage.getItem(KEY) ?? 0);
  if (Date.now() - last < 15_000) throw new Error('登录没有成功。请刷新页面再试一次，还是不行请联系管理员');
  sessionStorage.setItem(KEY, String(Date.now()));
  location.replace(url(login));
  return true;
}

let bar: HTMLElement | null = null;
/** 接口请求都经过这里。登录过期时提示重新登录（在新窗口里），登录好以后提示自己消失，页面接着用 */
export const fetchWithLogin: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (res.ok) { bar?.remove(); bar = null; return res; }
  const login = res.status === 401 && !bar && (await res.clone().json().catch(() => null))?.login;
  if (login && !bar) {
    bar = document.createElement('div');
    bar.setAttribute('role', 'alert');
    bar.style.cssText = 'position:fixed;z-index:9999;top:12px;left:50%;transform:translateX(-50%);max-width:calc(100vw - 24px);box-sizing:border-box;padding:10px 16px;border-radius:8px;background:#1f2937;color:#fff;font:14px/1.5 system-ui,sans-serif;box-shadow:0 6px 24px rgb(0 0 0/.25)';
    const a = document.createElement('a');
    Object.assign(a, { href: `./api${login}`, target: '_blank', rel: 'noopener', textContent: '重新登录' });
    a.style.cssText = 'color:#93c5fd;margin-left:8px;white-space:nowrap';
    bar.append('登录已过期，没保存的修改还在这个页面上。', a);
    document.body.append(bar);
  }
  return res;
};
