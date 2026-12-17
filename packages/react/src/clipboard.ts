/** 复制文字。用 http 访问内网地址时浏览器没有 navigator.clipboard，退回到选中后执行 copy；返回是否成功 */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 没有这个接口或没有权限，用下面的办法 */ }
  const back = document.activeElement as HTMLElement | null, box = document.createElement('textarea');
  box.value = text;
  box.readOnly = true;
  box.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  // 弹窗打开时页面其余部分不能获得焦点，要放进最上层的弹窗里
  ([...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body).append(box);
  box.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { box.remove(); back?.focus(); }
}
