// 编码和名称互换：表里存编码（如营业部编号），看板、筛选、AI 看到的都是名称。
// 名称来自平台字典（dims.dict，码表在字典平台维护）或数据集里登记的枚举（dims.codes）。取值为空的显示成“（空）”。
import { createHmac } from 'node:crypto';
import { BIError, NOTHING, NULL_LABEL, type Dataset, type Filter, type Row } from '@anbi/core';
import { createKeeper, type LocalCopy } from './keep';

export interface DictItem { code: string; name: string; /** 上级编码 */ parent?: string; /** 已停用：下拉里不出现，历史数据仍能显示名称 */ disabled?: boolean }
/** 平台字典：按编码取全部条目，按平台上的顺序 */
export type DictSource = (dict: string) => Promise<DictItem[]>;

export interface HttpDictOptions {
  /** 平台地址，如 https://dict.example.com */
  url: string;
  /** ANBI 在平台上登记的应用编码和密钥 */
  appCode: string;
  secret: string;
  /** 取一份字典的路径，默认 /open/v1/dicts/编码 */
  path?(dict: string): string;
  /** 本地副本：每天和平台同步一次，平台断了用本地的 */
  copy?: LocalCopy;
  fetch?: typeof fetch;
  onError?(e: unknown): void;
}
const DAY = 86_400_000, GONE = /停用|disabled|inactive|removed|没有/i;

/** 平台字典接口：应用签名（方法 + 路径 + 时间戳 + 请求体，HMAC-SHA256），只读。返回 { values: [{ code, name, parent, status }] } */
export function createHttpDict(o: HttpDictOptions): DictSource {
  const keep = createKeeper({ ttl: DAY, copy: o.copy, background: true, down: e => (e as BIError).status === 503, onError: o.onError });
  async function load(dict: string): Promise<DictItem[]> {
    const path = o.path?.(dict) ?? `/open/v1/dicts/${encodeURIComponent(dict)}`, ts = String(Date.now()), off = (why: string) => new BIError(`平台字典 ${dict} 暂时读不到：${why}`, 503);
    const res = await (o.fetch ?? fetch)(o.url.replace(/\/$/, '') + path, { headers: { 'x-app-code': o.appCode, 'x-timestamp': ts, 'x-signature': createHmac('sha256', o.secret).update(`GET${path}${ts}`).digest('hex') }, signal: AbortSignal.timeout(10_000) }).catch(() => { throw off('连不上'); });
    if (res.status === 404) throw new BIError(`平台上没有字典 ${dict}`, 404);
    if (!res.ok) throw off(`平台返回 ${res.status}`);
    const body = await res.json().catch(() => null) as { values?: Record<string, unknown>[] } | null;
    if (!Array.isArray(body?.values)) throw off('返回的内容读不懂');
    return body.values.filter(x => x.code != null).map(x => ({ code: String(x.code), name: String(x.name ?? x.code), ...(x.parent != null && { parent: String(x.parent) }), ...(GONE.test(String(x.status ?? '')) && { disabled: true }) }));
  }
  return async dict => (await keep.get(dict, () => load(dict))).v;
}

export interface Codec {
  /** 结果里的编码换成名称 */
  rows(rows: Row[], dims: string[]): Row[];
  /** 条件里的名称换成编码 */
  filters(fs: Filter[]): Filter[];
  /** 下拉取值：编码换成名称，按字典的顺序 */
  values(field: string, codes: string[]): string[];
  /** 从字典直接得到的全部取值（没有停用的）；不是字典维度返回 null */
  known(field: string): string[] | null;
  /** 字典读不到、只能先显示编码的维度 */
  missing: string[];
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
  const ts = new Map<string, Table>(), missing: string[] = [];
  await Promise.all([...new Set(fields)].map(async k => {
    const d = ds.dims[k];
    if (d?.codes) ts.set(k, table(Object.entries(d.codes).map(([code, name]) => ({ code, name }))));
    // 字典读不到不影响出数：先显示编码，并说明原因
    else if (d?.dict && dict) await dict(d.dict).then(x => ts.set(k, table(x)), () => { missing.push(k); });
  }));
  const show = (k: string, v: unknown) => (v == null || v === '' ? NULL_LABEL : ts.get(k)?.name.get(String(v)) ?? String(v));
  const code = (k: string, names: string[]) => names.flatMap(n => ts.get(k)?.codes.get(n) ?? [n]);
  return {
    missing,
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
      if (f.op === 'contains') return { field: f.field, values: [...t.codes].filter(([n]) => f.values.some(v => v && n.includes(v))).flatMap(([, c]) => c).concat(NOTHING) };
      return { ...f, values: code(f.field, f.values) };
    }),
    values(k, codes) {
      const t = ts.get(k), names = [...new Set(codes.map(v => show(k, v)))];
      return t ? names.sort((a, b) => (t.order.get(a) ?? 1e9) - (t.order.get(b) ?? 1e9)) : names;
    },
    known: k => { const t = ts.get(k); return t ? [...t.order.keys()].filter(n => !t.off.has(n)) : null; }
  };
}
