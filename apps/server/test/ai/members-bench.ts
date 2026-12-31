// 演示空间里「设置 · 成员与身份」这一块（action-bench.ts 用）：例子里说到的同事、部门、角色、邀请、外部账号都先备好，页面上
// 每个按钮送的是什么也写在这里。
import crypto from 'node:crypto';
import type {
  IdentityIssueList,
  InvitationList,
  MemberList,
  OrgUnitList,
  RoleList,
} from '@cloudcraft/core-protocol';
import { withWorkspaceTx } from '../../src/db/client.ts';
import {
  identities,
  identityIssues,
  orgUnitMembers,
  orgUnits,
  roleBindings,
  roles,
  workspaceInvitations,
} from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { newTicket } from '../new-ticket.ts';
import type { Args, PageAt, Press, Ready, Stage } from './action-stages.ts';

/** 全库不能重的那种摘要 */
const hash = () => crypto.randomBytes(32).toString('hex');

/** 周宁在前端组，王敏在测试组；两位都是「成员」 */
async function team({ s, db, su, picked }: Ready) {
  const { rows } = await su.query<{ id: string }>(
    "insert into users (email, display_name) values ($1, '周宁') returning id",
    [`zhouning-${s.workspaceId}@test.local`],
  );
  picked.set('周宁', rows[0]!.id);
  await su.query('insert into workspace_members (workspace_id, user_id) values ($1, $2)', [
    s.workspaceId,
    rows[0]!.id,
  ]);
  await withWorkspaceTx(db, s, async (tx, ctx) => {
    const builtin = await tx.select().from(roles);
    const named = {
      member: '成员',
      ws_admin: '管理员',
      proj_lead: '项目负责人',
      external_collab: '外部协作者',
    };
    for (const [key, name] of Object.entries(named))
      picked.set(name, builtin.find((r) => r.key === key)!.id);
    for (const who of ['周宁', '王敏'])
      await insertRow(tx, ctx, roleBindings, {
        userId: picked.get(who)!,
        roleId: picked.get('成员')!,
        scopeType: 'workspace',
      });
    for (const [name, permissions] of [
      ['测试员', ['core:tickets:view', 'core:tickets:cancel']],
      ['旧角色', ['core:tickets:view']],
      ['试用岗', ['core:tickets:view']],
    ] as const) {
      const r = await insertRow(tx, ctx, roles, {
        key: `custom_${name}`,
        name,
        permissions: [...permissions],
      });
      picked.set(name, r.id);
    }
    await insertRow(tx, ctx, roleBindings, {
      userId: picked.get('王敏')!,
      roleId: picked.get('测试员')!,
      scopeType: 'workspace',
    });
    for (const name of ['前端组', '测试组', '临时组', '老项目组']) {
      const u = await insertRow(tx, ctx, orgUnits, { name });
      picked.set(name, u.id);
    }
    for (const [who, unit] of [
      ['周宁', '前端组'],
      ['王敏', '测试组'],
    ] as const)
      await insertRow(tx, ctx, orgUnitMembers, {
        userId: picked.get(who)!,
        orgUnitId: picked.get(unit)!,
        isPrimary: true,
      });
    for (const email of ['zhao@example.com', 'qian@example.com']) {
      const x = await insertRow(tx, ctx, workspaceInvitations, {
        invitedEmail: email,
        tokenHash: hash(),
        shortCodeHash: hash(),
        presetRoleId: picked.get('成员')!,
        createdBy: s.userId,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      picked.set(email, x.id);
    }
    for (const [who, externalId] of [
      ['周宁', 'old-zhou'],
      ['王敏', 'old-wang'],
    ] as const) {
      const x = await insertRow(tx, ctx, identities, {
        userId: picked.get(who)!,
        connectorId: picked.get('示例工单源')!,
        externalId,
        externalDisplay: externalId,
      });
      picked.set(externalId, x.id);
    }
  });
}

/** 收进来的 M-41 上写的人，认不出是谁 */
async function unknown(x: Ready) {
  await team(x);
  // 试这个操作时，例子里说到的单子已经建好了；考题库时没有
  let id = x.items.get('M-41');
  if (!id) {
    ({ id } = await newTicket(x.db, x.s, { title: '示例 M-41', body: '点了没反应' }));
    await x.su.query('update tickets set seq_no = 41 where id = $1', [id]);
  }
  const issue = await withWorkspaceTx(x.db, x.s, (tx, ctx) =>
    insertRow(tx, ctx, identityIssues, {
      projectId: x.s.projectId,
      ticketId: id,
      connectorId: x.picked.get('示例工单源')!,
      externalId: 'who-is-this',
      externalDisplay: '那个人',
    }),
  );
  // 页面上点的是「认不出的人」这一条，不是单子
  x.items.delete('M-41');
  x.picked.set('M-41', issue.id);
}

const unitOf = async ({ get, id }: PageAt, name: unknown) =>
  (await get<OrgUnitList>('/org-units')).items.find((u) => u.id === id(name))!;
const roleOf = async ({ get, id }: PageAt, name: unknown) =>
  (await get<RoleList>('/roles')).items.find((r) => r.id === id(name))!;
const memberOf = async ({ get, id }: PageAt, name: unknown) =>
  (await get<MemberList>('/members')).items.find((m) => m.user_id === id(name))!;
const names = (x: unknown) => (x ?? []) as string[];
const PERMISSIONS: Record<string, string> = {
  分派工单: 'core:tickets:assign',
  退回工单: 'core:tickets:cancel',
};

const BUTTONS: Record<string, (x: PageAt) => Promise<Press>> = {
  'members.invite': async (x) => {
    const { args, id, get } = x;
    const role = args.role ? await roleOf(x, args.role) : null;
    await get<InvitationList>('/invitations');
    return {
      url: '/invitations',
      body: {
        role_key: role?.key ?? 'member',
        ...(args.email ? { email: args.email } : {}),
        ...(args.department ? { org_unit_id: id(args.department) } : {}),
      },
    };
  },
  'members.revoke_invitation': async ({ args, id, get }) => {
    const { items } = await get<InvitationList>('/invitations');
    const { rev } = items.find((i) => i.id === id(args.invitation))!;
    return { method: 'DELETE', url: `/invitations/${id(args.invitation)}?rev=${rev}` };
  },
  'members.deactivate': async ({ args, id }) => ({
    url: `/members/${id(args.member)}/deactivate`,
    body: { successor_user_id: id(args.successor) },
  }),
  'members.departments': async (x) => {
    const { args, id } = x;
    const m = await memberOf(x, args.member);
    const gone = names(args.remove).map(id);
    const kept = m.org_units.filter((u) => !gone.includes(u.org_unit_id));
    const added = (args.add ?? []) as { department: string; until?: string }[];
    return {
      method: 'PUT',
      url: `/members/${m.user_id}/org-units`,
      body: {
        primary_org_unit_id: args.primary
          ? id(args.primary)
          : (kept.find((u) => u.is_primary)?.org_unit_id ?? null),
        secondments: [
          ...kept
            .filter((u) => !u.is_primary)
            .map(({ org_unit_id, expires_at }) => ({ org_unit_id, expires_at })),
          ...added.map((a) => ({ org_unit_id: id(a.department), expires_at: a.until ?? null })),
        ],
      },
    };
  },
  'members.reset_link': async ({ args, id }) => ({ url: `/members/${id(args.member)}/reset-link` }),
  'members.roles': async (x) => {
    const { args, id, get } = x;
    const m = await memberOf(x, args.member);
    const { items } = await get<RoleList>('/roles');
    const now = items.filter((r) => m.roles.includes(r.key)).map((r) => r.id);
    const gone = names(args.remove).map(id);
    return {
      method: 'PUT',
      url: `/members/${m.user_id}/roles`,
      body: {
        role_ids: [...now.filter((r) => !gone.includes(r)), ...names(args.add).map(id)],
      },
    };
  },
  'members.add_unit': async ({ args, id }) => ({
    url: '/org-units',
    body: { name: args.name, ...(args.parent ? { parent_id: id(args.parent) } : {}) },
  }),
  'members.edit_unit': async (x) => {
    const { args, id } = x;
    const { id: at, rev } = await unitOf(x, args.department);
    return {
      method: 'PATCH',
      url: `/org-units/${at}`,
      body: {
        rev,
        ...(args.name ? { name: args.name } : {}),
        ...(args.parent ? { parent_id: id(args.parent) } : {}),
        ...(args.lead ? { lead_user_id: id(args.lead) } : {}),
      },
    };
  },
  'members.unit_projects': async (x) => {
    const u = await unitOf(x, x.args.department);
    const [{ access }] = x.args.projects as [{ access: string }];
    return {
      method: 'PATCH',
      url: `/org-units/${u.id}`,
      body: {
        rev: u.rev,
        default_package: { projects: [{ project_id: x.s.projectId, access }] },
      },
    };
  },
  'members.delete_unit': async (x) => {
    const { id, rev } = await unitOf(x, x.args.department);
    return { method: 'DELETE', url: `/org-units/${id}?rev=${rev}` };
  },
  'members.add_role': async ({ args, id }) => ({
    url: '/roles',
    body: { name: args.name, from_role_id: id(args.from) },
  }),
  'members.edit_role': async (x) => {
    const { args } = x;
    const r = await roleOf(x, args.role);
    const gone = names(args.remove).map((n) => PERMISSIONS[n]);
    const more = names(args.add).map((n) => PERMISSIONS[n]!);
    return {
      method: 'PATCH',
      url: `/roles/${r.id}`,
      body: {
        rev: r.rev,
        ...(args.name
          ? { name: args.name }
          : { permissions: [...r.permissions.filter((k) => !gone.includes(k)), ...more] }),
      },
    };
  },
  'members.delete_role': async (x) => {
    const { id, rev } = await roleOf(x, x.args.role);
    return { method: 'DELETE', url: `/roles/${id}?rev=${rev}` };
  },
  'members.bind_identity': async ({ args, id }) => ({
    url: '/identities',
    body: {
      user_id: id(args.member),
      connector_id: id(args.connector),
      external_id: args.external_id,
      external_display: args.external_id,
    },
  }),
  'members.unbind_identity': async ({ args, id }) => ({
    method: 'DELETE',
    url: `/identities/${id(args.identity)}`,
  }),
  'members.unknown_person': async ({ args, id, get }) => {
    await get<IdentityIssueList>('/identity-issues');
    return {
      url: `/identity-issues/${id(args.issue)}/resolve`,
      body: { action: args.do, ...(args.member ? { user_id: id(args.member) } : {}) } as Args,
    };
  },
};

const MORE: Record<string, Partial<Stage>> = {
  'members.invite': { once: 'invitation.already_shown' },
  'members.reset_link': { no_mail: true, once: 'member.reset_link_shown' },
  'members.unknown_person': { from: 'new', ready: unknown },
};

export const MEMBER_STAGES: Record<string, Stage> = Object.fromEntries(
  Object.entries(BUTTONS).map(([id, press]) => [id, { ready: team, press, ...MORE[id] }]),
);
