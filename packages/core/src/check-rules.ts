// 看板检查的规则清单。每条算多严重、查不查，管理员能在系统设置里改（settings.checks）。
import type { Problem } from './check';
import type { Settings } from './types';

/** 每条规则管什么，按不改设置时算多严重分组。fix_dashboard 的 rules 参数、技能里的说明都用这些名字 */
const INIT: Record<Problem['level'], Record<string, string>> = {
  error: { query: '取数失败', site: '网页或链接打不开' },
  warn: {
    empty: '没有数据', notes: '指标不能相加所以没出数', scale: '百分比多乘了 100', 'goal-none': '没有目标', crowded: '类别太多', axis: '柱图的轴不从 0 开始', height: '高度不合适', copy: '两个组件内容一样',
    conflict: '同名指标口径不同', 'text-token': '文字里的指标写错了', filter: '条件对部分组件不起作用', jump: '跳转的看板没发布', overlap: '组件互相遮挡', 'empty-tab': '页签是空的', none: '还没有组件'
  },
  tip: {
    slices: '环图块太多', lines: '折线太多', steps: '漏斗后一步比前一步多', 'one-point': '走势只有一个点', narrow: '表格太窄', 'title-long': '标题放不下', 'title-same': '标题重复', 'time-name': '没写明是日均还是期末',
    label: '显示的是字段名', unit: '指标没有单位', colors: '同一取值颜色不同', 'text-number': '文字里写死了数字', 'no-date': '没有日期条件', live: '实时看板没开自动刷新', gap: '右边留空', tall: '内容太长'
  }
};
export const RULES: Record<string, string> = { ...INIT.error, ...INIT.warn, ...INIT.tip };
export const LEVELS = { error: '要修', warn: '建议修', tip: '可以更好', off: '不查' } as const;
/** 不改设置时，这条规则算多严重 */
export const initLevel = (rule: string): Problem['level'] => (rule in INIT.error ? 'error' : rule in INIT.warn ? 'warn' : 'tip');
/** 一条检查结果现在算多严重；null 表示不查这条规则 */
export function ruleLevel(s: Settings, rule: string, level = initLevel(rule)): Problem['level'] | null {
  const x = s.checks[rule] ?? level;
  return x === 'off' ? null : x;
}
