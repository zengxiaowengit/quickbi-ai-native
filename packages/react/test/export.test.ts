// 导出的数据文件：把生成的 xlsx 当成 zip 拆开，核对表格内容、数字和日期的类型、合并、筛选、条件格式；CSV 的转义；行数上限和取消。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { createEngine, type BIConfig, type Dashboard, type Dataset, type Settings, type WidgetDef } from '@anbi/core';
import { fileName, load } from '../src/export/content';
import { csvBlob, csvCell } from '../src/export/csv';
import { saveBook, saveWidget } from '../src/export/files';
import type { Job } from '../src/export/job';
import { sheetNames, Styles, writeXlsx, xml } from '../src/export/xlsx';
import { webProblem } from '../src/widgets/web';
import { createScenarioSource, edgeConfig, WIDGETS, type Fact } from './scenarios';

const python = (() => { try { execFileSync('python3', ['-c', 'import zipfile, xml.etree.ElementTree']); return true; } catch { return false; } })();

function unzip(b: Buffer): Record<string, string> {
  const out: Record<string, string> = {}, end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])), n = b.readUInt16LE(end + 10);
  for (let i = 0, p = b.readUInt32LE(end + 16); i < n; i++) {
    expect(b.readUInt32LE(p)).toBe(0x02014b50);
    const size = b.readUInt32LE(p + 20), len = b.readUInt16LE(p + 28), at = b.readUInt32LE(p + 42), name = b.toString('utf8', p + 46, p + 46 + len);
    const from = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), raw = b.subarray(from, from + size);
    out[name] = (b.readUInt16LE(p + 10) === 8 ? inflateRawSync(raw) : raw).toString('utf8');
    p += 46 + len;
  }
  return out;
}
const un = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
interface Sheet { name: string; xml: string; cells: Record<string, string | number>; fmt(ref: string): string; font(ref: string): string }
/** 按工作表名读出单元格 */
async function open(blob: Blob): Promise<Record<string, Sheet>> {
  const f = unzip(Buffer.from(await blob.arrayBuffer())), strings = [...f['xl/sharedStrings.xml'].matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)].map(m => un(m[1]));
  const st = f['xl/styles.xml'], fmts = new Map([...st.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]*)"/g)].map(m => [m[1], un(m[2])])), xfs = [...st.match(/<cellXfs[\s\S]*?<\/cellXfs>/)![0].matchAll(/<xf [^>]*>/g)].map(m => m[0]), fonts = [...st.match(/<fonts[\s\S]*?<\/fonts>/)![0].matchAll(/<font>[\s\S]*?<\/font>/g)].map(m => m[0]);
  return Object.fromEntries([...f['xl/workbook.xml'].matchAll(/<sheet name="([^"]*)"/g)].map((m, i) => {
    const x = f[`xl/worksheets/sheet${i + 1}.xml`], cells: Sheet['cells'] = {}, styles: Record<string, number> = {};
    for (const c of x.matchAll(/<c r="([A-Z]+\d+)"(?: s="(\d+)")?( t="s")?(?:\/>|><v>([^<]*)<\/v><\/c>)/g)) { styles[c[1]] = +(c[2] ?? 0); if (c[4] != null) cells[c[1]] = c[3] ? strings[+c[4]] : +c[4]; }
    const at = (r: string) => xfs[styles[r]];
    return [un(m[1]), { name: un(m[1]), xml: x, cells, fmt: r => fmts.get(at(r).match(/numFmtId="(\d+)"/)![1]) ?? '', font: r => fonts[+at(r).match(/fontId="(\d+)"/)![1]] }];
  }));
}

const ds: Dataset = {
  id: 'x', title: '销售', table: 'dw.x', dateField: 'day', dims: { region: { label: '区域' }, channel: { label: '渠道' } },
  measures: { ...edgeConfig.datasets.normal.measures, amt: { label: '金额', unit: '元', desc: '含税成交金额' }, cnt: { label: '订单数', unit: '单', decimals: 0 }, profit: { label: '利润', unit: '元' }, rate: { label: '利润率', ratio: ['profit', 'amt'], format: 'percent' } }
};
const FACTS: Fact[] = ['2025-06-05', '2026-06-05', '2026-07-06'].flatMap((day, i) => ['华东', '=cmd|calc', '华北'].flatMap((region, r) => ['门店', '线上'].map((channel, c) => ({ day, region, channel, amt: 1234567.891 * (r + 1) + i * 1000 + c, cnt: 10 * (r + 1), profit: 100000 * (r - 1) }))));
async function boot(widgets: WidgetDef[], o: { facts?: Fact[]; settings?: Partial<Settings>; board?: Partial<Dashboard> } = {}) {
  const config: BIConfig = { menu: [{ id: 'm', title: 'M', items: ['b'] }], datasets: { x: ds }, dashboards: { b: { title: '六月/复盘', dataset: 'x', widgets, ...o.board } }, published: {}, settings: o.settings };
  return createEngine({ config, source: createScenarioSource([{ id: 'x', title: 'x', desc: '', facts: o.facts ?? FACTS }]), user: { id: 'u1', name: '测试员' } }, 'b');
}
const quiet = (signal = new AbortController().signal): Job => ({ signal, step() {} });
/** 收下“下载”的文件 */
const taker = () => { const files: { name: string; blob: Blob }[] = []; return { files, dl: async (name: string, blob: Blob) => { files.push({ name, blob }); } }; };
const detail: WidgetDef = { id: 'd', type: 'detail', title: '订单明细', w: 12, dims: ['day', 'region', 'channel'], measures: ['amt', 'cnt'] };

test('明细：真数字、真日期，表头带单位、加粗、冻结，有筛选按钮', async () => {
  const e = await boot([detail]), t = taker(), r = await saveWidget(e, e.widget('d'), 'xlsx', t), book = await open(t.files[0].blob);
  expect(r).toEqual({ file: t.files[0].name, rows: 12 });
  expect(Object.keys(book)).toEqual(['说明', '订单明细']);
  const s = book['订单明细'];
  expect(['A1', 'B1', 'C1', 'D1', 'E1'].map(k => s.cells[k])).toEqual(['日期', '区域', '渠道', '金额（元）', '订单数（单）']);
  // 2026-07-06 是 Excel 里的 46209
  expect(s.cells.A2).toBe(46209);
  expect(s.fmt('A2')).toBe('yyyy-mm-dd');
  expect(typeof s.cells.D2).toBe('number');
  expect(s.fmt('D2')).toBe('#,##0.00');
  expect(s.fmt('E2')).toBe('#,##0');
  expect(s.font('A1')).toContain('<b/>');
  expect(s.xml).toMatch(/<pane[^>]*ySplit="1"[^>]*state="frozen"/);
  expect(s.xml).toContain('<autoFilter ref="A1:E13"/>');
  // 打开时停在数据上；第一页写明来龙去脉
  expect(s.xml).toContain('tabSelected="1"');
  const intro = Object.values(book['说明'].cells).join('\n');
  for (const x of ['六月/复盘', '数据截至', '查询条件', '测试员', '导出时间', '数据范围', '含税成交金额']) expect(intro).toContain(x);
});
test('像公式的文字不会被执行：xlsx 里是文字并标上 quotePrefix，csv 前面加单引号', async () => {
  const e = await boot([detail]), t = taker();
  await saveWidget(e, e.widget('d'), 'xlsx', t);
  const f = unzip(Buffer.from(await t.files[0].blob.arrayBuffer()));
  expect(f['xl/sharedStrings.xml']).toContain('=cmd|calc');
  expect(f['xl/styles.xml']).toContain('quotePrefix="1"');
  expect(f['xl/worksheets/sheet2.xml']).not.toContain('<f>');
  expect(['=1+1', '+a', '-a', '@x', '\tx'].map(csvCell)).toEqual(["'=1+1", "'+a", "'-a", "'@x", "'\tx"]);
  expect([csvCell(-3.5), csvCell('a,"b"\n'), csvCell(null), csvCell(NaN)]).toEqual(['-3.5', '"a,""b""\n"', '', '']);
  const csv = await (await csvBlob(e, await load(e, e.widget('d'), 100))).arrayBuffer(), text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(csv);
  expect(text.startsWith('\ufeff日期,区域,渠道,金额,订单数\r\n')).toBe(true);
  expect(text).toContain("'=cmd|calc");
  expect(text.trimEnd().split('\r\n')).toHaveLength(13);
});
test('交叉表：两级表头和行头合并，小计合计加粗，百分比按原值', async () => {
  const w: WidgetDef = { id: 'c', type: 'cross', title: '交叉', w: 12, dims: ['region', 'month'], cols: 'channel', measures: ['amt', 'rate'], subtotal: true, style: { rules: [{ m: 'rate', op: '<', value: 0, tone: 'bad' }] } } as WidgetDef;
  const e = await boot([w]), t = taker();
  await saveWidget(e, e.widget('c'), 'xlsx', t);
  const s = (await open(t.files[0].blob))['交叉'], heads = ['A1', 'B1', 'C1', 'E1', 'C2', 'D2', 'E2'].map(k => s.cells[k]);
  expect(heads.slice(0, 2)).toEqual(['区域', '月份']);
  expect(heads.slice(2, 4).sort()).toEqual(['线上', '门店'].sort());
  expect(heads[4]).toBe('金额（元）');
  expect(heads[5]).toBe('利润率');
  expect(s.xml).toContain('<mergeCell ref="A1:A2"/>');
  expect(s.xml).toContain('<mergeCell ref="C1:D1"/>');
  expect(s.xml).toMatch(/<mergeCell ref="A3:A\d+"\/>/);
  expect(s.fmt('D3')).toMatch(/^0\.0+%$/);
  expect(Math.abs(s.cells.D3 as number)).toBeLessThan(1);
  expect(s.xml).toContain('operator="lessThan"');
  const total = Object.entries(s.cells).find(([, v]) => v === '总计')![0], sub = Object.entries(s.cells).find(([, v]) => v === '小计')![0];
  expect(s.font(total)).toContain('<b/>');
  expect(s.font(sub)).toContain('<b/>');
});
test('整张看板：每个组件一个工作表，公共区和页签都有；出错的写明原因，不影响别的', async () => {
  const ws = WIDGETS.map((w, i) => ({ ...w, ...(i > 6 && { tab: i % 2 ? 'p' : 'q' }) }));
  const e = await boot([...ws, { id: 'txt', type: 'text', title: '说明文字', w: 12, text: '# 你好' }], { board: { tabs: [{ id: 'p', title: '区域页' }, { id: 'q', title: '渠道页' }] } }), t = taker();
  const query = e.source.query;
  e.source.query = q => (q.widget === 'scatter' ? Promise.reject(new Error('查询超时')) : query(q));
  const r = await saveBook(e, { ...t, job: quiet() }), book = await open(t.files[0].blob), names = Object.keys(book), intro = Object.values(book['说明'].cells).join('\n');
  expect(names[0]).toBe('说明');
  expect(names).not.toContain('说明文字');
  expect(names).not.toContain('四象限散点图');
  expect(names).toHaveLength(WIDGETS.length); // 多了“说明”，少了出错的那个
  expect(intro).toContain('没有导出：查询超时');
  expect(intro).toContain('区域页');
  expect(r.note).toContain('四象限散点图');
  expect(book['说明'].xml).toContain('<hyperlink ');
  for (const n of names) expect(book[n].xml).not.toMatch(/NaN|Infinity|undefined/);
});
test('导出数字背后的明细：条件写进第一页，不受原组件隐藏列的影响', async () => {
  const e = await boot([{ id: 'c', type: 'cross', title: '交叉', w: 12, dims: ['region'], measures: ['amt', 'cnt'] }]), t = taker();
  await e.run('set_widget_view', { widget: 'c', hidden: ['cnt'] });
  const r = await saveWidget(e, e.widget('c'), 'xlsx', t, { filters: [{ field: 'region', values: ['华东'] }], range: { from: '2026-07-01', to: '2026-07-31' } }), book = await open(t.files[0].blob), s = book['交叉 明细'];
  expect(r.rows).toBe(2);
  expect(Object.values(s.cells)).toContain('订单数（单）');
  const intro = Object.values(book['说明'].cells).join('\n');
  expect(intro).toContain('2026-07-01 至 2026-07-31；区域：华东');
});
test('行数上限：没导全时说清楚；取消后马上停下', async () => {
  const facts = Array.from({ length: 300 }, (_, i): Fact => ({ day: '2026-06-05', region: `店${i}`, channel: '门店', amt: i, cnt: i, profit: 1 }));
  const e = await boot([detail], { facts, settings: { exportLimit: 120 } }), t = taker(), r = await saveWidget(e, e.widget('d'), 'xlsx', t), book = await open(t.files[0].blob);
  expect(r.rows).toBe(120);
  expect(r.note).toContain('共 300 行');
  expect(book['订单明细'].xml).toContain('<autoFilter ref="A1:E121"/>');
  expect(Object.values(book['说明'].cells).join('\n')).toContain('共 300 行，只导出了前 120 行');
  const stop = new AbortController();
  stop.abort();
  await expect(saveWidget(e, e.widget('d'), 'xlsx', { ...t, job: quiet(stop.signal) })).rejects.toThrow('已取消导出');
  expect(t.files).toHaveLength(1);
});
test('打印和图片：图表用全部数据，不截；交叉表按现在展开的行算，收起的不占名额', async () => {
  const e = await boot([
    { id: 'c', type: 'stack', title: '堆积', w: 6, dims: ['region'], series: 'channel', measures: ['amt'] },
    { id: 't', type: 'cross', title: '分层', w: 6, dims: ['region', 'channel'], measures: ['amt'], subtotal: true, collapse: 1 }
  ]), rows = async (id: string, limit: number, paper: boolean) => { const g = await load(e, e.widget(id), limit, { paper }); return [g.d.rows.length, g.total]; };
  expect(await rows('c', 4, true)).toEqual([6, undefined]);
  expect(await rows('c', 4, false)).toEqual([4, 6]);
  // 3 个区域收起时是 3 行；Excel 里要有全部 9 行，可以自己展开
  expect(await rows('t', 3, true)).toEqual([3, undefined]);
  expect(await rows('t', 2, true)).toEqual([2, 3]);
  expect(await rows('t', 100, false)).toEqual([9, undefined]);
});

test('导出命令：看板没有打开明细和导出时拒绝；每次导出都记录行数；文字只能导图片', async () => {
  const text: WidgetDef = { id: 't', type: 'text', title: '说明', w: 12, text: '你好' }, e = await boot([detail, text]), log: unknown[] = [];
  e.track = x => { log.push(x); };
  e.host = { save: async () => ({ file: 'a.xlsx', rows: 12 }), saveBoard: async () => ({ file: 'b.pdf' }) };
  expect(await e.run('export_widget', { widget: 'd', format: 'xlsx' })).toMatchObject({ file: 'a.xlsx', rows: 12 });
  await e.run('export_dashboard', { format: 'pdf', portrait: true });
  expect(log).toEqual([{ type: 'export', board: 'b', widget: 'd', format: 'xlsx', rows: 12 }, { type: 'export', board: 'b', format: 'pdf' }]);
  await expect(e.run('export_widget', { widget: 't', format: 'csv' })).rejects.toThrow('只能导出图片');
  // 看报表的人：“各看各的”能导出；“大家看一样的”要空间超管在这个看板上打开
  const viewer = async (view: 'each' | 'same', on: boolean) => {
    const b = { ...e.conf.dashboards.b, ...(on && { detail: true }) }, v = await createEngine({ config: { ...e.conf, datasets: { x: { ...ds, ...(view === 'same' && { view }) } }, dashboards: { b }, published: { b } }, source: e.source, user: { id: 'u2', name: '看的人' }, role: 'viewer' }, 'b');
    v.host = e.host;
    return v;
  };
  const off = await viewer('same', false);
  await expect(off.run('export_widget', { widget: 'd', format: 'xlsx' })).rejects.toThrow('没有打开明细和导出');
  await expect(off.run('export_dashboard', { format: 'xlsx' })).rejects.toThrow('没有打开明细和导出');
  for (const v of [await viewer('same', true), await viewer('each', false)]) expect(await v.run('export_widget', { widget: 'd', format: 'xlsx' })).toMatchObject({ rows: 12 });
  expect(log).toHaveLength(2);
});
test('文字组件：{{日期}} 和 {{指标}} 换成当前条件下的值；查不到数时文字照常显示', async () => {
  const e = await boot([{ id: 't', type: 'text', title: '说明', w: 12, text: '{{日期}}：{{cnt}}，同比 {{cnt:yoy}}' }]);
  await e.run('set_query', { range: { from: '2026-06-01', to: '2026-06-30' } });
  expect((await e.widgetData(e.widget('t'))).text).toBe('2026-06-01 至 2026-06-30：120，同比 0.0%');
  e.source.query = () => Promise.reject(new Error('查询超时'));
  await e.run('set_query', { range: { from: '2026-07-01', to: '2026-07-31' } });
  const d = await e.widgetData(e.widget('t'));
  expect(d.text).toBe('2026-07-01 至 2026-07-31：--，同比 --');
  expect(d.notes?.join()).toContain('查询超时');
});
test('网页组件：不能嵌入时说清原因', () => {
  const http = { protocol: 'http:' }, https = { protocol: 'https:' };
  expect(webProblem('https://oa.example.com/a', ['*.example.com'], https)).toBeNull();
  expect(webProblem('https://oa.example.com/a', undefined, https)).toContain('还没有设置');
  expect(webProblem('https://evil.test/', ['*.example.com'], https)).toContain('evil.test 不在允许');
  expect(webProblem('javascript:alert(1)', ['*.example.com'], http)).not.toBeNull();
  expect(webProblem('http://oa.example.com/', ['oa.example.com'], https)).toContain('不允许嵌入 http');
});
test('5 万行：几秒内写完，中间让出主线程，可以中途取消', async () => {
  const styles = new Styles(), n = styles.id({ num: '#,##0.00' }), sheet = { name: '大表', widths: Array(12).fill(12), count: 50_000, row: (i: number) => ({ cells: Array.from({ length: 12 }, (_, c): [string | number, number] => (c < 4 ? [`文字${(i * 7 + c) % 900}`, 0] : [i * c + 0.5, n])) }) };
  const book = { title: 't', author: 'a', now: new Date(), styles, sheets: [sheet] }, t0 = performance.now();
  let steps = 0;
  const blob = await writeXlsx(book, { job: { signal: new AbortController().signal, step: () => { steps++; } } });
  expect(performance.now() - t0).toBeLessThan(15_000);
  expect(steps).toBeGreaterThan(20);
  expect(blob.size).toBeGreaterThan(1e6);
  const stop = new AbortController();
  await expect(writeXlsx(book, { job: { signal: stop.signal, step: d => { if (d > 5000) stop.abort(); } } })).rejects.toThrow('已取消导出');
}, 30_000);
test('工作表名、文件名、控制字符', () => {
  expect(sheetNames(['销售/明细', '销售 明细', "'x'", '', 'a'.repeat(40), 'A'.repeat(40), 'History'])).toEqual(['销售 明细', '销售 明细(2)', 'x', '工作表', 'a'.repeat(31), 'A'.repeat(28) + '(2)', 'History(2)']);
  expect(fileName('a/b:c?', 'csv', new Date(2026, 0, 5))).toBe('a_b_c_-20260105.csv');
  expect(xml('a\u0000<b>&"\ud800😀')).toBe('a&lt;b&gt;&amp;&quot;😀');
});
test.skipIf(!python)('用 python3 标准库核对：zip 完整、每个 XML 都合法、引用的编号都存在', async () => {
  const e = await boot(WIDGETS), t = taker(), dir = mkdtempSync(join(tmpdir(), 'anbi-xlsx-'));
  try {
    await saveBook(e, { ...t, job: quiet() });
    writeFileSync(join(dir, 'a.xlsx'), Buffer.from(await t.files[0].blob.arrayBuffer()));
    writeFileSync(join(dir, 'check.py'), `
import sys, zipfile, xml.etree.ElementTree as E
z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
x = {n: E.fromstring(z.read(n)) for n in z.namelist()}
M = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'; R = '{http://schemas.openxmlformats.org/package/2006/relationships}'
strings = len(x['xl/sharedStrings.xml'].findall(M + 'si')); st = x['xl/styles.xml']; xfs = len(st.find(M + 'cellXfs')); dxfs = len(st.find(M + 'dxfs'))
for r in x['xl/_rels/workbook.xml.rels'].findall(R + 'Relationship'): assert 'xl/' + r.get('Target') in x, r.get('Target')
for o in x['[Content_Types].xml']:
    if o.get('PartName'): assert o.get('PartName')[1:] in x, o.get('PartName')
ORDER = ['sheetPr','dimension','sheetViews','sheetFormatPr','cols','sheetData','autoFilter','mergeCells','conditionalFormatting','hyperlinks','pageMargins','pageSetup','headerFooter']
sheets = [n for n in x if n.startswith('xl/worksheets/')]
for n in sheets:
    s = x[n]; tags = [c.tag.replace(M, '') for c in s]; idx = [ORDER.index(t) for t in tags]; assert idx == sorted(idx), (n, tags)
    last = 0
    for row in s.find(M + 'sheetData'):
        assert int(row.get('r')) == last + 1; last += 1
        for c in row:
            assert int(c.get('s') or 0) < xfs
            if c.get('t') == 's': assert int(c.find(M + 'v').text) < strings
            elif c.find(M + 'v') is not None: float(c.find(M + 'v').text)
    for c in s.iter(M + 'cfRule'):
        if c.get('dxfId'): assert int(c.get('dxfId')) < dxfs
print(len(sheets))
`);
    expect(execFileSync('python3', ['-I', join(dir, 'check.py'), join(dir, 'a.xlsx')], { encoding: 'utf8' }).trim()).toBe(String(WIDGETS.length + 1));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
