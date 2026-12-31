// 自动再试（docs/10 §13.3）：过一会儿会好的才再试；交给对方了、没有回话的可能已经做了，一次都不能再试
import { expect, it } from 'vitest';
import { refusing } from '../src/ai/as-owner.ts';
import { outcomeOf, UNANSWERED } from '../src/ai/outlet.ts';
import { retrying } from '../src/ai/why-not.ts';
import { ApiFailure } from '../src/service/errors.ts';

const tried = async (e: Error) => {
  let n = 0;
  const run = () => (n++, Promise.reject(e));
  await retrying(run, { times: 3, waitMs: 1 }, new AbortController().signal).catch(() => {});
  return n;
};

it('同样是 502：对方没接上的再试，不确定做成没有的只做一次，告诉 AI 别再做', async () => {
  const unsure = new ApiFailure(502, 'capability.unsure');
  expect(await tried(new ApiFailure(503, 'capability.unavailable'))).toBe(4);
  expect(await tried(unsure)).toBe(1);
  const said = await refusing(() => Promise.reject(unsure));
  expect(said).toMatchObject({ open: 'unsure' });
  expect(said.text).toContain('Do NOT do it again');
  expect(said.text).not.toContain('Not done');
});

it('列结果只有一种说法：没回答的不确定，后台没做完的还在做，做完了照结果', () => {
  const c = (status: string, resultRef: string | null = null, effect = 'irreversible') => ({
    effect,
    status,
    resultRef,
  });
  const bg = { working: true };
  expect(outcomeOf(c('claimed'), bg)).toBe('working');
  // 会话换过手，认领先记成了不确定，后台那次还没说结果
  expect(outcomeOf(c('in_doubt'), bg)).toBe('working');
  expect(outcomeOf(c('claimed', null, 'read'), bg)).toBe('working');
  expect(outcomeOf(c('in_doubt', UNANSWERED), bg)).toBe('in_doubt');
  expect(outcomeOf(c('in_doubt', UNANSWERED, 'read'))).toBe('in_doubt');
  expect(outcomeOf(c('succeeded'), bg)).toBe('done');
  expect(outcomeOf(c('failed'), bg)).toBe('failed');
  expect(outcomeOf(c('in_doubt'))).toBe('in_doubt');
});
