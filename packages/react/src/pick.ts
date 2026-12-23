// 点图上的一格之后能做什么：联动、下钻、跳转、打开外部页面、看明细。
import { derived, isTime, periodRange, type Dataset, type Engine, type Filter, type Grain, type Range, type WidgetDef } from '@anbi/core';
import { useEngine, useUI, type Anchor, type UI } from './context';
import type { Cell, Hit } from './widgets/types';

/** 点中的取值换成条件：时间换成起止日期，几个时间取交集；“其他”是合并出来的，没法当条件 */
export function cellQuery(ds: Dataset, where: Cell[]): { filters: Filter[]; range?: Range; merged: boolean } {
  const filters: Filter[] = [];
  let range: Range | undefined, merged = false;
  for (const { field, value } of where) {
    if (isTime(field)) { const r = periodRange(value, field as Grain); range = range ? { from: r.from > range.from ? r.from : range.from, to: r.to < range.to ? r.to : range.to } : { from: r.from, to: r.to }; }
    else if (value === '其他' && !ds.dims[field]?.values?.includes(value)) merged = true;
    else filters.push({ field, values: [value] });
  }
  return { filters, ...(range && { range }), merged };
}

/** measure 是点中的指标：明细先按它从大到小排，一眼看出这个数主要由哪些行构成 */
export function showDetail(e: Engine, ui: UI, w: WidgetDef, where: Cell[], measure?: string) {
  const ds = e.dsOf(w), { filters, range, merged } = cellQuery(ds, where), m = measure && ds.measures[measure];
  if (merged) return ui.toast('“其他”是把排在后面的合并成了一项，没有单独的明细');
  void ui.act('show_detail', { widget: w.id, ...(filters.length && { filters }), ...(range && { range }), ...(m && !derived(m) && { sort: { key: measure, desc: true } }) });
}

/** 打开外部页面：地址由命令算好（带上点中的取值，只允许管理员许可的网站），在新窗口打开 */
async function openLink(ui: UI, w: WidgetDef, values: Record<string, string>) {
  // 先占住窗口再取地址，否则浏览器会当成弹窗拦掉
  const win = window.open('about:blank', '_blank'), r = await ui.act('open_link', { widget: w.id, values });
  if (win) win.opener = null;
  if (!r?.url || !/^https?:\/\//i.test(r.url)) return win?.close();
  if (win) win.location.replace(r.url); else ui.toast('浏览器拦住了新窗口，请允许本站弹出窗口');
}

/** 点击图形：只配置了一种操作就直接执行；有几种就弹菜单让人选，菜单里都有“看明细” */
export function usePick(w: WidgetDef) {
  const e = useEngine(), ui = useUI();
  return (field: string, value: string, at: Anchor, hit?: Hit) => {
    const where = hit?.where ?? [{ field, value }], x = e.eff(w), st = e.vs(w.id), acts: { label: string; run(): void }[] = [], link = e.state.link, ds = e.dsOf(w), no = e.noRows(ds.id), time = isTime(field);
    if (w.link) acts.push(link?.widget === w.id && link.value === value
      ? { label: '取消联动', run: () => void ui.act('link_widget', { widget: w.id }) }
      : { label: '联动其他图表', run: () => void ui.act('link_widget', { widget: w.id, value, field }) });
    if (x.drill && st.drill.length < x.drill.length - 1 && field === x.drill[st.drill.length])
      acts.push({ label: `下钻到${e.label(x.drill[st.drill.length + 1], ds)}`, run: () => void ui.act('drill_widget', { widget: w.id, value }) });
    const target = w.jump ? e.conf.dashboards[w.jump] : undefined;
    if (target) {
      const tds = e.dataset(target.dataset), to = cellQuery(ds, where), fs = new Map([...(w.filters ?? []), ...(link && link.widget !== w.id ? link.filters : []), ...st.drill, ...to.filters].map(f => [f.field, f]));
      acts.push({ label: `跳转到「${target.title}」`, run: () => void ui.act('open_dashboard', { dashboard: w.jump, filters: [...fs.values()].filter(f => tds.dims[f.field]), ...(to.range && { range: to.range }) }) });
    }
    if (w.href) acts.push({ label: '打开外部页面', run: () => void openLink(ui, w, { ...Object.fromEntries([...st.drill.map(f => [f.field, f.values[0]]), ...where.map(c => [c.field, c.value])]) }) });
    if (acts.length === 1) return acts[0].run();
    if (!acts.length && no) return ui.toast(no);
    ui.menu(at, [{ caption: `${time ? '' : `${e.label(field, ds)}：`}${value}` }, ...acts, ...(no ? [] : [{ label: '看明细', run: () => showDetail(e, ui, w, where, hit?.measure) }])]);
  };
}
