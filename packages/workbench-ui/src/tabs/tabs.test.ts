// 标签条照事项的页面配置显示（docs/10 §8.1～§8.3）。
import { DEFAULT_ITEM_PAGE, type PluginViewItem } from '@cloudcraft/core-protocol';
import { expect, test } from 'vitest';
import type { TicketDetailVM } from '../types.ts';
import { pluginTab, tabBar } from './index.ts';

const t = (k: string, v?: Record<string, unknown>) => (v?.n === undefined ? k : `${k} ${v.n}`);
const ticket = (over = {}) =>
  ({ counts: { code: 3, evidence: 2 }, rail: {}, ...over }) as unknown as TicketDetailVM;
const view = (module_id: string, title: string) =>
  pluginTab({ module_id, view_id: 'tab', title, ui: null } as PluginViewItem);
const plugins = [view('cost', '费用'), view('visit', '回访'), view('map', '地图')];
const labels = (xs: { label: string }[]) => xs.map((x) => x.label);

test('by default: the built-in tabs in today’s order, two plugin tabs, the rest in the menu', () => {
  const bar = tabBar(DEFAULT_ITEM_PAGE, ticket(), t, plugins);
  expect(labels(bar.row)).toEqual([
    'wb.tab.chat',
    'wb.tab.code 3',
    'wb.tab.evidence 2',
    'wb.tab.log',
    'wb.tab.release',
    '费用',
    '回访',
  ]);
  expect(labels(bar.more)).toEqual(['地图']);
});

test('what the team put there: its order and names, a plugin tab in the middle, no card no tab', () => {
  const page = {
    ...DEFAULT_ITEM_PAGE,
    tabs: [
      { id: 'evidence', name: '截图' },
      { id: 'map.tab' },
      { id: 'gone.tab' },
      { id: 'release' },
      { id: 'log', name: '过程' },
    ],
  };
  // 「对话」去不掉；没有写「插件」这个位置，别的插件标签就不出现
  const bar = tabBar(page, ticket(), t, plugins);
  expect(labels(bar.row)).toEqual(['wb.tab.chat', '截图 2', '地图', 'wb.tab.release', '过程']);
  expect(bar.more).toEqual([]);
  // 不用改代码的结论没有东西可发布
  expect(labels(tabBar(page, ticket({ noCode: true }), t, plugins).row)).not.toContain(
    'wb.tab.release',
  );
});

test('a tab the team built stands where it was put, under its own name', () => {
  const page = {
    ...DEFAULT_ITEM_PAGE,
    tabs: [{ id: 'my.a', name: '客户信息' }, { id: 'chat' }, { id: 'log', off: true as const }],
  };
  expect(labels(tabBar(page, ticket(), t, plugins).row)).toEqual(['客户信息', 'wb.tab.chat']);
});

test('a tab the team took off still opens from the conversation, last in the bar while it is open', () => {
  const page = {
    ...DEFAULT_ITEM_PAGE,
    tabs: [{ id: 'chat' }, { id: 'evidence' }, { id: 'log', name: '过程', off: true as const }],
  };
  const row = (open: string) => labels(tabBar(page, ticket(), t, plugins, open).row);
  expect(row('chat')).toEqual(['wb.tab.chat', 'wb.tab.evidence 2']);
  expect(row('log')).toEqual(['wb.tab.chat', 'wb.tab.evidence 2', '过程']);
  // Bot 停下来等人，要在这里接着做：不用点也在
  const stuck = ticket({ rail: { next: { round: 2, now: 'stuck' } } });
  expect(labels(tabBar(page, stuck, t, plugins, 'chat').row).at(-1)).toBe('过程');
  // 别人的标签没有这一说：没放上去就没有
  expect(row('map.tab')).toEqual(['wb.tab.chat', 'wb.tab.evidence 2']);
});
