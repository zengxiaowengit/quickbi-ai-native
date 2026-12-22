/**
 * 组件修改的合并规则。update_widget、组件编辑器、显示设置共用这一套，人和 AI 改组件的结果一致。
 *
 * - 组件属性：只改传入的，没传的保持不变；值为 null 表示删除这个属性。
 * - style：按设置项合并，只传要改的那几项；某一项为 null 表示去掉这项设置。
 *   colors（维度取值 → 颜色）、formats（指标 → 数值格式）、names（字段 → 显示名）再按取值 / 字段合并。
 * - 其余的值整体替换：辅助线 ref、条件格式 rules、某个指标的格式，以及 dims、measures、calc、filters、tips 等数组。
 *   数组没有稳定的键，按位置合并容易出错；带子字段的设置（如辅助线的标签）整体替换，不会留下旧的子字段。
 */
const MAPS = new Set(['colors', 'formats', 'names']);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
/** 去掉 undefined，和存进配置库的样子一致 */
const plain = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function merge(base: unknown, patch: Obj, deep: (k: string) => boolean): Obj | undefined {
  const out: Obj = { ...(isObj(base) ? base : {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else if (deep(k) && isObj(v)) {
      const m = merge(out[k], v, () => false);
      if (m) out[k] = m; else delete out[k];
    } else out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** 按上面的规则把修改合并到组件定义上，返回新对象 */
export function patchWidget<T extends object>(w: T, patch: Obj): T {
  const n: Obj = { ...plain(w as Obj) };
  for (const [k, v] of Object.entries(plain(patch))) {
    if (v === null) delete n[k];
    else if (k === 'style' && isObj(v)) {
      const s = merge(n.style, v, x => MAPS.has(x));
      if (s) n.style = s; else delete n.style;
    } else n[k] = v;
  }
  return n as T;
}

function diff(a: unknown, b: unknown, deep: (k: string) => boolean): Obj {
  const x: Obj = isObj(a) ? a : {}, y: Obj = isObj(b) ? b : {}, out: Obj = {};
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (same(x[k], y[k])) continue;
    if (y[k] === undefined) out[k] = null;
    else if (deep(k) && isObj(x[k]) && isObj(y[k])) out[k] = diff(x[k], y[k], () => false);
    else out[k] = y[k];
  }
  return out;
}

/** 从 a 改成 b 要交给 update_widget 的最小修改：patchWidget(a, widgetPatch(a, b)) 和 b 一致 */
export function widgetPatch(a: object, b: object): Obj {
  const x: Obj = plain(a as Obj), y: Obj = plain(b as Obj), out: Obj = {};
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (k === 'id' || same(x[k], y[k])) continue;
    if (y[k] === undefined) out[k] = null;
    else if (k === 'style' && isObj(x[k]) && isObj(y[k])) out[k] = diff(x[k], y[k], s => MAPS.has(s));
    else out[k] = y[k];
  }
  return out;
}
