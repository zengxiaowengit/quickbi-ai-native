// 选图表配色：每套显示 8 个颜色和名称。看板的“配色”和系统设置用的是同一个。
import { useId } from 'react';
import { contrast, PALETTE_NAMES, paletteColors, type PaletteKey, type Settings } from '@anbi/core';
import { useUI } from './context';

/** follow：看板用的，多一项“跟随系统”，值为空。没填公司配色时不列它 */
export function Palettes({ label, value, colors, follow, onPick }: { label: string; value?: PaletteKey; colors: Settings['colors']; follow?: PaletteKey; onPick(v: PaletteKey | undefined): void }) {
  const ui = useUI(), name = useId(), mode = contrast(ui.colors.ink, '#ffffff') < 4.5 ? 'dark' : 'light';
  const item = (k: PaletteKey, v: PaletteKey | undefined, title: string, hint?: string) => (
    <label key={v ?? ''}><input type="radio" name={name} checked={value === v} onChange={() => onPick(v)} />
      <span className="pal-c" aria-hidden="true">{paletteColors({ palette: k, colors }, mode).map((c, i) => <i key={i} style={{ background: c }} />)}</span>
      <span className="pal-t">{title}{hint && <small>{hint}</small>}</span>
    </label>
  );
  return (
    <div className="pal" role="radiogroup" aria-label={label}>
      {follow && item(follow, undefined, '跟随系统', PALETTE_NAMES[follow])}
      {(Object.keys(PALETTE_NAMES) as PaletteKey[]).filter(k => k !== 'custom' || colors.length).map(k => item(k, k, PALETTE_NAMES[k]))}
    </div>
  );
}
