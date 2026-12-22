// Markdown：各种写法、没写完的内容、恶意输入。安全的底线：输出里只有我们自己的标签，链接只有 http、https、mailto、#。
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { imageUrl, Markdown } from '../src/text/Markdown';
import { inline, parse, safeHref, toText } from '../src/text/parse';

const html = (text: string, hosts?: string[]) => renderToStaticMarkup(createElement(Markdown, { text, hosts })).replace(/^<div class="rich">|<\/div>$/g, '');

test('标题、段落、换行、分隔线', () => {
  expect(html('# 大标题\n第一行\n第二行\n\n第二段\n\n---\n### 小标题 ###')).toBe('<h2 class="md-h1">大标题</h2><p>第一行<br/>第二行</p><p>第二段</p><hr/><h4 class="md-h3">小标题</h4>');
  expect(html('#没有空格不是标题')).toBe('<p>#没有空格不是标题</p>');
});
test('加粗、斜体、删除线、行内代码、转义', () => {
  expect(html('**粗**紧跟文字，*斜*、~~删~~、`a*b*`')).toBe('<p><strong>粗</strong>紧跟文字，<em>斜</em>、<del>删</del>、<code>a*b*</code></p>');
  expect(html('***又粗又斜***')).toBe('<p><strong><em>又粗又斜</em></strong></p>');
  expect(html('**外面*里面*外面**')).toBe('<p><strong>外面<em>里面</em>外面</strong></p>');
  expect(html('**“引号”**后面')).toBe('<p><strong>“引号”</strong>后面</p>');
  expect(html('\\*不是斜体\\*，字段 net_deposit_total，2*3*4')).toBe('<p>*不是斜体*，字段 net_deposit_total，2*3*4</p>');
  expect(html('_斜_ 和 __粗__')).toBe('<p><em>斜</em> 和 <strong>粗</strong></p>');
});
test('列表：有序、无序、嵌套、任务，行距紧凑', () => {
  expect(html('- 一\n  - 一之一\n  - 一之二\n- 二')).toBe('<ul><li>一<ul><li>一之一</li><li>一之二</li></ul></li><li>二</li></ul>');
  expect(html('3. 三\n4. 四')).toBe('<ol start="3"><li>三</li><li>四</li></ol>');
  expect(html('- [x] 做完\n- [ ] 没做')).toBe('<ul><li class="md-task"><span class="md-box on" role="img" aria-label="已完成"></span>做完</li><li class="md-task"><span class="md-box" role="img" aria-label="未完成"></span>没做</li></ul>');
  // 列表项里的代码块、列表后面的段落
  expect(html('1. 第一步\n\n   ```\n   x = 1\n   ```\n2. 第二步\n\n结束')).toBe('<ol start="1"><li>第一步<pre><code>x = 1</code></pre></li><li>第二步</li></ol><p>结束</p>');
  // 有序和无序挨着时是两个列表
  expect(parse('- a\n1. b').map(b => b.t)).toEqual(['list', 'list']);
});
test('引用、代码块、表格', () => {
  expect(html('> 引用\n> - 里面有列表')).toBe('<blockquote><p>引用</p><ul><li>里面有列表</li></ul></blockquote>');
  expect(html('```sql\nSELECT 1 < 2\n\n-- 注释\n```')).toBe('<pre><code>SELECT 1 &lt; 2\n\n-- 注释</code></pre>');
  expect(html('| 区域 | 金额 | 备注 |\n|:--|--:|:-:|\n| 华东 | 1.2亿 | a\\|b |\n| 华南 | 9千万 |')).toBe(
    '<div class="md-table"><table><thead><tr><th style="text-align:left">区域</th><th style="text-align:right">金额</th><th style="text-align:center">备注</th></tr></thead>'
    + '<tbody><tr><td style="text-align:left">华东</td><td style="text-align:right">1.2亿</td><td style="text-align:center">a|b</td></tr><tr><td style="text-align:left">华南</td><td style="text-align:right">9千万</td><td style="text-align:center"></td></tr></tbody></table></div>');
  expect(html('a | b\n- c')).toBe('<p>a | b</p><ul><li>c</li></ul>');
});
test('链接：外部链接新窗口打开；站内链接不开新窗口；网址自动识别', () => {
  expect(html('[文档](https://a.example.com/x_(1)?q=1 "标题")')).toBe('<p><a href="https://a.example.com/x_(1)?q=1" target="_blank" rel="noopener noreferrer">文档</a></p>');
  expect(html('[看板](#overview)')).toBe('<p><a href="#overview">看板</a></p>');
  expect(html('见 https://a.example.com/b，或 http://c.example.com.')).toBe('<p>见 <a href="https://a.example.com/b" target="_blank" rel="noopener noreferrer">https://a.example.com/b</a>，或 <a href="http://c.example.com" target="_blank" rel="noopener noreferrer">http://c.example.com</a>.</p>');
});
test('强调色带符号；trend 按数字正负定，跟着涨跌色设置走', () => {
  expect(html(':up[涨 3%] :bad[异常] :pri[重点]')).toBe('<p><span class="md-t up"><i aria-hidden="true">▲</i>涨 3%</span> <span class="md-t bad"><i aria-hidden="true">✕</i>异常</span> <span class="md-t pri">重点</span></p>');
  expect(html(':trend[+9.2%]:trend[-0.5%]:trend[0.0%]:trend[--]')).toBe('<p><span class="md-t up"><i aria-hidden="true">▲</i>+9.2%</span><span class="md-t down"><i aria-hidden="true">▼</i>-0.5%</span>0.0%--</p>');
  expect(renderToStaticMarkup(createElement(Markdown, { text: ':trend[+1%]', trendColor: 'intl' }))).toContain('md-t down');
  expect(html('时间 10:30[1]，:其他[不认识]')).toBe('<p>时间 10:30[1]，:其他[不认识]</p>');
});

test('没写完的内容（助手边说边显示）：没配对的符号当普通文字', () => {
  for (const [s, out] of [['**没写完', '<p>**没写完</p>'], ['`没写完', '<p>`没写完</p>'], ['[链接](https://a', '<p>[链接](<a href="https://a" target="_blank" rel="noopener noreferrer">https://a</a></p>'], ['```\n代码', '<pre><code>代码</code></pre>'], ['| a | b |\n|--', '<p>| a | b |<br/>|--</p>'], ['- ', '<ul><li></li></ul>']]) expect(html(s)).toBe(out);
});

test('恶意输入：标签当文字，危险的地址去掉', () => {
  expect(html('<script>alert(1)</script><img src=x onerror=alert(1)>')).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;</p>');
  for (const u of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', '\u0001javascript:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', 'file:///etc/passwd', '//evil.example.com', '/api/logout', 'https:evil', ' javascript:1', 'blob:https://a/b'])
    expect(html(`[点我](${u})`), u).not.toMatch(/<a |href/);
  expect(safeHref('java\u200bscript:alert(1)')).toBeNull();
  // 属性里的引号逃不出来
  expect(html('[x](https://a.example.com/"onmouseover="alert(1))')).toContain('href="https://a.example.com/&quot;onmouseover=&quot;alert(1)"');
  // React 会过滤的样式、代码语言名都不进属性
  expect(html('```"><script>\nx\n```')).toBe('<pre><code>x</code></pre>');
});
test('图片只显示同源的和允许的网站', () => {
  expect(html('![图](/logo.png)')).toContain('src="http://localhost/logo.png"');
  expect(html('![外部](https://img.example.com/a.png)')).not.toContain('<img');
  expect(html('![外部](https://img.example.com/a.png)', ['*.example.com'])).toContain('<img src="https://img.example.com/a.png" alt="外部"');
  for (const u of ['data:image/svg+xml,<svg onload=alert(1)>', 'javascript:alert(1)', 'https://img.example.com.evil.com/a.png', 'https://img.example.com@evil.com/a.png']) expect(imageUrl(u, ['*.example.com', 'img.example.com']), u).toBeNull();
});
test('构造出来的长文本不会卡住', () => {
  const n = 20_000, bad = ['*a '.repeat(n), '['.repeat(n), '[a]('.repeat(n), '`'.repeat(n) + 'a', '> '.repeat(n), '- '.repeat(n), '**'.repeat(n), '# a' + ' '.repeat(n) + 'b', '|' + ' '.repeat(n) + 'x\n|-' + ' '.repeat(n) + 'x|', '`` ' + 'a '.repeat(n) + '``', '~'.repeat(n) + '`', ' '.repeat(n) + '*', ('  '.repeat(20) + '- a\n').repeat(500), '_a'.repeat(n), ':up['.repeat(n), 'h' + 'ttps://'.repeat(n)];
  for (const s of bad) { const t = performance.now(); html(s); expect(performance.now() - t, JSON.stringify(s.slice(0, 20))).toBeLessThan(400); }
});
test('只取文字：写进 Excel 说明', () => {
  expect(toText(parse('# 标题\n**金额** 1.2亿\n- 一\n- 二')).trim()).toBe('标题\n金额 1.2亿\n· 一\n· 二');
  expect(toText(inline('a[b](#c)'))).toBe('ab');
});
