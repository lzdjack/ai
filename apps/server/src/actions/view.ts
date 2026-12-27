// 「给 AI 的说明 → 能做的操作」（docs/10 §3.5）：登记时写的说明原样给人看，不另写一遍。
import type { ActionList } from '@cloudcraft/core-protocol';
import { tr, type Locale } from '../service/i18n.ts';
import { ACTIONS } from './index.ts';
import { titleOf } from './run.ts';

export const listActions = (l: Locale): ActionList => ({
  items: ACTIONS.map((a) => ({
    id: a.id,
    title: titleOf(a.id, l),
    page: { key: a.page, title: tr(`action.page.${a.page}`, undefined, l) },
    description: a.description,
    use_when: a.use_when,
    not_for: a.not_for,
    says: a.examples.map((e) => e.say),
    who: tr(`action.${a.id}.who`, undefined, l),
    level: a.level,
    level_name: tr(`action.level.${a.level}`, undefined, l),
    level_note: tr(`action.level.${a.level}.note`, undefined, l),
  })),
  next_cursor: null,
  has_more: false,
});
