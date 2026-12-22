// 编码和名称互换：表里存编码（如营业部编号），看板、筛选、AI 看到的都是名称。
// 名称来自平台字典（dims.dict，码表在标签指标平台维护）或数据集里登记的枚举（dims.codes）。取值为空的显示成“（空）”。
import { NULL_LABEL, type Dataset, type Filter, type Row } from '@anbi/core';

export interface DictItem { code: string; name: string; /** 上级编码 */ parent?: string; /** 已停用：下拉里不出现，历史数据仍能显示名称 */ disabled?: boolean }
/** 平台字典：按编码取全部条目，按平台上的顺序 */
export type DictSource = (dict: string) => Promise<DictItem[]>;

export interface Codec {
  /** 结果里的编码换成名称 */
  rows(rows: Row[], dims: string[]): Row[];
  /** 条件里的名称换成编码 */
  filters(fs: Filter[]): Filter[];
  /** 下拉取值：编码换成名称，按字典的顺序 */
  values(field: string, codes: string[]): string[];
  /** 从字典直接得到的全部取值（没有停用的）；不是字典维度返回 null */
  known(field: string): string[] | null;
}
interface Table { name: Map<string, string>; codes: Map<string, string[]>; order: Map<string, number>; off: Set<string> }

function table(items: DictItem[]): Table {
  const count = new Map<string, number>();
  for (const x of items) count.set(x.name, (count.get(x.name) ?? 0) + 1);
  const t: Table = { name: new Map(), codes: new Map(), order: new Map(), off: new Set() };
  items.forEach((x, i) => {
    // 重名的带上编码，否则两个营业部会混成一个
    const n = count.get(x.name)! > 1 ? `${x.name}（${x.code}）` : x.name;
    t.name.set(x.code, n);
    t.codes.set(n, [...(t.codes.get(n) ?? []), x.code]);
    t.order.set(n, i);
    if (x.disabled) t.off.add(n);
  });
  return t;
}

/** 只取这次用到的字典 */
export async function codecOf(ds: Dataset, fields: Iterable<string>, dict?: DictSource): Promise<Codec> {
  const ts = new Map<string, Table>();
  await Promise.all([...new Set(fields)].map(async k => {
    const d = ds.dims[k];
    if (d?.codes) ts.set(k, table(Object.entries(d.codes).map(([code, name]) => ({ code, name }))));
    else if (d?.dict && dict) ts.set(k, table(await dict(d.dict)));
  }));
  const show = (k: string, v: unknown) => (v == null || v === '' ? NULL_LABEL : ts.get(k)?.name.get(String(v)) ?? String(v));
  const code = (k: string, names: string[]) => names.flatMap(n => ts.get(k)?.codes.get(n) ?? [n]);
  return {
    rows: (rows, dims) => (dims.length ? rows.map(r => ({ ...r, ...Object.fromEntries(dims.map(k => [k, show(k, r[k])])) })) : rows),
    filters: fs => fs.map(f => {
      if (f.op === 'tree') {
        // 一个名称对应多个编码时，展开成多条路径
        const all = (f.paths ?? []).flatMap(p => p.reduce<string[][]>((acc, n, i) => acc.flatMap(x => code(f.levels![i], [n]).map(c => [...x, c])), [[]]));
        return { ...f, paths: all };
      }
      const t = ts.get(f.field);
      if (!t || f.op === 'range') return f;
      // 文字包含：按名称找，换成对应的编码
      if (f.op === 'contains') return { field: f.field, values: [...t.codes].filter(([n]) => f.values.some(v => v && n.includes(v))).flatMap(([, c]) => c).concat('\u0000') };
      return { ...f, values: code(f.field, f.values) };
    }),
    values(k, codes) {
      const t = ts.get(k), names = [...new Set(codes.map(v => show(k, v)))];
      return t ? names.sort((a, b) => (t.order.get(a) ?? 1e9) - (t.order.get(b) ?? 1e9)) : names;
    },
    known: k => { const t = ts.get(k); return t ? [...t.order.keys()].filter(n => !t.off.has(n)) : null; }
  };
}
