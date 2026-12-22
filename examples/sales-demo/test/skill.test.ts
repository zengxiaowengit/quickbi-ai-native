// 写给 AI 的说明（AI_GUIDE、AI_PROMPTS、skills/anbi-report）要和代码一致：提到的命令、参数、组件类型、样式、规则名都真实存在，例子能直接执行。
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { AI_GUIDE, AI_PROMPTS, builtinCommands, builtinWidgets, createEngine, RULES, STYLE_KEYS, TEMPLATES, WIDGET_KEYS, type Schema } from '@anbi/core';
import { seedConfig } from '../server/seed';
import { createMockSource } from '../server/mock-warehouse';

/** 数据对接分支里的命令，合并后这里要清空 */
const PENDING = ['draft_dataset', 'list_lineage', 'request_access'];
/** 不是 ANBI 命令、但说明里要用的名字：CuteJ 的看图工具和它的配置、MCP 的合并工具、命令返回里的字段 */
const OUTSIDE = ['vision_recognize', 'our', 'flash', 'vl', 'deepseek', 'v4_1', 'profile', 'run_command', 'help', 'args', 'command', 'anbi', 'report', 'data', 'access', 'url', 'board', 'notes', 'how', 'text', 'rule', 'fix', 'error', 'warn', 'tip', 'selected', 'usedBy', 'dateRange', 'null', 'true', 'yoy', 'pop', 'from', 'to', 'references', 'md', 'SKILL', 'key'];

const dir = new URL('../../../skills/anbi-report/', import.meta.url), files = ['SKILL.md', ...readdirSync(new URL('references/', dir)).map(f => `references/${f}`)];
const docs = files.map(f => ({ name: f, text: readFileSync(new URL(f, dir), 'utf8') })), words = (s: string) => s.match(/[A-Za-z][A-Za-z0-9_]*/g) ?? [];

/** 命令参数里出现的全部字段名、可选值；数据集和样式的字段写在参数说明里，也算 */
function vocabulary() {
  const out = new Set([...Object.keys(builtinCommands), ...PENDING, ...OUTSIDE, ...Object.keys(builtinWidgets), ...STYLE_KEYS, ...WIDGET_KEYS, ...Object.keys(RULES), ...Object.keys(TEMPLATES)]);
  const walk = (s: Schema) => {
    for (const [k, v] of Object.entries(s.properties ?? {})) { out.add(k); walk(v); }
    if (s.items) walk(s.items);
    s.enum?.forEach(v => out.add(String(v)));
    if (s.type === 'object' && !s.properties) words(s.description ?? '').forEach(w => out.add(w));
  };
  for (const c of Object.values(builtinCommands)) walk(c.params);
  return out;
}
const known = vocabulary();

test('技能里反引号写的名字都存在', () => {
  for (const { name, text } of docs) {
    const code = [...text.replace(/```[\s\S]*?```/g, '').matchAll(/`([^`]+)`/g)].map(m => m[1]);
    expect(code.flatMap(words).filter(w => !known.has(w)), name).toEqual([]);
  }
});

test('AI_GUIDE 和 AI_PROMPTS 提到的命令都存在，不提技能里没有的名字', () => {
  const text = [AI_GUIDE, ...AI_PROMPTS.flatMap(p => [p.args, p.args.filter(a => a.required)].map(as => p.text(Object.fromEntries(as.map(a => [a.name, '某个'])))))].join('\n');
  const other = ['ANBI', 'StarRocks', 'Dataphin', 'BI', 'AI', 'SQL', 'id', 'grain'];
  expect([...new Set(words(text))].filter(w => !known.has(w) && !other.includes(w))).toEqual([]);
});

test('选图说明覆盖全部组件类型，且都写成代码', () => {
  const design = docs.find(d => d.name.endsWith('design.md'))!.text;
  expect(Object.keys(builtinWidgets).filter(t => !design.includes(`\`${t}\``))).toEqual([]);
});

test('文件之间的链接都能打开；待合并的命令一旦有了就从名单去掉', () => {
  for (const { name, text } of docs) for (const [, to] of text.matchAll(/\]\(([^)]+)\)/g)) expect(files, `${name} → ${to}`).toContain(name.startsWith('references/') ? `references/${to}` : to);
  expect(PENDING.filter(c => Object.hasOwn(builtinCommands, c)), '已经合并，从 PENDING 去掉').toEqual([]);
});

describe('技能里的例子能直接执行', () => {
  const examples = docs.flatMap(d => [...d.text.matchAll(/```json (\w+)\n([\s\S]*?)```/g)].map(m => ({ from: d.name, command: m[1], args: JSON.parse(m[2]) })));
  test.each(examples)('$from：$command', async ({ command, args }) => {
    const e = await createEngine({ config: seedConfig, source: createMockSource(seedConfig.datasets) }, 'overview');
    await e.run(command, args, 'ai');
    expect(((await e.run('check_dashboard')) as { problems: { level: string }[] }).problems.filter(p => p.level !== 'tip')).toEqual([]);
  });
  test('至少有新建和修改两个例子', () => expect(examples.map(x => x.command)).toEqual(expect.arrayContaining(['create_dashboard', 'update_widget'])));
});
