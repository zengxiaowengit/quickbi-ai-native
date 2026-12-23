// 示例用的“演示助手”：没有接模型服务时，用关键词匹配几类常见说法，演示 AI 如何通过命令操作看板。
// 它和真实模型走同一套工具（engineToolset → engine.run(..., 'ai')），界面上看到的步骤、日志、撤销都一样。
// 指标和维度按当前数据集的名称认（另有示例数据集的几个口语说法），所以新建的数据集和看板也能问；真实使用请配置模型网关（见 README）。
import { CALC_NAME, PRESETS, isTime, starter, type CalcFn, type Engine, type Filter, type PresetKey, type Problem, type TemplateId, type WidgetDef } from '@anbi/core';
import { engineToolset, type Agent, type SendOptions } from '@anbi/ai';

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

/** 说到这些词就是要哪种图，先认说得具体的 */
const WIDGET_WORDS: [RegExp, string][] = [
  [/指标卡/, 'kpi'], [/仪表盘/, 'gauge'], [/热力/, 'heat'], [/散点|四象限/, 'scatter'], [/雷达/, 'radar'], [/桑基|流向/, 'sankey'], [/瀑布/, 'waterfall'], [/漏斗/, 'funnel'], [/矩形树/, 'treemap'], [/完成率/, 'goal'],
  [/明细表/, 'detail'], [/交叉表|透视表|汇总表|表格/, 'cross'], [/堆积/, 'stack'], [/面积图/, 'area'], [/排行|排名|前\s*\d+/, 'rank'], [/走势|趋势|折线/, 'trend'], [/环图|饼图|构成|占比/, 'pie'], [/柱图|柱状|条形|对比|图/, 'bar']
];

const HELP = `我是演示助手，没有接入大模型，只认得几类说法（指标、维度按当前看板的数据集名称来认），例如：

**问数据**
- 今年哪个区域销售额最高？利润率呢？
- 解读「某个组件的标题」，或选中组件后说“解读这个”
- 分析一下销售渠道「经销商」
- 看看华东的明细

**改条件**
- 只看华东的线上商城 / 近 30 天 / 按月看趋势 / 重置条件

**做看板**
- 用模板建一个经营总览 / 专题 / 明细看板，或“新建一个渠道分析看板”
- 加一个各省份利润率排行、加一个明细页签、换成「另一个数据集」
- 柱图显示数据标签、交叉表加上同比、柱图提示里加上利润
- 检查一下、检查并修复、核对数字
- 发布、撤销、这个看板谁改过、存个快照

接入模型服务后可以自由提问和搭建看板。`;

/** pace：动画节奏倍数，测试里传 0 */
export function createDemoAgent(engine: Engine, { pace = 1 } = {}): Agent {
  const tools = engineToolset(engine);
  return {
    label: '演示（无模型）',
    reset() {},
    use: e => tools.use(e),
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
        const r = await tools.run(name, args, ev.onStart);
        seg = '';
        ev.onStep?.(r.step);
        if (r.isError) throw new Error(r.step.error);
        return r.step.result;
      };
      try {
        await respond(tools.engine, q, say, call);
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
  if (/(新建|创建|做|搭|建).{0,10}(看板|报表)/.test(q)) return build(e, q, say, call);
  const folder = /(?:新建|创建|建)(?:一个|个)?「?(.{1,12}?)」?(?:目录|文件夹)/.exec(q);
  if (folder) { await call('create_folder', { title: folder[1] }); return say(`已在左侧新建目录“${folder[1]}”。`); }
  if (/快照/.test(q)) {
    const r = await call('create_release', { name: new Date().toLocaleDateString('zh-CN'), note: '演示助手创建' });
    return say(`已存快照“${r.name}”。之后可以在“历史版本 → 全部快照”里整体回到现在的样子。`);
  }
  if (!e.hasBoard()) return say('现在还没有看板。可以说“新建一个渠道分析看板”。');
  // 说了标题就按标题，没说就看选中的
  const read = /解读|讲讲|说说|看懂|什么意思/.test(q) && (e.board().widgets.filter(w => q.includes(w.title)).sort((a, b) => b.title.length - a.title.length)[0] ?? e.board().widgets.find(w => w.id === e.state.selected[0]));
  if (read) return explain(e, read, say, call);
  const seg = /分析一下?\s*(.{0,8}?)「(.+?)」/.exec(q);
  if (seg) return segment(e, seg[1], seg[2], say, call);
  if (/修复|修一下|改掉这些问题|自动改/.test(q)) return repair(say, call);
  if (/检查|体检|有没有问题/.test(q)) return check(say, call);
  if (/核对|对一下数|对得上/.test(q)) return verify(say, call);
  if (/发布|上线/.test(q)) return publish(e, say, call);
  if (/(加|新增|添加).{0,6}页签/.test(q)) return addTab(e, q, say, call);
  const other = /换成|换到|改用|更换/.test(q) && Object.values(e.conf.datasets).filter(d => q.includes(d.title)).sort((a, b) => b.title.length - a.title.length)[0];
  if (other) return swap(e, other.id, say, call);
  if (/谁改|历史|版本|改过/.test(q)) return history(e, say, call);
  if (/提示/.test(q) && /加上|加个|增加|添加|显示/.test(q)) return addTips(e, q, say, call);
  if (/数据标签|平均线|辅助线|参考线/.test(q)) return restyle(e, q, say, call);
  const kind = /(加|添|新增|画|来)[^，。]{0,3}(一|个|张)/.test(q) && WIDGET_WORDS.find(([r]) => r.test(q))?.[1];
  if (kind) return addWidget(e, q, kind, say, call);
  const fn: CalcFn | null = /占比/.test(q) ? 'share' : /累计/.test(q) ? 'cum' : /排名/.test(q) ? 'rank' : /同比/.test(q) ? 'yoy' : /环比/.test(q) ? 'pop' : null;
  if (fn && /加上|加个|加一列|增加|添加|显示/.test(q)) return addCalc(e, fn, say, call);

  const ds = e.dataset(), preset = RANGE_WORDS.find(([r]) => r.test(q))?.[1];
  const filters: Filter[] = Object.entries(ds.dims)
    .map(([field, d]) => ({ field, values: (d.values ?? []).filter(v => q.includes(v) || (v.length > 2 && q.includes(v.slice(0, 2)) && field === 'channel')) }))
    .filter(f => f.values.length);
  const grain = /按月|月度|每个?月/.test(q) ? 'month' : /按周|每个?周/.test(q) ? 'week' : /按天|按日|每天|每日/.test(q) ? 'day' : null;

  if (grain && measuresIn(e, q).length && !/看趋势|热力|切/.test(q)) return byTime(e, q, grain, filters, preset, say, call);
  if (/明细/.test(q)) return detail(e, filters, say, call);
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
  const tops = measures.slice(0, 3).map(m => {
    const sorted = [...rows].filter(x => x[m] != null).sort((a, b) => (low ? a[m] - b[m] : b[m] - a[m]));
    const [top, ...rest] = sorted;
    if (!top) return `- ${e.label(m)}：没有数据`;
    return `- ${e.label(m)}${low ? '最低' : '最高'}的是${top[dim]}（${e.fmt(top[m], m)}）` + (rest.length ? `，其次是${rest.slice(0, 2).map(x => `${x[dim]}（${e.fmt(x[m], m)}）`).join('、')}` : '');
  });
  await say(`${scope}，${rows.length} 个${e.label(dim)}中：\n\n${tops.join('\n')}`);
}

/** 按天、周、月看一个指标 */
async function byTime(e: Engine, q: string, grain: 'day' | 'week' | 'month', filters: Filter[], preset: PresetKey | undefined, say: Say, call: Call) {
  const m = measuresIn(e, q)[0], merged = [...e.state.filters.filter(f => !filters.some(x => x.field === f.field)), ...filters];
  const r: { rows: Record<string, any>[] } = await call('query_data', { dims: [grain], measures: [m], limit: 100, ...(preset && { range: { preset } }), filters: merged });
  const rows = r.rows.filter(x => x[m] != null).sort((a, b) => (a[grain] < b[grain] ? -1 : 1)), c = ends(rows, x => x[m]);
  if (!c.top) return say('这个条件下没有数据。');
  const scope = [preset ? PRESETS[preset] : `${e.state.range.from} 至 ${e.state.range.to}`, ...merged.filter(f => f.values.length).map(f => f.values.join('、'))].join('，'), shown = rows.slice(-12);
  return say([`${scope}的${e.label(m)}：`, '', `| ${{ day: '日期', week: '周', month: '月份' }[grain]} | ${e.label(m)} |`, '| --- | ---: |', ...shown.map(x => `| ${x[grain]} | ${val(e, x[m], m)} |`), '', `${rows.length > shown.length ? `共 ${rows.length} 个，这里是最近 ${shown.length} 个。` : ''}最高 ${c.top[grain]}，最低 ${c.low[grain]}。最后一个可能还没过完。`].join('\n'));
}

/** 加一个图：图的类型、指标、维度按说到的来，没说的用这种图的默认写法 */
async function addWidget(e: Engine, q: string, type: string, say: Say, call: Call) {
  const s = starter(type, e.dataset(), e.types);
  if ('why' in s) return say(`加不了：${s.why}。`);
  const { w: _w, ...def } = s.def, t = e.types[type], ms = measuresIn(e, q), dim = t.dims?.[0] ? dimIn(e, q) : undefined, top = /前\s*(\d+)/.exec(q);
  if (ms.length >= t.measures[0] && ms.length) def.measures = ms.slice(0, t.measures[1]);
  if (dim) { def.dims = [dim, ...(def.dims ?? []).slice(1).filter(k => k !== dim)].slice(0, Math.max(1, t.dims![0])); delete def.drill; if (def.series === dim) delete def.series; }
  if (top && t.top) def.top = +top[1];
  if (ms.length || dim) def.title = `${dim && type !== 'trend' ? `各${e.label(dim)}` : ''}${def.measures!.slice(0, 2).map(m => e.label(m)).join('和')}${{ rank: '排行', trend: '走势', area: '走势', pie: '构成', goal: '完成率' }[type] ?? ''}`;
  await call('add_widget', { widget: def });
  return say(`已加上“${def.title}”，现在是草稿。位置和样式可以直接拖、直接改，不要就撤销。`);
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

/** 问题清单写成几行：最多列 5 条 */
const lines = (ps: Pick<Problem, 'level' | 'text' | 'how'>[]) => [...ps.slice(0, 5).map(p => `- ${{ error: '要修', warn: '建议修', tip: '参考' }[p.level]}：${p.text}${p.how ? `（${p.how}）` : ''}`), ...(ps.length > 5 ? [`- 还有 ${ps.length - 5} 条`] : [])];
async function check(say: Say, call: Call) {
  const r: { problems: Problem[]; widgets: unknown[] } = await call('check_dashboard'), fix = r.problems.filter(p => p.fix).length;
  if (!r.problems.length) return say(`检查了 ${r.widgets.length} 个组件，都能正常出数，没有发现问题。`);
  return say([`检查了 ${r.widgets.length} 个组件，发现 ${r.problems.length} 处：`, '', ...lines(r.problems), ...(fix ? ['', `其中 ${fix} 处可以自动改，说“修复”就行。`] : [])].join('\n'));
}
async function repair(say: Say, call: Call) {
  const r: { fixed: { text: string; fix: string }[]; left: Problem[] } = await call('fix_dashboard');
  if (!r.fixed.length) return say(r.left.length ? ['没有能自动改的，这几处要手动处理：', '', ...lines(r.left)].join('\n') : '检查过了，没有要改的。');
  return say([`改了 ${r.fixed.length} 处：`, '', ...r.fixed.slice(0, 5).map(x => `- ${x.text} → ${x.fix}`), ...(r.left.length ? ['', '还剩：', '', ...lines(r.left)] : [])].join('\n'));
}
async function verify(say: Say, call: Call) {
  const r: { checked: number; items: { title: string; ok: boolean; note?: string; diffs?: { measure: string }[] }[]; note?: string } = await call('reconcile'), bad = r.items.filter(x => !x.ok);
  return say(bad.length ? [`核对了 ${r.checked} 个组件，${bad.length} 个对不上：`, '', ...bad.map(x => `- ${x.title}：${x.diffs?.map(d => d.measure).join('、') ?? ''}${x.note ? `，${x.note}` : ''}`)].join('\n') : `核对了 ${r.checked} 个组件，各分组加起来和总数一致。${r.note ? '表上没有登记参考口径，要和别的来源比，请给参考 SQL。' : ''}`);
}

async function publish(e: Engine, say: Say, call: Call) {
  if (e.publishState() === 'published') return say(`“${e.board().title}”没有要发布的修改。`);
  const r: { problems: Problem[] } = await call('check_dashboard'), bad = r.problems.filter(p => p.level === 'error');
  if (bad.length) return say(['先别发布，有组件出错：', '', ...lines(bad)].join('\n'));
  const c: { errors: { text: string }[]; confirm?: string } = e.store.spaces ? await call('check_publish') : { errors: [] };
  if (c.errors.length) return say(['现在还不能发布：', '', ...c.errors.map(x => `- ${x.text}`)].join('\n'));
  if (c.confirm) return say(`${c.confirm}。请点“发布”，在弹窗里确认。`);
  await call('publish_dashboard', { note: '演示助手发布' });
  return say(`“${e.board().title}”已发布，看的人刷新后就是最新的。`);
}

/** 加页签：明细页签自动放一张明细表，其他的先留空。看板还没有页签时，先把现有组件收进“分析” */
async function addTab(e: Engine, q: string, say: Say, call: Call) {
  const title = /明细/.test(q) ? '明细' : /「(.+?)」/.exec(q)?.[1] ?? '新页签', first = !e.board().tabs?.length;
  if (first) await call('add_tab', { title: '分析' });
  const r: { tab: string } = await call('add_tab', { title }), s = title === '明细' ? starter('detail', e.dataset(), e.types) : null, w = s && 'def' in s ? s.def : null;
  if (w) await call('add_widget', { widget: { ...w, title: `${e.dataset().title}明细`, tab: r.tab } });
  return say(`已加上“${title}”页签${w ? '，里面放了一张明细表' : '，可以把组件拖进去'}。${first ? '原来的组件都在“分析”页签里。' : ''}`);
}

async function swap(e: Engine, to: string, say: Say, call: Call) {
  const from = e.dataset();
  if (from.id === to) return say(`这个看板用的就是“${from.title}”。`);
  try { await call('swap_dataset', { to }); } catch (err) { return say(`“${from.title}”和“${e.dataset(to).title}”的字段对不上，看板没有改。\n\n${(err as Error).message}`); }
  return say(`看板的数据集已从“${from.title}”换成“${e.dataset(to).title}”。`);
}

/** 看明细：查出总行数，再弹窗显示 */
async function detail(e: Engine, filters: Filter[], say: Say, call: Call) {
  const w = e.board().widgets.find(x => x.id === e.state.selected[0] && x.measures?.length) ?? e.board().widgets.find(x => x.type === 'kpi') ?? e.board().widgets.find(x => x.measures?.length);
  if (!w) return say('当前看板没有能看明细的组件。');
  const r: { total: number } = await call('query_detail', { widget: w.id, ...(filters.length && { filters }), limit: 5 });
  if (!r.total) return say('这个条件下没有明细。');
  await call('show_detail', { widget: w.id, ...(filters.length && { filters }) });
  return say(`${filters.length ? `${filters.map(f => f.values.join('、')).join('，')}` : '当前条件下'}一共 ${r.total} 行，已经打开明细，可以排序和导出。`);
}

async function history(e: Engine, say: Say, call: Call) {
  const r = await call('list_versions', { limit: 5 });
  const items = r.items as { version: number; by: string; actor: string; at: string; text: string }[];
  return say([`“${e.board().title}”最近的修改：`, '', ...items.map(v => `- v${v.version} ${v.by}${v.actor === 'ai' ? '（AI）' : ''} ${v.at.slice(5, 16).replace('T', ' ')}：${v.text}`)].join('\n'));
}

/** 新建看板：渠道分析是写好的一张；其他的按模板生成，数据集用说到的或当前的 */
async function build(e: Engine, q: string, say: Say, call: Call) {
  const ds = Object.values(e.conf.datasets).find(d => q.includes(d.title)) ?? (e.hasBoard() ? e.dataset() : Object.values(e.conf.datasets)[0]);
  const folder = e.conf.menu[0]?.id, name = /(?:新建|创建|做|搭|建)(?:一个|一张|个|张)?「?(.{1,16}?)」?(?:看板|报表)/.exec(q)?.[1]?.trim();
  if (!(ds.id === 'sales' && /渠道/.test(q))) {
    const template: TemplateId = /明细|查数/.test(q) ? 'detail' : /专题|分析/.test(q) ? 'topic' : 'overview', title = name && !/^(新|用|按|经营总览|专题|明细)$/.test(name) ? name : `${ds.title}${{ overview: '总览', topic: '分析', detail: '明细' }[template]}`;
    await call('describe_data', { dataset: ds.id });
    await call('create_dashboard', { title: title.slice(0, 30), dataset: ds.id, ...(folder && { folder }), template });
    return done(e, say, call);
  }
  await call('describe_data', { dataset: 'sales' });
  const widgets: Omit<WidgetDef, 'id'>[] = [
    { type: 'kpi', title: '渠道核心指标', w: 12, measures: ['amount', 'profit', 'rate'] },
    { type: 'area', title: '各渠道销售走势', w: 8, series: 'channel', measures: ['amount'] },
    { type: 'pie', title: '渠道销售占比', w: 4, dims: ['channel'], measures: ['amount'], link: true },
    { type: 'bar', title: '各渠道利润率', w: 6, dims: ['channel'], measures: ['rate'], link: true },
    { type: 'stack', title: '渠道客户等级构成', w: 6, dims: ['channel'], series: 'level', measures: ['qty'], link: true },
    { type: 'cross', title: '区域 × 渠道', w: 12, dims: ['area'], cols: 'channel', measures: ['amount', 'rate'], link: true }
  ];
  await call('create_dashboard', { title: '渠道分析', dataset: 'sales', ...(folder && { folder }), controls: ['date', 'area', 'channel'], widgets });
  return done(e, say, call);
}
async function done(e: Engine, say: Say, call: Call) {
  const r: { problems: Problem[] } = await call('check_dashboard'), d = e.board(), bad = r.problems.filter(p => p.level !== 'tip'), what = [...new Set(d.widgets.filter(w => !e.types[w.type].still).map(w => e.types[w.type].label))];
  return say([`已新建“${d.title}”，${d.tabs?.length ? `${d.tabs.length} 个页签，` : ''}共 ${d.widgets.length} 个组件：${what.join('、')}。${bad.length ? '检查发现：' : '检查过了，没有问题。'}`, ...(bad.length ? ['', ...lines(bad)] : []), '', '现在是草稿，看过没问题再发布。'].join('\n'));
}

type Data = { cols: string[]; rows: Record<string, any>[]; total: number; partial?: string };
const ends = <T,>(xs: T[], by: (x: T) => number) => { const s = [...xs].sort((a, b) => by(b) - by(a)); return { top: s[0], second: s[1], low: s.at(-1)!, n: s.length }; };

/** 解读一个组件：读它当前显示的数据（和界面上看到的一样），按组件类型讲重点 */
async function explain(e: Engine, w: WidgetDef, say: Say, call: Call) {
  const d: Data = await call('get_widget_data', { widget: w.id }), x = e.eff(w), ms = x.measures ?? [];
  const scope = `${e.state.range.from} 至 ${e.state.range.to}${e.state.filters.length ? '，' + e.state.filters.map(f => `${e.label(f.field)}=${f.values.join('、')}`).join('，') : ''}${e.state.link ? `，联动 ${e.label(e.state.link.field)}=${e.state.link.value}` : ''}`;
  if (!d.rows.length) return say(`“${w.title}”在当前条件（${scope}）下没有数据。`);
  const out: string[] = [`“${w.title}”（${scope}）：`, ''];
  if (w.type === 'kpi') {
    for (const r of d.rows) out.push(`- ${r.label} ${val(e, r.value, r.m)}，同比 ${chg(e, r.yoy, r.m)}，环比 ${chg(e, r.pop, r.m)}`);
    const pp = d.rows.filter(r => isPct(e, r.m) && r.yoy != null), best = ends(pp, r => r.yoy).top, down = d.rows.filter(r => (r.yoy ?? 0) < 0);
    if (best) out.push('', `结论：${best.label}同比提升最多（${chg(e, best.yoy, best.m)}）${down.length ? `；${down.map(r => r.label).join('、')}比去年同期下降，值得关注` : '，各项都比去年同期好'}。`);
  } else if (w.type === 'trend' || w.type === 'area') {
    const m = ms[0], g = Object.keys(d.rows[0]).find(k => isTime(k))!, rows = d.rows.filter(r => r[m] != null);
    if (!x.series && rows.length) {
      const first = rows[0], last = rows.at(-1)!, hi = ends(rows, r => r[m]).top, cmp = rows.filter(r => r[`${m}:yoy`] != null), up = cmp.filter(r => r[`${m}:yoy`] > 0).length;
      out.push(`- ${e.label(m)}从 ${first[g]} 的 ${val(e, first[m], m)} 变到 ${last[g]} 的 ${val(e, last[m], m)}，最高在 ${hi[g]}（${val(e, hi[m], m)}）`);
      if (cmp.length) out.push(`- ${cmp.length} 个时间点里有 ${up} 个高于去年同期`);
      if (d.partial) out.push(`- ${d.partial}，最后一个点先不要当成下跌`);
    } else out.push(`- 共 ${d.total} 个点，可以点图例切换系列查看`);
  } else if (w.type === 'heat') {
    const m = ms[0], dim = x.dims![0], g = Object.keys(d.rows[0]).find(k => isTime(k))!, cells = d.rows.filter(r => r[m] != null), c = ends(cells, r => r[m]);
    out.push(`- 最高：${c.top[dim]} ${c.top[g]}（${val(e, c.top[m], m)}）；最低：${c.low[dim]} ${c.low[g]}（${val(e, c.low[m], m)}）`);
    const by = new Map<string, Record<string, any>[]>();
    for (const r of cells) by.set(r[dim], [...(by.get(r[dim]) ?? []), r]);
    const rise = ends([...by].map(([k, rs]) => ({ k, v: rs.at(-1)![m] - rs[0][m] })), r => r.v).top;
    if (rise) out.push(`- 期间提升最多的是${rise.k}（${chg(e, rise.v, m)}）`);
  } else {
    // 按类别比较的图：每个指标的最高、最低，以及和平均的差距
    const dim = (x.dims ?? []).at(-1)!, rows = d.rows.filter(r => r[dim] != null && r[dim] !== '其他');
    for (const m of ms.slice(0, 3)) {
      const rs = rows.filter(r => r[m] != null), c = ends(rs, r => r[m]);
      if (!c.top) continue;
      out.push(`- ${e.label(m)}：最高${c.top[dim]}（${val(e, c.top[m], m)}）${c.second ? `、其次${c.second[dim]}（${val(e, c.second[m], m)}）` : ''}，最低${c.low[dim]}（${val(e, c.low[m], m)}）`);
      const y = d.rows[0][`${m}:yoy`] !== undefined && ends(rs.filter(r => r[`${m}:yoy`] != null), r => r[`${m}:yoy`]);
      if (y && y.top) out.push(`  - 同比提升最多：${y.top[dim]}（${chg(e, y.top[`${m}:yoy`], m)}）；最少：${y.low[dim]}（${chg(e, y.low[`${m}:yoy`], m)}）`);
    }
    if (w.type === 'scatter' && ms.length === 2) {
      const avg = (m: string) => rows.reduce((s, r) => s + (r[m] ?? 0), 0) / rows.length, [a, b] = [avg(ms[0]), avg(ms[1])];
      const q4 = rows.filter(r => r[ms[0]] > a && r[ms[1]] < b).sort((p, q) => q[ms[0]] - p[ms[0]]);
      out.push(q4.length ? `- ${e.label(ms[0])}高于平均、${e.label(ms[1])}低于平均的：${q4.slice(0, 5).map(r => r[dim]).join('、')}，是优先提升的对象` : `- 没有“${e.label(ms[0])}高、${e.label(ms[1])}低”的${e.label(dim)}`);
    }
  }
  if (w.link && x.dims?.length) out.push('', `点图里的某个${e.label(x.dims[0])}会联动整个看板；联动后点标签旁的“让 AI 分析”，我来对比它和整体的差别。`);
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
  const vs = ms.map(k => {
    const diff = o[k] != null && a[k] != null ? (isPct(e, k) ? o[k] - a[k] : a[k] ? o[k] / a[k] - 1 : null) : null;
    return `- ${e.label(k)}：${val(e, o[k], k)}，整体 ${val(e, a[k], k)}${diff != null && isPct(e, k) ? `（${diff >= 0 ? '高' : '低'} ${Math.abs(diff * 100).toFixed(1)}pp）` : ''}`;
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
  return say([`${label}「${value}」和整体对比（${e.state.range.from} 至 ${e.state.range.to}）：`, '', ...vs,
    ...(c.top ? [`- 在「${value}」内部按${e.label(other)}看，${e.label(m)}最高${c.top[other]}（${val(e, c.top[m], m)}），最低${c.low[other]}（${val(e, c.low[m], m)}）`] : []),
    ...(moved ? ['', moved] : [])].join('\n'));
}
