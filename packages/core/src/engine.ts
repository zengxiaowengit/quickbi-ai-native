// 引擎：持有配置和查看状态，所有改动都经过 run(命令)。界面、浏览器里的 AI 助手、服务端的 AI 接口调用同一个 run，记录在同一份日志里。
//
// 配置的保存：
// - 配置按文档（目录 / 看板 / 数据集）存进配置库，每个文档有版本号。
// - edit() 改完立即生效，随后在后台把改动过的文档提交给配置库（带上基于的版本，冲突时整体不生效）。
// - 撤销记录的是“文档改动前后的内容”，撤销本身也是一次提交，配置库里每一步都有历史版本。
// - 别人（或 AI 服务）提交后，配置库推送变更，引擎重新载入，并丢掉涉及这些文档的撤销记录。
import { builtinCommands, type CommandDef } from './commands';
import { changedKeys, docKey, docOf, docsOf, parseKey, putDoc, docTitle } from './docs';
import { check, compact, type Schema } from './schema';
import { createMemoryStore } from './memory-store';
import type {
  Actor, BIConfig, Col, CommitMeta, ConfigEvent, ConfigSnapshot, ConfigStore, Dashboard, DataSource, Dataset, DocChange, DocKey, DocMeta,
  EngineEvent, Filter, Grain, Host, Layout, Listener, LogEntry, NumFormat, PresetKey, Range, Row, Rule, Settings, State, User, ViewState, WidgetDef
} from './types';
import { addDays, addYears, BIError, clone, ConflictError, fail, list, num, pct, presetRange, short, spanDays } from './util';
import { checkConfig, checkWidget, datasetOf, dimsOf, isTime, seriesDims, TIME_DIMS } from './validate';
import { builtinWidgets, type DataCtx, type WidgetType } from './widgets';

export { TIME_DIMS, isTime };
/** 数值格式化函数。mode：axis 坐标轴（更短），exact 明细表（精确值） */
/**
 * 数值格式化。mode：不传为常规写法；axis 坐标轴刻度（最多 2 位小数、去掉末尾的 0，刻度间隔小时也不会重复）；
 * short 格子和标签里的紧凑写法（最多 1 位小数，换算后 ≥ 100 时不带小数，如 3229万）；exact 明细表里的精确值
 */
export type Fmt = (v: number | null | undefined, m: string, mode?: 'axis' | 'short' | 'exact') => string;

export interface EngineOptions {
  /** 配置库。不传时用内存库，初始内容为 config（测试、离线演示用） */
  store?: ConfigStore;
  config?: BIConfig;
  source: DataSource;
  user?: User;
  settings?: Partial<Settings>;
  layout?: Partial<Layout>;
  /** 扩展或覆盖组件类型。配置服务校验时要用同一份 */
  widgetTypes?: Record<string, WidgetType>;
  /** 扩展命令（会一起导出给 AI） */
  commands?: Record<string, CommandDef>;
  maxUndo?: number;
  /** 当前用户能否修改配置。只控制界面入口和 edit 命令；最终以配置服务的鉴权为准 */
  canEdit?: boolean;
  /** 是否订阅配置库推送的变更，默认开启 */
  live?: boolean;
}

export interface Tool { name: string; description: string; inputSchema: Schema }
/** 一次修改涉及的文档改动前后的内容，用于撤销 / 重做 */
export interface Patch { text: string; docs: Record<DocKey, { before: unknown | null; after: unknown | null }> }
export type SaveState = 'idle' | 'saving' | 'error';

export async function createEngine(o: EngineOptions, dashboard?: string): Promise<Engine> {
  const e = new Engine(o);
  await e.start(dashboard);
  return e;
}

export class Engine {
  readonly source: DataSource;
  readonly store: ConfigStore;
  readonly user: User;
  readonly settings: Settings;
  readonly types: Record<string, WidgetType>;
  readonly commands: Record<string, CommandDef>;
  readonly canEdit: boolean;
  readonly log: LogEntry[] = [];
  readonly undoStack: Patch[] = [];
  readonly redoStack: Patch[] = [];
  conf: BIConfig = { menu: [], dashboards: {}, datasets: {} };
  /** 每个文档最近一次保存的版本、修改人、时间 */
  meta: Record<DocKey, DocMeta> = {};
  /** 配置库的全局修订号 */
  revision = 0;
  state: State;
  saveState: SaveState = 'idle';
  saveError = '';
  /** 界面层注入：导出文件等浏览器能力 */
  host: Host = { save: async () => fail('当前环境不支持导出文件') };
  /** 每次状态变化加一，供 React useSyncExternalStore 使用 */
  version = 0;
  private maxUndo: number;
  private live: boolean;
  private subs = new Set<Listener>();
  private dates: Record<string, { from: string; to: string }> = {};
  private dateReq = new Map<string, Promise<void>>();
  private valueReq = new Map<string, Promise<string[]>>();
  private valueMap = new Map<string, string[]>();
  /** 配置库里的内容（JSON 字符串），和 conf 比较得出待保存的改动 */
  private saved = new Map<DocKey, string>();
  private pendingMeta: CommitMeta[] = [];
  private flushing: Promise<void> | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private current: CommitMeta | null = null;
  private unsub: (() => void) | null = null;
  private syncing: Promise<void> | null = null;
  private syncAgain = false;
  /** edit() 每产生一条撤销记录加一，用来判断命令是否真的改了配置 */
  private edits = 0;

  constructor(o: EngineOptions) {
    this.source = o.source;
    this.types = { ...builtinWidgets, ...o.widgetTypes };
    this.store = o.store ?? createMemoryStore(o.config, { types: this.types, user: o.user });
    this.user = o.user ?? { id: 'anonymous', name: '访客' };
    this.settings = { trendColor: 'cn', defaultRange: 'year', controls: ['date'], ...o.settings };
    this.commands = { ...builtinCommands, ...o.commands };
    this.maxUndo = o.maxUndo ?? 50;
    this.canEdit = o.canEdit ?? true;
    this.live = o.live ?? true;
    this.state = {
      dash: '', range: { from: '', to: '' }, filters: [], link: null, widgets: {}, back: null, dialog: null,
      layout: { sidebar: true, assistant: false, fullscreen: false, edit: false, ...o.layout }, favorites: [], theme: 'auto', nonce: 0
    };
  }

  /** 载入配置和偏好，打开看板，订阅配置变更 */
  async start(dashboard?: string) {
    const [snap, prefs] = await Promise.all([this.store.load(), this.store.loadPrefs().catch(() => null)]);
    this.adopt(snap);
    try { checkConfig(this.conf, this.types); }
    catch (e) { this.emit('error', `配置里有和当前版本不兼容的内容：${(e as Error).message}`); }
    this.state.favorites = prefs?.favorites ?? [];
    this.state.theme = prefs?.theme ?? 'auto';
    const id = dashboard && Object.hasOwn(this.conf.dashboards, dashboard) ? dashboard : this.firstDashboard();
    if (id) {
      await this.prepare(this.conf.dashboards[id].dataset);
      this.state.dash = id;
      this.state.range = this.presetRange(this.settings.defaultRange);
    }
    if (this.live && this.store.subscribe) this.unsub = this.store.subscribe(ev => { void this.onRemote(ev); });
    this.emit('page');
  }
  /** 停止订阅和自动重试（服务端会话结束时调用） */
  dispose() { this.unsub?.(); this.unsub = null; clearTimeout(this.retry); }

  // ———————————————————— 订阅 ————————————————————

  on(fn: Listener): () => void { this.subs.add(fn); return () => { this.subs.delete(fn); }; }
  emit(type: EngineEvent, detail?: unknown) { this.version++; this.subs.forEach(f => f(type, detail)); }
  readonly subscribe = (fn: () => void) => this.on(() => fn());
  readonly getVersion = () => this.version;

  // ———————————————————— 读取 ————————————————————

  get datasets(): Record<string, Dataset> { return this.conf.datasets; }
  /** 目录里的第一个看板；一个看板都没有时返回空字符串 */
  firstDashboard(conf = this.conf): string { return conf.menu.find(g => g.items.length)?.items[0] ?? Object.keys(conf.dashboards)[0] ?? ''; }
  hasBoard() { return !!this.state.dash && Object.hasOwn(this.conf.dashboards, this.state.dash); }
  board(id = this.state.dash): Dashboard {
    if (!id) fail('还没有看板，请先用 create_dashboard 新建');
    return Object.hasOwn(this.conf.dashboards, id) ? this.conf.dashboards[id] : fail(`没有看板 ${id}。可用：${list(Object.keys(this.conf.dashboards))}`);
  }
  dataset(id = this.board().dataset): Dataset { return datasetOf(this.conf, id); }
  widget(id: string): WidgetDef {
    return this.board().widgets.find(w => w.id === id) ?? fail(`当前看板没有组件 ${id}。可用：${list(this.board().widgets.map(w => w.id))}`);
  }
  folderOf(dash: string) { return this.conf.menu.find(g => g.items.includes(dash)); }
  /** 组件的查看状态（下钻、页签、排序、分页……），不进配置 */
  vs(id: string): ViewState { return (this.state.widgets[id] ??= { drill: [] }); }
  /** 套用当前页签后的组件定义 */
  eff(w: WidgetDef): WidgetDef {
    const v = w.variants?.[this.vs(w.id).variant ?? 0];
    if (!v) return w;
    const { name: _name, ...rest } = v;
    return { ...w, ...rest, id: w.id, title: w.title };
  }
  /** 数据集维度 + 自带的时间维度 */
  dims(ds = this.dataset()): Record<string, { label: string }> { return dimsOf(ds); }
  label(k: string, ds = this.dataset()) { return this.dims(ds)[k]?.label ?? ds.measures[k]?.label ?? k; }
  /** 查询控件：看板没配置时用全局默认，并去掉数据集没有的字段 */
  controls(dash = this.state.dash) {
    const b = this.board(dash), ds = this.dataset(b.dataset);
    return b.controls ?? this.settings.controls.filter(c => c === 'date' || ds.dims[c]);
  }
  dataRange(id = this.board().dataset) { return this.dates[id] ?? fail(`数据集 ${id} 还没有加载`); }
  presetRange(p: PresetKey, ds = this.board().dataset) { return presetRange(p, this.dataRange(ds).to); }
  seriesDims(ds = this.dataset()) { return seriesDims(ds); }
  /** 载入数据集的日期范围（打开看板前需要） */
  prepare(dsId: string): Promise<void> {
    this.dataset(dsId);
    if (this.dates[dsId]) return Promise.resolve();
    let p = this.dateReq.get(dsId);
    if (!p) {
      p = this.source.dateRange(dsId).then(
        r => { this.dates[dsId] = r; },
        e => { this.dateReq.delete(dsId); throw new BIError(`数据集 ${this.dataset(dsId).title} 取不到日期范围：${(e as Error).message}`); }
      );
      this.dateReq.set(dsId, p);
    }
    return p;
  }

  /** 维度取值：优先用数据集里声明的固定取值，否则向取数层查询并缓存 */
  values(field: string, dsId = this.board().dataset): Promise<string[]> {
    const ds = this.dataset(dsId), d = ds.dims[field];
    if (!d) return isTime(field) ? Promise.resolve([]) : Promise.reject(new BIError(`数据集 ${ds.title} 没有维度 ${field}。可用：${list(Object.keys(ds.dims))}`));
    if (d.values) return Promise.resolve(d.values.slice());
    const key = `${dsId}\u0001${field}`;
    let p = this.valueReq.get(key);
    if (!p) {
      p = this.source.values(dsId, field).then(v => { this.valueMap.set(key, v); return v; }, e => { this.valueReq.delete(key); throw e; });
      this.valueReq.set(key, p);
    }
    return p.then(v => v.slice());
  }
  /** 已知的取值（不发请求），颜色映射等同步场景使用 */
  knownValues(field: string, dsId = this.board().dataset): string[] | undefined {
    return this.conf.datasets[dsId]?.dims[field]?.values ?? this.valueMap.get(`${dsId}\u0001${field}`);
  }

  /** 组件实际使用的筛选：全局条件 + 组件自己的筛选 + 其他组件的联动 + 自身下钻 */
  filtersFor(w: WidgetDef): Filter[] {
    const s = this.state;
    return [...s.filters, ...(w.filters ?? []), ...(s.link && s.link.widget !== w.id ? s.link.filters : []), ...this.vs(w.id).drill];
  }
  grainOf(id: string): Grain {
    const n = spanDays(this.state.range);
    return this.vs(id).grain ?? (n <= 45 ? 'day' : n <= 180 ? 'week' : 'month');
  }
  shifted(kind: 'pop' | 'yoy'): Range | null {
    const r = this.state.range, n = spanDays(r);
    const s = kind === 'yoy' ? { from: addYears(r.from, -1), to: addYears(r.to, -1) } : { from: addDays(r.from, -n), to: addDays(r.from, -1) };
    return s.from < this.dataRange().from ? null : s;
  }
  /** 比率指标需要的分子分母一起查，汇总时才能重新计算 */
  expand(measures: string[], ds = this.dataset()) {
    const out = new Set<string>();
    for (const m of measures) { ds.measures[m]?.ratio?.forEach(x => out.add(x)); out.add(m); }
    return [...out];
  }
  sumRows(rows: Row[], ds = this.dataset()): Row {
    const o: Row = {};
    for (const [k, m] of Object.entries(ds.measures)) if (!m.ratio && rows.some(r => k in r)) o[k] = rows.reduce((s, r) => s + (r[k] ?? 0), 0);
    for (const [k, m] of Object.entries(ds.measures)) if (m.ratio && m.ratio.every(x => x in o)) o[k] = o[m.ratio[1]] ? o[m.ratio[0]] / o[m.ratio[1]] : null;
    return o;
  }

  /** 取组件数据。def 可以是还没保存的草稿（编辑器预览用） */
  async widgetData(def: WidgetDef) {
    const w = this.eff(def), t = this.types[w.type] ?? fail(`未注册的组件类型 ${w.type}`), ds = this.dataset(), range = this.state.range, filters = this.filtersFor(w);
    const ctx: DataCtx = {
      engine: this, w, st: this.vs(w.id), ds, range, filters, m: w.measures ?? [],
      q: s => this.source.query({ dataset: ds.id, filters, dims: [], ...s, range: s.range ?? range, measures: this.expand(s.measures ?? [...(w.measures ?? []), ...(w.tips ?? [])], ds) }),
      shifted: k => this.shifted(k),
      grain: () => this.grainOf(w.id),
      dcol: k => ({ key: k, label: this.label(k, ds) }),
      mcol: k => ({ key: k, label: ds.measures[k].label, m: k, ref: k }),
      tcols: () => (w.tips ?? []).map(k => ({ key: k, label: ds.measures[k].label, m: k, ref: k, tip: true })),
      sum: rows => this.sumRows(rows, ds),
      out: (cols, rows, results, extra) => ({ cols, rows, sql: results.filter(Boolean).map(r => r!.sql ?? '').filter(Boolean).join('\n\n'), ...extra })
    };
    return t.data(ctx);
  }
  /** 决定组件是否需要重新取数：相关条件不变就复用结果 */
  requestKey(def: WidgetDef) {
    // 样式只影响显示，改样式不重新取数
    const { style: _s, ...w } = this.eff(def), { hidden: _h, ...v } = this.vs(w.id);
    return JSON.stringify([w, this.state.range, this.filtersFor(def), v, this.state.nonce, this.state.dash, this.dataset().id]);
  }

  // ———————————————————— 格式化 ————————————————————

  fmt(v: number | null | undefined, m: string, d?: number) { return this.dataset().measures[m]?.format === 'percent' ? pct(v) : num(v, d); }
  /** 精确值，用于明细表 */
  exact(v: number | null | undefined, m: string) {
    if (v == null) return '--';
    const def = this.dataset().measures[m], d = def?.decimals ?? 2;
    return def?.format === 'percent' ? pct(v, 2) : v.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  /** 组件的数值格式化：套用 style.formats，没有覆盖时与 fmt / exact 一致 */
  formatter(w?: WidgetDef): Fmt {
    const ds = this.dataset(), fs = w?.style?.formats ?? {};
    return (v, m, mode) => {
      const def = ds.measures[m], f: NumFormat | undefined = fs[m];
      if (v == null || !isFinite(v)) return '--';
      const brief = mode === 'axis' || mode === 'short';
      if (def?.format === 'percent') {
        if (!brief) return pct(v, f?.decimals ?? (mode === 'exact' ? 2 : 1));
        // 刻度去掉末尾的 0（10.5%、11%）；格子里保留固定位数，一列数字对齐（51.0%、50.5%）
        const d = f?.decimals != null ? Math.min(f.decimals, 1) : mode === 'axis' ? 2 : 1;
        return mode === 'axis' ? `${+(v * 100).toFixed(d)}%` : `${(v * 100).toFixed(d)}%`;
      }
      if (!f) return mode === 'exact' ? this.exact(v, m) : mode === 'short' ? short(v) : num(v, 2);
      const d = brief ? Math.min(f.decimals ?? 1, 1) : f.decimals ?? 2;
      const fix = (x: number) => x.toLocaleString('zh-CN', { minimumFractionDigits: brief ? 0 : d, maximumFractionDigits: d });
      const a = Math.abs(v), sc = f.scale ?? 'auto';
      if (sc === '亿' || (sc === 'auto' && a >= 1e8)) return fix(v / 1e8) + '亿';
      if (sc === '万' || (sc === 'auto' && a >= 1e4)) return fix(v / 1e4) + '万';
      return fix(v);
    };
  }
  /** 条件格式：返回第一条命中的规则。ref 为列的 ref（指标或 指标:fn） */
  rule(w: WidgetDef, ref: string | undefined, v: unknown): Rule | null {
    if (!ref || typeof v !== 'number' || !isFinite(v)) return null;
    return w.style?.rules?.find(r => r.m === ref && (r.op === '>' ? v > r.value : r.op === '>=' ? v >= r.value : r.op === '<' ? v < r.value : v <= r.value)) ?? null;
  }
  /** 单元格文字：数据视图、导出、表格共用。同比 / 环比对百分比指标显示百分点 */
  cell(c: Col, v: unknown, r: Row, f: Fmt = this.formatter()): string {
    if (c.rank) return v == null ? '--' : String(v);
    if (c.diff) return v == null || !isFinite(v as number) ? '--' : c.m && this.dataset().measures[c.m]?.format === 'percent' ? `${((v as number) * 100).toFixed(1)}pp` : pct(v as number);
    if (c.pct) return pct(v as number);
    if (c.self) return f(v as number, r.m);
    if (c.m) return f(v as number, c.m);
    return v == null ? '' : String(v);
  }

  // ———————————————————— 校验 ————————————————————

  /** 校验组件定义并做少量规整（如 w 取整）。错误信息会列出可用值，便于 AI 自我修正 */
  checkWidget(w: WidgetDef, conf = this.conf, dsId = this.board().dataset): WidgetDef { return checkWidget(w, { types: this.types, conf }, dsId); }
  checkConfig(conf: BIConfig) { checkConfig(conf, this.types); }

  newWidgetId(list: WidgetDef[], type: string) { let i = 1; while (list.some(w => w.id === `${type}${i}`)) i++; return `${type}${i}`; }
  addWidget(list: WidgetDef[], def: WidgetDef, conf: BIConfig, dsId: string, at = list.length) {
    const w = clone(def);
    w.id = String(w.id || this.newWidgetId(list, w.type));
    if (!/^[\w-]{1,32}$/.test(w.id)) fail('组件 id 只能用字母、数字、下划线和短横线，最长 32 位');
    if (list.some(x => x.id === w.id)) fail(`组件 id ${w.id} 已存在`);
    this.checkWidget(w, conf, dsId);
    list.splice(at, 0, w);
    return w.id;
  }

  checkRange(r: Partial<Range>, dsId = this.board().dataset): Range {
    const { from: lo, to: hi } = this.dataRange(dsId);
    if (r.preset) return this.presetRange(r.preset, dsId);
    if (!r.from || !r.to) fail('请给 preset，或同时给 from 和 to');
    if (!/^\d{4}-\d\d-\d\d$/.test(r.from!) || !/^\d{4}-\d\d-\d\d$/.test(r.to!) || addDays(r.from!, 0) !== r.from || addDays(r.to!, 0) !== r.to) fail('日期格式应为 YYYY-MM-DD');
    if (r.from! > r.to!) fail('开始日期晚于结束日期');
    if (r.to! < lo || r.from! > hi) fail(`数据范围是 ${lo} 至 ${hi}`);
    return { from: r.from! < lo ? lo : r.from!, to: r.to! > hi ? hi : r.to! };
  }
  async checkFilters(fs: Filter[], dsId = this.board().dataset): Promise<Filter[]> {
    const ds = this.dataset(dsId), out: Filter[] = [];
    for (const f of fs) {
      if (!Object.hasOwn(ds.dims, f.field)) fail(`没有维度 ${f.field}。可用：${list(Object.keys(ds.dims))}`);
      if (!f.values.length) continue;
      const all = await this.values(f.field, dsId), bad = f.values.filter(v => !all.includes(v));
      if (bad.length) fail(`${ds.dims[f.field].label}没有取值 ${bad.join('、')}。可用：${list(all)}`);
      out.push({ field: f.field, values: [...new Set(f.values.map(String))] });
    }
    return out;
  }

  // ———————————————————— 状态变更（只给命令用） ————————————————————

  /** 打开看板，清掉联动、组件查看状态和弹窗。换数据集时，去掉新数据集没有的筛选字段。调用前要 await prepare */
  open(id: string) {
    const prev = this.state.dash && this.conf.dashboards[this.state.dash]?.dataset, next = this.board(id).dataset;
    this.state.dash = id;
    Object.assign(this.state, { link: null, widgets: {}, dialog: null });
    if (prev !== next || !this.state.range.from) {
      const ds = this.dataset(next);
      this.state.filters = this.state.filters.filter(f => ds.dims[f.field]);
      const r = this.state.range;
      try { this.state.range = r.preset || !r.from ? this.presetRange(r.preset ?? this.settings.defaultRange, next) : this.checkRange(r, next); }
      catch { this.state.range = this.presetRange(this.settings.defaultRange, next); }
    }
  }
  async openBoard(id: string) { await this.prepare(this.board(id).dataset); this.open(id); }
  /** 当前看板被删掉（撤销、别人删除）时换到第一个看板 */
  async ensureOpen() {
    if (this.hasBoard()) return;
    const id = this.firstDashboard();
    if (id) await this.openBoard(id);
    else Object.assign(this.state, { dash: '', link: null, widgets: {}, dialog: null, back: null });
  }

  /** 修改配置的唯一入口：改副本 → 校验通过后生效、记撤销、后台保存 */
  edit<T>(fn: (c: BIConfig) => T): T {
    if (!this.canEdit) throw new BIError('当前用户没有修改看板的权限', 403);
    const next = clone(this.conf), out = fn(next), keys = changedKeys(this.conf, next);
    if (!keys.length) return out;
    const meta = this.current ?? { by: 'user', command: 'edit', text: '修改配置' };
    this.pushUndo(this.undoStack, { text: meta.text, docs: Object.fromEntries(keys.map(k => [k, { before: docOf(this.conf, k), after: docOf(next, k) }])) });
    this.redoStack.length = 0;
    this.conf = next;
    this.edits++;
    this.queueSave(meta);
    return out;
  }
  /** 撤销 / 重做：把涉及的文档换回另一边的内容，整体校验后生效 */
  travel(back: boolean): Patch | null {
    const from = back ? this.undoStack : this.redoStack, to = back ? this.redoStack : this.undoStack, p = from.at(-1);
    if (!p) return null;
    const next = clone(this.conf);
    for (const [k, d] of Object.entries(p.docs)) putDoc(next, k, back ? d.before : d.after);
    try { checkConfig(next, this.types); }
    catch (e) { fail(`无法${back ? '撤销' : '重做'}「${p.text}」：${(e as Error).message}`); }
    from.pop();
    this.pushUndo(to, p);
    this.conf = next;
    this.queueSave({ ...(this.current ?? { by: 'user', command: back ? 'undo' : 'redo' }), text: `${back ? '撤销' : '重做'}：${p.text}` });
    return p;
  }
  /** 直接写入文档（恢复历史版本、发布标签用）。走 edit，所以可以撤销 */
  putDocs(docs: Record<DocKey, unknown | null>) {
    this.edit(c => { for (const [k, v] of Object.entries(docs)) putDoc(c, k, v); checkConfig(c, this.types); });
  }
  private pushUndo(stack: Patch[], p: Patch) {
    stack.push(p);
    if (stack.length > this.maxUndo) stack.shift();
  }
  savePrefs() { this.store.savePrefs({ favorites: this.state.favorites, theme: this.state.theme }).catch(e => this.emit('error', `偏好保存失败：${e.message}`)); }

  // ———————————————————— 保存与同步 ————————————————————

  /** 还没保存进配置库的改动 */
  pendingChanges(): DocChange[] {
    const docs = docsOf(this.conf), out: DocChange[] = [];
    for (const k of new Set([...docs.keys(), ...this.saved.keys()])) {
      const body = docs.get(k) ?? null, s = JSON.stringify(body);
      if (s === (this.saved.get(k) ?? 'null')) continue;
      const { kind, id } = parseKey(k);
      out.push({ kind, id, body, base: this.meta[k]?.version ?? 0 });
    }
    return out;
  }
  dirty() { return this.pendingChanges().length > 0; }
  /** 等后台保存结束（成功、冲突或失败） */
  async whenSaved() { while (this.flushing) await this.flushing; }
  /** 立即重试保存（界面上的“重试”按钮） */
  retrySave() { clearTimeout(this.retry); return this.flush(); }

  private queueSave(meta: CommitMeta) {
    this.pendingMeta.push(meta);
    void this.flush();
  }
  private flush(): Promise<void> {
    this.flushing ??= this.doFlush().finally(() => { this.flushing = null; });
    return this.flushing;
  }
  private setSave(s: SaveState, err = '') {
    if (this.saveState === s && this.saveError === err) return;
    this.saveState = s; this.saveError = err;
    this.emit('saving', s);
  }
  private async doFlush() {
    for (;;) {
      const changes = this.pendingChanges();
      if (!changes.length) { this.pendingMeta = []; this.setSave('idle'); return; }
      const metas = this.pendingMeta.splice(0), last = metas.at(-1) ?? { by: 'user', command: 'edit', text: '修改配置' };
      const meta: CommitMeta = { by: last.by, command: [...new Set(metas.map(m => m.command))].join(',') || last.command, text: metas.map(m => m.text).join('；').slice(0, 500) || last.text };
      this.setSave('saving');
      try {
        const r = await this.store.commit(changes, meta);
        for (const c of changes) {
          const k = docKey(c.kind, c.id);
          c.body == null ? this.saved.delete(k) : this.saved.set(k, JSON.stringify(c.body));
        }
        Object.assign(this.meta, r.meta);
        this.revision = Math.max(this.revision, r.revision);
      } catch (err) {
        this.pendingMeta.unshift(...metas);
        if (err instanceof ConflictError) return this.onConflict(err);
        const msg = (err as Error).message;
        this.setSave('error', msg);
        this.emit('error', `保存失败：${msg}。修改暂时只在本页有效，稍后自动重试`);
        clearTimeout(this.retry);
        this.retry = setTimeout(() => { void this.flush(); }, 15_000);
        return;
      }
    }
  }
  /** 冲突：别人先改了同一个文档。载入最新配置，放弃本地未保存的改动，并说明是谁改的 */
  private async onConflict(err: ConflictError) {
    const lost = this.pendingMeta.map(m => m.text).join('；');
    this.pendingMeta = [];
    try {
      const snap = await this.store.load();
      this.adopt(snap);
    } catch (e) { this.setSave('error', (e as Error).message); return; }
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    await this.ensureOpen().catch(() => {});
    const who = err.docs.map(d => `${docTitle(d.key, docOf(this.conf, d.key))}（${d.by} ${d.at.slice(5, 16).replace('T', ' ')}）`).join('、');
    this.setSave('idle');
    this.emit('page');
    this.emit('error', `${who || '配置'}刚被别人修改过，已载入最新内容。你的这次修改没有保存：${lost || err.message}`);
  }
  /** 用配置库的快照替换本地配置 */
  private adopt(snap: ConfigSnapshot) {
    this.conf = clone(snap.config);
    this.conf.datasets ??= {};
    this.meta = { ...snap.meta };
    this.revision = snap.revision;
    this.saved = new Map([...docsOf(this.conf)].map(([k, v]) => [k, JSON.stringify(v)]));
  }
  private async onRemote(ev: ConfigEvent) { if (ev.revision > this.revision) await this.sync(); }
  /** 从配置库同步别人（或 AI 服务）的修改。本地有未保存的改动时先保存，冲突由保存流程处理 */
  sync(): Promise<void> {
    // 同步进行中又来了新请求：这一轮结束后再同步一次，保证不漏掉中途的修改
    if (this.syncing) { this.syncAgain = true; return this.syncing; }
    this.syncing = (async () => {
      do { this.syncAgain = false; await this.syncOnce(); } while (this.syncAgain);
    })().finally(() => { this.syncing = null; });
    return this.syncing;
  }
  private async syncOnce() {
    await this.whenSaved();
    if (this.dirty()) return;
    const snap = await this.store.load();
    if (snap.revision <= this.revision || this.dirty()) return;
    const keys = new Set([...Object.keys(snap.meta), ...Object.keys(this.meta)].filter(k => snap.meta[k]?.version !== this.meta[k]?.version));
    const dash = this.state.dash, before = this.conf.dashboards[dash]?.widgets ?? [];
    this.adopt(snap);
    // 涉及这些文档的撤销记录作废：撤销它们会覆盖别人的修改
    for (const st of [this.undoStack, this.redoStack]) for (let i = st.length - 1; i >= 0; i--) if (Object.keys(st[i].docs).some(k => keys.has(k))) st.splice(i, 1);
    for (const k of keys) if (k.startsWith('dataset:')) for (const v of this.valueReq.keys()) if (v.startsWith(k.slice(8) + '\u0001')) { this.valueReq.delete(v); this.valueMap.delete(v); }
    await this.ensureOpen().catch(() => {});
    // 谁改的（人还是 AI 代谁改的），以及当前看板上新增或改动了哪些组件，界面据此提示和高亮
    const by = [...new Set([...keys].map(k => this.meta[k] && (this.meta[k].actor === 'ai' ? `AI（${this.meta[k].by}）` : this.meta[k].by)).filter(Boolean))];
    const old = new Map(before.map(w => [w.id, JSON.stringify(w)]));
    const widgets = keys.has(`dashboard:${dash}`) && dash === this.state.dash ? (this.conf.dashboards[dash]?.widgets ?? []).filter(w => old.get(w.id) !== JSON.stringify(w)).map(w => w.id) : [];
    this.emit('synced', { keys: [...keys], by, widgets });
    this.emit('page', widgets.length ? { focus: widgets.at(-1) } : undefined);
  }

  // ———————————————————— 命令 ————————————————————

  /** 执行命令：校验参数 → 执行 → 通知界面 → 记日志。by 标明是谁操作的 */
  async run(name: string, args: Record<string, any> = {}, by: Actor = 'user'): Promise<any> {
    const c = Object.hasOwn(this.commands, name) ? this.commands[name] : fail(`没有命令 ${name}。可用：${Object.keys(this.commands).join('、')}`);
    const entry: LogEntry = { at: new Date(), by, name, args, text: this.describe(name, args), ok: false };
    this.log.push(entry);
    if (this.log.length > 200) this.log.shift();
    try {
      check(c.params, args, '参数');
      if (c.kind === 'edit' && !this.canEdit) throw new BIError('当前用户没有修改看板的权限', 403);
      if (c.board !== false && !this.hasBoard()) fail('还没有看板，请先用 create_folder 建目录、create_dashboard 新建看板');
      this.current = { by, command: name, text: entry.text };
      const edits = this.edits;
      let r: any;
      try { r = await c.run(args, this); } finally { this.current = null; }
      entry.ok = true;
      if (c.kind === 'read') { this.emit('log', entry); return r; }
      if (typeof r === 'string') this.emit(r as EngineEvent);
      else if (r?.page) this.emit('page', r);
      else if (r?.widget) this.emit('widget', r.widget);
      if (c.kind === 'edit') this.emit('edited', { by, text: entry.text, name, undoable: c.undoable !== false && (this.edits !== edits || name === 'undo' || name === 'redo') });
      this.emit('log', entry);
      const { page: _p, focus: _f, ...rest } = r && typeof r === 'object' ? r : {};
      const where = name === 'set_query' || name === 'open_dashboard' ? { dashboard: this.state.dash, range: this.state.range, filters: this.state.filters } : {};
      return { ok: true, ...rest, ...where };
    } catch (e) {
      entry.error = (e as Error).message;
      this.emit('log', entry);
      throw e;
    }
  }
  describe(name: string, args: Record<string, any> = {}) {
    const c = this.commands[name];
    let d = '';
    try { d = c?.say?.(args, this) ?? ''; } catch { /* 参数不完整时只显示命令名 */ }
    return (c ? c.title : name) + (d ? `：${d}` : '');
  }
  /** 标准工具定义（name / description / inputSchema），可直接用于函数调用或 MCP Server。headless 为 true 时去掉只在界面上有意义的命令 */
  tools(o: { headless?: boolean } = {}): Tool[] {
    // 无界面时去掉只对界面有意义的命令；没有编辑权限时不给修改类命令，AI 不会白白尝试
    return Object.entries(this.commands).filter(([, c]) => !(o.headless && c.ui) && (this.canEdit || c.kind !== 'edit')).map(([name, c]) => ({ name, description: c.desc, inputSchema: compact(c.params) }));
  }

  /** 当前看板的完整描述，给 AI 用 */
  snapshot() {
    const s = this.state;
    if (!this.hasBoard()) return { user: this.user.name, dashboard: null, hint: '还没有看板，请先用 create_folder / create_dashboard 新建', datasets: Object.values(this.conf.datasets).map(d => ({ id: d.id, title: d.title })) };
    const d = this.board(), m = this.meta[docKey('dashboard', s.dash)];
    return {
      user: this.user.name,
      dashboard: { id: s.dash, title: d.title, dataset: d.dataset, folder: this.folderOf(s.dash)?.id, version: m?.version, updatedBy: m?.by, updatedAt: m?.at },
      range: s.range, filters: s.filters, controls: this.controls(),
      link: s.link && { widget: s.link.widget, field: s.link.field, value: s.link.value },
      widgets: d.widgets.map(w => {
        const v = this.vs(w.id);
        return { ...w, view: { ...(w.variants && { variant: w.variants[v.variant ?? 0]?.name }), ...(v.drill.length && { drill: v.drill }), ...(v.grain && { grain: v.grain }), ...(v.sort && { sort: v.sort }), ...(v.page && { page: v.page }) } };
      })
    };
  }
}
