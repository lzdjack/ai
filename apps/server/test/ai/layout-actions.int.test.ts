// 页面布局：过一遍共用的检查；草稿起草以后别人存过新的不覆盖；撤回之前又存过新的一版，不撤。
import { expect, it } from 'vitest';
import {
  arrangePage,
  defaultLayout,
  revertLayout,
  saveLayout,
} from '../../src/actions/layout/layouts.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([saveLayout, arrangePage, revertLayout, defaultLayout]);

it('说一句话改事项页：去不掉的、叫错的、没有变化的说清楚；去掉的放得回来', async () => {
  const b = bench();
  const s = await b.demoSpace(arrangePage);
  const go = (...changes: object[]) => b.talk(s, s.userId, arrangePage, { changes } as never);
  expect(await go({ where: 'tabs', do: 'remove', what: '对话' })).toBe('item_page.kept');
  expect(await go({ where: 'tabs', do: 'remove', what: '合同' })).toMatch(/^item_page\.what/);
  expect(await go({ where: 'tabs', do: 'move', what: '对话', to: 'first' })).toBe(
    'item_page.nothing',
  );
  expect(await go({ where: 'actions', do: 'remove', what: '看原单' })).toBeNull();
  expect(
    await go(
      { where: 'actions', do: 'add', what: '看原单' },
      { where: 'tabs', do: 'move', what: '证据', to: 'after', next_to: '对话' },
      { where: 'fields', do: 'remove', what: '备注' },
    ),
  ).toBeNull();
}, 60_000);

it('后来又存过新的一版，前面那次撤不了；没有的那一版、叫错的地方说清楚；同一份草稿只存一次', async () => {
  const b = bench();
  const s = await b.demoSpace(revertLayout);
  const go = (a: typeof revertLayout, args: object) => b.talk(s, s.userId, a, args as never);
  expect(await go(revertLayout, { slot: '团队小部件', version_no: 9 })).toBe(
    'layout.version_not_found',
  );
  expect(await go(revertLayout, { slot: '首页' })).toBe('layout.slot_not_found');
  expect(await go(revertLayout, { slot: '团队小部件', version_no: 1 })).toBeNull();
  expect(await go(defaultLayout, { slot: '团队小部件' })).toBeNull();
  const [reverted, reset] = (await b.runs(s)).slice(-2);
  expect(await b.undo(s, s.userId, reverted!.id)).toBe('action.changed_since');
  expect(await b.undo(s, s.userId, reset!.id)).toBeNull();
  expect(await b.undo(s, s.userId, reverted!.id)).toBeNull();

  const d = await b.demoSpace(saveLayout);
  const draft = { draft_id: d.picked.get('草稿') };
  expect(await b.talk(d, d.userId, saveLayout, draft)).toBeNull();
  expect(await b.talk(d, d.userId, saveLayout, draft)).toBe('layout.draft_saved');
}, 60_000);
