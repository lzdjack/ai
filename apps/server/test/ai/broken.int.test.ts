// 故意弄断、两边同时改（docs/10 §13.4、§14.4），场景在 broken.ts
import { expect, it } from 'vitest';
import { useBench } from './action-checks.ts';
import { BROKEN } from './broken.ts';

const bench = useBench();

it.each(Object.entries(BROKEN))(
  '%s',
  async (_, run) => {
    for (const [what, wrong] of await run(bench())) expect(wrong, what).toEqual([]);
  },
  60_000,
);
