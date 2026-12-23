// 分享：生成链接，手机、电脑都能打开，也能用 iframe 嵌进别的系统。链接里只有定义和条件，打开时按打开人的身份实时查数。
// 分享页就是一个只有一个看板的只读引擎：shareConfig 把服务端返回的内容拼成配置，界面照常渲染。
import { httpClient, type HttpOptions } from './http';
import { boardOf } from './space';
import type { BIConfig, Dashboard, Dataset, Filter, OpenedShare, Range, Share, ShareBody, WidgetDef } from './types';
import { BIError, clone, fail, isDate, PRESETS } from './util';
import { checkWidget } from './validate';
import { validateFilter } from './validate-request';
import type { WidgetType } from './widgets';

/** 问数结果页最多几个图 */
export const MAX_SHARE_WIDGETS = 8;
/** 打开分享页时传给 createEngine 的看板 id。页面上只有一个看板，写什么都是打开它 */
export const SHARE_BOARD = 'share';
/** 问数结果页没有对应的看板，查数时用“前缀 + 分享 id”说明来自哪个分享，服务端据此放行并记审计 */
export const SHARE_PREFIX = 'share-';

/** 校验分享内容（服务端保存前再校验一次，不信任客户端），返回规整后的内容 */
export function checkShare(input: unknown, conf: BIConfig, types: Record<string, WidgetType>): ShareBody {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('分享内容应为对象');
  const b = input as ShareBody, title = typeof b.title === 'string' ? b.title.trim() : '';
  if (!title || title.length > 30) fail('分享标题需要 1–30 字');
  if (b.text != null && (typeof b.text !== 'string' || b.text.length > 500)) fail('结论最多 500 字');
  const out: ShareBody = { title, ...(b.text?.trim() && { text: b.text.trim() }), range: b.range, filters: [] };
  let ds: string;
  if (b.widgets != null) {
    if (b.board || b.widget) fail('分享看板（board、widget）和问数结果页（widgets）只能二选一');
    if (!Array.isArray(b.widgets) || !b.widgets.length || b.widgets.length > MAX_SHARE_WIDGETS) fail(`问数结果页需要 1–${MAX_SHARE_WIDGETS} 个图`);
    ds = typeof b.dataset === 'string' && Object.hasOwn(conf.datasets, b.dataset) ? b.dataset : fail(`没有数据集 ${b.dataset ?? '（未指定）'}`);
    const ids = new Set<string>();
    out.dataset = ds;
    out.widgets = b.widgets.map((w, i) => {
      const x = clone(w) as WidgetDef;
      x.id = String(x?.id || `w${i + 1}`);
      if (ids.has(x.id)) fail(`组件 id ${x.id} 重复`);
      ids.add(x.id);
      return checkWidget(x, { types, conf }, ds);
    });
  } else {
    const own = typeof b.board === 'string' && Object.hasOwn(conf.dashboards, b.board) ? conf.dashboards[b.board] : fail(`没有看板 ${b.board ?? '（未指定）'}`);
    // 打开分享的人看到的是已发布的内容
    const d = conf.published[b.board!] ?? fail(`看板「${own.title}」还没有发布，先发布给用户角色再分享`);
    if (b.widget != null && !d.widgets.some(w => w.id === b.widget)) fail(own.widgets.some(w => w.id === b.widget) ? `组件 ${b.widget} 还没有发布，先发布看板再分享` : `看板「${d.title}」里没有组件 ${b.widget}`);
    out.board = b.board;
    if (b.widget != null) out.widget = b.widget;
    if (typeof b.tab === 'string') out.tab = b.tab;
    if (b.ranges && typeof b.ranges === 'object') out.ranges = Object.fromEntries(Object.entries(b.ranges).slice(0, 12).map(([k, r]) => [k, checkRange(r)]));
    ds = d.dataset;
  }
  out.range = checkRange(b.range);
  out.filters = checkFilters(b.filters, conf, ds);
  return out;
}

function checkRange(r: Range): Range {
  if (!r || typeof r !== 'object') fail('缺少时间范围 range');
  if (r.preset != null) {
    if (!Object.hasOwn(PRESETS, r.preset)) fail(`快捷区间只能是 ${Object.keys(PRESETS).join('、')}`);
    return { from: String(r.from ?? ''), to: String(r.to ?? ''), preset: r.preset };
  }
  if (!isDate(r.from) || !isDate(r.to) || r.from > r.to) fail('时间范围应为 YYYY-MM-DD，开始不晚于结束');
  return { from: r.from, to: r.to };
}

function checkFilters(fs: Filter[] | undefined, conf: BIConfig, ds: string): Filter[] {
  if (fs == null) return [];
  if (!Array.isArray(fs) || fs.length > 20) fail('筛选条件应为数组，最多 20 个');
  return fs.map(f => ({ ...validateFilter(conf.datasets[ds], f, true), ...(typeof f.control === 'string' && { control: f.control }) }));
}

/** 打开分享：按配置库的当前内容拼出要显示的看板。看板、组件或数据集已经删除时返回 404 */
export function resolveShare(s: Share, conf: BIConfig): OpenedShare {
  let d: Dashboard;
  if (s.widgets) d = { title: s.title, dataset: s.dataset!, widgets: clone(s.widgets) };
  else {
    // 分享看板给别人看的是已发布的内容
    const b = conf.published[s.board!] ?? gone(NOT_YOURS);
    d = boardOf(clone(b));
    d.title = s.title;
    if (s.widget) {
      const { tab: _t, x: _x, y: _y, ...w } = d.widgets.find(w => w.id === s.widget) ?? gone(`分享的组件已经从「${b.title}」里删除`);
      d = { title: d.title, dataset: d.dataset, controls: d.controls, widgets: [{ ...w, w: 12 } as WidgetDef] };
      d.controls = d.controls?.filter(c => typeof c === 'string' || !c.only || c.only.includes(w.id));
    }
  }
  // 分享页里只有这一个看板，跳转到别的看板的设置去掉
  d.widgets = d.widgets.map(({ jump: _j, ...w }) => w);
  const datasets: Record<string, Dataset> = {};
  for (const id of new Set([d.dataset, ...d.widgets.map(w => w.dataset ?? d.dataset)])) datasets[id] = Object.hasOwn(conf.datasets, id) ? conf.datasets[id] : gone('分享用到的数据集已经被删除');
  return { share: s, dashboard: d, datasets, ...(conf.settings && { settings: conf.settings }) };
}
/** 打不开时说的话：不透露看板的名字，也不说是没权限还是删掉了 */
export const NOT_YOURS = '你没有它的权限，或者它已经被删除';
const gone = (msg: string): never => { throw new BIError(msg, 404); };

/** 分享页的配置：只有一个看板和它的数据集。看板用原来的 id，服务端才知道是哪个看板、该用谁的账号查 */
export function shareConfig(o: OpenedShare): BIConfig {
  const id = o.share.board ?? SHARE_PREFIX + o.share.id;
  return { menu: [{ id: SHARE_BOARD, title: o.share.title, items: [id] }], dashboards: { [id]: o.dashboard }, datasets: o.datasets, published: {}, ...(o.settings && { settings: o.settings }) };
}

/** 浏览器读取分享内容：GET <baseUrl>/shares/<id>。不存在返回 404，过期返回 410 */
export function openShare(o: HttpOptions, id: string): Promise<OpenedShare> {
  return httpClient(o).call<OpenedShare>('GET', `/shares/${encodeURIComponent(id)}`);
}

/** 嵌入代码：链接加 embed=1（不显示顶栏），iframe 宽度跟随容器 */
export function embedCode(url: string, title: string) {
  const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<iframe src="${esc(url + (url.includes('?') ? '&' : '?') + 'embed=1')}" title="${esc(title)}" style="width:100%;height:480px;border:0" allow="fullscreen"></iframe>`;
}
