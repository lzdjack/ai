// 「打开」里照事项的页面配置列（docs/10 §8.1～§8.3、§17.16 第 33 条）。
import { DEFAULT_ITEM_PAGE, type PluginViewItem } from '@cloudcraft/core-protocol';
import { expect, test } from 'vitest';
import type { TicketDetailVM } from '../types.ts';
import { pluginTab, workTabs } from './index.ts';

const t = (k: string, v?: Record<string, unknown>) => (v?.n === undefined ? k : `${k} ${v.n}`);
const ticket = (over = {}) =>
  ({
    counts: { code: 3, evidence: 2 },
    delivered: true,
    flow: [{ kind: 'divider', text: '', round: 1 }],
    rail: {},
    ...over,
  }) as unknown as TicketDetailVM;
const view = (module_id: string, title: string) =>
  pluginTab({
    module_id,
    module_name: module_id,
    view_id: 'tab',
    title,
    ui: null,
  } as PluginViewItem);
const plugins = [view('cost', '费用'), view('visit', '回访')];
const menu = (...a: Parameters<typeof workTabs>) => workTabs(...a).menu.map((x) => x.label);

test('by default: the built-in ones in their order, 任务信息, then the plugins with whose they are', () => {
  const tabs = workTabs(DEFAULT_ITEM_PAGE, ticket(), t, plugins);
  expect(tabs.first).toMatchObject({ key: 'chat', label: 'pj.result' });
  expect(tabs.menu.map((x) => x.label)).toEqual([
    'wb.tab.code 3',
    'wb.tab.evidence 2',
    'wb.tab.log',
    'wb.tab.release',
    'pj.info',
    '费用',
    '回访',
  ]);
  expect(tabs.menu.at(-1)!.by).toBe('visit');
});

test('what the team put there: its order and names; its own tabs and the plugins after 任务信息', () => {
  const page = {
    ...DEFAULT_ITEM_PAGE,
    tabs: [
      { id: 'my.a', name: '客户信息' },
      { id: 'evidence', name: '截图' },
      { id: 'visit.tab' },
      { id: 'gone.tab' },
      { id: 'log', name: '过程' },
    ],
  };
  // 没有写「插件」这个位置，没单独排过的插件标签就不出现；没有名片的不显示
  expect(menu(page, ticket(), t, plugins)).toEqual([
    '截图 2',
    '过程',
    'pj.info',
    '客户信息',
    '回访',
  ]);
});

test('nothing in it, not in the menu', () => {
  const page = DEFAULT_ITEM_PAGE;
  // 不用改代码的结论没有东西可发布，也没有代码改动
  expect(menu(page, ticket({ noCode: true, counts: { code: 0, evidence: 1 } }), t)).toEqual([
    'wb.tab.evidence 1',
    'wb.tab.log',
    'pj.info',
  ]);
  // 第一轮还在做：只有日志；还没开始的连日志也没有
  const going = { delivered: false, counts: { code: 0, evidence: 0 } };
  expect(menu(page, ticket(going), t)).toEqual(['wb.tab.log', 'pj.info']);
  expect(menu(page, ticket({ ...going, flow: [] }), t)).toEqual(['pj.info']);
  // 没有单号的任务
  expect(menu(page, null, t, plugins)).toEqual(['pj.info']);
});

test('a tab the team took off: out of the menu, its name still known; there while one has to go on in it', () => {
  const page = {
    ...DEFAULT_ITEM_PAGE,
    tabs: [{ id: 'evidence' }, { id: 'log', name: '过程', off: true as const }],
  };
  const tabs = workTabs(page, ticket(), t, plugins);
  expect(tabs.menu.map((x) => x.label)).toEqual(['wb.tab.evidence 2', 'pj.info']);
  // 结果里的「看日志」照样打得开，标签写它的名字
  expect(tabs.name('log')).toBe('过程');
  expect(tabs.name('gone.tab')).toBeNull();
  // Bot 停下来等人，要在这里接着做：不用点也在
  const stuck = ticket({ rail: { next: { round: 2, now: 'stuck' } } });
  expect(menu(page, stuck, t)).toContain('过程');
});
