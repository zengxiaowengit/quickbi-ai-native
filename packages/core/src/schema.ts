// 命令参数用的 JSON Schema 子集：既用来校验，也原样导出给模型做函数调用 / MCP 工具定义。
import { fail } from './util';

export interface Schema {
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  description?: string;
  enum?: readonly unknown[];
  minimum?: number;
  maximum?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  /** 给模型看的简写。结构很大、又在多条命令里出现的参数用它，工具清单短很多；校验仍按完整的结构 */
  brief?: Schema;
}

export const S = (description: string, x: Schema = {}): Schema => ({ type: 'string', description, ...x });
export const B = (description: string): Schema => ({ type: 'boolean', description });
export const N = (description: string): Schema => ({ type: 'number', description });
export const I = (description: string, minimum?: number, maximum?: number): Schema => ({ type: 'integer', description, minimum, maximum });
export const A = (items: Schema, description?: string): Schema => ({ type: 'array', items, description });
export const O = (properties: Record<string, Schema> = {}, required: string[] = [], description?: string): Schema =>
  ({ type: 'object', properties, required, additionalProperties: false, description });

const typeOf = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);

/** 校验失败时抛出人和模型都看得懂的错误 */
export function check(s: Schema, v: unknown, at = '参数'): void {
  const t = typeOf(v);
  if (s.type && !(s.type === t || (s.type === 'integer' && Number.isInteger(v)))) fail(`${at} 应为 ${s.type}`);
  if (s.enum && !s.enum.includes(v)) fail(`${at} 必须是：${s.enum.join('、')}`);
  if (typeof v === 'number' && ((s.minimum != null && v < s.minimum) || (s.maximum != null && v > s.maximum))) fail(`${at} 应在 ${s.minimum ?? '-∞'}–${s.maximum ?? '∞'}`);
  if (t === 'array' && s.items) (v as unknown[]).forEach((x, i) => check(s.items!, x, `${at}[${i}]`));
  if (t === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of s.required ?? []) if (o[k] == null) fail(`缺少参数 ${k}`);
    for (const k in o) {
      // 界面里写成 undefined 的等于没写
      if (o[k] === undefined) continue;
      if (s.properties && Object.hasOwn(s.properties, k)) check(s.properties[k], o[k], k);
      else if (s.additionalProperties === false) fail(`不支持的参数 ${k}${s.properties ? `。可用：${Object.keys(s.properties).join('、')}` : ''}`);
    }
  }
}

/** 导出给模型的写法：有简写的用简写，去掉 undefined 和只有校验用得到的项。模型每次都要读完整份工具清单，越短越好 */
export function compact({ brief, additionalProperties: _a, properties, items, required, ...rest }: Schema): Schema {
  if (brief) return compact(brief);
  return {
    ...(JSON.parse(JSON.stringify(rest)) as Schema),
    ...(items && { items: compact(items) }),
    ...(properties && { properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, compact(v)])) }),
    ...(required?.length && { required })
  };
}
