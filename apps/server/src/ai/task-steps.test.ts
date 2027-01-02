// 每步用了多久由系统算（docs/10 §17.15 第 2 条）：从第一次报在做，到报做完
import { expect, it } from 'vitest';
import { shownSteps, timed } from './task-steps.ts';

const step = (title: string, state: 'todo' | 'doing' | 'done') => ({ title, state });

it('在做的记开始时间，做完结算；没报过在做的说不清', () => {
  const a = timed([], [step('a', 'doing'), step('b', 'todo'), step('c', 'todo')], 1000);
  const b = timed(a, [step('a', 'done'), step('b', 'doing'), step('c', 'todo')], 4000);
  const c = timed(b, [step('a', 'done'), step('b', 'done'), step('c', 'done')], 9000);
  expect(shownSteps(a).map((x) => x.ms)).toEqual([null, null, null]);
  expect(shownSteps(b).map((x) => x.ms)).toEqual([3000, null, null]);
  expect(shownSteps(c).map((x) => x.ms)).toEqual([3000, 5000, null]);
});

it('做完又接着做，两段加起来；换了顺序、多了一步都按标题认', () => {
  const a = timed([], [step('a', 'doing')], 0);
  const b = timed(a, [step('a', 'done')], 1000);
  const c = timed(b, [step('new', 'done'), step('a', 'doing')], 5000);
  const d = timed(c, [step('a', 'done'), step('new', 'done')], 7000);
  expect(shownSteps(c)[1]!.ms).toBeNull();
  expect(shownSteps(d)[0]).toEqual({ title: 'a', state: 'done', ms: 3000 });
});

it('没列过的是空的', () => expect(shownSteps(null)).toEqual([]));
