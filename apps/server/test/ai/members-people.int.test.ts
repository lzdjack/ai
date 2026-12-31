// 成员：调部门、改角色各过一遍共用的检查，再看 AI 不能给说话的人自己加权限，人自己在页面上照样能改。
import { expect, it } from 'vitest';
import type { Action } from '../../src/actions/define.ts';
import { memberDepartments, memberRolesAction } from '../../src/actions/members/people.ts';
import { editRole } from '../../src/actions/members/roles.ts';
import { unitProjects } from '../../src/actions/members/units.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([memberDepartments, memberRolesAction]);

it('AI 不能给说话的人自己加权限：加角色、进部门、给自己的部门和角色加；去掉的、给别人的照常', async () => {
  const b = bench();
  const s = await b.demoSpace(memberRolesAction);
  // 说话的人有「测试员」这个角色，也在测试组里
  await b.su.query(
    `insert into role_bindings (workspace_id, user_id, role_id, scope_type) values ($1, $2, $3, 'workspace')`,
    [s.workspaceId, s.userId, s.picked.get('测试员')],
  );
  await b.su.query(
    'insert into org_unit_members (workspace_id, user_id, org_unit_id, is_primary) values ($1, $2, $3, true)',
    [s.workspaceId, s.userId, s.picked.get('测试组')],
  );
  const mine: [Action, object][] = [
    [memberRolesAction, { member: '我', add: ['管理员'] }],
    [memberRolesAction, { member: s.userId, add: ['管理员'] }],
    [memberDepartments, { member: '我', add: [{ department: '前端组' }] }],
    [memberDepartments, { member: '我', primary: '前端组' }],
    [unitProjects, { department: '测试组', projects: [{ project: '商城', access: 'write' }] }],
    [editRole, { role: '测试员', add: ['分派工单'] }],
  ];
  for (const [a, args] of mine)
    expect(await b.watching(s, () => b.talk(s, s.userId, a, args as never)), a.id).toEqual({
      refused: 'member.ai_self_access',
      changes: {},
    });
  const fine: [Action, object][] = [
    [memberRolesAction, { member: '我', remove: ['测试员'] }],
    [memberDepartments, { member: '我', remove: ['测试组'] }],
    [editRole, { role: '测试员', add: ['分派工单'] }],
    [unitProjects, { department: '测试组', projects: [{ project: '商城', access: 'write' }] }],
  ];
  for (const [a, args] of fine)
    expect(await b.talk(s, s.userId, a, args as never), a.id).toBeNull();
  // 人自己在页面上点的，照页面上的规矩来
  const { items } = (await b.call(s, s.userId, 'GET', '/members')).body as {
    items: { user_id: string }[];
  };
  expect(items.some((m) => m.user_id === s.userId)).toBe(true);
  const press = await b.call(s, s.userId, 'PUT', `/members/${s.userId}/org-units`, {
    body: { primary_org_unit_id: s.picked.get('前端组'), secondments: [] },
  });
  expect(press.status).toBe(204);
}, 60_000);
