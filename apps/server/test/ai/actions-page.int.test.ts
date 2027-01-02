// 打开页面、打开事项、筛选列表（docs/10 §3.6）：每个操作都要过的检查，再加它们自己的几条
import type { AiItem } from '@cloudcraft/core-protocol';
import { openLink, parseDeepLink } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { filterItems, openItem, openPage } from '../../src/actions/page/open.ts';
import { checkActions, useBench } from './action-checks.ts';
import type { DemoSpace } from './action-bench.ts';
import { asked } from './model.ts';

const bench = useBench();
checkActions([openPage, openItem, filterItems]);

/** 对话里最后一行打开的是哪里 */
async function opened(s: DemoSpace): Promise<AiItem['open']> {
  const { body } = await bench().call(s, s.userId, 'GET', '/ai/sessions');
  const main = (body as { items: { id: string; kind: string }[] }).items.find(
    (x) => x.kind === 'main',
  )!;
  const d = await bench().call(s, s.userId, 'GET', `/ai/sessions/${main.id}`);
  return (d.body as { items: AiItem[] }).items.findLast((x) => x.open)?.open;
}

it('说了以后对话里带着打开的是哪里；筛选按名字找到标签，找不到的说出有哪些', async () => {
  const b = bench();
  const s = await b.demoSpace(openItem);
  const m8 = s.items.get('M-8')!;
  expect(await b.talk(s, s.userId, openItem, { item: 'M-8', tab: 'code' })).toBeNull();
  expect(await opened(s)).toEqual({
    page: 'work',
    work: { type: 'ticket', id: m8 },
    tab: 'code',
    name: 'M-8 · 代码改动',
  });
  expect(await b.talk(s, s.userId, openPage, { page: 'runners' })).toBeNull();
  expect(await opened(s)).toEqual({ page: 'runners', name: '设置 · 执行器' });

  await b.su.query("update tickets set labels = '{紧急}' where id = $1", [m8]);
  expect(await b.talk(s, s.userId, filterItems, { label: '紧急' })).toBeNull();
  expect(await opened(s)).toMatchObject({
    page: 'work',
    filter: { scope: 'all', kind: null, phase: null, label: '紧急', fields: [] },
  });
  expect(await b.talk(s, s.userId, filterItems, { label: '不急' })).toBe('page.label_not_found');
  expect(await b.talk(s, s.userId, openPage, { page: 'project_settings', project: '没有的' })).toBe(
    'project.named_not_found',
  );
}, 60_000);

it('别的程序里没有界面：不说打开了，给内容和一个能打开的地址', async () => {
  const b = bench();
  const s = await b.demoSpace(openItem);
  const { key } = await b.newKey(s, s.userId);
  const r = await b.sdk(key, openPage, { page: 'members' });
  expect(r.refused).toBeNull();
  const link = openLink(s.workspaceId, { page: 'members' });
  const told = asked.at(-1)!.messages.findLast((m) => m.startsWith('toolResult: '));
  expect(told).toContain('Nothing was opened');
  expect(told).toContain(link);
  expect(r.events.find((x) => x.type === 'card')).toMatchObject({ link });
}, 60_000);

it('地址写进去的，读回来一样', () => {
  const ws = '00000000-0000-4000-8000-000000000001';
  const at = {
    page: 'work' as const,
    filter: {
      scope: 'mine' as const,
      kind: 'bug' as const,
      phase: 'waiting' as const,
      label: '登录:页',
      fields: [
        {
          connector_id: '00000000-0000-4000-8000-000000000002',
          key: 'mod:ule',
          name: '模块',
          values: [
            { id: '1', text: '支付 & 退款' },
            { id: '', text: '' },
          ],
        },
      ],
    },
  };
  expect(parseDeepLink(openLink(ws, at))).toEqual({ kind: 'page', workspace_id: ws, at });
  const work = { type: 'ticket' as const, id: ws };
  const item = { page: 'work' as const, work, tab: 'log' as const };
  expect(parseDeepLink(openLink(ws, item))).toEqual({
    kind: 'work',
    workspace_id: ws,
    work,
    tab: 'log',
  });
  expect(parseDeepLink(`cloudcraft://workspaces/${ws}/pages/nowhere`)).toBeNull();
});
