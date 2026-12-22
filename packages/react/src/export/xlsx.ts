// 写 xlsx 文件（Office Open XML），只管格式，不知道组件是什么；把组件变成工作表在 sheets.ts。
// - 文字一律存成文字（共享字符串），不写公式：以 = + - @ 开头的内容打开后也只是文字，另外标上 quotePrefix，双击编辑也不会变成公式。
// - 内容逐行生成、边生成边压缩，几万行也不占多少内存，中途可以取消。
import { zip, type ZipEntry } from './zip';
import { breathe, type Job } from './job';

/** 单元格样式。颜色写 RRGGBB */
export interface XStyle {
  /** 数字格式，如 #,##0.00、0.0%、yyyy-mm-dd */
  num?: string;
  bold?: boolean; size?: number; color?: string; fill?: string;
  align?: 'left' | 'center' | 'right'; top?: boolean; wrap?: boolean; indent?: number;
  /** 下边框颜色 */
  line?: string;
  /** 像公式的文字 */
  quote?: boolean;
}
/** 单元格：值和样式编号（Styles.id 得到）。日期先用 dateSerial 换成数字 */
export type XCell = [v: string | number | null | undefined, s: number];
export interface XRow { cells: XCell[]; /** 行高（磅），不写自动 */ h?: number; /** 分级显示的层级：小计下面的行可以收起 */ level?: number }
export interface XSheet {
  name: string;
  /** 每列宽度（字符数） */
  widths: number[];
  count: number;
  row(i: number): XRow;
  /** 合并的区域，如 A1:A3 */
  merges?: string[];
  /** 冻结前几行、前几列 */
  freeze?: { rows: number; cols: number };
  /** 筛选按钮的区域 */
  filter?: string;
  /** 打印时每页重复的表头行数 */
  repeat?: number;
  /** 条件格式：区域、比较方式、数值、样式编号（Styles.tone 得到） */
  rules?: { ref: string; op: '>' | '>=' | '<' | '<='; value: number; dxf: number }[];
  /** 跳到别的工作表：单元格 → 工作表名 */
  links?: { ref: string; to: string }[];
  /** 不显示网格线 */
  plain?: boolean;
}
export interface XBook { title: string; author: string; now: Date; sheets: XSheet[]; /** 打开时停在第几个工作表 */ active?: number; styles: Styles }

const BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\ud800-\udfff]/gu;
const ENT: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
/** XML 里不能出现的控制字符、落单的半个字符去掉，其余转义 */
export const xml = (s: string) => s.replace(BAD, '').replace(/[&<>"]/g, c => ENT[c]);
/** 单元格文字：Excel 一格最多 32767 个字符；_x0041_ 这种写法会被当成转义，要再转一次 */
const cellText = (s: string) => xml(s.slice(0, 32767)).replace(/_(?=x[\da-fA-F]{4}_)/g, '_x005F_');

/** 0 → A，26 → AA */
export function colName(i: number): string { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; }
export const cellRef = (row: number, col: number) => `${colName(col)}${row + 1}`;

/** 日期文字换成 Excel 的日期数字：YYYY、YYYY-MM、YYYY-MM-DD、YYYY-MM-DD HH:MM[:SS]。认不出或早于 1900-03-01（Excel 那之前的日期有错）时返回 null */
export function dateSerial(s: unknown): number | null {
  const m = typeof s === 'string' && s.match(/^(\d{4})-(\d\d)(?:-(\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d))?)?)?$/);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3] ?? '1', m[4] ?? '0', m[5] ?? '0', m[6] ?? '0'].map(Number), t = Date.UTC(y, mo - 1, d, h, mi, se), x = new Date(t);
  if (x.getUTCMonth() !== mo - 1 || x.getUTCDate() !== d || h > 23 || mi > 59) return null;
  const n = t / 864e5 + 25569;
  return n < 61 ? null : +n.toFixed(6);
}
/** 这段文字在 Excel 里双击编辑后会不会变成公式 */
export const looksFormula = (s: string) => /^[=+\-@\t\r]/.test(s);

/** 样式表：相同的样式只写一份 */
export class Styles {
  private xfs = [''];
  private seen = new Map<string, number>([['{}', 0]]);
  private fonts: string[] = [];
  private fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  private borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  private nums: string[] = [];
  private dxfs: string[] = [];
  constructor() { this.xfs[0] = this.build({}); }
  private put(list: string[], x: string) { const i = list.indexOf(x); return i >= 0 ? i : list.push(x) - 1; }
  id(s: XStyle): number {
    const k = JSON.stringify(s), had = this.seen.get(k);
    if (had != null) return had;
    const i = this.xfs.push(this.build(s)) - 1;
    this.seen.set(k, i);
    return i;
  }
  /** 条件格式用的样式 */
  tone(color: string, fill: string) { return this.put(this.dxfs, `<dxf><font><color rgb="FF${color}"/></font><fill><patternFill><bgColor rgb="FF${fill}"/></patternFill></fill></dxf>`); }
  private build(s: XStyle) {
    const font = this.put(this.fonts, `<font>${s.bold ? '<b/>' : ''}<sz val="${s.size ?? 10}"/><color rgb="FF${s.color ?? '1F2329'}"/><name val="微软雅黑"/><family val="2"/><charset val="134"/></font>`);
    const fill = s.fill ? this.put(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${s.fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const border = s.line ? this.put(this.borders, `<border><left/><right/><top/><bottom style="thin"><color rgb="FF${s.line}"/></bottom><diagonal/></border>`) : 0;
    // 164 以前是 Excel 自带的格式编号
    const num = s.num ? 164 + this.put(this.nums, s.num) : 0;
    const align = `<alignment vertical="${s.top ? 'top' : 'center'}"${s.align ? ` horizontal="${s.align}"` : ''}${s.wrap ? ' wrapText="1"' : ''}${s.indent ? ` indent="${s.indent}"` : ''}/>`;
    return `<xf numFmtId="${num}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${s.quote ? ' quotePrefix="1"' : ''}${num ? ' applyNumberFormat="1"' : ''} applyFont="1"${fill ? ' applyFill="1"' : ''}${border ? ' applyBorder="1"' : ''} applyAlignment="1">${align}</xf>`;
  }
  xml() {
    const list = (tag: string, xs: string[]) => (xs.length ? `<${tag} count="${xs.length}">${xs.join('')}</${tag}>` : '');
    return HEAD + `<styleSheet xmlns="${NS}">` + list('numFmts', this.nums.map((n, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xml(n)}"/>`)) + list('fonts', this.fonts) + list('fills', this.fills) + list('borders', this.borders)
      + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` + list('cellXfs', this.xfs) + `<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>` + (list('dxfs', this.dxfs) || '<dxfs count="0"/>') + '</styleSheet>';
  }
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PKG = 'http://schemas.openxmlformats.org/package/2006';

/** 工作表名：最长 31 个字符，不能有 \ / ? * [ ] :，不能以单引号开头或结尾，不区分大小写也不能重名 */
export function sheetNames(titles: string[]): string[] {
  const used = new Set<string>(['history']);
  return titles.map(t => {
    const base = t.replace(BAD, '').replace(/[\\/?*[\]:\r\n\t]/g, ' ').replace(/^'+|'+$/g, '').trim() || '工作表';
    let name = base.slice(0, 31).trim();
    for (let i = 2; used.has(name.toLowerCase()); i++) { const tail = `(${i})`; name = base.slice(0, 31 - tail.length).trim() + tail; }
    used.add(name.toLowerCase());
    return name;
  });
}
const quoted = (name: string) => `'${name.replace(/'/g, "''")}'`;

/** 一个工作表的 XML，按块给出 */
async function* sheetXml(s: XSheet, active: boolean, text: (v: string) => number, done: (n: number) => void, j?: Job): AsyncGenerator<string> {
  const f = s.freeze, levels = new Set<number>(), last = cellRef(Math.max(0, s.count - 1), Math.max(0, s.widths.length - 1));
  const pane = f && (f.rows || f.cols) ? `<pane${f.cols ? ` xSplit="${f.cols}"` : ''}${f.rows ? ` ySplit="${f.rows}"` : ''} topLeftCell="${cellRef(f.rows, f.cols)}" activePane="${f.rows && f.cols ? 'bottomRight' : f.rows ? 'bottomLeft' : 'topRight'}" state="frozen"/>` : '';
  yield HEAD + `<worksheet xmlns="${NS}" xmlns:r="${REL}"><sheetPr><outlinePr summaryBelow="0"/><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${last}"/>`
    + `<sheetViews><sheetView${s.plain ? ' showGridLines="0"' : ''}${active ? ' tabSelected="1"' : ''} workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18" customHeight="1" outlineLevelRow="${outline(s)}"/>`
    + `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>`;
  let buf = '';
  for (let i = 0; i < s.count; i++) {
    const r = s.row(i);
    if (r.level) levels.add(r.level);
    buf += `<row r="${i + 1}"${r.h ? ` ht="${r.h}" customHeight="1"` : ''}${r.level ? ` outlineLevel="${r.level}"` : ''}>`;
    r.cells.forEach(([v, st], c) => {
      const at = `<c r="${cellRef(i, c)}"${st ? ` s="${st}"` : ''}`;
      if (typeof v === 'number' && isFinite(v)) buf += `${at}><v>${v}</v></c>`;
      else if (typeof v === 'string' && v !== '') buf += `${at} t="s"><v>${text(v)}</v></c>`;
      else if (st) buf += `${at}/>`;
    });
    buf += '</row>';
    if (buf.length > 65536) { yield buf; buf = ''; done(i + 1); await breathe(j); }
  }
  done(s.count);
  const group = new Map<string, NonNullable<XSheet['rules']>>();
  for (const r of s.rules ?? []) { const g = group.get(r.ref); g ? g.push(r) : group.set(r.ref, [r]); }
  const OP = { '>': 'greaterThan', '>=': 'greaterThanOrEqual', '<': 'lessThan', '<=': 'lessThanOrEqual' };
  let n = 0;
  yield buf + '</sheetData>'
    + (s.filter ? `<autoFilter ref="${s.filter}"/>` : '')
    + (s.merges?.length ? `<mergeCells count="${s.merges.length}">${s.merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '')
    // 空格不参与比较：Excel 把空格当 0
    + [...group].map(([ref, rs]) => { const a = ref.split(':')[0]; return `<conditionalFormatting sqref="${ref}"><cfRule type="expression" priority="${++n}" stopIfTrue="1"><formula>NOT(ISNUMBER(${a}))</formula></cfRule>${rs.map(r => `<cfRule type="cellIs" dxfId="${r.dxf}" priority="${++n}" stopIfTrue="1" operator="${OP[r.op]}"><formula>${r.value}</formula></cfRule>`).join('')}</conditionalFormatting>`; }).join('')
    + (s.links?.length ? `<hyperlinks>${s.links.map(l => `<hyperlink ref="${l.ref}" location="${xml(quoted(l.to))}!A1" display="${xml(l.to)}"/>`).join('')}</hyperlinks>` : '')
    + '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/><headerFooter><oddFooter>&amp;L&amp;A&amp;R&amp;P / &amp;N</oddFooter></headerFooter></worksheet>';
}
/** 先看前几千行有没有分级，写进表头；没有分级时不占左边的位置 */
const outline = (s: XSheet) => { let n = 0; for (let i = 0; i < Math.min(s.count, 5000); i++) n = Math.max(n, s.row(i).level ?? 0); return n; };

/** 生成整个文件。job 的进度按写了多少行算 */
export async function writeXlsx(b: XBook, o: { job?: Job; store?: boolean } = {}): Promise<Blob> {
  const strings = new Map<string, number>(), total = b.sheets.reduce((n, s) => n + s.count, 0) || 1, active = b.active ?? 0;
  let refs = 0, before = 0;
  const text = (v: string) => { refs++; let i = strings.get(v); if (i == null) strings.set(v, i = strings.size); return i; };
  async function* shared() {
    yield HEAD + `<sst xmlns="${NS}" count="${refs}" uniqueCount="${strings.size}">`;
    let buf = '';
    for (const s of strings.keys()) { buf += `<si><t xml:space="preserve">${cellText(s)}</t></si>`; if (buf.length > 65536) { yield buf; buf = ''; } }
    yield buf + '</sst>';
  }
  const at = b.now.toISOString().replace(/\.\d+Z$/, 'Z'), names = b.sheets.flatMap((s, i) => [
    ...(s.filter ? [`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${xml(quoted(s.name))}!${s.filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName>`] : []),
    ...(s.repeat ? [`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${xml(quoted(s.name))}!$1:$${s.repeat}</definedName>`] : [])
  ]);
  const files: ZipEntry[] = [
    { name: '[Content_Types].xml', data: HEAD + `<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${b.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>` },
    { name: '_rels/.rels', data: HEAD + `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="${PKG}/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>` },
    { name: 'docProps/core.xml', data: HEAD + `<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(b.title)}</dc:title><dc:creator>${xml(b.author)}</dc:creator><cp:lastModifiedBy>${xml(b.author)}</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${at}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${at}</dcterms:modified></cp:coreProperties>` },
    { name: 'docProps/app.xml', data: HEAD + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>ANBI</Application></Properties>' },
    { name: 'xl/workbook.xml', data: HEAD + `<workbook xmlns="${NS}" xmlns:r="${REL}"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="16000"${active ? ` activeTab="${active}"` : ''}/></bookViews><sheets>${b.sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${names.length ? `<definedNames>${names.join('')}</definedNames>` : ''}</workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: HEAD + `<Relationships xmlns="${PKG}/relationships">${b.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${b.sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId${b.sheets.length + 2}" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>` },
    ...b.sheets.map((s, i) => {
      const base = before;
      before += s.count;
      return { name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s, i === active, text, n => o.job?.step(base + n, total, `正在写文件：${s.name}`), o.job) };
    }),
    // 放在工作表后面，写到这里时才生成：写完所有工作表才知道用了哪些样式、有哪些文字
    { name: 'xl/styles.xml', data: (function* () { yield b.styles.xml(); })() },
    { name: 'xl/sharedStrings.xml', data: shared() }
  ];
  return zip(files, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { ...o, now: b.now });
}
