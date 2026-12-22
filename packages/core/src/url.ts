// 外部地址的检查：网页组件、文字里的图片、点击后打开的外部页面都用它。
// 看板配置人和 AI 都能改，所以每次显示前都查一遍，不只靠保存时的校验。

/**
 * 地址是不是 http(s)，并且属于允许的网站。hosts 写域名：
 * oa.example.com 只允许它自己；*.example.com 允许它的全部子域名；写了端口（oa.example.com:8080）时端口也要一致，不写端口只允许默认端口。
 */
export function hostAllowed(url: string, hosts: string[] = []): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  // 带用户名的地址（https://oa.example.com@别的网站）容易看错，一律不用
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return false;
  return hosts.some(h => {
    const [name, port = ''] = h.trim().toLowerCase().split(':');
    return !!name && port === u.port && (name.startsWith('*.') ? u.hostname.endsWith(name.slice(1)) && u.hostname.length > name.length - 1 : u.hostname === name);
  });
}
