// 事项的种类，加和改：过一遍共用的检查；AI 不能把说话的人自己加进去；限定了谁能改的，说话、按钮、SDK 一样拦。
// 整段流程在 test/item-kinds.int.test.ts。
import { expect, it } from 'vitest';
import { kindAdd, kindEdit } from '../../src/actions/item/kinds.ts';
import { change } from '../../src/actions/item/triage.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([kindAdd, kindEdit]);

it('AI 不能把说话的人自己的角色加进「谁能建、谁能改」，加别的可以；人自己在页面上可以', async () => {
  const b = bench();
  const s = await b.demoSpace(kindEdit);
  const own = { kind: '性能优化', edit_roles: ['所有者'] };
  expect(await b.talk(s, s.userId, kindEdit, own)).toBe('item_kind.own_role');
  const { key } = await b.newKey(s, s.userId);
  expect((await b.sdk(key, kindEdit, own)).refused).toBe('item_kind.own_role');
  const made = { name: '甲', prefix: 'J', hint: '甲类的事', create_roles: ['所有者'] };
  expect(await b.talk(s, s.userId, kindAdd, made)).toBe('item_kind.own_role');
  expect(await b.runs(s)).toEqual([]);

  expect(await b.talk(s, s.userId, kindEdit, { ...own, edit_roles: ['客服'] })).toBeNull();
  const { rows } = await b.su.query<{ id: string }>(
    "select id from roles where workspace_id = $1 and key = 'ws_owner'",
    [s.workspaceId],
  );
  s.picked.set('所有者', rows[0]!.id);
  expect(b.refusal(await b.page(s, s.userId, kindEdit, own))).toBeNull();
}, 60_000);

it('限定了谁能改的那一种：不在里面的人说话、按钮、SDK 都改不了，原因一样；加进去就能改', async () => {
  const b = bench();
  const s = await b.demoSpace(change);
  await b.su.query(
    `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
     values ($1, $2, 'core:tickets:assign', 'project', $3)`,
    [s.workspaceId, s.viewer, s.projectId],
  );
  const { rows } = await b.su.query<{ id: string }>(
    `insert into roles (workspace_id, key, name, permissions)
     values ($1, 'demo_pm', '项目经理', '{core:tickets:view}') returning id`,
    [s.workspaceId],
  );
  expect(await b.talk(s, s.userId, kindEdit, { kind: 'Bug', edit_roles: ['项目经理'] })).toBeNull();
  const e = change.examples[0]!;
  const { key } = await b.newKey(s, s.viewer);
  const tries = async () => [
    await b.talk(s, s.viewer, change, b.argsOf(s, change, e)),
    b.refusal(await b.page(s, s.viewer, change, b.argsOf(s, change, e))),
    (await b.sdk(key, change, b.argsOf(s, change, e))).refused,
  ];
  expect(await tries()).toEqual(Array(3).fill('item_kind.no_edit'));
  await b.su.query(
    `insert into role_bindings (workspace_id, user_id, role_id, scope_type, scope_id)
     values ($1, $2, $3, 'project', $4)`,
    [s.workspaceId, s.viewer, rows[0]!.id, s.projectId],
  );
  expect((await tries())[0]).toBeNull();
}, 60_000);
