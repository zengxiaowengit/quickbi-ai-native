// 给一张表，生成完整的数据集草稿。界面上“选表 → 自动带出字段”和 AI 建数据集用同一份规则，人只需要核对和微调。
//
// 判断顺序：网关登记的 > 中文名 > 说明 > 列名。登记里没写的才靠猜，猜的都写进 notes，请人核对。
// 数值性质按这几条判断：
//   比率、价格  单位是 %、‰、倍，或名称带 率、占比、比例、均价、单价、同比、环比、人均……
//   发生额      名称带 新增、成交、入金、出金、手续费、收入……，以及判断不出来的
//   时点值      名称以 余额、权益、保证金、持仓、市值、存量…… 结尾，或带 日终、期末、累计、在……的户数
//   不能相加    说明写了“去重”，或名称是 活跃客户数、成交人数 这类按人去重的数
import type { Column, Dataset, DimDef, MeasureDef, Nature, TableMeta } from './types';
import { checkSql } from './sql-check';
import { fail } from './util';
import { checkDataset, isTime, MAX_SERIES } from './validate';

const NUM = /^(tinyint|smallint|int|integer|bigint|largeint|decimal|numeric|double|float|real)/i, INT = /^(tinyint|smallint|int|integer|bigint|largeint)/i, TEXT = /^(char|varchar|string|text|boolean|bool)/i, SKETCH = /^(bitmap|hll)/i, DATE = /^date$/i, STAMP = /^(datetime|timestamp)/i;
/** 装载时间这类只给数据平台自己看的列 */
const SYSTEM = /^(etl|dw|sys|gmt)_|(^|_)(load|insert|create|created|update|updated|modify|etl)_?(time|date|at|dt|ts)$/i;
const RATE = /(率|占比|比例|比重|均价|单价|价格|同比|环比|增速|人均|户均|笔均|手均|平均|指数|净值|系数|风险度|比)$/, RATE_NAME = /(^|_)(rate|ratio|pct|percent|price|avg|yoy|mom|qoq|nav)(_|$)/i, RATE_UNIT = /^(%|‰|百分点|万分之.?|bp|倍)$/i;
const STOCK_END = /(余额|存量|权益|保证金|保证金占用|持仓|持仓量|市值|资产|库存|规模)$/, FLOW = /(新增|新开|发生|流入|流出|流失|入金|出金|成交|交易|收入|支出|变动|净增|开户|销户|转入|转出|手续费|佣金|目标|订单|利润|成本)/, STOCK = /(日终|日末|期末|月末|截至|累计|总户数|总人数|余额|存量|权益|保证金|持仓|市值|在库)/, STOCK_NAME = /(^|_)(balance|bal|equity|margin|position|holding|aum|inventory|eod|cum)(_|$)/i;
const HEAD = /(人数|户数|客户数|用户数|会员数|访客数)$/, UNIQUE = /去重|(^|[^A-Za-z])[UD]AU|UV|(活跃|交易|成交|访问|登录|触达|互动|到访|参与|下单|购买).{0,6}(人数|户数|客户数|用户数|会员数)$/;
/** 是编码、编号，不是能加的数 */
const CODE = /(编码|编号|代码|ID|序号|号码|账号|客户号)$/i, CODE_NAME = /(^|_)(id|code|no|cd|key|num_code)$/i, ATTR = /(年龄|等级|级别|年份|月份|星期|层级|排名)$/, ATTR_NAME = /(^|_)(age|level|lvl|grade|year|month|rank)$/i;
/** 编号类名称的后缀，去掉后加“数”就是计数的名称 */
const TAIL = /(编码|编号|代码|账号|序号|号码|ID|号)$/i;
/** 能拿来数人数、单数的编号 */
const COUNTED = /(客户|用户|会员|账户|资金账号|订单|员工|合同|流水)/, COUNTED_NAME = /(^|_)(client|cust|customer|user|member|account|acct|order|trade|contract)_?(id|no|code)$/i;
/** 常见的上下级：同一行从上到下 */
const CHAINS: RegExp[][] = [
  [/^(大区|区域|地区|area|region)/i, /^(省份?|province)/i, /^(城市|地市|city)/i, /^(区县|district|county)/i],
  [/^(分公司|company|corp)/i, /^(营业部|分支机构|网点|门店|branch|dept|shop|store)/i, /^(客户经理|员工|销售|manager|employee|staff)/i],
  [/^(产品类型|产品大类|商品大类|一级品类|type|category)$/i, /^(产品小类|商品小类|二级品类|sub(_?type|_?category)?)$/i],
  [/^(板块|品种板块|sector)$/i, /^(品种|product|variety)$/i, /^(合约|contract|instrument)$/i]
];
/** 没有写算法时，按名称能认出来的比率：[比率, 分子, 分母] */
const PAIRS: [RegExp, RegExp, RegExp][] = [
  [/^风险度$/, /^保证金/, /权益$/], [/(利润率|毛利率)$/, /利润(额|金额)?$/, /(销售额|成交额|成交金额|订单金额|收入)$/], [/(目标)?完成率$/, /^(?!.*目标)(手续费|成交额|收入|销售额)/, /目标/],
  [/^客单价$/, /(成交额|成交金额|销售额|订单金额)$/, /(订单数|客户数)$/], [/^(成交)?均价$/, /^成交(额|金额)$/, /^(成交)?(手数|数量|成交量)$/], [/^转化率$/, /(成交|转化)(人数|客户数)$/, /(触达|访问)(人数|客户数)$/]
];

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
/** 说明里第一个标点前面的几个字当名称 */
const labelOf = (c: Column) => cut((c.label || (c.comment ?? '').split(/[（(：:，,；;。\s/]/)[0] || c.name).trim() || c.name, 20);
const noteOf = (c: Column, label: string) => { const t = [c.comment && c.comment !== label ? c.comment : '', c.synonyms?.length ? `也叫 ${c.synonyms.join('、')}` : ''].filter(Boolean).join('；'); return t ? cut(t, 200) : undefined; };

function natureOf(c: Column, label = labelOf(c)): Nature {
  if (c.nature) return c.nature;
  if (RATE_UNIT.test(c.unit ?? '') || RATE.test(label)) return 'rate';
  if (STOCK_END.test(label)) return 'stock';
  if (FLOW.test(label)) return 'flow';
  if (STOCK.test(label) || STOCK.test(c.comment ?? '') || (HEAD.test(label) && !UNIQUE.test(label) && !/去重/.test(c.comment ?? ''))) return 'stock';
  return RATE_NAME.test(c.name) ? 'rate' : STOCK_NAME.test(c.name) ? 'stock' : 'flow';
}

/** 表里算好的去重数，不能再加总 */
const lone = (c: Column, label: string) => c.additive === false || (c.additive == null && natureOf(c, label) !== 'rate' && (UNIQUE.test(label) || /去重/.test(c.comment ?? '')));

/** 比率是由同一张表里哪两列相除得到的：先看说明里写的算法和登记的参考 SQL，再按常见名称认 */
function partsOf(c: Column, label: string, t: TableMeta, ms: { key: string; label: string; c: Column }[]): [string, string] | null {
  const find = (x: string) => ms.find(m => m.c !== c && (m.c.name === x || m.label === x || m.c.synonyms?.includes(x)))?.key, sql = t.metrics?.find(m => m.name === label || m.name === c.name)?.sql ?? '';
  const words = [...(c.comment ?? '').matchAll(/([\w\u4e00-\u9fff]+)\s*(?:\/|÷|除以)\s*([\w\u4e00-\u9fff]+)/g)].map(m => [m[1], m[2]]), sums = /SUM\((\w+)\)[^/]*\/[^(]*(?:NULLIF\(\s*)?SUM\((\w+)\)/i.exec(sql);
  for (const [a, b] of [...(sums ? [[sums[1], sums[2]]] : []), ...words]) { const x = find(a) ?? find(a.replace(/^(等于|是|为)/, '')), y = find(b); if (x && y && x !== y) return [x, y]; }
  for (const [r, a, b] of PAIRS) if (r.test(label)) { const x = ms.find(m => m.c !== c && a.test(m.label)), y = ms.find(m => m.c !== c && b.test(m.label)); if (x && y && x !== y) return [x.key, y.key]; }
  return null;
}

/**
 * 登记的指标公式里能直接照搬的写法：SUM(a)、COUNT(DISTINCT a)、SUM(a) / SUM(b)，条件只能是日期。
 * 带其他条件、关联、嵌套的返回 null：带进来就和登记的口径不一样了
 */
function readMetric(sql: string, dateField: string): { sum?: string; uniq?: string; ratio?: [string, string] } | null {
  const [, expr = '', where = ''] = /^(?:SELECT\s+)?(.+?)(?:\s+AS\s+\w+)?(?:\s+FROM\s+[\w.`]+(?:\s+WHERE\s+(.+))?)?$/i.exec(sql.replace(/\s+/g, ' ').replace(/;\s*$/, '').trim()) ?? [];
  if (where.replace(new RegExp(`\\b${dateField}\\s*(BETWEEN\\s+\\S+\\s+AND\\s+\\S+|(>=|<=|=|<|>)\\s*\\S+)`, 'gi'), '').replace(/\bAND\b/gi, '').trim()) return null;
  const sum = /^SUM\( ?(\w+) ?\)$/i.exec(expr), uniq = /^COUNT\( ?DISTINCT (\w+) ?\)$/i.exec(expr), two = /^SUM\( ?(\w+) ?\) ?\/ ?(?:NULLIF\( ?SUM\( ?(\w+) ?\) ?, ?0 ?\)|SUM\( ?(\w+) ?\))$/i.exec(expr);
  return sum ? { sum: sum[1] } : uniq ? { uniq: uniq[1] } : two ? { ratio: [two[1], two[2] ?? two[3]] } : null;
}

/**
 * SQL 数据集的“表详情”：columns 是预览得到的输出列，tables 是 SQL 里引用的表。
 * 能确定来自哪张表哪一列的，中文名、单位、编码照搬；经过汇总的按汇总方式改写。lost 是没找到说明的列
 */
export function describeSql(sql: string, columns: Column[], tables: TableMeta[]): { meta: TableMeta; lost: string[] } {
  const info = checkSql(sql), lost: string[] = [], base = tables.find(t => t.name === info.tables[0]);
  const at = (table: string, column: string) => tables.find(t => t.name === table)?.columns.find(c => c.name.toLowerCase() === column.toLowerCase());
  const out = columns.map((c): Column => {
    // 用了 * 时看不出来源：只引用一张表的，同名的就是它
    const f = info.from[c.name] ?? (info.star && info.tables.length === 1 ? { table: info.tables[0], column: c.name } : undefined), s = f && at(f.table, f.column);
    if (!s) { lost.push(c.name); return c; }
    const { name: _n, type, ...said } = s, label = said.label || labelOf(s);
    if (!f.fn || /^(sum|any_value|ifnull|coalesce|bitmap_union|hll_union)$/.test(f.fn)) return { ...c, ...said, label, type: !f.fn || NUM.test(type) || f.fn.endsWith('_union') ? type : c.type };
    if (f.fn.startsWith('count')) return { name: c.name, type: 'BIGINT', label: `${label.replace(TAIL, '')}数`, ...(f.fn !== 'count' && { additive: false, comment: '在 SQL 里去重计数' }) };
    if (/^(avg|max|min)$/.test(f.fn) && NUM.test(type)) return { ...c, ...said, label, type, additive: false, ...(f.fn === 'avg' && { nature: 'rate' as const }) };
    return { ...c, label };
  });
  // 汇总过的 SQL：没有汇总的那几列就是它的粒度
  const grouped = !lost.length && Object.values(info.from).some(f => f.fn), keys = columns.map(c => c.name).filter(n => !info.from[n]?.fn);
  return { meta: { ...(grouped && { keys }), name: info.tables[0], title: base?.title && `${base.title}（SQL）`, owner: base?.owner, realtime: tables.some(t => t.realtime), access: tables.some(t => t.access === false) ? false : undefined, columns: out }, lost };
}

/** 表详情 → 数据集草稿。notes 是需要人核对的判断。sql：建 SQL 数据集，t 是 describeSql 的结果 */
export function draftDataset(t: TableMeta, from?: { sql: string; lost: string[] }): { dataset: Dataset; notes: string[] } {
  const notes: string[] = [], base = t.name.split('.').at(-1)!, col = (n?: string) => t.columns.find(c => c.name === n);
  if (t.status === 'deprecated') notes.push('这张表不建议再用，请先找替代的表');
  if (t.access === false) notes.push('你还没有这张表的权限，要先申请才能预览和查数');

  // ———— 日期 ————
  const days = t.columns.filter(c => DATE.test(c.type) && !SYSTEM.test(c.name)), stamps = t.columns.filter(c => STAMP.test(c.type) && !SYSTEM.test(c.name));
  let dateField = col(t.dateField)?.name ?? (days.find(c => t.partitions?.includes(c.name)) ?? days.find(c => /^(stat_date|biz_date|trade_date|dt|ds|day|date)$/i.test(c.name)) ?? days[0])?.name, sql = from?.sql;
  const live = t.realtime || /(^|_)(rt|realtime)(_|$)/i.test(base) || /实时|分钟/.test(t.freshness ?? ''), stamp = col(t.timeField) ?? stamps[0];
  if (!dateField && from) return fail('SQL 要输出一个 DATE 类型的日期列，才能按时间筛选和汇总。只有时间列时，加一列 CAST(时间列 AS DATE) AS stat_date');
  if (!dateField) {
    if (!stamp) return fail(`表 ${t.name} 没有日期列，不能直接建数据集。维表请写 SQL，和有日期的表关联后再用；日期存成文字的，在 SQL 里转成 DATE`);
    // 只有时间没有日期：用 SQL 补一列日期，才能按天看、按天筛选
    dateField = 'stat_date';
    sql = `SELECT CAST(${stamp.name} AS DATE) AS stat_date, ${t.columns.map(c => c.name).join(', ')}\nFROM ${t.name}`;
    notes.push(`表里只有时间列 ${stamp.name}，用 SQL 补了一列日期 stat_date`);
  }
  const timeField = stamp && (live || (sql && !from) || t.timeField) ? stamp.name : undefined, text = `${t.grain ?? ''}${t.desc ?? ''}`;
  const monthly = !timeField && !from && (/(^|_)(m|mon|month|monthly)$/i.test(base) || (/每月|每个月|按月|月末/.test(t.grain ?? '') && !/每日|每天|按日/.test(t.grain ?? '')));

  // ———— 分成维度和指标 ————
  const dims: Record<string, DimDef> = {}, ms: { key: string; label: string; c: Column }[] = [], ids: { key: string; label: string; c: Column }[] = [], skipped: string[] = [], used = new Set<string>(), labels = new Set<string>();
  const keyOf = (n: string) => { let k = isTime(n) ? `${n}_` : n.slice(0, 32); while (used.has(k)) k = `${k.slice(0, 30)}_2`; used.add(k); return k; };
  const name = (c: Column) => { let l = labelOf(c); if (labels.has(l)) l = cut(`${cut(l, 18 - Math.min(8, c.name.length))}(${cut(c.name, 8)})`, 20); labels.add(l); return l; };
  for (const c of t.columns) {
    if (c.name === dateField || c.name === timeField || SYSTEM.test(c.name)) continue;
    const sketch = SKETCH.test(c.type);
    if (!/^[A-Za-z_]\w{0,63}$/.test(c.name) || !(NUM.test(c.type) || TEXT.test(c.type) || DATE.test(c.type) || STAMP.test(c.type) || sketch) || used.size >= 190) { skipped.push(c.name); continue; }
    const label = name(c), key = keyOf(c.name), code = CODE.test(label) || CODE_NAME.test(c.name), flag = /^(is|has)_|_flag$/i.test(c.name);
    if (sketch || (NUM.test(c.type) && !code && !flag && !c.values?.length && !c.dict && !ATTR.test(label) && !ATTR_NAME.test(c.name))) { ms.push({ key, label, c }); continue; }
    if (code && !c.dict && !c.values?.length && (COUNTED.test(label) || COUNTED_NAME.test(c.name))) ids.push({ key, label, c });
    const named = c.values?.filter(v => v.label) ?? [], codes = c.dict ? undefined : named.length ? Object.fromEntries(named.slice(0, 500).map(v => [v.value, v.label!])) : flag && !c.values?.length ? { 1: '是', 0: '否' } : undefined;
    const fixed = codes ? [...new Set(Object.values(codes))] : c.dict ? [] : c.values?.map(v => v.value).filter(Boolean) ?? [];
    dims[key] = {
      label, ...(key !== c.name && { column: c.name }), ...(NUM.test(c.type) && !code && !codes && !c.dict ? { type: 'number' as const } : (DATE.test(c.type) || STAMP.test(c.type)) && { type: 'date' as const }),
      ...(c.dict && { dict: c.dict }), ...(codes && { codes }),
      // 取值不多时写死顺序，才能当系列和交叉表的列
      ...(fixed.length > 0 && fixed.length <= MAX_SERIES && { values: fixed }), ...(noteOf(c, label) && { desc: noteOf(c, label) })
    };
  }
  if (from?.lost.length) notes.push(`这些列在引用的表里没有找到说明，名称、单位和数值性质请自己补：${from.lost.join('、')}`);
  if (skipped.length) notes.push(`这些列没有带进来（类型不能分析、列名不规范或字段太多）：${skipped.join('、')}`);

  // ———— 上下级 ————
  for (const chain of CHAINS) {
    const at = chain.map(r => Object.keys(dims).filter(k => r.test(dims[k].label.replace(/(编码|编号|代码|名称|ID)$/i, '')) || r.test(k.replace(/_(id|code|name|no)$/i, ''))));
    at.forEach((ks, i) => ks.forEach(k => {
      const up = at.slice(0, i).reverse().find(x => x.length)?.filter(x => x !== k), same = up?.find(x => /_(id|code|no)$/i.test(x) === /_(id|code|no)$/i.test(k)) ?? up?.[0];
      if (same && !dims[k].parent) dims[k].parent = same;
    }));
  }

  // ———— 粒度、行主键 ————
  const bare = (l: string) => l.replace(/(编码|编号|代码|名称|ID)$/i, ''), dimOf = (n: string) => Object.keys(dims).find(k => (dims[k].column ?? k) === n), keys = t.keys?.filter(k => k !== dateField && k !== timeField);
  const one = ids.find(x => keys?.length === 1 ? keys[0] === x.c.name : /(订单|流水|合同)/.test(x.label) && new RegExp(`每.{0,3}${bare(x.label)}|一.${bare(x.label)}`).test(text));
  const grain = one ? undefined : keys?.length && keys.every(dimOf) ? keys.map(k => dimOf(k)!) : t.grain ? Object.keys(dims).filter(k => bare(dims[k].label).length > 1 && t.grain!.includes(bare(dims[k].label))) : [];

  // ———— 指标 ————
  const measures: Record<string, MeasureDef> = {}, guessed: Record<Nature, string[]> = { flow: [], stock: [], rate: [] }, solid: string[] = [];
  for (const { key, label, c } of ms) {
    const desc = noteOf(c, label), out: MeasureDef = { label, ...(key !== c.name && { column: c.name }) };
    measures[key] = out;
    if (SKETCH.test(c.type)) { Object.assign(out, { agg: 'distinct', sketch: /^bitmap/i.test(c.type) ? 'bitmap' : 'hll', decimals: 0, ...(c.unit && { unit: cut(c.unit, 10) }), ...(desc && { desc }) }); continue; }
    const nature = natureOf(c, label), alone = lone(c, label);
    const found = nature === 'rate' ? partsOf(c, label, t, ms) : null;
    if (found) {
      // 分子、分母是算好的去重数时，同表有对应的 BITMAP 列就换成它，合并时才不会重复计算
      const ratio = found.map(k => { const m = ms.find(x => x.key === k)!; return ms.find(x => SKETCH.test(x.c.type) && x.label.replace(/数$/, '') === m.label.replace(/数$/, ''))?.key ?? k; }) as [string, string], stuck = ratio.map(k => ms.find(x => x.key === k)!).filter(x => !SKETCH.test(x.c.type) && lone(x.c, x.label));
      Object.assign(out, { ratio, format: 'percent', ...(desc && { desc }) }); delete out.column;
      const unit = c.unit && !RATE_UNIT.test(c.unit) ? c.unit : /价$/.test(label) ? '元' : '';
      if (unit) { delete out.format; out.unit = cut(unit, 10); }
      notes.push(`“${label}”表里有算好的值，已经改成 ${ms.find(m => m.key === ratio[0])!.label} ÷ ${ms.find(m => m.key === ratio[1])!.label}：${stuck.length ? `先汇总再相除。${stuck.map(x => x.label).join('、')}是算好的去重数，要合并时仍然不出数` : '先汇总再相除，按哪个维度、哪段时间看都对'}`);
      continue;
    }
    if (!c.nature && !alone) guessed[nature].push(label);
    // 存成 12.3 的百分数单位写 %，存成 0.123 的按百分比显示
    const pct = nature === 'rate' && !c.unit && /(率|占比|比例|比重|同比|环比|增速|度)$/.test(label);
    Object.assign(out, {
      ...(nature !== 'flow' && { nature }), ...(alone && { additive: false }), ...(pct && { format: 'percent' }), ...(INT.test(c.type) && { decimals: 0 }), ...(c.unit && { unit: cut(c.unit, 10) }), ...(desc && { desc })
    });
    if (alone || nature === 'rate') solid.push(label);
    if (pct) notes.push(`“${label}”按百分比显示：0.123 显示成 12.3%。如果表里存的是 12.3，请改成数字并把单位写成 %`);
  }
  // 明细表里的客户号、订单号：直接在底表上去重计数
  for (const x of ids) {
    const l = `${x.label.replace(TAIL, '')}数`;
    if (labels.has(l) || Object.values(measures).some(m => m.label === l)) continue;
    labels.add(l);
    measures[keyOf(`${x.key.replace(/_(id|no|code)$/i, '').slice(0, 26)}_cnt`)] = { label: cut(l, 20), agg: 'distinct', column: x.c.name, decimals: 0, desc: `按${x.label}去重计数` };
  }
  // 平台登记了口径的指标：已经有的补上口径，没有的按登记的公式加进来
  const byCol = (n: string) => Object.keys(measures).find(k => !measures[k].ratio && !measures[k].agg && (measures[k].column ?? k) === n), taken: string[] = [], left: string[] = [];
  for (const m of t.metrics ?? []) {
    const label = cut(m.name, 20), unit = m.unit && !RATE_UNIT.test(m.unit) ? cut(m.unit, 10) : undefined, said = { ...(m.desc && { desc: cut(m.desc, 200) }), ...(unit && { unit }) }, f = readMetric(m.sql ?? '', dateField);
    const set = (k: string, x: Partial<MeasureDef>) => { labels.delete(measures[k]?.label); labels.add(label); measures[k] = { ...measures[k], ...x, label, ...said }; };
    const same = Object.keys(measures).find(k => measures[k].label === label), uniq = f?.uniq && Object.keys(measures).find(k => measures[k].agg === 'distinct' && measures[k].column === f.uniq), a = f?.ratio && byCol(f.ratio[0]), b = f?.ratio && byCol(f.ratio[1]);
    if (same) { set(same, {}); if (a && b && !measures[same].ratio) left.push(label); else taken.push(label); }
    else if (uniq) { set(uniq, {}); taken.push(label); }
    else if (a && b && a !== b) { set(keyOf(`${a.slice(0, 13)}_per_${b.slice(0, 13)}`), { ratio: [a, b], ...(!unit && /(率|占比|比例|比重|度)$/.test(label) && { format: 'percent' }) }); taken.push(`${label}（${measures[a].label} ÷ ${measures[b].label}）`); }
    else if (f?.sum && byCol(f.sum) && !labels.has(label)) { set(byCol(f.sum)!, {}); taken.push(label); }
    else left.push(label);
  }
  if (taken.length) notes.push(`口径按平台登记的带进来：${taken.join('、')}`);
  if (left.length) notes.push(`平台登记了 ${left.join('、')}，公式不能直接照搬，需要时对照口径自己加`);
  if (one) delete dims[one.key];
  if (!Object.keys(measures).length) measures[keyOf('row_cnt')] = { label: '行数', agg: 'count', column: dateField, decimals: 0 };

  if (solid.length && !grain?.length) notes.push(`${solid.join('、')}是表里算好的，不能再加总。请选好表的粒度（除日期外哪几个维度确定一行），否则这些指标不出数`);
  else if (solid.length) notes.push(`${solid.join('、')}是表里算好的，只有按${grain!.map(k => dims[k].label).join(' × ')}看时才出数。要按别的维度看，请在底表上存 BITMAP 列，或用分子、分母两个指标写公式`);
  for (const [n, x] of [['stock', '时点值，多天取期末'], ['rate', '比率或价格，不相加']] as const) if (guessed[n].length) notes.push(`按名称判断为${x}：${guessed[n].join('、')}`);
  if (guessed.flow.length) notes.push(`按名称判断为发生额，多天相加：${guessed.flow.join('、')}`);
  if (grain?.length && !t.keys?.length) notes.push(`粒度按说明判断为 ${grain.map(k => dims[k].label).join(' × ')}，请核对`);
  if (t.columns.some(c => c.masked)) notes.push(`这些字段是脱敏的，没有明文权限时显示掩码：${t.columns.filter(c => c.masked).map(c => labelOf(c)).join('、')}`);

  const id = (from ? `${base}_sql` : base).toLowerCase().replace(/^((ads|dws|dwd|dim|ods|rt|tmp)_)+/, '').replace(/_(d|di|df|m|mi|h|1m|5m)(?=_sql$|$)/, '').replace(/^[^a-z]+/, '').slice(0, 32) || 'dataset';
  const dataset: Dataset = {
    id, title: cut(t.title || base, 30), ...((t.desc || t.grain) && { desc: cut([t.desc, t.grain].filter(Boolean).join('；'), 200) }), ...(t.owner && { owner: cut(t.owner, 40) }), ...(sql ? { sql } : { table: t.name }),
    dateField, ...(timeField && { timeField }), ...(monthly && { timeGrain: 'month' as const }), ...(grain?.length && { grain }), ...(live && timeField && { realtime: true }), ...(one && { rowKey: { field: one.c.name, label: one.label } }), dims, measures
  };
  return { dataset: checkDataset(dataset), notes };
}
