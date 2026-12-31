// 没有漏掉的操作（docs/10 §3.3、§14.2）：服务端登记的每个会改东西的接口，都写明了对应哪个操作，或者为什么不给 AI。
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { ACTIONS } from '../../src/actions/index.ts';
import { allRoutes } from '../../src/all-routes.ts';
import { STAGES } from './action-stages.ts';
import { actionsOf, ENDPOINTS } from './endpoint-actions.ts';
import { QUESTIONS, touches } from './exam-paper.ts';

const READS = ['GET', 'HEAD', 'OPTIONS'];

it('每个会改东西的接口都写明了对应哪个操作，或者为什么不给 AI', async () => {
  const there = (await allRoutes()).flatMap((r) =>
    [r.method]
      .flat()
      .filter((m) => !READS.includes(m))
      .map((m) => `${m} ${r.url}`),
  );
  expect(there.length).toBeGreaterThan(200);
  expect(
    there.filter((x) => !actionsOf(x)),
    '这些接口没写对应哪个操作，写进 endpoint-actions.ts',
  ).toEqual([]);
  const known = new Set(there.map((x) => x.replace('/v1/workspaces/:ws/', '~/')));
  expect(
    Object.keys(ENDPOINTS).filter((x) => !known.has(x)),
    '这些接口已经没有了',
  ).toEqual([]);
});

it('表里写的操作都有；页面上有按钮的操作，都有接口用到它', () => {
  const written = new Set(Object.keys(ENDPOINTS).flatMap((x) => actionsOf(x)!));
  const ids = ACTIONS.map((a) => a.id);
  expect([...written].filter((x) => !ids.includes(x))).toEqual([]);
  expect(ids.filter((x) => !written.has(x) && !STAGES[x]!.no_button)).toEqual([]);
});

/** 不经过清单、自己写了操作编号的地方 */
const WRITTEN_IN = [
  'apps/desktop/src/renderer/app.tsx',
  'apps/mobile/lib/core/ticket.dart',
  'apps/mobile/lib/pages/ai_form_card.dart',
  'apps/mobile/lib/pages/card_press.dart',
  'apps/server/src/ai/action-names.ts',
  'packages/workbench-ui/src/ai-form.tsx',
];

it('页面和考题里写的操作编号都还有：改了名字，用到它的地方要一起改（docs/10 §3.6）', () => {
  const ids = new Set(ACTIONS.map((a) => a.id));
  const groups = [...new Set([...ids].map((x) => x.split('.')[0]))].join('|');
  const id = new RegExp(`'((?:${groups})\\.(?!dart')[a-z_]+)'`, 'g');
  for (const file of WRITTEN_IN) {
    const text = fs.readFileSync(path.resolve(import.meta.dirname, '../../../..', file), 'utf8');
    const used = [...text.matchAll(id)].map((m) => m[1]!);
    expect(used.length, file).toBeGreaterThan(0);
    expect(
      used.filter((x) => !ids.has(x)),
      file,
    ).toEqual([]);
  }
  const asked = QUESTIONS.flatMap(touches).filter((x) => x.includes('.'));
  expect(asked.filter((x) => !ids.has(x))).toEqual([]);
});
