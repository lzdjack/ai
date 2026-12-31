import { Check } from 'typebox/value';
import { expect, test } from 'vitest';
import {
  DEFAULT_ITEM_PAGE,
  diffPage,
  dropEntry,
  ITEM_GROUPS,
  ItemPage,
  KEPT_SIDE,
  KEPT_TABS,
  placedEntries,
  placedGroups,
  placeEntry,
  renameEntry,
  spreadEntries,
  tidyItemPage,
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

test('what is taken off keeps its place and name; the conversation cannot go', () => {
  const p = DEFAULT_ITEM_PAGE;
  const off = tidyItemPage({
    ...p,
    tabs: renameEntry(dropEntry(dropEntry(p.tabs, 'code'), 'chat'), 'code', '代码'),
  });
  expect(ids(placedEntries(off.tabs, KEPT_TABS))).toEqual(['chat', 'evidence', 'log', 'release']);
  expect(off.tabs[1]).toEqual({ id: 'code', name: '代码', off: true });
  expect(placeEntry(off.tabs, 'code', 'evidence')[1]).toEqual({ id: 'code', name: '代码' });
});

test('a tab of their own goes with what is in it', () => {
  const spec = { root: 'p', elements: {} };
  const p = {
    ...DEFAULT_ITEM_PAGE,
    tabs: [
      { id: 'my.a', name: '甲' },
      { id: 'my.b', name: '乙' },
    ],
    built: { 'my.a': spec, 'my.c': spec },
  };
  const t = tidyItemPage(p);
  expect(ids(t.tabs)).toEqual(['my.a']);
  expect(Object.keys(t.built)).toEqual(['my.a']);
});

test('one plugin tab moved on its own; the others stay where plugins go', () => {
  const plugins = ['a.x', 'b.y'];
  const tabs = placeEntry(spreadEntries(DEFAULT_ITEM_PAGE.tabs, KEPT_TABS, plugins), 'b.y', 'code');
  const page = { ...DEFAULT_ITEM_PAGE, tabs };
  expect(ids(placedEntries(tabs, KEPT_TABS, [...plugins, 'c.z']))).toEqual([
    'chat',
    'b.y',
    'code',
    'evidence',
    'log',
    'release',
    'a.x',
    'c.z',
  ]);
  expect(diffPage(DEFAULT_ITEM_PAGE, page, { tabs: plugins })).toEqual([
    { part: 'tabs', did: 'move', id: 'b.y', after: 'chat' },
  ]);
  const side = dropEntry(renameEntry(page.side, 'who', '谁'), 'used');
  expect(diffPage(page, { ...page, side }).map((d) => [d.did, d.id])).toEqual([
    ['off', 'used'],
    ['rename', 'who'],
  ]);
});
