// 角色、认不出的人：各过一遍共用的检查，再看只能分派工单的人也能把一张单先给别人。
import { expect, it } from 'vitest';
import { unknownPerson } from '../../src/actions/members/identities.ts';
import { addRole, deleteRoleAction, editRole } from '../../src/actions/members/roles.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([addRole, editRole, deleteRoleAction, unknownPerson]);

it('看不了成员目录、能分派工单的人，按编号给这张单找人；说名字不告诉他有谁；关联账号他做不了', async () => {
  const b = bench();
  const s = await b.demoSpace(unknownPerson);
  await b.su.query(
    `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
     values ($1, $2, 'core:tickets:assign', 'project', $3)`,
    [s.workspaceId, s.viewer, s.projectId],
  );
  const url = `/identity-issues/${s.picked.get('M-41')}/resolve`;
  const user_id = s.picked.get('王敏');
  const say = { issue: 'M-41', do: 'temp_override', member: '王敏' };
  expect(await b.talk(s, s.viewer, unknownPerson, say)).toBe('auth.forbidden');
  const bind = await b.call(s, s.viewer, 'POST', url, { body: { action: 'bind', user_id } });
  expect(b.refusal(bind)).toBe('auth.forbidden');
  const give = { action: 'temp_override', user_id };
  expect(b.refusal(await b.call(s, s.viewer, 'POST', url, { body: give }))).toBeNull();
}, 60_000);
