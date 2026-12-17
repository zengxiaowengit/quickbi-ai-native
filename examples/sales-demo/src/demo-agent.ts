// 示例用的“演示助手”：没有接模型服务时，用关键词匹配几类常见说法，演示 AI 如何通过命令操作看板。
// 它和真实模型走同一套工具（engineToolset → engine.run(..., 'ai')），界面上看到的步骤、日志、撤销都一样。
// 指标和维度按当前数据集的名称认（另有示例数据集的几个口语说法），所以新建的数据集和看板也能问；真实使用请配置模型网关（见 README）。
import { CALC_NAME, PRESETS, isTime, type CalcFn, type Engine, type Filter, type PresetKey, type WidgetDef } from '@litebi/core';
import { engineToolset, type Agent, type SendOptions } from '@litebi/ai';

const MEASURE_WORDS: [RegExp, string][] = [
  [/利润率|毛利率/, 'rate'], [/客单价/, 'price'], [/运输成本|运费/, 'cost'],
  [/利润|毛利/, 'profit'], [/订单数|数量|件数|销量/, 'qty'], [/销售额|金额|营收|收入|销售/, 'amount']
];
const DIM_WORDS: [RegExp, string][] = [
  [/省份|省/, 'province'], [/城市/, 'city'], [/小类/, 'sub'], [/产品类型|品类|类型/, 'type'],
  [/客户等级|等级/, 'level'], [/渠道/, 'channel'], [/区域|大区|地区/, 'area']
];
const RANGE_WORDS: [RegExp, PresetKey][] = [
  [/(近|最近)\s*7\s*天|近一周/, 'last7'], [/(近|最近)\s*30\s*天|近一个月/, 'last30'], [/(近|最近)\s*90\s*天|近三个月/, 'last90'],
  [/本月|这个月/, 'month'], [/本季度?|这个季度/, 'quarter'], [/(近|最近)一年|近\s*12\s*个月/, 'last365'], [/今年|本年|全年/, 'year']
];

const HELP = `我是演示助手，没有接入大模型，只认得几类说法（指标、维度按当前看板的数据集名称来认），例如：
· 今年哪个区域销售额最高？利润率呢？
· 华东哪个省份利润最高
· 解读「某个组件的标题」（组件菜单里的“AI 解读”）
· 分析一下销售渠道「经销商」（点图联动后，标签旁的“让 AI 分析”）
· 只看华东的线上商城 / 近 30 天
· 按月看趋势
· 柱图显示数据标签、加平均线
· 交叉表加上同比 / 占比
· 柱图提示里加上利润
· 新建一个渠道分析看板 / 新建一个运营专题目录
· 检查一下这个看板 / 这个看板谁改过
· 打个发布标签
· 撤销、重置条件
接入模型服务后可以自由提问和搭建看板。`;

/** pace：动画节奏倍数，测试里传 0 */
export function createDemoAgent(engine: Engine, { pace = 1 } = {}): Agent {
  const tools = engineToolset(engine);
  return {
    label: '演示（无模型）',
    reset() {},
    async send(q: string, ev: SendOptions = {}) {
      let seg = '';
      const wait = (ms: number) => new Promise<void>((ok, no) => {
        if (ev.signal?.aborted) return no(new Error('aborted'));
        const t = setTimeout(ok, ms * pace);
        ev.signal?.addEventListener('abort', () => { clearTimeout(t); no(new Error('aborted')); }, { once: true });
      });
      const say = async (s: string) => { for (let i = 0; i < s.length; i += 3) { await wait(12); const d = s.slice(i, i + 3); seg += d; ev.onText?.(d); } };
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        await wait(220);
        const r = await tools.run(name, args);
        seg = '';
        ev.onStep?.(r.step);
        if (r.isError) throw new Error(r.content);
        return JSON.parse(r.content);
      };
      try {
        await respond(engine, q, say, call);
      } catch (e) {
        if (ev.signal?.aborted) return '已停止。';
        throw e;
      }
      return seg;
    }
  };
}

type Say = (s: string) => Promise<void>;
type Call = (name: string, args?: Record<string, unknown>) => Promise<any>;

async function respond(e: Engine, q: string, say: Say, call: Call) {
  if (/撤销|撤回/.test(q)) { await call('undo'); return say('已撤销上一处修改。'); }
  if (/(深色|暗色|黑色|夜间|浅色|亮色|白色|日间)(主题|模式)?|跟随系统/.test(q) && /主题|模式|切|换|改|跟随/.test(q)) {
    const theme = /跟随系统/.test(q) ? 'auto' : /深色|暗色|黑色|夜间/.test(q) ? 'dark' : 'light';
    await call('set_theme', { theme });
    return say(theme === 'auto' ? '主题已改为跟随系统设置。' : `已切换到${theme === 'dark' ? '深色' : '浅色'}主题，下次打开还是这个主题。`);
  }
  if (/重置|清空|清除/.test(q)) { await call('reset_query'); return say('已恢复默认时间范围，并清空了筛选、联动和下钻。'); }
  if (/(新建|创建|做|搭|建).{0,8}看板/.test(q)) return build(e, say, call);
  const folder = /(?:新建|创建|建)(?:一个|个)?「?(.{1,12}?)」?(?:目录|文件夹)/.exec(q);
  if (folder) { await call('create_folder', { title: folder[1] }); return say(`已在左侧新建目录“${folder[1]}”。`); }
  if (/(打|建|创建).{0,4}(发布)?标签|发布一?版/.test(q)) {
    const r = await call('create_release', { name: `${new Date().toLocaleDateString('zh-CN')} 快照`, note: '演示助手创建' });
    return say(`已打发布标签 #${r.release}“${r.name}”，记录了 ${r.docs} 个配置文档的当前版本。之后可以在“版本与发布”里整体回到这里。`);
  }
  if (!e.hasBoard()) return say('现在还没有看板。可以说“新建一个渠道分析看板”。');
  const read = /解读|讲讲|说说|看懂/.test(q) && e.board().widgets.filter(w => q.includes(w.title)).sort((a, b) => b.title.length - a.title.length)[0];
  if (read) return explain(e, read, say, call);
  const seg = /分析一下?\s*(.{0,8}?)「(.+?)」/.exec(q);
  if (seg) return segment(e, seg[1], seg[2], say, call);
  if (/检查|体检|有没有问题/.test(q)) return check(say, call);
  if (/谁改|历史|版本|改过/.test(q)) return history(e, say, call);
  if (/提示/.test(q) && /加上|加个|增加|添加|显示/.test(q)) return addTips(e, q, say, call);
  if (/数据标签|平均线|辅助线|参考线/.test(q)) return restyle(e, q, say, call);
  const fn: CalcFn | null = /占比/.test(q) ? 'share' : /累计/.test(q) ? 'cum' : /排名/.test(q) ? 'rank' : /同比/.test(q) ? 'yoy' : /环比/.test(q) ? 'pop' : null;
  if (fn && /加上|加个|加一列|增加|添加|显示/.test(q)) return addCalc(e, fn, say, call);

  const ds = e.dataset(), preset = RANGE_WORDS.find(([r]) => r.test(q))?.[1];
  const filters: Filter[] = Object.entries(ds.dims)
    .map(([field, d]) => ({ field, values: (d.values ?? []).filter(v => q.includes(v) || (v.length > 2 && q.includes(v.slice(0, 2)) && field === 'channel')) }))
    .filter(f => f.values.length);
  const grain = /按月|月度|每月/.test(q) ? 'month' : /按周|每周/.test(q) ? 'week' : /按天|按日|每天/.test(q) ? 'day' : null;

  if (/哪|多少|最高|最低|最多|最少|排名|排行|前\s*\d|对比|怎么样|如何/.test(q)) return answer(e, q, filters, preset, say, call);

  if (filters.length || preset) {
    await call('set_query', { ...(preset && { range: { preset } }), ...(filters.length && { filters }) });
    const parts = [preset && PRESETS[preset], ...filters.map(f => `${e.label(f.field)}=${f.values.join('、')}`)].filter(Boolean);
    await say(`已把看板条件改成 ${parts.join('，')}。`);
  }
  if (grain) {
    // 说了“热力图”就切热力图，否则切第一个趋势图 / 面积图
    const timed = e.board().widgets.filter(x => e.types[x.type]?.grain), w = (/热力/.test(q) && timed.find(x => x.type === 'heat')) || timed.find(x => x.type !== 'heat') || timed[0];
    if (!w) return say('当前看板没有趋势图或热力图。可以打开“经营总览”或“产品分析”再试。');
    await call('set_widget_view', { widget: w.id, grain });
    return say(`“${w.title}”已切换为按${({ day: '天', week: '周', month: '月' })[grain]}显示。`);
  }
  if (!filters.length && !preset) return say(HELP);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 当前数据集的指标说法：指标名称（去掉“企微”“日均”前缀的简称也算），再加示例数据集的口语说法；长的先认 */
function measureWords(e: Engine): [RegExp, string][] {
  const ds = e.dataset(), names = new Map<string, string>();
  for (const [k, m] of Object.entries(ds.measures)) names.set(m.label, k);
  for (const [k, m] of Object.entries(ds.measures)) { const s = m.label.replace(/^(企微|日均)/, ''); if (s.length >= 2 && !names.has(s)) names.set(s, k); }
  const byName = [...names].sort((a, b) => b[0].length - a[0].length).map(([l, k]) => [new RegExp(esc(l)), k] as [RegExp, string]);
  return [...byName, ...MEASURE_WORDS.filter(([, m]) => ds.measures[m])];
}

/** 按在问题里出现的先后取指标；先认长词（“利润率”），认过的字去掉，免得再被“利润”认一次 */
function measuresIn(e: Engine, q: string) {
  const ds = e.dataset(), found: [number, string][] = [];
  let rest = q;
  for (const [r, m] of measureWords(e)) {
    const hit = r.exec(rest);
    if (hit && ds.measures[m] && !found.some(x => x[1] === m)) { found.push([hit.index, m]); rest = rest.slice(0, hit.index) + '　'.repeat(hit[0].length) + rest.slice(hit.index + hit[0].length); }
  }
  // 只说了“渗透率”“占比”之类的泛称：取名称里带这个词的第一个指标
  if (!found.length) for (const w of ['渗透率', '占比', '率']) { const k = Object.keys(ds.measures).find(m => ds.measures[m].label.includes(w)); if (k && rest.includes(w)) return [k]; }
  return found.sort((a, b) => a[0] - b[0]).map(x => x[1]);
}

/** 问题里提到的维度：示例的口语说法，再按维度名称认 */
function dimIn(e: Engine, q: string) {
  const ds = e.dataset();
  return DIM_WORDS.find(([r, d]) => ds.dims[d] && r.test(q))?.[1] ?? Object.entries(ds.dims).sort((a, b) => b[1].label.length - a[1].label.length).find(([, d]) => q.includes(d.label))?.[0];
}
/** 没说指标时：当前看板第一个组件的第一个指标 */
const mainMeasure = (e: Engine) => e.board().widgets.find(w => w.measures?.length)?.measures?.[0] ?? Object.keys(e.dataset().measures)[0];
const isPct = (e: Engine, m: string) => e.dataset().measures[m]?.format === 'percent';
/** 带单位的数值（比率按百分比） */
const val = (e: Engine, v: number | null | undefined, m: string) => (v == null ? '—' : e.fmt(v, m) + (isPct(e, m) ? '' : e.dataset().measures[m]?.unit ?? ''));
/** 变化：百分比指标用百分点，其余用百分比 */
const chg = (e: Engine, x: number | null | undefined, m: string) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}${isPct(e, m) ? 'pp' : '%'}`);

async function answer(e: Engine, q: string, filters: Filter[], preset: PresetKey | undefined, say: Say, call: Call) {
  const measures = measuresIn(e, q), ds = e.dataset();
  if (!measures.length) measures.push(mainMeasure(e));
  // 没说按什么看时：已经按区域筛选了就看省份，否则看区域
  const named = dimIn(e, q);
  const dim = named ?? (filters.some(f => f.field === 'area') && ds.dims.province ? 'province' : ds.dims.area ? 'area' : Object.keys(ds.dims)[0]);
  const merged = [...e.state.filters.filter(f => !filters.some(x => x.field === f.field)), ...filters];
  const r = await call('query_data', {
    dims: [dim], measures: measures.slice(0, 3), sort: measures[0], limit: 100,
    ...(preset && { range: { preset } }), filters: merged
  });
  const rows: Record<string, any>[] = r.rows ?? [];
  if (!rows.length) return say('这个条件下没有数据。');
  const low = /最低|最少|垫底/.test(q), range = preset ? PRESETS[preset] : `${e.state.range.from} 至 ${e.state.range.to}`;
  const scope = [range, ...merged.filter(f => f.values.length).map(f => `${e.label(f.field)}=${f.values.join('、')}`)].join('，');
  const lines = measures.slice(0, 3).map(m => {
    const sorted = [...rows].filter(x => x[m] != null).sort((a, b) => (low ? a[m] - b[m] : b[m] - a[m]));
    const [top, ...rest] = sorted;
    if (!top) return `· ${e.label(m)}：没有数据`;
    return `· ${e.label(m)}${low ? '最低' : '最高'}的是${top[dim]}（${e.fmt(top[m], m)}）` + (rest.length ? `，其次是${rest.slice(0, 2).map(x => `${x[dim]}（${e.fmt(x[m], m)}）`).join('、')}` : '');
  });
  await say(`${scope}，${rows.length} 个${e.label(dim)}中：\n${lines.join('\n')}`);
}

/** 数据标签 / 平均线：改当前看板第一个支持的图表 */
async function restyle(e: Engine, q: string, say: Say, call: Call) {
  const key = /数据标签/.test(q) ? 'labels' : 'ref', w = e.board().widgets.find(x => e.types[x.type]?.styles?.includes(key));
  if (!w) return say(`当前看板没有能设置${key === 'labels' ? '数据标签' : '辅助线'}的图表。`);
  // style 按设置项合并：只传这一项，其他样式不变
  await call('update_widget', { widget: w.id, patch: { style: key === 'labels' ? { labels: true } : { ref: { value: 'avg' } } } });
  return say(`“${w.title}”已${key === 'labels' ? '显示数据标签' : '加上平均值辅助线'}。`);
}

/** 快速计算：优先加在交叉表上，其次是支持这一项的第一个组件 */
async function addCalc(e: Engine, fn: CalcFn, say: Say, call: Call) {
  const ok = (x: WidgetDef) => !!e.types[x.type]?.calc?.includes(fn), ws = e.board().widgets;
  const w = ws.find(x => x.type === 'cross' && ok(x)) ?? ws.find(ok);
  if (!w) return say(`当前看板没有能算${CALC_NAME[fn]('')}的组件。`);
  const ds = e.dataset(), m = (w.measures ?? []).find(k => !((fn === 'share' || fn === 'cum') && ds.measures[k].ratio));
  if (!m) return say(`“${w.title}”的指标都是比率，不能算${CALC_NAME[fn]('')}。`);
  if ((w.calc ?? []).some(c => c.fn === fn && (!c.m || c.m === m))) return say(`“${w.title}”已经有${CALC_NAME[fn](e.label(m))}了。`);
  await call('update_widget', { widget: w.id, patch: { calc: [...(w.calc ?? []), { m, fn }] } });
  return say(`已在“${w.title}”加上${CALC_NAME[fn](e.label(m))}。`);
}

/** 提示信息：给第一个支持 tips 的图表加上问题里提到的指标 */
async function addTips(e: Engine, q: string, say: Say, call: Call) {
  const ws = e.board().widgets.filter(x => e.types[x.type]?.tips);
  const w = ws.find(x => q.includes(x.title)) || (/柱/.test(q) && ws.find(x => x.type === 'bar')) || (/散点|四象限/.test(q) && ws.find(x => x.type === 'scatter')) || ws[0];
  if (!w) return say('当前看板没有支持提示信息的图表（柱图、堆积柱图、环图、散点图、热力图支持）。');
  const want = measuresIn(e, q.replace(w.title, ''));
  const add = (want.length ? want : Object.keys(e.dataset().measures).filter(m => !w.measures?.includes(m)).slice(0, 1)).filter(m => !w.measures?.includes(m) && !w.tips?.includes(m));
  if (!add.length) return say(`“${w.title}”的提示里已经有这些指标了。`);
  await call('update_widget', { widget: w.id, patch: { tips: [...(w.tips ?? []), ...add].slice(0, 5) } });
  return say(`“${w.title}”的悬停提示里加上了${add.map(m => e.label(m)).join('、')}，和图表一起查询。`);
}

async function check(say: Say, call: Call) {
  const r = await call('check_dashboard');
  const bad = r.widgets.filter((w: any) => !w.ok || w.warnings);
  if (!bad.length && !r.layout) return say(`检查了 ${r.widgets.length} 个组件，都能正常出数，布局也没有留空。`);
  return say([`检查了 ${r.widgets.length} 个组件：`, ...bad.map((w: any) => `· ${w.title}：${w.error ?? w.warnings.join('；')}`), ...(r.layout ?? []).map((l: string) => `· 布局：${l}`)].join('\n'));
}

async function history(e: Engine, say: Say, call: Call) {
  const r = await call('list_versions', { limit: 5 });
  const items = r.items as { version: number; by: string; actor: string; at: string; text: string }[];
  return say([`“${e.board().title}”最近的修改：`, ...items.map(v => `· v${v.version} ${v.by}${v.actor === 'ai' ? '（AI）' : ''} ${v.at.slice(5, 16).replace('T', ' ')}：${v.text}`)].join('\n'));
}

async function build(e: Engine, say: Say, call: Call) {
  await call('describe_data', { dataset: 'sales' });
  const widgets: Omit<WidgetDef, 'id'>[] = [
    { type: 'kpi', title: '渠道核心指标', w: 12, measures: ['amount', 'profit', 'rate'] },
    { type: 'area', title: '各渠道销售走势', w: 8, h: 300, series: 'channel', measures: ['amount'] },
    { type: 'pie', title: '渠道销售占比', w: 4, h: 300, dims: ['channel'], measures: ['amount'], link: true },
    { type: 'bar', title: '各渠道利润率', w: 6, h: 300, dims: ['channel'], measures: ['rate'], link: true },
    { type: 'stack', title: '渠道客户等级构成', w: 6, h: 300, dims: ['channel'], series: 'level', measures: ['qty'], link: true },
    { type: 'cross', title: '区域 × 渠道', w: 12, dims: ['area'], cols: 'channel', measures: ['amount', 'rate'], link: true }
  ];
  const folder = e.conf.menu[0]?.id;
  await call('create_dashboard', { title: '渠道分析', dataset: 'sales', ...(folder && { folder }), controls: ['date', 'area', 'channel'], widgets });
  const r = await call('check_dashboard');
  const bad = r.widgets.filter((w: any) => !w.ok).length;
  await say(`已新建“渠道分析”看板，共 ${widgets.length} 个组件：指标卡、渠道走势、占比、利润率、客户等级构成和区域 × 渠道交叉表。${bad ? `检查发现 ${bad} 个组件出错。` : '检查过了，每个组件都能正常出数。'}点击占比或柱子可以联动筛选。不满意可以撤销。`);
}

type Data = { cols: string[]; rows: Record<string, any>[]; total: number };
const ends = <T,>(xs: T[], by: (x: T) => number) => { const s = [...xs].sort((a, b) => by(b) - by(a)); return { top: s[0], second: s[1], low: s.at(-1)!, n: s.length }; };

/** 解读一个组件：读它当前显示的数据（和界面上看到的一样），按组件类型讲重点 */
async function explain(e: Engine, w: WidgetDef, say: Say, call: Call) {
  const d: Data = await call('get_widget_data', { widget: w.id }), x = e.eff(w), ms = x.measures ?? [];
  const scope = `${e.state.range.from} 至 ${e.state.range.to}${e.state.filters.length ? '，' + e.state.filters.map(f => `${e.label(f.field)}=${f.values.join('、')}`).join('，') : ''}${e.state.link ? `，联动 ${e.label(e.state.link.field)}=${e.state.link.value}` : ''}`;
  if (!d.rows.length) return say(`“${w.title}”在当前条件（${scope}）下没有数据。`);
  const out: string[] = [`“${w.title}”（${scope}）：`];
  if (w.type === 'kpi') {
    for (const r of d.rows) out.push(`· ${r.label} ${val(e, r.value, r.m)}，同比 ${chg(e, r.yoy, r.m)}，环比 ${chg(e, r.pop, r.m)}`);
    const pp = d.rows.filter(r => isPct(e, r.m) && r.yoy != null), best = ends(pp, r => r.yoy).top, down = d.rows.filter(r => (r.yoy ?? 0) < 0);
    if (best) out.push(`结论：${best.label}同比提升最多（${chg(e, best.yoy, best.m)}）${down.length ? `；${down.map(r => r.label).join('、')}比去年同期下降，值得关注` : '，各项都比去年同期好'}。`);
  } else if (w.type === 'trend' || w.type === 'area') {
    const m = ms[0], g = Object.keys(d.rows[0]).find(k => isTime(k))!, rows = d.rows.filter(r => r.cur != null);
    if (w.type === 'trend' && rows.length) {
      const first = rows[0], last = rows.at(-1)!, hi = ends(rows, r => r.cur).top, up = rows.filter(r => r.yoy != null && r.yoy > 0).length;
      out.push(`· ${e.label(m)}从 ${first[g]} 的 ${val(e, first.cur, m)} 变到 ${last[g]} 的 ${val(e, last.cur, m)}，最高在 ${hi[g]}（${val(e, hi.cur, m)}）`);
      out.push(`· ${rows.length} 个${g === 'month' ? '月' : g === 'week' ? '周' : '天'}里有 ${up} 个高于去年同期`);
    } else out.push(`· 共 ${d.total} 个时间点，可以点图例切换系列查看`);
  } else if (w.type === 'heat') {
    const m = ms[0], dim = x.dims![0], g = Object.keys(d.rows[0]).find(k => isTime(k))!, cells = d.rows.filter(r => r[m] != null), c = ends(cells, r => r[m]);
    out.push(`· 最高：${c.top[dim]} ${c.top[g]}（${val(e, c.top[m], m)}）；最低：${c.low[dim]} ${c.low[g]}（${val(e, c.low[m], m)}）`);
    const by = new Map<string, Record<string, any>[]>();
    for (const r of cells) by.set(r[dim], [...(by.get(r[dim]) ?? []), r]);
    const rise = ends([...by].map(([k, rs]) => ({ k, v: rs.at(-1)![m] - rs[0][m] })), r => r.v).top;
    if (rise) out.push(`· 期间提升最多的是${rise.k}（${chg(e, rise.v, m)}）`);
  } else {
    // 按类别比较的图：每个指标的最高、最低，以及和平均的差距
    const dim = (x.dims ?? []).at(-1)!, rows = d.rows.filter(r => r[dim] != null && r[dim] !== '其他');
    for (const m of ms.slice(0, 3)) {
      const rs = rows.filter(r => r[m] != null), c = ends(rs, r => r[m]);
      if (!c.top) continue;
      out.push(`· ${e.label(m)}：最高${c.top[dim]}（${val(e, c.top[m], m)}）${c.second ? `、其次${c.second[dim]}（${val(e, c.second[m], m)}）` : ''}，最低${c.low[dim]}（${val(e, c.low[m], m)}）`);
      const y = d.rows[0][`${m}:yoy`] !== undefined && ends(rs.filter(r => r[`${m}:yoy`] != null), r => r[`${m}:yoy`]);
      if (y && y.top) out.push(`  同比提升最多：${y.top[dim]}（${chg(e, y.top[`${m}:yoy`], m)}）；最少：${y.low[dim]}（${chg(e, y.low[`${m}:yoy`], m)}）`);
    }
    if (w.type === 'scatter' && ms.length === 2) {
      const avg = (m: string) => rows.reduce((s, r) => s + (r[m] ?? 0), 0) / rows.length, [a, b] = [avg(ms[0]), avg(ms[1])];
      const q4 = rows.filter(r => r[ms[0]] > a && r[ms[1]] < b).sort((p, q) => q[ms[0]] - p[ms[0]]);
      out.push(q4.length ? `· ${e.label(ms[0])}高于平均、${e.label(ms[1])}低于平均的：${q4.slice(0, 5).map(r => r[dim]).join('、')}，是优先提升的对象` : `· 没有“${e.label(ms[0])}高、${e.label(ms[1])}低”的${e.label(dim)}`);
    }
  }
  if (w.link && x.dims?.length) out.push(`点图里的某个${e.label(x.dims[0])}会联动整个看板；联动后点标签旁的“让 AI 分析”，我来对比它和整体的差别。`);
  return say(out.join('\n'));
}

/** 分析一个类别（如 销售渠道「经销商」）：和整体对比主要指标，再看它内部哪里最弱；并把看板联动到这一项 */
async function segment(e: Engine, label: string, value: string, say: Say, call: Call) {
  const ds = e.dataset();
  const field = Object.keys(ds.dims).find(k => ds.dims[k].label === label.trim()) ?? Object.keys(ds.dims).find(k => ds.dims[k].values?.includes(value)) ?? dimIn(e, label);
  if (!field) return say(`当前数据集里没有“${label}”这个维度。`);
  const kpi = e.board().widgets.find(w => w.type === 'kpi')?.measures ?? [mainMeasure(e)], ms = kpi.slice(0, 4), m = ms[0];
  const base = e.state.filters.filter(f => f.field !== field);
  const [all, one] = await Promise.all([
    call('query_data', { measures: ms, filters: base }),
    call('query_data', { measures: ms, filters: [...base, { field, values: [value] }] })
  ]);
  const a = all.rows[0] ?? {}, o = one.rows[0] ?? {};
  if (!one.rows.length) return say(`${label}「${value}」在当前条件下没有数据。`);
  const lines = ms.map(k => {
    const diff = o[k] != null && a[k] != null ? (isPct(e, k) ? o[k] - a[k] : a[k] ? o[k] / a[k] - 1 : null) : null;
    return `· ${e.label(k)}：${val(e, o[k], k)}，整体 ${val(e, a[k], k)}${diff != null && isPct(e, k) ? `（${diff >= 0 ? '高' : '低'} ${Math.abs(diff * 100).toFixed(1)}pp）` : ''}`;
  });
  // 再按另一个维度看这一项内部
  const other = ['area', 'channel', 'level', 'type'].find(k => k !== field && ds.dims[k]) ?? Object.keys(ds.dims).find(k => k !== field)!;
  const br = await call('query_data', { dims: [other], measures: [m], filters: [...base, { field, values: [value] }], sort: m });
  const c = ends((br.rows as Record<string, any>[]).filter(r => r[m] != null), r => r[m]);
  // AI → BI：看板联动到这一项（已经联动就不动）
  const link = e.state.link;
  let moved = '';
  if (!(link?.field === field && link.value === value)) {
    const w = e.board().widgets.find(x => x.link && e.eff(x).dims?.[0] === field);
    if (w) { await call('link_widget', { widget: w.id, field, value }); moved = `已把看板联动到「${value}」，其他组件现在看的都是它。`; }
    else { await call('set_query', { filters: [{ field, values: [value] }] }); moved = `已把查询条件改成${label}=${value}。`; }
  }
  return say([`${label}「${value}」和整体对比（${e.state.range.from} 至 ${e.state.range.to}）：`, ...lines,
    c.top ? `· 在「${value}」内部按${e.label(other)}看，${e.label(m)}最高${c.top[other]}（${val(e, c.top[m], m)}），最低${c.low[other]}（${val(e, c.low[m], m)}）` : '',
    moved].filter(Boolean).join('\n'));
}
