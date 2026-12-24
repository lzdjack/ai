// 页面复现的结果（docs/06 §16.21 第 7 条）：同一份步骤在修前、修后的构建上各跑一遍，表里每一行一条。只有「修后还停在
// 断言上」和「只有修后页面崩溃」算没修好，别的说不清的都只写原因。
import { expect, it } from 'vitest';
import { browserOutcome, type BrowserRunFacts } from './browser-repro.ts';

const held = {
  entry_js_replaced: true,
  stale_prod_chunk_blocked: 0,
  dist_asset_hits: 3,
  page_crash: false,
};
type Over = Omit<Partial<BrowserRunFacts>, 'invariants'> & { invariants?: Partial<typeof held> };
const run = (o: Over = {}): BrowserRunFacts => ({
  passed: false,
  failed_on_assert: false,
  steps: [{ op: 'goto', ok: true }],
  ...o,
  invariants: { ...held, ...o.invariants },
});
const pass = run({ passed: true });
const assert = run({ failed_on_assert: true });
/** stopped on a click */
const stuck = run();
const shut = run({ steps: [{ op: 'goto', ok: false }] });
const crash = run({ invariants: { page_crash: true } });
const old = { stale_prod_chunk_blocked: 1 };

it.each<[string, BrowserRunFacts, BrowserRunFacts, string]>([
  ['浏览器起不来', run({ stopped: 'start' }), run({ stopped: 'start' }), 'no_browser'],
  ['修后那遍没登录上', assert, run({ stopped: 'sign_in' }), 'sign_in'],
  ['登录前页面就打不开', run({ stopped: 'env' }), pass, 'env'],
  ['第一个 goto 打不开', shut, shut, 'env'],
  ['修后页面崩溃，修前没崩', assert, crash, 'broken'],
  [
    '修后一打开就崩，goto 也没成',
    assert,
    run({ steps: [{ op: 'goto', ok: false }], invariants: { page_crash: true } }),
    'broken',
  ],
  ['修后浏览器中途断开', assert, run({ stopped: 'lost' }), 'lost'],
  [
    '打开页面时浏览器断开',
    assert,
    run({ stopped: 'lost', steps: [{ op: 'goto', ok: false }] }),
    'lost',
  ],
  [
    '页面用了线上的旧代码',
    run({ failed_on_assert: true, invariants: old }),
    run({ failed_on_assert: true, invariants: old }),
    'assets',
  ],
  ['修前就全过', pass, pass, 'not_before'],
  ['修前停在点击上', stuck, pass, 'before_broke'],
  ['修前页面就崩', crash, pass, 'before_broke'],
  ['修前停在断言、修后全过', assert, pass, 'proved'],
  ['修后也停在断言上', assert, assert, 'broken'],
  ['修后停在点击上', assert, stuck, 'after_broke'],
])('%s', (_name, base, head, want) => {
  const r = browserOutcome(base, head);
  expect(r.kind === 'unproven' ? r.code : r.kind).toBe(want);
});
