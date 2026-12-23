// 系统设置：全公司生效的设置，只有管理员看得到。名称、说明、默认值、取值范围都来自 core 的 SETTINGS，加一项设置不用改这里。
// 改完一起保存，是一条 update_settings 命令：和 AI 改走的是同一条路，有历史、能撤销。
import { useEffect, useState, type CSSProperties } from 'react';
import { changeSettings, CHART_COLORS, colorVars, eightColors, HEX, initLevel, lookOf, LEVELS, RULES, SETTING_GROUPS, SETTING_KEYS, SETTINGS, settingNotes, settingText, type SettingGroup, type SettingKey, type Settings } from '@anbi/core';
import { useEngine, useUI } from '../context';
import { Palettes } from '../Palettes';
import { Modal, Notice, NumBox, Picker, Seg, Select, Tabs, TextBox, useRun, type Opt } from './kit';

type Set = (v: unknown) => void;
/** 内置的主题色，和 base.css 浅色主题的 --pri 一致 */
const ACCENT = CHART_COLORS[0];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** 这个值不能存的原因。colors 是现在填的公司配色，选它做默认时要用 */
export function settingProblem(k: SettingKey, v: unknown, colors: string[] = []): string {
  try { changeSettings(k === 'palette' ? { colors } : {}, { [k]: v }); return ''; } catch (e) { return (e as Error).message.replace(/^「[^」]*」：?\s*/, ''); }
}
/** 改第 i 个颜色，其余的不动 */
export const putColor = (colors: string[], i: number, v: string): string[] => eightColors(colors).map((c, j) => (j === i ? v.toLowerCase() : c));

export function SettingsPanel({ group = 'look', onClose }: { group?: SettingGroup; onClose(): void }) {
  const e = useEngine(), ui = useUI(), { run, busy, err } = useRun(), [tab, setTab] = useState(group), [edit, setEdit] = useState<Partial<Settings>>({});
  const now: Settings = { ...e.settings, ...edit }, keys = SETTING_KEYS.filter(k => k in edit), bad = Object.fromEntries(keys.map(k => [k, settingProblem(k, edit[k], now.colors)])), stuck = keys.find(k => bad[k]);
  // 清空公司配色时，正用着它的默认配色跟着回到内置的，和保存时一样
  if (now.palette === 'custom' && !now.colors.length) now.palette = SETTINGS.palette.init as Settings['palette'];
  const set = (k: SettingKey) => (v: unknown) => setEdit(({ [k]: _, ...rest }) => (same(v, e.settings[k]) ? rest : { ...rest, [k]: v }));
  const leave = async (then: () => void) => { if (!keys.length || await ui.confirm({ title: '还有没保存的修改', text: '关闭后这些修改就没有了。', ok: '不保存，关闭', danger: true })) then(); };
  const save = async () => {
    if (!keys.length) return onClose();
    if (stuck) return setTab(SETTINGS[stuck].group);
    const { logDays: was } = e.settings, { logDays: to } = now;
    if (to && (!was || to < was) && !(await ui.confirm({ title: '删掉更早的访问记录', text: `访问记录改为只留 ${to} 天，更早的会删掉，找不回来。`, ok: '保存并删掉', danger: true }))) return;
    // 规则恢复默认要写成 null，不写表示不动
    const checks = edit.checks && { ...Object.fromEntries(Object.keys(e.settings.checks).map(r => [r, null])), ...edit.checks };
    if (await run('update_settings', { ...edit, ...(checks && { checks }) })) onClose();
  };
  const mark = (g: SettingGroup) => keys.some(k => SETTINGS[k].group === g);
  return (
    <Modal title="系统设置" onClose={() => void leave(onClose)} sub={<span className="st-sub">对所有人生效</span>} foot={<>
      <button type="button" className="link" onClick={() => void leave(() => ui.panel({ kind: 'history', doc: 'settings:main' }))}>修改记录</button>
      {err ? <p className="err" role="alert">{err}</p> : <span className="gap" />}
      {keys.length > 0 && <span className="sub">改了 {keys.length} 项</span>}
      <button type="button" className="btn" onClick={() => void leave(onClose)}>取消</button><button type="button" className="btn pri" disabled={busy} onClick={() => void save()}>{busy ? '正在保存…' : '保存，马上生效'}</button>
    </>}>
      <Tabs label="系统设置" items={(Object.entries(SETTING_GROUPS) as [SettingGroup, string][]).map(([g, t]) => [g, mark(g) ? <>{t}<i className="st-dot" role="img" aria-label="有修改" /></> : t] as const)} cur={tab} onPick={setTab} />
      <div className="st" role="tabpanel" key={tab}>
        {SETTING_KEYS.filter(k => SETTINGS[k].group === tab).map(k => {
          const d = SETTINGS[k], v = now[k], wide = d.as === 'area' || d.as === 'rules';
          return (
            <section key={k} className={`st-r${wide ? ' wide' : ''}`} aria-label={d.title}>
              <div className="st-t"><b>{d.title}</b><p>{d.desc}</p></div>
              <div className="st-c">
                <Control k={k} v={v} set={set(k)} colors={now.colors} />
                {bad[k] && <p className="st-bad" role="alert">{bad[k]}</p>}
                {typeof v === 'number' && d.none && <p className="st-n">0 表示{d.none}</p>}
                {!same(v, d.init) && <p className="st-n">默认：{settingText(k, d.init)}<button type="button" className="link" aria-label={`${d.title}恢复默认`} onClick={() => set(k)(d.init)}>恢复默认</button></p>}
              </div>
            </section>
          );
        })}
        {tab === 'look' && <><Preview s={now} />{settingNotes(now).map(n => <Notice key={n} tone="warn">{n}。</Notice>)}</>}
      </div>
    </Modal>
  );
}

/** 按这一项的类型给出合适的控件 */
function Control({ k, v, set, colors }: { k: SettingKey; v: any; set: Set; colors: string[] }) {
  const d = SETTINGS[k], label = d.title;
  if (d.as === 'color') return <Color label={label} value={v} set={set} />;
  if (d.as === 'palette') return <Palettes label={label} value={v} colors={colors.every(c => HEX.test(c)) ? colors : []} onPick={set} />;
  if (d.as === 'colors') return <Colors label={label} value={v} set={set} />;
  if (d.as === 'lines') return <Lines k={k} value={v} set={set} />;
  if (d.as === 'fields') return <Fields label={label} value={v} set={set} />;
  if (d.as === 'rules') return <Rules value={v} set={set} />;
  if (d.names) { const items = Object.entries(d.names); return items.length < 4 ? <Seg label={label} items={items} cur={v} onPick={set} /> : <Select label={label} value={v} options={items} onChange={set} />; }
  if (typeof d.init === 'number') return <NumBox int label={label} value={v} min={d.schema.minimum} max={d.schema.maximum} suffix={d.unit} onChange={n => set(n ?? d.init)} />;
  return <TextBox label={label} value={v} placeholder={d.none} area={d.as === 'area' ? 9 : undefined} onChange={set} />;
}

/** 颜色框。value 为空时显示内置的颜色 */
function Color({ label, value, set }: { label: string; value: string; set: Set }) {
  return <span className="st-color"><input type="color" aria-label={`选${label}`} value={HEX.test(value) ? value : ACCENT} onChange={ev => set(ev.target.value)} /><TextBox mono label={label} value={value} placeholder={ACCENT} max={7} onChange={v => set(v.trim())} /></span>;
}
/** 把公司色板整串粘贴进来，或者从内置颜色开始改；填好以后点哪个改哪个 */
function Colors({ label, value, set }: { label: string; value: string[]; set: Set }) {
  const [text, setText] = useState(''), paste = (t: string) => { const xs = [...new Set((t.match(/#[0-9a-f]{6}\b/gi) ?? []).map(x => x.toLowerCase()))].slice(0, 8); if (xs.length) set(xs); setText(xs.length ? '' : t); };
  return <>
    {value.length ? <div className="st-pal">{eightColors(value).map((c, i) => <input key={i} type="color" aria-label={`${label}第 ${i + 1} 个`} title={`第 ${i + 1} 个：${c}`} value={c} onChange={ev => set(putColor(value, i, ev.target.value))} />)}</div>
      : <button type="button" className="link" onClick={() => set([...CHART_COLORS])}>从内置颜色开始改</button>}
    <TextBox mono label="粘贴色板" value={text} placeholder="粘贴公司色板，如 #c8102e #f0a500" onChange={paste} />
  </>;
}
/** 一行一个 */
function Lines({ k, value, set }: { k: SettingKey; value: string[]; set: Set }) {
  const d = SETTINGS[k], parse = (t: string) => d.tidy!(t.split(/[\s,，、;；]+/)) as string[], [text, setText] = useState(value.join('\n'));
  // 点了“恢复默认”
  useEffect(() => { setText(t => (same(parse(t), value) ? t : value.join('\n'))); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return <TextBox mono area={4} label={d.title} value={text} placeholder={k === 'admins' ? '工号，一行一个' : 'oa.example.com\n*.wiki.example.com'} onChange={t => { setText(t); set(parse(t)); }} />;
}
/** 日期，和各数据集里的维度 */
function Fields({ label, value, set }: { label: string; value: string[]; set: Set }) {
  const e = useEngine(), seen = new Map<string, Opt>([['date', { value: 'date', label: '日期' }]]);
  for (const ds of Object.values(e.conf.datasets)) for (const [k, x] of Object.entries(ds.dims)) { const o = seen.get(k); if (o) o.hint = `${o.hint}、${ds.title}`; else seen.set(k, { value: k, label: x.label, hint: ds.title }); }
  return <Picker label={label.replace('默认', '')} value={value} options={[...seen.values()]} max={12} onChange={set} />;
}
function Rules({ value, set }: { value: Settings['checks']; set: Set }) {
  return <div className="st-rules">{Object.entries(RULES).map(([r, t]) => (
    <label key={r} className={value[r] && 'on'}><span>{t}</span><Select label={t} value={value[r] ?? ''} empty={`默认：${LEVELS[initLevel(r)]}`} options={Object.entries(LEVELS) as [keyof typeof LEVELS, string][]} onChange={v => set(Object.fromEntries(Object.entries({ ...value, [r]: v }).filter(([, x]) => x)))} /></label>
  ))}</div>;
}

/** 浅色、深色主题下的样子。深色的颜色是自动换算的，存之前先看一眼 */
function Preview({ s }: { s: Settings }) {
  const x = lookOf({ accent: HEX.test(s.accent) ? s.accent : ACCENT, palette: s.palette, colors: s.colors.every(c => HEX.test(c)) ? s.colors : [] });
  return (
    <div className="st-pv" role="img" aria-label="配色预览">
      {([['light', '浅色'], ['dark', '深色']] as const).map(([mode, name]) => (
        <div key={mode} className="anbi" data-theme={mode} style={Object.fromEntries(Object.entries(colorVars(x, mode)).map(([k, v]) => [`--${k}`, v])) as CSSProperties}>
          <p><span className="sub">{name}</span><span className="st-pb">按钮</span><span className="st-ps">选中</span><span className="link">链接</span></p>
          <div className="st-bars">{[72, 100, 58, 84, 46, 66, 90, 38].map((h, i) => <i key={i} style={{ height: `${h}%`, background: `var(--s${i + 1})` }} />)}</div>
          <div className="st-heat">{[0, 1, 2, 3, 4].map(i => <i key={i} style={{ background: `var(--h${i})` }} />)}</div>
        </div>
      ))}
    </div>
  );
}
