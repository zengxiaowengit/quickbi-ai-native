// “只按菜单”的看板用平台账号查数，打开的人看到的都一样。为了不让人借它查别的数据，
// 服务端检查：看板已发布且权限方式是 menu，请求用到的数据集和字段都确实在这个看板里。
import { BIError, boardControls, expandMeasures, isTime, type BIConfig, type Dashboard, type Dataset, type Filter } from '@anbi/core';

/** 已发布的看板里，某个数据集用到的全部字段 */
export function fieldsOf(d: Dashboard, conf: BIConfig, dsId: string): Set<string> {
  const ds = conf.datasets[dsId], out = new Set<string>(), add = (ks?: (string | undefined)[]) => ks?.forEach(k => k && out.add(k)), filter = (f: Filter) => add([f.field, ...(f.levels ?? [])]);
  for (const w of d.widgets) {
    if ((w.dataset ?? d.dataset) !== dsId) continue;
    const ms = [...(w.measures ?? []), ...(w.tips ?? []), w.target, ...(w.variants ?? []).flatMap(v => v.measures ?? []), ...[...(w.text ?? '').matchAll(/\{\{\s*([A-Za-z_]\w*)/g)].map(m => m[1]).filter(k => ds.measures[k])].filter((k): k is string => !!k);
    add([...(w.dims ?? []), w.series, w.cols, ...(w.drill ?? []), ...(w.variants ?? []).flatMap(v => v.dims ?? []), ...expandMeasures(ds, ms)]);
    w.filters?.forEach(filter);
    // 点数字看明细会显示数据集的明细字段
    if (!w.href) add(ds.detail);
  }
  for (const c of boardControls(d, ['date'], conf.datasets[d.dataset])) {
    if (d.dataset === dsId) add([c.field, ...(c.levels ?? [])]);
    else { const m = c.map?.[dsId]; if (m) add([m]); else if (m === undefined) add([c.field, ...(c.levels ?? [])].filter(k => k && (ds.dims[k] || ds.measures[k]))); }
  }
  // 联动可以带来同一个看板里其他组件的维度，字段名对得上的也会用到
  for (const w of d.widgets) if (w.link) add([...(w.dims ?? []), w.series, w.cols, ...(w.drill ?? [])].filter(k => k && ds.dims[k]));
  return out;
}

/** 这次查询用谁的账号：self 打开人自己；platform 平台账号 */
export function accountOf(conf: BIConfig, board: string | undefined, ds: Dataset, fields: string[]): 'self' | 'platform' {
  const d = board && Object.hasOwn(conf.published ?? {}, board) ? conf.published[board] : null;
  if (!d || d.access !== 'menu') return 'self';
  if (!d.widgets.some(w => (w.dataset ?? d.dataset) === ds.id) && d.dataset !== ds.id) return 'self';
  const ok = fieldsOf(d, conf, ds.id), bad = fields.filter(k => !isTime(k) && !ok.has(k));
  if (bad.length) throw new BIError(`看板「${d.title}」里没有用到字段 ${bad.join('、')}，不能用平台账号查询`, 403);
  return 'platform';
}
