// 成员：调部门、改角色、停用每次先确认；邀请和重置密码的链接只给点按钮的人看一次，AI 只把表单填好。
import {
  CreateInvitationRequest,
  SetMemberOrgUnitsRequest,
  SetMemberRolesRequest,
  type MemberHandover,
} from '@cloudcraft/core-protocol';
import { onTopOf } from '../../db/write.ts';
import { Type, type Static } from 'typebox';
import { randomToken } from '../../service/auth-crypto.ts';
import { ApiFailure } from '../../service/errors.ts';
import {
  createInvitation,
  invitable,
  newInvitationSecrets,
  revokeInvitation,
  type InvitationSecrets,
} from '../../service/iam-service.ts';
import type { Tx } from '../../db/client.ts';
import { roles as roleRows } from '../../db/schema/index.ts';
import { tr } from '../../service/i18n.ts';
import {
  deactivatable,
  deactivateMember,
  handoverTo,
  heldBy,
  memberResetLink,
  resettable,
} from '../../service/member-service.ts';
import { memberUnits, setMemberOrgUnits, unitsWanted } from '../../service/org-service.ts';
import { memberRoles, rolesWanted, setMemberRoles } from '../../service/role-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { beforeAfter, Rev, row, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import {
  INVITATION,
  MEMBER,
  MemberRef,
  none,
  notForSelf,
  ORG_UNIT,
  ROLE,
  RoleRef,
  unitPaths,
  UnitRef,
} from './targets.ts';

const closed = { additionalProperties: false };
const same = {
  page: 'members',
  permission: 'core:members:manage',
  on: MEMBER,
  ref: 'member',
} as const;
const Invite = CreateInvitationRequest.properties;

interface InviteArgs {
  email?: string;
  role?: string;
  department?: string;
  role_key?: string;
  org_unit_id?: string;
  project_ids?: string[];
  ttl_hours?: number;
}
/** 说的名字换成页面送的那几项 */
async function invited(tx: Tx, a: InviteArgs) {
  const role = a.role ? await ROLE.find(tx, a.role, false) : null;
  const unit = a.department ? await ORG_UNIT.find(tx, a.department, false) : null;
  const role_key = a.role_key ?? role?.key;
  const org_unit_id = a.org_unit_id ?? unit?.id;
  return {
    email: a.email,
    project_ids: a.project_ids,
    ttl_hours: a.ttl_hours,
    role_key,
    org_unit_id,
  };
}

export const invite = defineAction({
  id: 'members.invite',
  page: 'members',
  description:
    '邀请一个人加入这个空间。你把邮箱、角色、部门填好，人在打开的表单里生成邀请链接，自己发给对方。链接只给人看一次，你看不到。',
  use_when: '人要请新同事、外部的人进这个空间。',
  not_for: '给已经在空间里的人改角色、调部门；作废发出去的邀请；重置密码。',
  examples: [
    {
      say: '邀请 lin@example.com 进来，角色给成员',
      args: { email: 'lin@example.com', role: '成员' },
    },
    { say: '拉一个新同事进前端组', args: { department: '前端组' } },
    { say: '帮我生成一个邀请链接，给外部协作者用', args: { role: '外部协作者' } },
  ],
  input: Type.Object(
    {
      email: Type.Optional({
        ...Invite.email,
        description: '只给这个邮箱用；人没说就不写',
      }),
      role: Type.Optional(said('进来以后是什么角色，用人说的名字；人没说就不写，表单里能选')),
      department: Type.Optional(said('进哪个部门，用人说的名字；人没说就不写')),
      role_key: Type.Optional(Invite.role_key),
      org_unit_id: Invite.org_unit_id,
      project_ids: Invite.project_ids,
      ttl_hours: Invite.ttl_hours,
    },
    closed,
  ),
  page_only: ['role_key', 'org_unit_id', 'project_ids', 'ttl_hours'],
  level: 'person',
  permission: 'core:members:invite',
  on: SPACE,
  ref: null,
  check: (tx, userId, _w, a) =>
    refusalFrom(async () => a && invitable(tx, userId, await invited(tx, a))),
  // 链接和口令只还给点按钮的人，不进操作记录
  repeat: 'safe',
  prepare: async () => newInvitationSecrets(),
  async run(tx, ctx, userId, _w, a, { prepared }) {
    const { role_key, ...rest } = await invited(tx, a);
    if (!role_key) throw new ApiFailure(400, 'invitation.role_unknown');
    const made = await createInvitation(
      tx,
      ctx,
      userId,
      { ...rest, role_key },
      prepared as InvitationSecrets,
    );
    return {
      who: a.email ?? tr('ai.card.member.anyone'),
      invitation_id: made.id,
      expires_at: made.expiresAt.toISOString(),
    };
  },
  fix: 'remove',
  async form(tx, _userId, _w, a) {
    const { email, role_key, org_unit_id } = await invited(tx, a);
    return { email, role_key, org_unit_id };
  },
  async card(tx, _userId, _w, a) {
    const role = a.role && (await ROLE.find(tx, a.role, false)).name;
    const unit = a.department && (await ORG_UNIT.find(tx, a.department, false)).path;
    return {
      text: tr('ai.card.member.invite'),
      fields: [
        ...(a.email ? [row('email', a.email)] : []),
        ...(role ? [row('role', role)] : []),
        ...(unit ? [row('department', unit)] : []),
      ],
    };
  },
});

export const revokeInvite = defineAction({
  id: 'members.revoke_invitation',
  page: 'members',
  description: '作废一个还没领取的邀请：发出去的链接和口令马上不能用，要再请得重新生成。',
  use_when: '人说某个邀请发错了、不请了、要作废。',
  not_for: '停用已经进来的成员；重新邀请。',
  examples: [
    { say: '作废发给 zhao@example.com 的邀请', args: { invitation: 'zhao@example.com' } },
    { say: 'qian@example.com 那个邀请发错了，撤掉', args: { invitation: 'qian@example.com' } },
    { say: '不请 zhao@example.com 了', args: { invitation: 'zhao@example.com' } },
  ],
  input: Type.Object(
    { invitation: said('哪个邀请：写了邮箱的用邮箱；人没说就先问'), rev: Rev },
    closed,
  ),
  page_only: ['rev'],
  level: 'confirm',
  permission: 'core:members:invite',
  on: INVITATION,
  ref: 'invitation',
  check: async () => null,
  async run(tx, ctx, _userId, i, a) {
    await revokeInvitation(tx, ctx, i.id, a.rev);
    return { name: i.name };
  },
  fix: 'again',
  card: async (_tx, _userId, i) => ({
    text: tr('ai.card.member.revoke_invitation', { name: i.name }),
    fields: [],
  }),
});

/** 要移交的东西，一样写一行，没有的不写 */
function heldRows(h: MemberHandover) {
  const n = (key: string, count: number) =>
    count ? [row(key, tr('ai.card.member.count', { n: count }))] : [];
  return [
    ...n('hand_tickets', h.tickets.length),
    ...n('hand_retests', h.retests.length),
    ...n('hand_approvals', h.approvals.length),
    ...(h.org_units.length ? [row('hand_units', none(h.org_units.map((u) => u.name)))] : []),
    ...n('hand_repos', h.repo_policies.length),
  ];
}

/** 接替人：按编号给的那位不在了、停用了，说的是「不能接手」，不是找不到要停用的那位 */
async function successorOf(tx: Tx, ref: string) {
  try {
    return await MEMBER.find(tx, ref, false);
  } catch (e) {
    if (e instanceof ApiFailure && e.code === 'member.not_found')
      throw new ApiFailure(400, 'member.successor_invalid');
    throw e;
  }
}

export const deactivate = defineAction({
  ...same,
  id: 'members.deactivate',
  description:
    '停用一位成员：他马上退出登录，进不来这个空间；手上的单、复测、审核和他负责的部门都交给接替人，他个人的执行器一起停用。',
  use_when: '人说某位同事离职了、不再参与、要停用他的账号。',
  not_for: '只改角色或调部门；作废还没领取的邀请；把一张单转给别人。',
  examples: [
    { say: '周宁离职了，停用他，活交给王敏', args: { member: '周宁', successor: '王敏' } },
    { say: '停用王敏，由周宁接手', args: { member: '王敏', successor: '周宁' } },
    { say: '周宁不在这个团队了，手上的都给王敏', args: { member: '周宁', successor: '王敏' } },
  ],
  input: Type.Object(
    {
      member: MemberRef,
      successor: said('谁接手他的活：人说的名字；说「我」就写「我」；人没说就先问，不要替人选'),
    },
    closed,
  ),
  level: 'confirm',
  check: (tx, userId, m, a) =>
    refusalFrom(async () => {
      await deactivatable(tx, userId, m.id);
      if (a) await handoverTo(tx, m.id, (await successorOf(tx, a.successor)).id);
    }),
  async run(tx, ctx, userId, m, a) {
    const to = await successorOf(tx, a.successor);
    const handed = await deactivateMember(tx, ctx, userId, m.id, { successor_user_id: to.id });
    return { name: m.name, to: to.name, handed };
  },
  fix: 'invite',
  async card(tx, _userId, m, a) {
    const to = await successorOf(tx, a.successor);
    return {
      text: tr('ai.card.member.deactivate', { name: m.name }),
      fields: [row('successor', to.name), ...heldRows(await heldBy(tx, m.id))],
    };
  },
});

const Units = SetMemberOrgUnitsRequest.properties;
type Units = Static<typeof SetMemberOrgUnitsRequest>;
interface UnitArgs {
  primary?: string | null;
  add?: { department: string; until?: string | null }[];
  remove?: string[];
  primary_org_unit_id?: string | null;
  secondments?: Units['secondments'];
}
/** 页面送来的是整份；说的是加哪个、去掉哪个 */
async function unitsAfter(tx: Tx, memberId: string, a: UnitArgs): Promise<Units> {
  const now = await memberUnits(tx, memberId);
  const idOf = async (name: string) => (await ORG_UNIT.find(tx, name, false)).id;
  const gone: string[] = [];
  for (const x of a.remove ?? []) gone.push(await idOf(x));
  const lent = new Map(
    (a.secondments ?? now.secondments).map((s) => [s.org_unit_id, s.expires_at] as const),
  );
  for (const id of gone) lent.delete(id);
  for (const x of a.add ?? []) lent.set(await idOf(x.department), x.until ?? null);
  let primary =
    a.primary_org_unit_id === undefined ? now.primary_org_unit_id : a.primary_org_unit_id;
  if (primary && gone.includes(primary)) primary = null;
  if (a.primary !== undefined) {
    primary = a.primary && (await idOf(a.primary));
    // 原来借调在那里的，转成主要部门
    if (primary) lent.delete(primary);
  }
  return {
    primary_org_unit_id: primary,
    secondments: [...lent].map(([org_unit_id, expires_at]) => ({ org_unit_id, expires_at })),
  };
}

/** 主要部门是一处，借调的每个部门各是一处 */
const spots = (u: Units) => ({
  primary_department: u.primary_org_unit_id,
  lent_departments: Object.fromEntries(
    u.secondments.map((s) => [
      s.org_unit_id,
      s.expires_at ? new Date(s.expires_at).toISOString() : true,
    ]),
  ) as Record<string, string | true>,
});
const unitsOf = (s: ReturnType<typeof spots>): Units => ({
  primary_org_unit_id: s.primary_department,
  secondments: Object.entries(s.lent_departments)
    .filter(([id]) => id !== s.primary_department)
    .map(([org_unit_id, to]) => ({
      org_unit_id,
      expires_at: to === true ? null : to,
    })),
});

const until = (u: Units) =>
  new Map<string, number>([
    ...u.secondments.map(
      (s) => [s.org_unit_id, s.expires_at ? Date.parse(s.expires_at) : Infinity] as const,
    ),
    ...(u.primary_org_unit_id ? [[u.primary_org_unit_id, Infinity] as const] : []),
  ]);

export const memberDepartments = defineAction({
  ...same,
  id: 'members.departments',
  description:
    '调一位成员的部门：换主要部门、加上或去掉借调的部门。部门能看、能改哪些项目，他就跟着能看、能改，去掉的部门带来的权限一起没了。',
  use_when: '人说把谁调到哪个部门、借到哪个部门、从哪个部门去掉。',
  not_for: '改他的角色；改部门的名字、上级、负责人；改部门能看哪些项目。',
  examples: [
    { say: '把周宁调到测试组', args: { member: '周宁', primary: '测试组' } },
    {
      say: '王敏借到前端组，到 2030 年 6 月底',
      args: {
        member: '王敏',
        add: [{ department: '前端组', until: '2030-06-30T23:59:59+08:00' }],
      },
    },
    { say: '周宁不在前端组了', args: { member: '周宁', remove: ['前端组'] } },
  ],
  input: Type.Object(
    {
      member: MemberRef,
      primary: Type.Optional(
        Type.Union([said('换成哪个主要部门'), Type.Null()], {
          description: '换主要部门才写；不要主要部门了写 null',
        }),
      ),
      add: Type.Optional(
        Type.Array(
          Type.Object(
            {
              department: UnitRef,
              until: Type.Optional(
                Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
                  description: '借到什么时候，带时区的时间；一直借着就不写',
                }),
              ),
            },
            closed,
          ),
          {
            minItems: 1,
            maxItems: 20,
            description: '借调到哪些部门；已经借着的，改的是到什么时候',
          },
        ),
      ),
      remove: Type.Optional(
        Type.Array(UnitRef, { minItems: 1, maxItems: 20, description: '从哪些部门去掉' }),
      ),
      primary_org_unit_id: Type.Optional(Units.primary_org_unit_id),
      secondments: Type.Optional(Units.secondments),
      was: Units.was,
    },
    closed,
  ),
  page_only: ['primary_org_unit_id', 'secondments', 'was'],
  level: 'confirm',
  check: (tx, _userId, m, a) =>
    refusalFrom(async () => a && unitsWanted(tx, await unitsAfter(tx, m.id, a))),
  async run(tx, ctx, _userId, m, a) {
    const paths = await unitPaths(tx);
    const after = a.was
      ? unitsOf(
          await onTopOf(
            tx,
            ctx,
            { type: 'users', id: m.id, names: Object.fromEntries(paths) },
            spots({
              primary_org_unit_id: a.was.find((u) => u.is_primary)?.org_unit_id ?? null,
              secondments: a.was.filter((u) => !u.is_primary),
            }),
            spots(await memberUnits(tx, m.id)),
            spots(await unitsAfter(tx, m.id, a)),
          ),
        )
      : await unitsAfter(tx, m.id, a);
    await setMemberOrgUnits(tx, ctx, m.id, after);
    return {
      name: m.name,
      departments: none([...until(after).keys()].map((id) => paths.get(id)!)),
    };
  },
  fix: 'change_back',
  async card(tx, userId, m, a) {
    const [now, after] = [await memberUnits(tx, m.id), await unitsAfter(tx, m.id, a)];
    const had = until(now);
    notForSelf(m.id === userId && [...until(after)].some(([id, to]) => to > (had.get(id) ?? 0)));
    const paths = await unitPaths(tx);
    const names = (u: Units) =>
      none([
        ...(u.primary_org_unit_id
          ? [tr('ai.card.member.primary', { name: paths.get(u.primary_org_unit_id) ?? '' })]
          : []),
        ...u.secondments.map((s) =>
          s.expires_at
            ? tr('ai.card.member.lent_until', {
                name: paths.get(s.org_unit_id) ?? '',
                until: s.expires_at.slice(0, 10),
              })
            : tr('ai.card.member.lent', { name: paths.get(s.org_unit_id) ?? '' }),
        ),
      ]);
    return {
      text: tr('ai.card.member.departments', { name: m.name }),
      fields: beforeAfter(names(now), names(after)),
    };
  },
});

export const resetPassword = defineAction({
  ...same,
  id: 'members.reset_link',
  permission: 'core:members:reset_password',
  description:
    '给一位成员生成重置密码的链接，30 分钟内用一次。你只找到是谁，链接由人点开以后自己拿、自己发给他，你看不到。',
  use_when: '人说某位同事忘了密码、登录不进来，要帮他重置。',
  not_for: '改自己的密码；停用成员；改角色。',
  examples: [
    { say: '周宁忘记密码了，帮他重置一下', args: { member: '周宁' } },
    { say: '给王敏生成一个重置密码的链接', args: { member: '王敏' } },
    { say: '周宁登录不上来，密码想不起来了', args: { member: '周宁' } },
  ],
  input: Type.Object({ member: MemberRef }, closed),
  level: 'person',
  check: (tx, userId, m) => refusalFrom(() => resettable(tx, userId, m.id)),
  repeat: 'safe',
  prepare: async () => randomToken(32),
  async run(tx, ctx, _userId, m, _a, { host, prepared }) {
    const link = await memberResetLink(tx, ctx, host.accounts!, m.id, prepared as string);
    return { name: m.name, expires_at: link.expires_at };
  },
  fix: 'again',
  form: async (_tx, _userId, m) => ({ user_id: m.id, name: m.name, email: m.email }),
  card: async (_tx, _userId, m) => ({
    text: tr('ai.card.member.reset_link', { name: m.name }),
    fields: [row('email', m.email)],
  }),
});

interface RoleArgs {
  add?: string[];
  remove?: string[];
  role_ids?: string[];
}
async function rolesAfter(tx: Tx, memberId: string, a: RoleArgs) {
  const want = new Set(a.role_ids ?? (await memberRoles(tx, memberId)));
  for (const x of a.add ?? []) want.add((await ROLE.find(tx, x, false)).id);
  for (const x of a.remove ?? []) want.delete((await ROLE.find(tx, x, false)).id);
  if (!want.size) throw new ApiFailure(400, 'member.role_needed');
  return [...want];
}
const roleNames = async (tx: Tx, ids: string[]) => {
  const names: string[] = [];
  for (const id of ids) names.push((await ROLE.find(tx, id, false)).name);
  return none(names);
};

export const memberRolesAction = defineAction({
  ...same,
  id: 'members.roles',
  description:
    '改一位成员的角色：加上或去掉。角色决定他能看什么、能做什么；你不能给说话的人自己加角色。',
  use_when: '人说让谁当管理员、给谁什么角色、把谁的什么角色去掉。',
  not_for: '改角色本身有哪些权限；调部门；邀请新的人。',
  examples: [
    { say: '让周宁当项目负责人', args: { member: '周宁', add: ['项目负责人'] } },
    {
      say: '王敏改成外部协作者，不要成员这个角色了',
      args: { member: '王敏', add: ['外部协作者'], remove: ['成员'] },
    },
    { say: '给周宁管理员', args: { member: '周宁', add: ['管理员'] } },
  ],
  input: Type.Object(
    {
      member: MemberRef,
      add: Type.Optional(
        Type.Array(RoleRef, { minItems: 1, maxItems: 10, description: '加上哪些角色' }),
      ),
      remove: Type.Optional(
        Type.Array(RoleRef, {
          minItems: 1,
          maxItems: 10,
          description: '去掉哪些角色；人只说加的，就不写',
        }),
      ),
      role_ids: Type.Optional(SetMemberRolesRequest.properties.role_ids),
      was: SetMemberRolesRequest.properties.was,
    },
    closed,
  ),
  page_only: ['role_ids', 'was'],
  level: 'confirm',
  check: (tx, userId, m, a) =>
    refusalFrom(async () => a && rolesWanted(tx, userId, m.id, await rolesAfter(tx, m.id, a))),
  async run(tx, ctx, userId, m, a) {
    const each = (ids: string[]) => ({
      roles: Object.fromEntries(ids.map((id) => [id, true])),
    });
    const all = await rolesAfter(tx, m.id, a);
    // 每个角色各是一处：一个人加、一个人去掉别的，两个都算
    const { roles } = await onTopOf(
      tx,
      ctx,
      {
        type: 'users',
        id: m.id,
        names: Object.fromEntries(
          (await tx.select().from(roleRows)).map((r) => [r.id, r.name ?? '']),
        ),
      },
      a.was && each(a.was),
      each(await memberRoles(tx, m.id)),
      each(all),
    );
    const role_ids = Object.keys(roles);
    if (!role_ids.length) throw new ApiFailure(400, 'member.role_needed');
    await setMemberRoles(tx, ctx, userId, m.id, { role_ids });
    return { name: m.name, roles: await roleNames(tx, role_ids) };
  },
  fix: 'change_back',
  async card(tx, userId, m, a) {
    const [now, after] = [await memberRoles(tx, m.id), await rolesAfter(tx, m.id, a)];
    notForSelf(m.id === userId && after.some((id) => !now.includes(id)));
    return {
      text: tr('ai.card.member.roles', { name: m.name }),
      fields: beforeAfter(await roleNames(tx, now), await roleNames(tx, after)),
    };
  },
});
