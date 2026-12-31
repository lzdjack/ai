// AI 同事的动态、确认卡、话题：过一遍共用的检查；别人的看不到；答过的卡发不了；关于同一张单的话题只有一个。
import type { AiSessionList } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { newTopic, readFeed, sendCard } from '../../src/actions/colleague/inbox.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([readFeed, sendCard, newTopic]);

it('只管自己的：别人的动态标不了；答过的卡不再发；没有等确认的说清楚', async () => {
  const b = bench();
  const feed = await b.demoSpace(readFeed);
  expect(await b.talk(feed, feed.viewer, readFeed, { item: '早上的汇总' })).toBe(
    'feed.named_not_found',
  );
  const url = `/ai/feed/${feed.picked.get('早上的汇总')}/read`;
  expect((await b.call(feed, feed.viewer, 'POST', url)).status).toBe(404);

  const s = await b.demoSpace(sendCard);
  expect(await b.talk(s, s.viewer, sendCard, {})).toBe('ai.card_gone');
  expect(await b.talk(s, s.userId, sendCard, { card: '没有这张' })).toBe('ai.card_not_found');
  await b.su.query("update ai_approvals set status = 'denied' where workspace_id = $1", [
    s.workspaceId,
  ]);
  expect(await b.talk(s, s.userId, sendCard, {})).toBe('ai.card_gone');
}, 60_000);

it('关于一张单开两次是同一个话题；看不见的单开不了', async () => {
  const b = bench();
  const s = await b.demoSpace(undefined);
  const open = (who: string, args: object) => b.talk(s, who, newTopic, args as never);
  const topics = async () => {
    const { body } = await b.call(s, s.userId, 'GET', '/ai/sessions');
    return (body as AiSessionList).items.filter((x) => x.kind === 'topic').map((x) => x.title);
  };
  const [no] = [...s.items.keys()];
  expect(await open(s.userId, { title: '周报' })).toBeNull();
  expect(await open(s.userId, { item: no })).toBeNull();
  expect(await open(s.userId, { item: no })).toBeNull();
  expect((await topics()).sort()).toEqual(['周报', `示例 ${no}`].sort());
  expect(await open(s.outsider, { item: no })).toBe('ticket.not_found');
}, 60_000);
