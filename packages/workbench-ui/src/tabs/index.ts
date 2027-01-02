// 任务页上能打开的内容（docs/10 §8.2、§17.16 第 33 条）：`common/` 所有事项都能用，`code/` 只给要改代码的，插件的在 `plugin.ts`，
// 团队自己搭的（my.xxx）名字就写在页面配置里。
import {
  isMyTab,
  KEPT_TABS,
  placedEntries,
  type ItemPage,
  type PageEntry,
} from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';
import type { TicketDetailVM } from '../types.ts';
import type { TabCard } from './card.ts';
import { CODE_TABS } from './code/index.ts';
import { COMMON_TABS } from './common/index.ts';

export type { TabCard } from './card.ts';
export * from './code/index.ts';
export * from './common/index.ts';
export { LaterWait } from './later.tsx';
export * from './plugin.ts';

/** 「任务信息」：每件任务都有，不在页面配置里 */
const INFO: TabCard = { id: 'info', name: { key: 'pj.info' }, from: 'own', group: 'common' };
export const OWN_TABS: TabCard[] = [...COMMON_TABS, ...CODE_TABS, INFO];

const labelOf = (c: TabCard, name: string | undefined, k: TicketDetailVM | null, t: Translate) => {
  const n = k ? c.count?.(k) : undefined;
  if (name) return n === undefined ? name : `${name} ${n}`;
  return 'text' in c.name ? c.name.text : t(c.name.key, n === undefined ? {} : { n });
};

export const isOwnTab = (id: string) => OWN_TABS.some((c) => c.id === id);

export interface WorkTab {
  key: string;
  label: string;
  from: TabCard['from'];
  /** 哪个插件的 */
  by?: string | undefined;
  prepare?: (() => void) | undefined;
}

/**
 * 「打开」里列哪些：自带的照配置的先后，然后「任务信息」，最后是团队的和插件的，也照配置的先后；现在没有内容的不列。没有单号的任务
 * （`k` 是空的）只有「任务信息」。自带的标签团队去掉了就不列，但人要在里面接着做的（due）一直在（docs/10 §8.3）。
 * `name` 是任何一个标签的名字：去掉了的从结果里的「看日志」这类地方照样打得开
 */
export function workTabs(
  page: ItemPage,
  k: TicketDetailVM | null,
  t: Translate,
  plugins: TabCard[] = [],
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
  const named = (id: string) => page.tabs.find((e) => e.id === id)?.name;
  const tab = (c: TabCard): WorkTab => ({
    key: c.id,
    label: labelOf(c, named(c.id), k, t),
    from: c.from,
    by: c.by,
    prepare: c.prepare,
  });
  const placed = k
    ? placedEntries(
        page.tabs,
        KEPT_TABS,
        plugins.map((c) => c.id),
      )
    : [];
  const due = k
    ? OWN_TABS.filter((c) => c.due?.(k) && !placed.some((e) => e.id === c.id)).map(
        (c): PageEntry => ({ id: c.id }),
      )
    : [];
  const shown = [...placed, ...due].flatMap((e) => {
    const c = cards.get(e.id);
    return c && c.id !== 'chat' && !(k && c.hidden?.(k)) ? [c] : [];
  });
  return {
    first: tab(COMMON_TABS[0]!),
    menu: [
      ...shown.filter((c) => c.from === 'own'),
      INFO,
      ...shown.filter((c) => c.from !== 'own'),
    ].map(tab),
    name: (id: string) => {
      const c = cards.get(id);
      return c ? labelOf(c, named(id), k, t) : null;
    },
  };
}
