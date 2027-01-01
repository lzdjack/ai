// 团队自己加的字段，给一种事项加、改、去掉：过一遍共用的检查（填一张单的在 actions-item-*.int.test.ts，它是事项的操作）。
// 限定了谁能改的，说话、按钮、SDK 一样拦。整段流程在 test/item-fields.int.test.ts。
import { expect, it } from 'vitest';
import { kindDropField, kindSetField, setField } from '../../src/actions/item/fields.ts';
import { kindEdit } from '../../src/actions/item/kinds.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([kindSetField, kindDropField]);

it('限定了谁能改的那一种：不在里面的人说话、按钮、SDK 都填不了，原因一样', async () => {
  const b = bench();
  const s = await b.demoSpace(setField);
  await b.su.query(
    `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
     values ($1, $2, 'core:tickets:assign', 'project', $3)`,
    [s.workspaceId, s.viewer, s.projectId],
  );
  const e = setField.examples[0]!;
  const args = b.argsOf(s, setField, e);
  expect(
    await b.talk(s, s.userId, kindEdit, { kind: '性能优化', edit_roles: ['项目经理'] }),
  ).toBeNull();
  const { key } = await b.newKey(s, s.viewer);
  expect([
    await b.talk(s, s.viewer, setField, args),
    b.refusal(await b.page(s, s.viewer, setField, args)),
    (await b.sdk(key, setField, args)).refused,
  ]).toEqual(Array(3).fill('item_kind.no_edit'));
}, 60_000);

it('说一个没有的字段、填得不对、说的是去掉了的：不动，原因说清楚', async () => {
  const b = bench();
  const s = await b.demoSpace(setField);
  const say = (field: string, value: unknown) =>
    b.talk(s, s.userId, setField, { item: 'P-15', field, value });
  expect(await say('客户', '远航')).toBe('item_field.named_not_found');
  expect(await say('现在几秒', '很慢')).toBe('item_field.not_number');
  expect(await say('影响的页面', ['设置页'])).toBe('item_field.option_not_found');
  expect(
    await b.talk(s, s.userId, kindDropField, { kind: '性能优化', field: '现在几秒' }),
  ).toBeNull();
  expect(await say('现在几秒', 5)).toBe('item_field.off');
}, 60_000);
