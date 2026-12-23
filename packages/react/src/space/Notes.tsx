// 给 AI 的说明，和新建看板的默认时间。
import { useEffect, useState } from 'react';
import { MAX_SPACE_NOTES, PRESETS, SPACE_RANGES, type SpaceDoc } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { Field, Select, TextBox } from '../edit/kit';

export function Notes({ s }: { s: SpaceDoc }) {
  const e = useEngine(), ui = useUI(), owner = e.isOwner, now = s.notes ?? '', [text, setText] = useState(now), dirty = text.trim() !== now, over = text.length > MAX_SPACE_NOTES;
  // 别人改了、撤销了：换成新的
  useEffect(() => { setText(now); }, [now]);
  return (
    <div className="sp-form sp-narrow">
      <Field label="这个空间的业务说明" hint="AI 在这个空间里干活时会读到，接在平台的说明后面。写名词的意思、常用口径，不要写账号和真实数据"><TextBox area={8} disabled={!owner} label="业务说明" value={text} placeholder={owner ? '例如：“规模”指期末的管理规模，不是成交金额' : '还没有写'} onChange={setText} /></Field>
      {owner && <div className="sp-bar"><span className={over ? 'sub sp-miss' : 'sub'}>{text.length.toLocaleString('zh-CN')} / {MAX_SPACE_NOTES.toLocaleString('zh-CN')} 字{over && '，太长了，不能保存'}</span><span className="gap" />{dirty && <button className="btn" onClick={() => setText(now)}>取消</button>}<button className="btn pri" disabled={!dirty || over} onClick={() => void ui.act('update_space_notes', { notes: text.trim() })}>保存</button></div>}
      <Field label="默认时间范围" hint="只用在新建的看板上，看的人可以改"><Select label="默认时间范围" value={s.defaults?.range ?? 'last30'} disabled={!owner} options={SPACE_RANGES.map(k => [k, PRESETS[k]] as const)} onChange={v => { if (v) void ui.act('update_space_notes', { range: v }); }} /></Field>
    </div>
  );
}
