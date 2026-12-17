// 样式表的结构检查：编辑界面的样式规则不能用查看界面（组件、外框）也在用的类名。
// 曾经出过的问题：数据集表单用了 .two（两栏网格），交叉表透视的两行表头 <thead class="two"> 也被套上网格，表头挤成一行。
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const src = join(import.meta.dirname, '../src');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? files(join(dir, d.name)) : d.name.endsWith('.tsx') ? [join(dir, d.name)] : []));
/** 源码里 className 用到的类名（模板字符串里的 ${…} 跳过） */
function classes(paths: string[]) {
  const out = new Set<string>();
  for (const p of paths) for (const m of readFileSync(p, 'utf8').matchAll(/className=\{?[`"']([^`"']+)[`"']/g))
    for (const c of m[1].replace(/\$\{[^}]*\}/g, ' ').split(/\s+/)) if (/^[a-z][a-z0-9-]*$/.test(c)) out.add(c);
  return out;
}

test('编辑界面的样式规则不影响查看界面', () => {
  const all = files(src), view = classes(all.filter(p => !p.includes('/edit/'))), edit = classes(all.filter(p => p.includes('/edit/')));
  const css = readFileSync(join(src, 'styles.css'), 'utf8'), at = css.indexOf('/* 编辑：');
  expect(at, '样式表里要有“/* 编辑：”分节注释').toBeGreaterThan(0);
  // 编辑分节里（媒体查询之前）的规则：取每条选择器里出现的类名
  const section = css.slice(at, css.indexOf('@media', at) > 0 ? css.indexOf('@media', at) : undefined);
  const defined = new Set([...section.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(m => [...m[1].matchAll(/\.([a-z][a-z0-9-]*)/g)].map(x => x[1])));
  // 两边本来就共用的通用部件（按钮、图标、弹窗头、分段按钮等）不算
  const shared = new Set(['dcbi', 'btn', 'pri', 'icon', 'link', 'sub', 'gap', 'seg', 'note', 'n', 'none', 'cap', 'ch', 'db-body', 'dh', 'scroll', 'danger', 'modal', 'sm', 'md', 'lg', 'side', 'top', 'head', 'grid', 'card', 'chip', 'ai', 'editing', 'empty', 'new', 'wide', 'err']);
  // 编辑分节给查看界面文件里的编辑入口（如目录底部的“配置”）写样式没问题；危险的是同一个类名两边都在用
  const clash = [...defined].filter(c => view.has(c) && edit.has(c) && !shared.has(c));
  expect(clash, `编辑分节的规则用了查看界面的类名：${clash.join('、')}。换一个编辑界面专用的名字`).toEqual([]);
});
