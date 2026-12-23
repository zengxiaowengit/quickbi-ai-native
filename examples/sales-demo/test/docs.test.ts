// 文档里提到的命令、文件、数字和代码对得上，不会越写越旧。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { builtinCommands, builtinWidgets } from '@anbi/core';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url)), read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
/** 模板里的链接是占位的，不查 */
const FILES = ['README.md', 'CLAUDE.md', 'CONTRIBUTING.md', 'prototype/README.md', 'examples/sales-demo/README.md', ...(readdirSync(join(ROOT, 'docs'), { recursive: true }) as string[]).filter(f => f.endsWith('.md') && !f.startsWith('模板')).map(f => `docs/${f}`)];
/** GitLab 给标题生成的锚点 */
const anchor = (h: string) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

describe.each(FILES)('%s', file => {
  const text = read(file);
  test('链接的文件和标题都在', () => {
    const bad = [...text.matchAll(/\]\((?!https?:)([^)#]*)(?:#([^)]+))?\)/g)].filter(([, path, hash]) => {
      const to = path ? resolve(ROOT, dirname(file), path) : join(ROOT, file);
      return !existsSync(to) || (hash && ![...readFileSync(to, 'utf8').matchAll(/^#+ (.+)$/gm)].some(m => anchor(m[1]) === decodeURIComponent(hash)));
    }).map(m => m[0]);
    expect(bad).toEqual([]);
  });
  test('提到的代码文件都在', () => {
    const near = ['', `${dirname(file)}/`, 'packages/', 'examples/sales-demo/', 'packages/core/src/', 'packages/server/src/', 'packages/react/src/'];
    const bad = [...text.matchAll(/`((?:[\w.-]+\/)*[\w-]+\.(?:tsx?|yaml|html))`/g)].map(m => m[1]).filter(p => !near.some(d => existsSync(join(ROOT, d, p)) || existsSync(join(ROOT, d, p.replace('/', '/src/')))));
    expect(bad).toEqual([]);
  });
});
test('架构说明里的命令数和组件数', () => {
  const n = (kind: string) => Object.values(builtinCommands).filter(c => c.kind === kind).length, all = Object.keys(builtinCommands).length, text = read('docs/ARCHITECTURE.md');
  expect(text).toContain(`${all} 条命令、${Object.keys(builtinWidgets).length} 种组件`);
  expect(text).toContain(`读取 ${n('read')} 条、查看 ${n('view')} 条、编辑 ${n('edit')} 条`);
  expect(read('README.md')).toContain(`${Object.keys(builtinWidgets).length} 种组件`);
});
