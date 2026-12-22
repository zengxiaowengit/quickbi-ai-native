// 换数据集时旧字段对应新字段：自动对好名称、同一列的，剩下的让人选。批量换、看板换数据集都用它。
import type { Dataset } from '@anbi/core';
import { dimOpts, fieldName, measureOpts } from './fields';
import { Combo, Notice } from './kit';
import { HOW_NAME, matchFields, type How } from './match';

export type FieldMapping = Record<string, { to: string | null; how: How }>;
export const startMap = (from: Dataset, to: Dataset, fields: string[]): FieldMapping => matchFields(from, to, fields);
export const mapOf = (m: FieldMapping) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.to]));

export function FieldMap({ from, to, value, onChange, drop }: { from: Dataset; to: Dataset; value: FieldMapping; onChange(m: FieldMapping): void; /** 没有对应的可以直接去掉 */ drop?: boolean }) {
  const ks = Object.keys(value).sort((a, b) => +!!value[a].to - +!!value[b].to), miss = ks.filter(k => !value[k].to), guess = ks.filter(k => value[k].how === 'like');
  if (!ks.length) return <Notice>这些图没有用到字段，直接换就行。</Notice>;
  return (
    <div className="fm">
      <Notice tone={miss.length && !drop ? 'bad' : miss.length || guess.length ? 'warn' : 'good'}>
        {miss.length ? `有 ${miss.length} 个字段对不上：${miss.map(k => fieldName(from, k)).join('、')}。${drop ? '不选的会从图里去掉。' : '选好对应的字段才能换。'}` : guess.length ? `${ks.length} 个字段都对上了，其中 ${guess.length} 个只是名称相近，请看一下对不对。` : `${ks.length} 个字段都对上了。`}
      </Notice>
      <table className="k-table"><thead><tr><th>原来的字段</th><th>换成</th><th>怎么对上的</th></tr></thead><tbody>
        {ks.map(k => <tr key={k}><td>{fieldName(from, k)}</td><td><Combo label={`${fieldName(from, k)}换成`} value={value[k].to ?? ''} empty={drop ? '去掉' : '还没选'} bad={!value[k].to && !drop} options={Object.hasOwn(from.measures, k) ? measureOpts(to) : dimOpts(to)} onChange={v => onChange({ ...value, [k]: { to: v || null, how: v ? 'pick' : 'none' } })} /></td><td>{HOW_NAME[value[k].how]}</td></tr>)}
      </tbody></table>
    </div>
  );
}
