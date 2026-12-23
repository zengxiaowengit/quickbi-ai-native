// 空间里的表：都是数据平台推过来的，部门、负责人、级别、过滤方式在数据平台登记，这里只显示。
import { useState } from 'react';
import { ownersText, plainTable, SPACE_KEY, tableImpact, type SpaceDoc } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { Notice, TextBox, useRead, when } from '../edit/kit';
import { FilterText, type TableRow } from './Members';
import { Bar, Grid, Miss } from './ui';

export function Tables({ s }: { s: SpaceDoc }) {
  const e = useEngine(), ui = useUI(), owner = e.isOwner, r = useRead<{ tables: TableRow[]; asOf?: string }>('list_space_tables', owner ? {} : { user: e.user.id }, [e.meta[SPACE_KEY]?.version]), [q, setQ] = useState('');
  // 刚移出的马上不显示，不等服务端
  const here = new Set(s.tables.map(t => plainTable(t.name))), all = (r.data?.tables ?? []).filter(t => here.has(t.name)), k = q.trim().toLowerCase(), list = all.filter(t => !k || `${t.title ?? ''} ${t.name} ${t.dept ?? ''} ${t.owner ?? ''}`.toLowerCase().includes(k));
  const out = async (t: TableRow) => {
    const { datasets, boards } = tableImpact(e.conf, t.name), name = t.title ?? t.name;
    if (await ui.confirm({ title: `移出${name}`, ok: '移出', danger: true, text: datasets.length ? `${datasets.length} 个数据集用到它：${datasets.map(d => d.title).join('、')}。移出后都查不出数${boards.length ? `，影响已发布的看板：${boards.map(([, b]) => b.title).join('、')}` : ''}。` : '还没有数据集用到它。移出后搭建人不能再用。' })) await ui.act('remove_space_table', { table: t.name });
  };
  return <>
    <Bar note="表由数据平台推过来。部门、负责人、级别和过滤方式都在数据平台登记，这里只显示">{all.length > 10 && <span className="sp-find"><TextBox label="找表" placeholder="按名称、部门、负责人找" value={q} onChange={setQ} /></span>}</Bar>
    {r.data?.asOf && <Notice tone="warn">数据平台的登记信息暂时读不到，下面是 {when(r.data.asOf)} 读到的。</Notice>}
    {r.err ? <Notice tone="bad">{r.err}</Notice> : !r.data ? <p className="sub">正在读取…</p> : !all.length ? <Notice>还没有表。{owner ? '请数据平台把表推到这个空间。' : `请${ownersText(s)}把表分给你。`}</Notice> : (
      <Grid label="空间里的表" head={['表', '归属部门', '负责人', '级别', '过滤方式', '敏感字段', owner ? '分给' : '我的 SR 账号', '推送日期', ...(owner ? [''] : [])]}>{list.map(t => <tr key={t.name}>
        <td>{t.title ?? t.name}{t.title && <small className="sp-mono">{t.name}</small>}</td><td>{t.dept ?? <Miss />}</td><td>{t.owner ?? <Miss />}</td><td>{t.level ?? <Miss />}</td><td><FilterText t={t} /></td><td>{t.sensitive ? `${t.sensitive} 个，打码` : '—'}</td>
        <td>{owner ? t.assigned?.join('、') || '只有超管' : t.usable ? '能查' : <Miss>{t.usable == null ? '暂时查不到' : '不能查，预览没有数'}</Miss>}</td><td>{t.at.slice(0, 10)}</td>
        {owner && <td><button className="link" aria-label={`移出${t.title ?? t.name}`} onClick={() => void out(t)}>移出</button></td>}
      </tr>)}</Grid>
    )}
    {!!all.length && !list.length && <p className="sub">没有找到「{q.trim()}」</p>}
  </>;
}
