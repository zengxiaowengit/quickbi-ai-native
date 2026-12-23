// 空间设置和全部空间，显示在主区域里。用到时才加载，看报表的人不用下载。
import { ownersText, SPACE_KINDS } from '@anbi/core';
import { useEngine } from '../context';
import { Notice, Tabs } from '../edit/kit';
import { AllSpaces } from './AllSpaces';
import { CheckAccess } from './CheckAccess';
import { Log } from './Log';
import { Members } from './Members';
import { Notes } from './Notes';
import { SPACE_TABS, usePage, type Page, type SpaceTab } from './page';
import { Tables } from './Tables';
import { Sheet } from './ui';

export function SpacePages({ page }: { page: Page }) {
  const e = useEngine(), { go } = usePage(), s = e.conf.space;
  if (page.kind === 'spaces') return <AllSpaces tab={page.tab} />;
  if (!s || !e.canEdit) return <Sheet title="空间设置"><Notice tone="warn">你不是这个空间的成员，看不到它的设置。</Notice></Sheet>;
  const tabs = (Object.entries(SPACE_TABS) as [SpaceTab, string][]).filter(([k]) => k !== 'check' || e.isOwner), tab = page.tab;
  return (
    <Sheet title={s.title} sub={[SPACE_KINDS[s.kind] !== s.title && SPACE_KINDS[s.kind], s.desc].filter(Boolean).join(' · ')}>
      <Tabs label="空间设置" items={tabs} cur={tab} onPick={t => go({ kind: 'space', tab: t })} />
      {!e.isOwner && tab !== 'log' && <Notice>{ownersText(s)}才能{tab === 'check' ? '检查权限' : '修改，这里只能看'}。</Notice>}
      {tab === 'members' ? <Members s={s} /> : tab === 'tables' ? <Tables s={s} /> : tab === 'notes' ? <Notes s={s} /> : tab === 'log' ? <Log /> : e.isOwner && <CheckAccess s={s} ask={page.ask} />}
    </Sheet>
  );
}
