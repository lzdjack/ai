import { Check } from 'typebox/value';
import { expect, test } from 'vitest';
import {
  DEFAULT_ITEM_PAGE,
  ITEM_GROUPS,
  ItemPage,
  KEPT_SIDE,
  KEPT_TABS,
  placedEntries,
  placedGroups,
} from './item-page.ts';

const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

test('the default page is a valid one, with what cannot be taken away in it', () => {
  expect(Check(ItemPage, DEFAULT_ITEM_PAGE)).toBe(true);
  for (const id of KEPT_TABS) expect(ids(DEFAULT_ITEM_PAGE.tabs)).toContain(id);
  for (const id of KEPT_SIDE) expect(ids(DEFAULT_ITEM_PAGE.side)).toContain(id);
});

test('a team reorders, renames and leaves out tabs; the conversation and what waits on you stay', () => {
  const tabs = [
    { id: 'evidence', name: '截图' },
    { id: 'visit.calendar' },
    { id: 'log' },
    { id: 'plugins' },
    { id: 'evidence' },
  ];
  expect(placedEntries(tabs, KEPT_TABS, ['cost.tab', 'visit.calendar'])).toEqual([
    { id: 'chat' },
    { id: 'evidence', name: '截图' },
    { id: 'visit.calendar' },
    { id: 'log' },
    { id: 'cost.tab', loose: true },
  ]);
  // no place for plugins: only those placed one by one
  expect(ids(placedEntries([{ id: 'chat' }], KEPT_TABS, ['cost.tab']))).toEqual(['chat']);
  expect(ids(placedEntries([{ id: 'who' }, { id: 'next' }], KEPT_SIDE))).toEqual([
    'result',
    'complete',
    'progress',
    'reopen',
    'who',
    'next',
  ]);
});

test('a group left out of the order goes last, so no item disappears', () => {
  const g = placedGroups(['bot_fixing', 'waiting_you']);
  expect(g.slice(0, 3)).toEqual(['bot_fixing', 'waiting_you', 'need_action']);
  expect([...g].sort()).toEqual([...ITEM_GROUPS].sort());
});
