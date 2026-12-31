// 模型分配：各过一遍共用的检查，再看几条特别的规矩。
import { expect, it } from 'vitest';
import { addAiRoute, editAiRoute, deleteAiRoute } from '../../src/actions/settings/ai.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([addAiRoute, editAiRoute, deleteAiRoute]);

it('没有最近跑分的模型不给用；别的空间的那一条碰不到', async () => {
  const b = bench();
  const [s, other] = [await b.demoSpace(addAiRoute), await b.demoSpace(addAiRoute)];
  for (const [a, more] of [
    [addAiRoute, { project: '商城' }],
    [editAiRoute, { route: 'model-a' }],
  ] as const)
    expect(await b.talk(s, s.userId, a, { ...more, model: '没跑过的' }), a.id).toBe(
      'engine_route.no_score',
    );
  const theirs = await b.watching(other, async () => {
    expect(await b.talk(s, s.userId, deleteAiRoute, { route: other.picked.get('model-a')! })).toBe(
      'engine_route.named_not_found',
    );
    return null;
  });
  expect(theirs.changes).toEqual({});
}, 60_000);
