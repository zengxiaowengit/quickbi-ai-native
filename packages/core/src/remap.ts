// 换数据集：把看板里用到旧数据集的地方换成新数据集，字段按对应关系改名。没写对应关系的按同名字段对应，对不上的由后面的整份校验报出来。
import { expandControl } from './controls';
import type { Control, Dashboard, Filter, WidgetDef } from './types';

type Rename = (k: string) => string;
const keys = <T>(o: Record<string, T> | undefined, to: Rename) => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [to(k), v]));
const filter = (f: Filter, to: Rename): Filter => ({ ...f, field: to(f.field), ...(f.levels && { levels: f.levels.map(to) }) });

/** 组件里所有引用字段的地方改名 */
export function renameWidget(w: WidgetDef, to: Rename): WidgetDef {
  const list = (xs?: string[]) => xs?.map(to), one = (k?: string) => k && to(k);
  // “指标:快速计算”这样的引用只改指标部分
  const ref = (r: string) => { const [k, ...x] = r.split(':'); return [to(k), ...x].join(':'); };
  const n: WidgetDef = {
    ...w, dims: list(w.dims), measures: list(w.measures), series: one(w.series), cols: one(w.cols), drill: list(w.drill), tips: list(w.tips), lines: list(w.lines), right: list(w.right),
    bar: one(w.bar), target: one(w.target), sort: w.sort && { ...w.sort, key: to(w.sort.key) }, filters: w.filters?.map(f => filter(f, to)), time: keys(w.time, to),
    calc: w.calc?.map(c => (c.m ? { ...c, m: to(c.m) } : c)), variants: w.variants?.map(v => ({ ...v, ...(v.dims && { dims: v.dims.map(to) }), ...(v.measures && { measures: v.measures.map(to) }) })),
    href: w.href?.replace(/\{([^}]*)\}/g, (_, k: string) => `{${to(k)}}`), text: w.text?.replace(/\{\{\s*([A-Za-z_]\w*)((?::\w+)?)\s*\}\}/g, (_, k: string, fn: string) => `{{${to(k)}${fn}}}`),
    style: w.style && { ...w.style, names: keys(w.style.names, to), formats: keys(w.style.formats, to), colors: keys(w.style.colors, to), rules: w.style.rules?.map(r => ({ ...r, m: ref(r.m) })) }
  };
  return JSON.parse(JSON.stringify(n));
}

/** 把看板里的数据集 from 换成 to。map：旧字段 → 新字段 */
export function swapDataset(d: Dashboard, from: string, to: string, map: Record<string, string> = {}): Dashboard {
  const re: Rename = k => (Object.hasOwn(map, k) ? map[k] : k), main = d.dataset === from;
  const ctl = (tab: string | null) => (c: string | Control): string | Control => {
    if (typeof c === 'string') { if (!main || c === 'date' || re(c) === c) return c; const { tab: _t, ...x } = expandControl(c, tab); return { ...x, field: re(c) }; }
    if (main) return { ...c, ...(c.field && { field: re(c.field) }), ...(c.levels && { levels: c.levels.map(re) }), ...(c.map && { map: Object.fromEntries(Object.entries(c.map).filter(([k]) => k !== to)) }) };
    if (!c.map || !Object.hasOwn(c.map, from)) return c;
    const { [from]: f, ...rest } = c.map;
    // 新数据集就是默认数据集时不需要对应关系
    return { ...c, map: to === d.dataset ? rest : { ...rest, [to]: f === null ? null : re(f) } };
  };
  return {
    ...d, dataset: main ? to : d.dataset, ...(d.controls && { controls: d.controls.map(ctl(null)) }), ...(d.tabs && { tabs: d.tabs.map(t => ({ ...t, ...(t.controls && { controls: t.controls.map(ctl(t.id)) }) })) }),
    widgets: d.widgets.map(w => {
      if ((w.dataset ?? d.dataset) !== from) return w;
      const { dataset: _d, ...x } = renameWidget(w, re);
      return main || to === d.dataset ? x : { ...x, dataset: to };
    })
  };
}

/** 改看板的默认数据集，组件看到的数据不变：原来跟随默认数据集的组件写明用旧的，控件换成新数据集的字段并记下对应关系 */
export function changeDefault(d: Dashboard, to: string): Dashboard {
  const from = d.dataset;
  if (from === to) return d;
  const ctl = (tab: string | null) => (c: string | Control): string | Control => {
    const { tab: _t, ...x } = expandControl(c, tab);
    if (x.kind === 'date' || !x.field) return c;
    const f = x.map?.[to] ?? x.field, { [to]: _m, ...rest } = x.map ?? {}, map = { ...rest, ...(f !== x.field && { [from]: x.field }) };
    return typeof c === 'string' && f === x.field ? c : { ...x, field: f, ...(Object.keys(map).length ? { map } : { map: undefined }) };
  };
  return JSON.parse(JSON.stringify({
    ...d, dataset: to, controls: d.controls?.map(ctl(null)), tabs: d.tabs?.map(t => ({ ...t, controls: t.controls?.map(ctl(t.id)) })),
    widgets: d.widgets.map(({ dataset, ...w }) => ((dataset ?? from) === to ? w : { ...w, dataset: dataset ?? from }))
  }));
}
