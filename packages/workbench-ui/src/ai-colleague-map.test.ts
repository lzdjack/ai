// 「等你决定」里提单的那几种：没找到代码的才问代码在哪，代码在没接进来的仓库里的照实说（docs/06 §16.20.1 第 40 条）
import type { ReleaseList, RequestView } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { decisionsOf } from './ai-colleague-map.ts';

const report = (x: { attach?: object; can?: object }) =>
  ({
    id: 'r1',
    title: '补打卡没有反应',
    attach: null,
    can: { attach: false },
    ...x,
  }) as RequestView;
const titleOf = (x: RequestView) => {
  const [d] = decisionsOf([], [], (k) => k, [x]);
  return [d?.kind, d?.title, d?.target];
};

it('没找到代码的，问代码在哪', () => {
  expect(titleOf(report({}))).toEqual(['place', 'aic.decide.place', 'r1']);
});

it('等人答要不要加进来的，说代码还没接进来', () => {
  const x = report({ attach: { repo: 'gate-sdk', state: 'ask' }, can: { attach: true } });
  expect(titleOf(x)).toEqual(['attach', 'aic.decide.attach', 'r1']);
});

it('接进来了、认不出怎么构建的，说还差构建命令', () => {
  const x = report({ attach: { repo: 'gate-sdk', state: 'no_build' } });
  expect(titleOf(x)).toEqual(['attach', 'aic.decide.no_build', 'r1']);
});

it('审核之后轮到我的（等复测、可以发正式）也在里面，没轮到我的不在', () => {
  const row = (group: string, state: string) => ({
    key: `k-${state}`,
    ticket_id: 't1',
    ticket_no: 'M-1',
    ticket_title: '排序反了',
    round_no: 1,
    stage: 'test',
    stages: { test: true, production: true },
    group,
    state,
    tester_id: 'u1',
    at: '2026-12-25T00:00:00Z',
  });
  const releases = {
    items: [row('waiting', 'pending_retest'), row('running', 'stale')],
    people: { u1: '张三' },
  } as unknown as ReleaseList;
  const list = decisionsOf([], [], (k) => k, [], releases);
  expect(list.map((x) => [x.kind, x.title, x.target])).toEqual([
    ['release', 'M-1 · wb.waiting.retest', 't1'],
  ]);
});
