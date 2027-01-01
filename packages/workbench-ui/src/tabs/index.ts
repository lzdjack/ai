// 事项上的标签（docs/10 §8.2）：`common/` 所有事项都能用，`code/` 只给要改代码的，插件的在 `plugin.ts`，
// 团队自己搭的（my.xxx）名字就写在页面配置里。
import {
  isMyTab,
  KEPT_TABS,
  placedEntries,
  TABS_SHOWN,
  type ItemPage,
  type PageEntry,
} from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';
import { TICKET_TABS } from '../plugin-slots.tsx';
import type { TicketDetailVM } from '../types.ts';
import type { TabCard } from './card.ts';
import { CODE_TABS } from './code/index.ts';
import { COMMON_TABS } from './common/index.ts';

export type { TabCard } from './card.ts';
export * from './code/index.ts';
export * from './common/index.ts';
export { LaterWait } from './later.tsx';
export * from './plugin.ts';

export const OWN_TABS: TabCard[] = [...COMMON_TABS, ...CODE_TABS];

const labelOf = (c: TabCard, e: PageEntry, k: TicketDetailVM, t: Translate) => {
  const n = c.count?.(k);
  if (e.name) return n === undefined ? e.name : `${e.name} ${n}`;
  return 'text' in c.name ? c.name.text : t(c.name.key, n === undefined ? {} : { n });
};

export const isOwnTab = (id: string) => OWN_TABS.some((c) => c.id === id);

/**
 * 标签条：照配置一个个找名片，没有名片的不显示。没单独排过的插件标签放前两个，一共最多放八个，其余收进菜单。
 * `open` 是正开着的：自带的标签团队去掉了，从对话里的「看日志」这类地方照样点得进去，开着的时候排在最后；
 * 人要在里面接着做的（due）也一样（docs/10 §8.3）
 */
export function tabBar(
  page: ItemPage,
  k: TicketDetailVM,
  t: Translate,
  plugins: TabCard[] = [],
  open?: string,
) {
  const team = page.tabs
    .filter((e) => isMyTab(e.id))
    .map((e): TabCard => ({
      id: e.id,
      name: { text: e.name ?? '' },
      from: 'team',
      group: 'common',
    }));
  const cards = new Map([...plugins, ...team, ...OWN_TABS].map((c) => [c.id, c]));
  const placed = placedEntries(
    page.tabs,
    KEPT_TABS,
    plugins.map((c) => c.id),
  );
  const off = OWN_TABS.filter(
    (c) => (c.id === open || c.due?.(k)) && !placed.some((e) => e.id === c.id),
  ).map((c) => ({ id: c.id, name: page.tabs.find((e) => e.id === c.id)?.name, loose: false }));
  const shown = [...placed, ...off].flatMap((e) => {
    const c = cards.get(e.id);
    return c && !c.hidden?.(k) ? [{ key: e.id, label: labelOf(c, e, k, t), loose: e.loose }] : [];
  });
  const loose = new Set(shown.filter((x) => x.loose).slice(TICKET_TABS));
  const row = shown.filter((x) => !loose.has(x));
  return {
    row: row.slice(0, TABS_SHOWN),
    more: [...row.slice(TABS_SHOWN), ...loose],
    prepare: (key: string) => cards.get(key)?.prepare?.(),
  };
}
