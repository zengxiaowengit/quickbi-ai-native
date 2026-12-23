// 引擎：持有配置和查看状态，所有改动都经过 run(命令)。界面、浏览器里的 AI 助手、服务端的 AI 接口调用同一个 run，记录在同一份日志里。
//
// 配置的保存：
// - 配置按文档（目录 / 看板 / 数据集）存进配置库，每个文档有版本号。
// - edit() 改完立即生效，随后在后台把改动过的文档提交给配置库（带上基于的版本，冲突时整体不生效）。
// - 撤销记录的是“文档改动前后的内容”，撤销本身也是一次提交，配置库里每一步都有历史版本。
// - 别人（或 AI 服务）提交后，配置库推送变更，引擎重新载入，并丢掉涉及这些文档的撤销记录。
import { builtinCommands, levelOf, type CommandDef, type ToolLevel } from './commands';
import { changedKeys, docKey, docOf, docsOf, MENU_KEY, parseKey, putDoc, docTitle } from './docs';
import { boardControls, controlLabel, inScope, mapField, mapFilter, type PlacedControl } from './controls';
import { areaWidgets, layoutRects, type Rects } from './layout';
import { additive, derived, expandMeasures, fillDerived, sumRows } from './measure';
import { check, compact, type Schema } from './schema';
import { resolveSettings } from './settings';
import { boardOf, checkRights, lackOf, lackSets, lackText, ownersText, ROLE_NAMES, roleIn, usedSets } from './space';
import { createMemoryStore } from './memory-store';
import type {
  Actor, BIConfig, Col, CommitMeta, ConfigEvent, ConfigSnapshot, ConfigStore, Creator, Dashboard, DataSource, Dataset, DateInfo, DocChange, DocKey, DocMeta,
  EngineEvent, Filter, Grain, Host, Layout, Listener, LogEntry, NumFormat, PresetKey, QueryRequest, Range, Role, Row, Rule, Settings, SortSpec, State, ThemeMode, TrackEvent, User, Via, ViewState, WidgetData, WidgetDef
} from './types';
import { isActive } from './sql';
import { addDays, addMonths, addYears, BIError, clone, ConflictError, fail, iso, list, num, pct, periods, presetRange, short, spanDays } from './util';
import { checkConfig, checkFilterDef, checkWidget, datasetOf, dimsOf, grainsOf, isTime, seriesDims, TIME_DIMS } from './validate';
import { builtinWidgets, type DataCtx, type WidgetType } from './widgets';

export { TIME_DIMS, isTime };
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
  layout?: Partial<Layout>;
  /** 扩展或覆盖组件类型。配置服务校验时要用同一份 */
  widgetTypes?: Record<string, WidgetType>;
  /** 扩展命令（会一起导出给 AI） */
  commands?: Record<string, CommandDef>;
  maxUndo?: number;
  /** 在空间里的角色。不填时按空间设置里的成员算；分享页固定是 viewer。只控制界面入口和命令，最终以配置服务的判断为准 */
  role?: Role;
  /** 是不是平台管理员，不填时用配置库返回的 */
  admin?: boolean;
  /** 是否订阅配置库推送的变更，默认开启 */
  live?: boolean;
  /** 一直读写草稿（没有界面的 AI 会话）。界面上由编辑模式决定：编辑时看草稿，平时看已发布的内容 */
  draft?: boolean;
}
/** 看板的发布状态：new 从没发布过；changed 有没发布的修改；published 和线上一致 */
type PublishState = 'new' | 'changed' | 'published';
/** 组件实际生效的条件 */
interface Conditions { range: Range; /** 只选了一天，走势图改看最近 30 天 */ recent?: true; filters: Filter[]; having: QueryRequest['having'] | null; /** 对这个组件不起作用的条件名称 */ skipped: string[] }

export interface Tool {
  name: string;
  /** 中文名，给人看 */
  title: string;
  description: string;
  inputSchema: Schema;
  /** 只读、修改、危险，外部 AI 平台据此决定要不要先问人 */
  level: ToolLevel;
  /** 用得少：MCP 不直接列出，通过 run_command 调用 */
  rare?: boolean;
}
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
  readonly types: Record<string, WidgetType>;
  readonly commands: Record<string, CommandDef>;
  readonly draft: boolean;
  readonly log: LogEntry[] = [];
  readonly undoStack: Patch[] = [];
  readonly redoStack: Patch[] = [];
  conf: BIConfig = { menu: [], dashboards: {}, datasets: {}, published: {} };
  /** 每个文档最近一次保存的版本、修改人、时间 */
  meta: Record<DocKey, DocMeta> = {};
  /** 配置库的全局修订号 */
  revision = 0;
  /** 现在在哪个空间 */
  space = 'main';
  /** 是不是平台管理员 */
  canAdmin = false;
  state: State;
  saveState: SaveState = 'idle';
  saveError = '';
  /** 界面层注入：导出文件等浏览器能力 */
  host: Host = { save: async () => fail('当前环境不支持导出文件'), saveBoard: async () => fail('当前环境不支持导出文件') };
  /** 每次状态变化加一，供 React useSyncExternalStore 使用 */
  version = 0;
  private maxUndo: number;
  private effective: { from: BIConfig['settings']; now: Settings } | null = null;
  private live: boolean;
  private readonly asRole: Role | undefined;
  private readonly asAdmin: boolean | undefined;
  private subs = new Set<Listener>();
  private dates: Record<string, DateInfo & { error?: string }> = {};
  /** 日期范围要重新取的数据集。取到之前先用旧的，界面不会因为一时没有日期而报错 */
  private stale = new Set<string>();
  private dateReq = new Map<string, Promise<void>>();
  private valueReq = new Map<string, Promise<string[]>>();
  private valueMap = new Map<string, string[]>();
  /** 配置库里的内容（JSON 字符串），和 conf 比较得出待保存的改动 */
  private saved = new Map<DocKey, string>();
  private pendingMeta: CommitMeta[] = [];
  /** 最近一次修改被服务端拒绝的原因 */
  private refused = '';
  private flushing: Promise<void> | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private current: CommitMeta | null = null;
  private unsub: (() => void) | null = null;
  private syncing: Promise<void> | null = null;
  private syncAgain = false;
  /** 打开看板时正在准备的那个：查日期范围、下拉取值要说明是哪个看板 */
  private opening = '';
  /** 启动时自动打开、还没有显示出来的看板 */
  private unseen = '';
  /** 最近一次刷新：at 之前的缓存结果不能再用；floor 是自动刷新时允许的缓存时间，很多人开着同一个看板时不会各查各的 */
  private fresh: { at: number; floor: number } | null = null;
  /** edit() 每产生一条撤销记录加一，用来判断命令是否真的改了配置 */
  private edits = 0;

  constructor(o: EngineOptions) {
    this.source = o.source;
    this.types = { ...builtinWidgets, ...o.widgetTypes };
    this.store = o.store ?? createMemoryStore(o.config, { types: this.types, user: o.user });
    this.user = o.user ?? { id: 'anonymous', name: '访客' };
    this.commands = { ...builtinCommands, ...o.commands };
    this.maxUndo = o.maxUndo ?? 50;
    this.asRole = o.role;
    this.asAdmin = o.admin;
    this.draft = o.draft ?? false;
    this.live = o.live ?? true;
    this.state = {
      dash: '', tab: '', range: { from: '', to: '' }, ranges: {}, filters: [], link: null, widgets: {}, back: null, dialog: null, selected: [],
      layout: { sidebar: true, assistant: false, fullscreen: false, edit: false, preview: false, ...o.layout }, favorites: [], mine: false, nonce: 0
    };
  }

  /** 载入配置和偏好，打开看板，订阅配置变更 */
  async start(dashboard?: string) {
    const [snap, prefs] = await Promise.all([this.store.load(), this.store.loadPrefs().catch(() => null)]);
    this.adopt(snap);
    // 只看报表的人改不了，不用提示他
    if (this.canEdit) try { this.checkConfig(); } catch (e) { this.emit('error', `配置里有和当前版本不兼容的内容：${(e as Error).message}`); }
    this.state.favorites = prefs?.favorites ?? [];
    this.state.theme = prefs?.theme;
    const id = dashboard && Object.hasOwn(this.conf.dashboards, dashboard) ? dashboard : this.firstDashboard();
    if (id) { await this.enter(id); this.open(id); this.unseen = id; }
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
  /** 在这个空间里的角色 */
  get role(): Role { return this.asRole ?? roleIn(this.conf.space, this.user.id); }
  /** 能不能搭报表：空间的成员 */
  get canEdit() { return this.role !== 'viewer'; }
  get isOwner() { return this.role === 'owner'; }
  /** 文档是谁建的。目录、设置没有；刚新建、还没保存的算自己的 */
  creator(key: DocKey): Creator | undefined { return this.meta[key]?.creator; }
  /** 能不能发布、下线、删除这个看板：超管都能，搭建人只能动自己建的。不能时返回原因 */
  notMine(key: DocKey): string { const c = this.creator(key); return this.isOwner || !c || c.id === this.user.id ? '' : `${docTitle(key, docOf(this.conf, key))}是${c.name}建的，请他或${ownersText(this.conf.space)}来做`; }
  /** 能不能编辑这个看板：用到的数据集都要能用。不能时返回原因 */
  notEditable(id = this.state.dash): string {
    if (!this.canEdit) return '你不是这个空间的成员，不能改这里的看板';
    const s = this.conf.space, d = this.conf.dashboards[id], k = s && d && lackSets(this.conf, this.user.id, d).find(k => Object.hasOwn(this.conf.datasets, k));
    return k ? `看板用到的数据集「${this.conf.datasets[k].title}」你不能用：${lackText(s!, lackOf(s, this.user.id, this.conf.datasets[k]))}` : '';
  }
  /** 能不能看明细行、导出。看报表的人：各看各的都能，大家看一样的要空间超管按看板打开。不能时返回原因 */
  noRows(dsId?: string, id = this.state.dash): string {
    const d = this.conf.dashboards[id];
    if (this.canEdit || !d || d.detail) return '';
    const k = (dsId ? [dsId] : usedSets(d)).find(k => this.conf.datasets[k]?.view === 'same');
    return k ? `「${this.conf.datasets[k].title}」是“大家看一样的”，这个看板没有打开明细和导出。需要的话请联系空间超管` : '';
  }
  /** 现在生效的系统设置。管理员改了，打开着的页面同步到配置后就是新的 */
  get settings(): Settings {
    const from = this.conf.settings;
    if (!this.effective || this.effective.from !== from) this.effective = { from, now: resolveSettings(from) };
    return this.effective.now;
  }
  /** 现在用的主题：自己选过的，没选过时用系统设置里的默认主题 */
  get theme(): ThemeMode { return this.state.theme ?? this.settings.theme; }
  /** 目录里的第一个看板；一个看板都没有时返回空字符串 */
  firstDashboard(conf = this.conf): string { return conf.menu.find(g => g.items.length)?.items[0] ?? Object.keys(conf.dashboards)[0] ?? ''; }
  hasBoard() { return !!this.state.dash && Object.hasOwn(this.conf.dashboards, this.state.dash); }
  /** 现在看的是草稿还是已发布的内容 */
  get drafting() { return this.draft || this.state.layout.edit; }
  /** 看板当前显示的内容：编辑时是草稿，平时是已发布的；从没发布过的只有草稿 */
  board(id = this.state.dash): Dashboard {
    if (!id) fail('还没有看板，请先用 create_dashboard 新建');
    if (!Object.hasOwn(this.conf.dashboards, id)) fail(`没有看板 ${id}。可用：${list(Object.keys(this.conf.dashboards))}`);
    return (!this.drafting && this.canEdit && this.conf.published[id]) || this.conf.dashboards[id];
  }
  publishState(id = this.state.dash): PublishState {
    const p = this.conf.published[id], d = this.conf.dashboards[id];
    return !p ? 'new' : !this.canEdit || JSON.stringify(boardOf(p)) === JSON.stringify(d) ? 'published' : 'changed';
  }
  dataset(id = this.board().dataset): Dataset { return datasetOf(this.conf, id); }
  /** 组件用的数据集 */
  dsOf(w?: Pick<WidgetDef, 'dataset'> | null): Dataset { return this.dataset(w?.dataset ?? this.board().dataset); }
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
  /** 看板的全部查询控件（含各页签自己的） */
  allControls(dash = this.state.dash): PlacedControl[] { const b = this.board(dash); return boardControls(b, this.settings.controls, this.dataset(b.dataset)); }
  /** 查询控件：tab 为 null 时是整个看板的，否则是这个页签自己的 */
  controls(tab: string | null = null, dash = this.state.dash): PlacedControl[] { return this.allControls(dash).filter(c => c.tab === tab); }
  control(id: string): PlacedControl { const all = this.allControls(); return all.find(c => c.id === id) ?? fail(`没有查询控件 ${id}。可用：${list(all.map(c => c.id))}`); }
  controlLabel(c: PlacedControl) { return controlLabel(c, this.dataset()); }
  /** 看板的主日期控件：范围存在 state.range 里，其他日期控件存在 state.ranges 里 */
  mainDate(dash = this.state.dash): PlacedControl | undefined { return this.controls(null, dash).find(c => c.kind === 'date'); }
  /** 某个日期控件当前的区间 */
  rangeOf(c: PlacedControl): Range { return this.mainDate()?.id === c.id ? this.state.range : this.state.ranges[c.id] ?? this.defaultRange(c); }
  private defaultRange(c?: PlacedControl, dsId = this.board().dataset): Range { return this.presetRange(c?.default?.preset ?? (this.dataset(dsId).realtime ? 'last1' : this.settings.defaultRange), dsId); }
  /** 级联和取值：控件现在能选哪些值。上级、上级的上级……设了条件的都算进去；filters 可以是还没提交的条件（界面上先改后查）；q 只要包含这些字的，取值太多一次列不全时用 */
  async controlValues(c: PlacedControl, filters = this.state.filters, q = ''): Promise<string[]> {
    const within: Filter[] = [], seen = new Set([c.id]), all = this.allControls();
    for (let p = all.find(x => x.id === c.parent); p && !seen.has(p.id); p = all.find(x => x.id === p!.parent)) {
      seen.add(p.id);
      const f = filters.find(x => x.control === p!.id || (!x.control && x.field === p!.field));
      if (f && isActive(f)) { const { control: _c, ...x } = f; within.push(x); }
    }
    if (q) within.push({ field: c.field!, values: [q], op: 'contains' });
    return this.values(c.field!, this.board().dataset, within.length ? within : undefined);
  }
  /** 当前页签；看板没有页签时为 null */
  tab(): string | null { const ts = this.board().tabs; return ts?.length ? (ts.some(t => t.id === this.state.tab) ? this.state.tab : ts[0].id) : null; }
  /** 现在页面上看得到的组件：公共区 + 当前页签 */
  visible(): WidgetDef[] { const d = this.board(), t = this.tab(); return t == null ? d.widgets : [...areaWidgets(d, null), ...areaWidgets(d, t)]; }
  /** 一个区域里组件的位置 */
  rects(tab: string | null = this.tab()): Rects { const d = this.board(); return layoutRects(areaWidgets(d, tab), this.types, d.canvas); }

  dataRange(id = this.board().dataset): DateInfo { return this.dates[id] ?? fail(`数据集 ${id} 还没有加载`); }
  presetRange(p: PresetKey, ds = this.board().dataset) { const r = this.dataRange(ds); return presetRange(p, r.to, r.from); }
  seriesDims(ds = this.dataset()) { return seriesDims(ds); }
  grains(ds = this.dataset()) { return grainsOf(ds); }
  /** 点了刷新（或到了自动刷新时间）：之前的缓存作废，重新读数据日期 */
  async renew(auto = false) {
    this.fresh = { at: Date.now(), floor: auto && this.hasBoard() ? (this.board().refresh ?? 0) * 900 : 0 };
    await this.reloadDates();
    this.state.nonce++;
  }
  /** 查数时说明来自哪里。数据集不在当前看板里时不写看板，由服务端找一个能打开的 */
  via(dsId: string): Via {
    const board = this.opening || this.state.dash, d = this.conf.dashboards[board];
    return { ...(d && usedSets(!this.drafting && this.conf.published[board] || d).includes(dsId) && { board }), ...(this.state.mine && { mine: true }) };
  }
  private maxAge() { return this.fresh && { maxAge: Math.max(this.fresh.floor, Date.now() - this.fresh.at) }; }
  /** 载入数据集的日期范围（打开看板前需要） */
  prepare(dsId: string): Promise<void> {
    this.dataset(dsId);
    if (this.dates[dsId] && !this.dates[dsId].error && !this.stale.has(dsId)) return Promise.resolve();
    let p = this.dateReq.get(dsId);
    if (!p) {
      p = this.source.dateRange(dsId, this.via(dsId)).then(
        r => { this.dates[dsId] = r; this.stale.delete(dsId); },
        e => { const m = (e as Error).message, t = this.dataset(dsId).title; throw new BIError(m.includes(t) ? m : `数据集「${t}」取不到日期范围：${m}`, (e as BIError).status); }
      ).finally(() => { if (this.dateReq.get(dsId) === p) this.dateReq.delete(dsId); });
      this.dateReq.set(dsId, p);
    }
    return p;
  }
  /** 准备看板用到的全部数据集。某个数据集取不到日期（没权限、表不存在）时不挡住整个看板，出错的组件自己显示原因 */
  async ready(d: Dashboard = this.board()) {
    await Promise.all([...new Set([d.dataset, ...d.widgets.map(w => w.dataset ?? d.dataset)])].map(id => this.prepare(id).catch(e => {
      const t = addDays(iso(new Date()), -1);
      this.dates[id] = { from: addYears(t, -1), to: t, error: (e as Error).message };
    })));
  }
  /** 数据集改过后，丢掉它的日期范围和取值缓存 */
  forget(dsId: string) {
    this.stale.add(dsId); this.dateReq.delete(dsId);
    for (const k of this.valueReq.keys()) if (k.startsWith(dsId + '\u0001')) { this.valueReq.delete(k); this.valueMap.delete(k); }
  }
  /** 重新读取数据日期（刷新时）：跑出新的一天后，“本年”“最近 7 天”等快捷区间跟着往后走 */
  async reloadDates() {
    if (!this.hasBoard()) return;
    Object.keys(this.dates).forEach(id => this.stale.add(id));
    this.valueReq.clear(); this.valueMap.clear();
    await this.ready();
    const s = this.state;
    if (s.range.preset) s.range = this.presetRange(s.range.preset);
    for (const [k, r] of Object.entries(s.ranges)) if (r.preset) s.ranges[k] = this.presetRange(r.preset);
  }

  /** 维度取值：优先用数据集里声明的固定取值，否则向取数层查询并缓存。within：只要这些条件下有的取值 */
  values(field: string, dsId = this.board().dataset, within?: Filter[]): Promise<string[]> {
    const ds = this.dataset(dsId), d = ds.dims[field];
    if (!d) return isTime(field) ? Promise.resolve([]) : Promise.reject(new BIError(`数据集 ${ds.title} 没有维度 ${field}。可用：${list(Object.keys(ds.dims))}`));
    if (d.values && !within) return Promise.resolve(d.values.slice());
    const via = this.via(dsId), key = `${dsId}\u0001${field}${within ? '\u0001' + JSON.stringify(within) : ''}`;
    let p = this.valueReq.get(key);
    if (!p) {
      p = this.source.values(dsId, field, within, via).then(v => { if (d.values) v = d.values.filter(x => v.includes(x)); this.valueMap.set(key, v); return v; }, e => { this.valueReq.delete(key); throw e; });
      this.valueReq.set(key, p);
    }
    return p.then(v => v.slice());
  }
  /** 树形筛选的节点：各级取值的组合 */
  tree(levels: string[], dsId = this.board().dataset): Promise<string[][]> {
    return this.source.tree ? this.source.tree(dsId, levels, this.via(dsId)) : this.source.query({ dataset: dsId, dims: levels, measures: [Object.keys(this.dataset(dsId).measures).find(k => !derived(this.dataset(dsId).measures[k]))!], range: this.presetRange('last365', dsId), filters: [], limit: 5000, ...this.via(dsId) }).then(r => r.rows.map(x => levels.map(l => String(x[l]))));
  }
  /** 已知的取值（不发请求），颜色映射等同步场景使用 */
  knownValues(field: string, dsId = this.board().dataset): string[] | undefined {
    return this.conf.datasets[dsId]?.dims[field]?.values ?? this.valueMap.get(`${dsId}\u0001${field}`);
  }

  /** 组件实际生效的条件：看板和页签的控件（按作用范围、字段对应关系）+ 组件自己的 + 其他组件的联动 + 自身下钻 */
  conditions(w: WidgetDef): Conditions {
    const s = this.state, d = this.board(), ds = this.dsOf(w), all = this.allControls(), skipped: string[] = [], filters: Filter[] = [], having: Filter[] = [];
    const add = (f: Filter) => { if (!isActive(f)) return; const { control: _c, ...x } = f; Object.hasOwn(ds.measures, x.field) && !Object.hasOwn(ds.dims, x.field) ? having.push(x) : filters.push(x); };
    for (const f of s.filters) {
      if (!isActive(f)) continue;
      const c = f.control ? all.find(x => x.id === f.control) : undefined;
      if (c && !inScope(c, w)) continue;
      const x = mapFilter(d, this.conf.datasets, f, d.dataset, ds.id, c, all);
      x ? add(x) : skipped.push(c ? this.controlLabel(c) : this.label(f.field));
    }
    (w.filters ?? []).forEach(add);
    if (s.link && s.link.widget !== w.id) {
      const from = this.dsOf(d.widgets.find(x => x.id === s.link!.widget)).id;
      for (const f of s.link.filters) { const k = mapField(d, this.conf.datasets, f.field, from, ds.id, undefined, all); k ? add({ ...f, field: k }) : skipped.push(this.label(f.field, this.dataset(from))); }
    }
    this.vs(w.id).drill.forEach(add);
    // 指标的数值范围按组件的分组筛；没有类别维度的组件（指标卡、趋势图）没法按它筛
    const lv = w.drill ? w.drill[this.vs(w.id).drill.length] : undefined, by = (lv ? [lv] : w.dims ?? []).filter(k => !isTime(k));
    if (having.length && !by.length && w.type !== 'detail') having.splice(0).forEach(f => skipped.push(this.label(f.field, ds)));
    const picked = this.pickedRange(w), recent = this.recentOf(w, picked);
    return { range: recent ?? picked, ...(recent && { recent: true }), filters, having: having.length ? { by: by.length ? by : Object.keys(ds.dims).slice(0, 1), filters: having } : null, skipped: [...new Set(skipped)] };
  }
  filtersFor(w: WidgetDef): Filter[] { return this.conditions(w).filters; }
  /** 组件实际的时间范围：组件自己的 → 管着它的日期控件 → 看板的日期；点了某一段时间联动时取交集；截到最近一个跑完的数据日 */
  rangeFor(w: WidgetDef): Range { const r = this.pickedRange(w); return this.recentOf(w, r) ?? r; }
  /** 只选了一天（按月的表只选了一个月）时，走势图改看到这天为止的 30 天（12 个月）；能按小时看的表照样看当天 */
  private recentOf(w: WidgetDef, r: Range, any = !!this.types[w.type]?.recent && !w.range): Range | null {
    const ds = this.dsOf(w);
    if (!any) return null;
    if (ds.timeGrain === 'month') return r.from.slice(0, 7) === r.to.slice(0, 7) ? { from: addMonths(`${r.to.slice(0, 7)}-01`, -11), to: r.to } : null;
    return r.from === r.to && !grainsOf(ds).includes('hour') ? { from: addDays(r.to, -29), to: r.to } : null;
  }
  private pickedRange(w: WidgetDef): Range {
    const ds = this.dsOf(w), info = this.dates[ds.id], own = w.range;
    let r: Range;
    if (own) r = 'preset' in own ? this.presetRange(own.preset, ds.id) : { ...own };
    else {
      const cs = this.allControls().filter(c => c.kind === 'date' && inScope(c, w) && c.map?.[ds.id] !== null), c = cs.find(x => x.tab != null) ?? cs[0], main = this.mainDate();
      r = c ? this.rangeOf(c) : main ? this.defaultRange(undefined, ds.id) : this.state.range;
    }
    const l = this.state.link;
    if (l?.range && l.widget !== w.id && !own) { const from = l.range.from > r.from ? l.range.from : r.from, to = l.range.to < r.to ? l.range.to : r.to; if (from <= to) r = { from, to }; }
    if (info && r.to > info.to && r.from <= info.to) r = { ...r, to: info.to };
    return r;
  }
  /** 现在的时间范围画得出走势（至少两个点）的粒度。都画不出时给全部 */
  grainsFor(w: WidgetDef): Grain[] {
    const r = this.rangeFor(w), all = grainsOf(this.dsOf(w)), fit = all.filter(g => periods(r, g, 2).length > 1);
    return fit.length ? fit : all;
  }
  /** 选的粒度在这个时间范围里只剩一个点时，换成自动的 */
  grainOf(w: WidgetDef): Grain {
    const n = spanDays(this.rangeFor(w)), ok = this.grainsFor(w), want = this.vs(w.id).grain ?? w.grain, g = want && ok.includes(want) ? want : (n <= 1 && ok.includes('hour') ? 'hour' : n <= 45 ? 'day' : n <= 180 ? 'week' : n <= 1500 ? 'month' : 'year');
    return ok.includes(g) ? g : ok[0];
  }
  /** 环比（紧挨着的上一段，天数相同）或同比（去年同期）的区间；数据里没有时返回 null */
  shifted(kind: 'pop' | 'yoy', r = this.state.range, dsId = this.board().dataset): Range | null {
    const n = spanDays(r);
    // 从月初、季初、年初开始的区间，和上一个月、季、年同样的天数比，不和“前 N 天”比
    const m = r.preset === 'month' || r.preset === 'quarter' || r.preset === 'year' ? presetRange(({ month: 'lastMonth', quarter: 'lastQuarter', year: 'lastYear' } as const)[r.preset], r.to) : null;
    const s = kind === 'yoy' ? { from: addYears(r.from, -1), to: addYears(r.to, -1) } : m ? { from: m.from, to: [addDays(m.from, n - 1), m.to].sort()[0] } : { from: addDays(r.from, -n), to: addDays(r.from, -1) };
    return s.from < this.dataRange(dsId).from ? null : s;
  }
  private lastDays = new Map<string, Promise<string | undefined>>();
  /** 实际拿来对比的区间。只看一天时，周一的前一天、去年的今天可能是周末或节假日，没有数据：换成那之前最近一个有数据的日子（最多往前找 14 天） */
  private async against(kind: 'pop' | 'yoy', r: Range, dsId: string): Promise<Range | null> {
    const s = this.shifted(kind, r, dsId), ds = this.dataset(dsId), m = Object.keys(ds.measures).find(k => additive(ds.measures[k])) ?? Object.keys(ds.measures).find(k => !derived(ds.measures[k]));
    if (!s || !m || r.from !== r.to || !grainsOf(ds).includes('day')) return s;
    const key = [dsId, s.to, this.state.nonce].join('\u0001');
    let day = this.lastDays.get(key);
    if (!day) {
      if (this.lastDays.size > 200) this.lastDays.clear();
      this.lastDays.set(key, day = this.source.query({ dataset: dsId, dims: ['day'], measures: [m], range: { from: addDays(s.to, -14), to: s.to }, filters: [], ...this.via(dsId), ...this.maxAge() }).then(x => x.rows.map(y => y.day as string).sort().at(-1), () => { this.lastDays.delete(key); return undefined; }));
    }
    const d = await day;
    return d ? { from: d, to: d } : s;
  }
  /** 比率和公式指标要用的基础指标一起查，汇总时才能重新计算 */
  expand(measures: string[], ds = this.dataset()) { return expandMeasures(ds, measures); }
  sumRows(rows: Row[], ds = this.dataset()): Row { return sumRows(ds, rows); }

  /** 取组件数据。def 可以是还没保存的草稿（编辑器预览用）；signal 取消时停掉还在跑的查询 */
  async widgetData(def: WidgetDef, signal?: AbortSignal) {
    const w = this.eff(def), t = this.types[w.type] ?? fail(`未注册的组件类型 ${w.type}`), ds = this.dsOf(w), { range, filters, having } = this.conditions(w), names = w.style?.names ?? {};
    if (!t.still && this.dates[ds.id]?.error) fail(this.dates[ds.id].error!);
    const label = (k: string) => names[k] ?? this.label(k, ds);
    const ctx: DataCtx = {
      engine: this, w, st: this.vs(w.id), ds, signal, range, filters, having, m: w.measures ?? [], last: this.dates[ds.id]?.to ?? range.to, until: ds.realtime && range.from === range.to && this.dates[ds.id]?.time?.slice(0, 10) === range.to ? this.dates[ds.id].time!.slice(11) : undefined,
      q: async s => {
        const ask = s.measures ?? [...(w.measures ?? []), ...(w.tips ?? [])], h = s.having === undefined ? having : s.having;
        // 公式指标由查回来的基础指标算，不在 SQL 里重复算；只有按它排序取前 N 时才放进 SQL
        const all = expandMeasures(ds, ask), sent = all.filter(k => !derived(ds.measures[k]) || s.sort?.key === k);
        const r = await this.source.query({ dataset: ds.id, dims: s.dims ?? [], measures: sent, range: s.range ?? range, filters: s.filters ?? filters, ...(h && { having: h }), ...(s.until && { until: s.until }), ...(w.time && { time: w.time }), sort: s.sort, limit: s.limit, ...this.via(ds.id), widget: w.id, ...this.maxAge() }, signal);
        if (sent.length < all.length) r.rows.forEach(x => fillDerived(ds, x));
        return r;
      },
      shifted: k => this.against(k, range, ds.id),
      recent: this.recentOf(w, range, true),
      grain: () => this.grainOf(w),
      dcol: k => ({ key: k, label: label(k) }),
      mcol: k => ({ key: k, label: label(k), m: k, ref: k }),
      tcols: () => (w.tips ?? []).map(k => ({ key: k, label: label(k), m: k, ref: k, tip: true })),
      sum: rows => sumRows(ds, rows),
      out: (cols, rows, results, extra) => ({ cols, rows, sql: results.filter(Boolean).map(r => r!.sql ?? '').filter(Boolean).join('\n\n'), ...extra })
    };
    return t.data(ctx);
  }
  /**
   * 明细行：点数字看明细、AI 查明细共用。给了 widget 时在它当前的条件上再加 filters、range（点中的那一格）。
   * 字段默认用数据集的 detail 设置，没有设置时取日期、前几个维度和普通指标。
   */
  async detailRows(o: { widget?: string; dataset?: string; filters?: Filter[]; range?: Range; fields?: string[]; sort?: SortSpec; offset?: number; limit?: number }): Promise<WidgetData> {
    const w = o.widget ? this.eff(this.widget(o.widget)) : null, ds = w ? this.dsOf(w) : this.dataset(o.dataset), c = w ? this.conditions(w) : null, plain = Object.keys(ds.measures).filter(k => !derived(ds.measures[k]));
    const fields = o.fields ?? ds.detail ?? [ds.timeField ? 'minute' : 'day', ...Object.keys(ds.dims).slice(0, 8), ...[...new Set([...(w ? expandMeasures(ds, w.measures ?? []) : []), ...plain])].filter(k => plain.includes(k)).slice(0, 6)];
    const dims = fields.filter(k => Object.hasOwn(dimsOf(ds), k)), measures = fields.filter(k => plain.includes(k)), bad = fields.filter(k => !dims.includes(k) && !measures.includes(k));
    if (bad.length) fail(`明细里不能用 ${bad.join('、')}。可用：${list([...Object.keys(dimsOf(ds)), ...plain])}`);
    if (o.sort && !fields.includes(o.sort.key)) fail(`只能按显示的字段排序：${fields.join('、')}`);
    // 点中的时间段和组件的时间范围取交集
    const base = c?.range ?? (this.hasBoard() && ds.id === this.board().dataset ? this.state.range : this.presetRange(this.settings.defaultRange, ds.id)), r = o.range;
    const range = r ? { from: !c || r.from > base.from ? r.from : base.from, to: !c || r.to < base.to ? r.to : base.to } : base;
    if (range.from > range.to) fail('点中的时间不在当前时间范围里');
    const res = await this.source.detail({ dataset: ds.id, dims, measures, range, filters: [...(c?.filters ?? []), ...(o.filters ?? [])], ...(c?.having && { having: c.having }), sort: o.sort, offset: o.offset ?? 0, limit: o.limit ?? 20, ...this.via(ds.id), widget: o.widget });
    const key = ds.rowKey && !dims.includes(ds.rowKey.field) ? [{ key: ds.rowKey.field, label: ds.rowKey.label }] : [];
    return { cols: [...key, ...dims.map(k => ({ key: k, label: this.label(k, ds) })), ...measures.map(k => ({ key: k, label: this.label(k, ds), m: k, ref: k }))], rows: res.rows, sql: res.sql ?? '', total: res.total, paged: true };
  }
  /** 决定组件是否需要重新取数：相关条件不变就复用结果 */
  requestKey(def: WidgetDef) {
    // 样式、位置只影响显示，改它们不重新取数；改显示名要重新生成列名
    const { style: st, x: _x, y: _y, w: _w, h: _h, title: _t, tab: _tab, ...w } = this.eff(def), { hidden: _hd, open: _o, ...v } = this.vs(def.id);
    return JSON.stringify([w, st?.names, this.conditions(this.eff(def)), v, this.state.nonce, this.dataset(this.dsOf(w).id), this.state.mine]);
  }

  // ———————————————————— 格式化 ————————————————————

  fmt(v: number | null | undefined, m: string, d?: number, ds = this.dataset()) { return ds.measures[m]?.format === 'percent' ? pct(v) : num(v, d); }
  /** 精确值，用于明细表 */
  exact(v: number | null | undefined, m: string, ds = this.dataset()) {
    if (v == null) return '--';
    const def = ds.measures[m], d = def?.decimals ?? 2;
    return def?.format === 'percent' ? pct(v, 2) : v.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  /** 组件的数值格式化：套用 style.formats，没有覆盖时与 fmt / exact 一致 */
  formatter(w?: WidgetDef): Fmt {
    const ds = this.dsOf(w), fs = w?.style?.formats ?? {};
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
      if (!f) return mode === 'exact' ? this.exact(v, m, ds) : mode === 'short' ? short(v) : num(v, 2);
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
  cell(c: Col, v: unknown, r: Row, f: Fmt = this.formatter(), ds = this.dataset()): string {
    if (c.rank) return v == null ? '--' : String(v);
    const dm = c.m ?? (c.self ? r.m : undefined);
    if (c.diff) return v == null || !isFinite(v as number) ? '--' : dm && ds.measures[dm]?.format === 'percent' ? `${((v as number) * 100).toFixed(1)}pp` : pct(v as number);
    if (c.pct) return pct(v as number);
    if (c.self) return f(v as number, r.m);
    if (c.m) return f(v as number, c.m);
    return v == null ? '' : String(v);
  }

  // ———————————————————— 校验 ————————————————————

  /** 校验组件定义并做少量规整（如 w 取整）。错误信息会列出可用值，便于 AI 自我修正 */
  checkWidget(w: WidgetDef, conf = this.conf, dsId = this.board().dataset): WidgetDef { return checkWidget(w, { types: this.types, conf }, dsId); }
  checkConfig(conf = this.conf) { checkConfig(conf, this.types); }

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
  /** 校验条件并规整。取值要存在；文字包含、数值范围、树形按各自的规则 */
  async checkFilters(fs: Filter[], dsId = this.board().dataset): Promise<Filter[]> {
    const ds = this.dataset(dsId), out: Filter[] = [];
    for (const f of fs) {
      const op = f.op ?? 'in', ctl = f.control ? { control: f.control } : {};
      if (!isActive({ ...f, values: f.values ?? [] })) { if (op !== 'tree' && !Object.hasOwn(ds.dims, f.field) && !Object.hasOwn(ds.measures, f.field)) fail(`没有维度 ${f.field}。可用：${list(Object.keys(ds.dims))}`); continue; }
      if (op === 'in' || op === 'not') {
        if (!Object.hasOwn(ds.dims, f.field)) fail(Object.hasOwn(ds.measures, f.field) ? `${ds.measures[f.field].label}是指标，只能按数值范围筛选（op: "range"，min、max）` : `没有维度 ${f.field}。可用：${list(Object.keys(ds.dims))}`);
        const all = await this.values(f.field, dsId), bad = f.values.filter(v => !all.includes(v));
        // 取值太多时下拉只列出一部分，不能据此说取值不存在
        if (bad.length && all.length < 2000) fail(`${ds.dims[f.field].label}没有取值 ${bad.join('、')}。可用：${list(all)}`);
        out.push({ field: f.field, values: [...new Set(f.values.map(String))], ...(op === 'not' && { op }), ...ctl });
      } else {
        const x: Filter = { ...clone(f), values: f.values ?? [] };
        checkFilterDef(x, ds, '查询条件', true);
        out.push(op === 'tree' ? { ...x, field: x.levels![0] } : x);
      }
    }
    return out;
  }

  // ———————————————————— 状态变更（只给命令用） ————————————————————

  /** 打开看板，清掉联动、组件查看状态和弹窗，套用看板的默认条件。同一个数据集之间切换时保留时间和筛选；从实时看板出来时不带走“今天”。调用前要 await prepare */
  open(id: string, tab?: string) {
    const s = this.state, prev = s.dash && this.conf.dashboards[s.dash]?.dataset, same = id === s.dash;
    s.dash = id;
    this.unseen = '';
    const d = this.board(id), ds = this.dataset(d.dataset), all = this.allControls(), main = this.mainDate(), daily = !!prev && !!this.conf.datasets[prev]?.realtime;
    Object.assign(s, { tab: tab ?? (same ? s.tab : '') , ranges: {}, link: null, widgets: {}, dialog: null, selected: [] });
    if (tab && !d.tabs?.some(t => t.id === tab)) fail(`看板「${d.title}」没有页签 ${tab}。可用：${(d.tabs ?? []).map(t => `${t.id}（${t.title}）`).join('、') || '（没有页签）'}`);
    s.tab = this.tab() ?? '';
    if (prev !== d.dataset || !s.range.from || main?.default?.preset) {
      s.filters = s.filters.filter(f => f.op !== 'tree' && Object.hasOwn(ds.dims, f.field));
      const r = s.range;
      try { s.range = main?.default?.preset || !r.from || ds.realtime || daily ? this.defaultRange(main) : r.preset ? this.presetRange(r.preset) : this.checkRange(r); }
      catch { s.range = this.defaultRange(main); }
    }
    // 上一个看板的控件条件：这个看板有同字段的控件就接上，没有就变成临时条件；再补上这个看板的默认条件
    s.filters = s.filters.map(({ control: _c, ...f }) => { const c = all.find(x => x.tab == null && x.field === f.field && x.kind !== 'date'); return c ? { ...f, control: c.id } : f; });
    this.applyDefaults();
  }
  /** 设置日期条件：control 不填时为看板的主日期；看板没有主日期时为当前页签的日期控件 */
  setRange(r: Range, control?: string) {
    const main = this.mainDate(), c = control ? this.control(control) : main ?? this.controls(this.tab()).find(x => x.kind === 'date');
    if (c && c.id !== main?.id) this.state.ranges[c.id] = r; else this.state.range = r;
  }
  /**
   * 设置筛选条件。asked 是提到的条件（空的表示清除），ok 是校验过、有内容的条件。
   * 没写 control 的自动对应到同字段的查询控件，界面上的控件和 AI 设的条件是同一个；没有对应控件的作为临时条件。
   */
  setFilters(asked: Filter[], ok: Filter[], replace = false) {
    const s = this.state, key = (f: Filter) => f.control ?? `\u0001${f.field}`, on = [...this.controls(this.tab()), ...this.controls(null)].filter(c => c.kind !== 'date');
    const bind = (f: Filter): Filter => {
      const op = f.op ?? 'in', c = f.control ? on.find(x => x.id === f.control) : on.find(x => (x.field === f.field && (x.kind === 'select' ? op === 'in' : x.kind === 'number' ? op === 'range' : x.kind === 'text' && op === 'contains')) || (x.kind === 'tree' && x.levels![0] === f.field && (op === 'tree' || op === 'in')));
      if (!c) return f;
      return c.kind === 'tree' && op === 'in' ? { field: f.field, values: [], op: 'tree', levels: c.levels, paths: (f.values ?? []).map(v => [v]), control: c.id } : { ...f, control: c.id };
    };
    // 只说清除某个字段时，不管原来是哪种方式都清掉；指明了控件就只清这一个，同字段的另一个控件（如页签自己的）不受影响
    const gone = new Set(asked.flatMap(f => (isActive({ ...f, values: f.values ?? [] }) ? [key(bind(f))] : f.control ? [f.control] : [`\u0001${f.field}`, ...on.filter(c => c.field === f.field || c.levels?.[0] === f.field).map(c => c.id)])));
    s.filters = [...(replace ? [] : s.filters.filter(f => !gone.has(key(f)))), ...ok.map(bind)];
  }
  /** 级联：上级条件变了以后，去掉下级控件里已经选不到的取值。先处理上级，再处理下级 */
  async trimChildren() {
    const all = this.allControls(), depth = (c: PlacedControl, n = 0): number => { const p = n < 12 && c.parent ? all.find(x => x.id === c.parent) : undefined; return p ? depth(p, n + 1) : n; };
    for (const c of all.filter(x => x.parent && x.kind === 'select').sort((a, b) => depth(a) - depth(b))) {
      const f = this.state.filters.find(x => x.control === c.id);
      if (!f || (f.op ?? 'in') !== 'in') continue;
      const ok = await this.controlValues(c).catch(() => null), left = ok ? f.values.filter(v => ok.includes(v)) : f.values;
      if (left.length < f.values.length) this.state.filters = left.length ? this.state.filters.map(x => (x === f ? { ...f, values: left } : x)) : this.state.filters.filter(x => x !== f);
    }
  }
  /** 回到看板的默认条件 */
  resetQuery() {
    Object.assign(this.state, { range: this.defaultRange(this.mainDate()), ranges: {}, filters: [], link: null, widgets: {} });
    this.applyDefaults();
  }
  /** 记录打开、导出，服务端写进审计 */
  track(e: TrackEvent) { this.store.track?.(e); }
  /** 改了日期控件的默认区间：现在就按新的默认显示 */
  resetRange(id: string) { const c = this.control(id); this.setRange(this.defaultRange(c), c.id); }
  /** 控件设置了默认取值、现在又没有条件时，套用默认取值 */
  applyDefaults() {
    for (const c of this.allControls()) {
      const v = c.default;
      if (!v || c.kind === 'date' || this.state.filters.some(f => f.control === c.id)) continue;
      const f: Filter | null = c.kind === 'number' ? (v.min != null || v.max != null ? { field: c.field!, values: [], op: 'range', min: v.min, max: v.max } : null)
        : !v.values?.length ? null : c.kind === 'tree' ? { field: c.levels![0], values: [], op: 'tree', levels: c.levels, paths: v.values.map(x => x.split('/')) } : { field: c.field!, values: v.values, ...(c.kind === 'text' && { op: 'contains' as const }) };
      if (f) this.state.filters.push({ ...f, control: c.id });
    }
  }
  /** 看板显示到页面上时调用。启动时自动打开的看板，这时才记一次打开：页面停在空间设置、链接打不开时，人并没有看到它 */
  shown() { if (this.unseen) { this.unseen = ''; this.track({ type: 'open', board: this.state.dash }); } }
  async openBoard(id: string, tab?: string) { await this.enter(id); this.open(id, tab); this.track({ type: 'open', board: id }); }
  /** 打开前的准备：取到用到的数据集的日期范围 */
  async enter(id: string) {
    const d = this.board(id);
    this.opening = id;
    try { await this.ready(d); } finally { this.opening = ''; }
  }
  /** 超管切换预览范围：全部数据，或按自己的权限。之前缓存的日期和取值不能再用 */
  async setMine(mine: boolean) {
    if (mine === this.state.mine) return;
    this.state.mine = mine;
    this.state.nonce++;
    this.dateReq.clear();
    await this.reloadDates();
  }
  /** 当前看板被删掉（撤销、别人删除）时换到第一个看板 */
  async ensureOpen() {
    if (this.hasBoard()) return;
    const id = this.firstDashboard();
    if (id) await this.openBoard(id);
    else Object.assign(this.state, { dash: '', tab: '', link: null, widgets: {}, dialog: null, back: null, selected: [] });
  }

  /** 修改配置的唯一入口：改副本 → 校验通过后生效、记撤销、后台保存 */
  edit<T>(fn: (c: BIConfig) => T): T {
    const next = clone(this.conf), out = fn(next), keys = changedKeys(this.conf, next);
    if (!keys.length) return out;
    this.allow(next, keys);
    const meta = this.current ?? { by: 'user', command: 'edit', text: '修改配置' };
    this.pushUndo(this.undoStack, { text: meta.text, docs: Object.fromEntries(keys.map(k => [k, { before: docOf(this.conf, k), after: docOf(next, k) }])) });
    this.redoStack.length = 0;
    this.conf = next;
    this.edits++;
    // 改了看板内容就进入编辑模式：改的是草稿，看的也要是草稿
    if (!this.draft && keys.some(k => k.startsWith('dashboard:') && docOf(next, k))) this.state.layout.edit = true;
    this.settle();
    this.queueSave(meta);
    return out;
  }
  /** 保存前的检查：能不能这样改（和服务端同一段判断），内容对不对。刚改成“大家看一样的”的，写上是谁改的 */
  private allow(next: BIConfig, keys: DocKey[]) {
    for (const k of keys) if (k.startsWith('dataset:')) { const id = k.slice(8), d = next.datasets[id]; if (d?.view === 'same' && this.conf.datasets[id]?.view !== 'same') Object.assign(d, { viewBy: this.user.name, viewAt: iso(new Date()) }); }
    checkRights({ before: this.conf, after: next, keys, user: this.user, role: this.role, admin: this.canAdmin, creator: k => this.creator(k) });
    this.checkConfig(next);
  }
  /** 把 fn 里的几次修改合成一条撤销记录：一次撤销全部退回 */
  async asOne<T>(text: string, fn: () => Promise<T>): Promise<T> {
    const top = this.undoStack.at(-1);
    try { return await fn(); }
    finally {
      const steps = this.undoStack.splice(top ? this.undoStack.lastIndexOf(top) + 1 : 0), docs: Patch['docs'] = {};
      for (const s of steps) for (const [k, d] of Object.entries(s.docs)) docs[k] = { before: k in docs ? docs[k].before : d.before, after: d.after };
      if (steps.length) this.pushUndo(this.undoStack, { text, docs });
    }
  }
  /** 配置变化后，去掉已经不存在的选中组件、弹窗、页签 */
  private settle() {
    const s = this.state;
    if (!this.hasBoard()) return;
    const ids = new Set(this.board().widgets.map(w => w.id));
    s.selected = s.selected.filter(id => ids.has(id));
    if (s.dialog && !ids.has(s.dialog.widget)) s.dialog = null;
    if (s.link && !ids.has(s.link.widget)) s.link = null;
    s.tab = this.tab() ?? '';
  }
  /** 撤销 / 重做：把涉及的文档换回另一边的内容，整体校验后生效 */
  travel(back: boolean): Patch | null {
    const from = back ? this.undoStack : this.redoStack, to = back ? this.redoStack : this.undoStack, p = from.at(-1);
    if (!p) return null;
    const next = clone(this.conf);
    for (const [k, d] of Object.entries(p.docs)) putDoc(next, k, back ? d.before : d.after);
    try { this.allow(next, Object.keys(p.docs)); }
    catch (e) { fail(`无法${back ? '撤销' : '重做'}「${p.text}」：${(e as Error).message}`); }
    from.pop();
    this.pushUndo(to, p);
    this.conf = next;
    this.settle();
    this.queueSave({ ...(this.current ?? { by: 'user', command: back ? 'undo' : 'redo' }), text: `${back ? '撤销' : '重做'}：${p.text}` });
    return p;
  }
  /** 直接写入文档（恢复历史版本、快照用）。走 edit，所以可以撤销 */
  putDocs(docs: Record<DocKey, unknown | null>, then?: (c: BIConfig) => void) {
    this.edit(c => { for (const [k, v] of Object.entries(docs)) putDoc(c, k, v); then?.(c); });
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
  /** 等修改存进配置库，没存进去时报原因。mine：刚才那次修改被服务端拒绝的话也报 */
  async stored(mine = false) {
    await this.whenSaved();
    if (this.dirty()) fail(`还有修改没有保存成功，请稍后再试${this.saveError ? `：${this.saveError}` : ''}`);
    if (mine && this.refused) fail(this.refused);
  }
  /** 立即重试保存（界面上的“重试”按钮） */
  retrySave() { clearTimeout(this.retry); return this.flush(); }

  private queueSave(meta: CommitMeta) {
    this.refused = '';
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
    for (let behind = false; ;) {
      const changes = this.pendingChanges();
      // 保存时发现中间还有别人的提交：存完再同步过来
      if (!changes.length) { this.pendingMeta = []; this.setSave('idle'); if (behind) void this.sync(); return; }
      const metas = this.pendingMeta.splice(0), last = metas.at(-1) ?? { by: 'user', command: 'edit', text: '修改配置' };
      const meta: CommitMeta = { by: last.by, command: [...new Set(metas.map(m => m.command))].join(',') || last.command, text: metas.map(m => m.text).join('；').slice(0, 500) || last.text };
      this.setSave('saving');
      try {
        const r = await this.store.commit(changes, meta);
        for (const c of changes) {
          const k = docKey(c.kind, c.id);
          c.body == null ? this.saved.delete(k) : this.saved.set(k, JSON.stringify(c.body));
        }
        // 目录和别人的改动合过：手里的还是合之前的，版本号也留在之前，同步时才知道它变了
        const saved = { ...r.meta };
        if (r.merged) delete saved[MENU_KEY];
        Object.assign(this.meta, saved);
        if (r.merged || r.revision > this.revision + 1) behind = true;
        if (!behind) this.revision = Math.max(this.revision, r.revision);
      } catch (err) {
        this.pendingMeta.unshift(...metas);
        // 没有权限、内容不合规：再试也存不进去，和冲突一样回到服务端的内容，不然后面的修改全都跟着存不了
        if (err instanceof ConflictError || [400, 403, 413, 422].includes((err as BIError).status ?? 0)) return this.onConflict(err as Error);
        const msg = (err as Error).message;
        this.setSave('error', msg);
        this.emit('error', `保存失败：${msg}。修改暂时只在本页有效，稍后自动重试`);
        clearTimeout(this.retry);
        this.retry = setTimeout(() => { void this.flush(); }, 15_000);
        return;
      }
    }
  }
  /** 冲突（别人先改了同一个文档）或服务端不接受：载入最新配置，放弃本地未保存的改动，并说明原因 */
  private async onConflict(err: Error) {
    this.refused = err.message;
    const lost = this.pendingMeta.map(m => m.text).join('；');
    this.pendingMeta = [];
    try {
      const snap = await this.store.load();
      this.adopt(snap);
    } catch (e) { this.setSave('error', (e as Error).message); return; }
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    await this.ensureOpen().catch(() => {});
    const who = err instanceof ConflictError ? err.docs.map(d => `${docTitle(d.key, docOf(this.conf, d.key))}（${d.by} ${d.at.slice(5, 16).replace('T', ' ')}）`).join('、') : '';
    this.setSave('idle');
    this.emit('page');
    this.emit('error', who ? `${who}刚被别人修改过，已载入最新内容。你的这次修改没有保存：${lost || err.message}` : `这次修改没有保存，已恢复成保存过的内容${lost ? `（${lost}）` : ''}：${err.message}`);
  }
  /** 用配置库的快照替换本地配置 */
  private adopt(snap: ConfigSnapshot) {
    this.conf = clone(snap.config);
    this.conf.datasets ??= {};
    this.conf.published ??= {};
    this.meta = { ...snap.meta };
    this.revision = snap.revision;
    this.space = snap.space ?? 'main';
    this.canAdmin = this.asAdmin ?? snap.admin ?? !this.conf.space;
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
    const dash = this.state.dash, open = this.conf.dashboards[dash], before = open?.widgets ?? [];
    this.adopt(snap);
    // 涉及这些文档的撤销记录作废：撤销它们会覆盖别人的修改
    for (const st of [this.undoStack, this.redoStack]) for (let i = st.length - 1; i >= 0; i--) if (Object.keys(st[i].docs).some(k => keys.has(k))) st.splice(i, 1);
    for (const k of keys) if (k.startsWith('dataset:')) this.forget(k.slice(8));
    if (this.hasBoard()) await this.ready(this.board()).catch(() => {});
    await this.ensureOpen().catch(() => {});
    this.settle();
    // 谁改的（人还是 AI 代谁改的），以及当前看板上新增或改动了哪些组件，界面据此提示和高亮
    const by = [...new Set([...keys].map(k => this.meta[k] && (this.meta[k].actor === 'ai' ? `AI（${this.meta[k].by}）` : this.meta[k].by)).filter(Boolean))];
    const old = new Map(before.map(w => [w.id, JSON.stringify(w)]));
    const widgets = this.drafting && keys.has(`dashboard:${dash}`) && dash === this.state.dash ? (this.conf.dashboards[dash]?.widgets ?? []).filter(w => old.get(w.id) !== JSON.stringify(w)).map(w => w.id) : [];
    // 正在看的看板被删了：单独说明，其他被删的不用提
    const gone = open && !this.conf.dashboards[dash] ? open.title : undefined;
    this.emit('synced', { keys: [...keys].filter(k => docOf(this.conf, k) != null), by, widgets, gone });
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
      const no = this.refuse(c);
      if (no) throw new BIError(no, 403);
      if (c.board !== false && !this.hasBoard()) fail('还没有看板，请先用 create_folder 建目录、create_dashboard 新建看板');
      this.current = { by, command: name, text: entry.text };
      const edits = this.edits;
      let r: any;
      try { r = await c.run(args, this); } finally { this.current = null; }
      // 改动后看板可能用上了新的数据集，先取到它的日期范围再重画
      if (this.edits !== edits && this.hasBoard()) await this.ready();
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
  /** 这个命令他不能用的原因。能不能改某个看板、某个数据集在保存时再判断 */
  private refuse(c: CommandDef): string {
    const who = c.who ?? (c.kind === 'edit' ? 'member' : 'anyone');
    if (who === 'admin' && !this.canAdmin) return `平台管理员才能${c.title}`;
    if (who === 'owner' && !this.isOwner) return `${ownersText(this.conf.space)}才能${c.title}`;
    if (who === 'member' && !this.canEdit) return `空间的成员才能${c.title}`;
    return '';
  }
  describe(name: string, args: Record<string, any> = {}) {
    const c = this.commands[name];
    let d = '';
    try { d = c?.say?.(args, this) ?? ''; } catch { /* 参数不完整时只显示命令名 */ }
    return (c ? c.title : name) + (d ? `：${d}` : '');
  }
  /** 标准工具定义（name / description / inputSchema），可直接用于函数调用或 MCP Server。headless 为 true 时去掉只在界面上有意义的命令 */
  tools(o: { headless?: boolean } = {}): Tool[] {
    // 无界面时去掉只对界面有意义的命令；不能用的命令不给，AI 不会白白尝试
    return Object.entries(this.commands).filter(([, c]) => !(o.headless && c.ui) && !this.refuse(c)).map(([name, c]) => ({ name, title: c.title, description: c.desc, inputSchema: compact(c.params), level: levelOf(c), ...(c.rare && { rare: true }) }));
  }

  /** 当前看板的完整描述，给 AI 用 */
  snapshot() {
    const s = this.state;
    if (!this.hasBoard()) return { user: this.user.name, dashboard: null, hint: '还没有看板，请先用 create_folder / create_dashboard 新建', datasets: Object.values(this.conf.datasets).map(d => ({ id: d.id, title: d.title })) };
    const d = this.board(), m = this.meta[docKey('dashboard', s.dash)], info = this.dates[d.dataset], { widgets, title, dataset, ...rest } = d;
    return {
      user: this.user.name, role: ROLE_NAMES[this.role], ...(this.conf.space && { space: `${this.space}（${this.conf.space.title}）` }),
      dashboard: { id: s.dash, title, dataset, ...rest, folder: this.folderOf(s.dash)?.id, showing: this.drafting ? '草稿' : '已发布的内容', publish: { new: '还没发布，只有空间的成员看得到', changed: '草稿有没发布的修改', published: '草稿和线上一致' }[this.publishState()], version: m?.version, updatedBy: m?.by, updatedAt: m?.at },
      ...(this.tab() && { tab: this.tab() }), dataUntil: info?.to,
      range: s.range, ...(Object.keys(s.ranges).length && { ranges: s.ranges }), filters: s.filters, controls: this.allControls().map(({ tab, ...c }) => ({ ...c, label: this.controlLabel({ tab, ...c }), ...(tab && { tab }) })),
      link: s.link && { widget: s.link.widget, field: s.link.field, value: s.link.value },
      ...(s.selected.length && { selected: s.selected }),
      widgets: widgets.map(w => {
        const v = this.vs(w.id);
        return { ...w, view: { ...(w.variants && { variant: w.variants[v.variant ?? 0]?.name }), ...(v.drill.length && { drill: v.drill }), ...(v.grain && { grain: v.grain }), ...(v.sort && { sort: v.sort }), ...(v.page && { page: v.page }) } };
      })
    };
  }
}
