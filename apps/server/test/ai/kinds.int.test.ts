// 事项的种类，加和改：过一遍共用的检查；AI 不能把说话的人自己加进去；限定了谁能改的，说话、按钮、SDK 一样拦。
// 整段流程在 test/item-kinds.int.test.ts。
import { expect, it } from 'vitest';
import { kindAdd, kindEdit } from '../../src/actions/item/kinds.ts';
import { change } from '../../src/actions/item/triage.ts';
import { newRequest } from '../../src/actions/request/new.ts';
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

it('限定了谁能建的：不在里面的人说话、按钮、接口、SDK 都建不了，也换不成这一种，原因一样', async () => {
  const b = bench();
  const limited = async (a: typeof change | typeof newRequest, kinds: string[]) => {
    const s = await b.demoSpace(a as typeof change);
    for (const p of ['assign', 'create'])
      await b.su.query(
        `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
         values ($1, $2, $3, 'project', $4)`,
        [s.workspaceId, s.viewer, `core:tickets:${p}`, s.projectId],
      );
    await b.su.query(
      `insert into roles (workspace_id, key, name, permissions)
       values ($1, 'demo_pm', '项目经理', '{core:tickets:view}')`,
      [s.workspaceId],
    );
    for (const kind of kinds)
      expect(await b.talk(s, s.userId, kindEdit, { kind, create_roles: ['项目经理'] })).toBeNull();
    const { key } = await b.newKey(s, s.viewer);
    return async (args: Record<string, unknown>) => [
      await b.talk(s, s.viewer, a as typeof change, args),
      b.refusal(await b.page(s, s.viewer, a as typeof change, args)),
      (await b.sdk(key, a as typeof change, args)).refused,
    ];
  };
  const make = await limited(newRequest, ['Bug', '需求']);
  expect(await make({ text: '导出太慢' })).toEqual(Array(3).fill('item_kind.none_to_create'));
  const turn = await limited(change, ['需求']);
  expect(await turn({ item: 'M-3', field: 'kind', value: '需求' })).toEqual(
    Array(3).fill('item_kind.no_create'),
  );
}, 60_000);

it('说「B-3」、其实是「M-3」：不动那一张，告诉人 3 号是哪张', async () => {
  const b = bench();
  const s = await b.demoSpace(change);
  const e = change.examples[2]!;
  const args = { ...b.argsOf(s, change, e), item: 'B-3' };
  expect(await b.talk(s, s.userId, change, args)).toBe('ticket.other_letter');
  const { key } = await b.newKey(s, s.userId);
  expect((await b.sdk(key, change, args)).refused).toBe('ticket.other_letter');
  expect(await b.runs(s)).toEqual([]);
}, 60_000);
