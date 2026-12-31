// 角色：加、改、删都先确认，因为改的是一批人能做什么。
import {
  CORE_PERMISSIONS,
  CreateRoleRequest,
  extPluginOf,
  permKey,
  UpdateRoleRequest,
  type PluginManifest,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { manifestOf, moduleRows } from '../../service/module-keys.ts';
import { namedIn } from '../../service/named.ts';
import {
  boundTo,
  createRole,
  deleteRole,
  holdersOf,
  roleChange,
  roleTemplate,
  roleUnused,
  updateRole,
} from '../../service/role-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { Rev, row, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { none, notForSelf, ROLE, RoleRef } from './targets.ts';

const closed = { additionalProperties: false };
const same = { page: 'members', permission: 'core:roles:manage', on: ROLE, ref: 'role' } as const;
const Name = CreateRoleRequest.properties.name;

/** 能给的权限叫什么：内置的在词条里，插件的在它自己的清单里 */
async function permissionNames(tx: Tx) {
  const own = (m: PluginManifest) =>
    (m.permissions ?? []).map((p) => ({
      id: `ext:${m.id}:${p.action}`,
      name: `${m.name} · ${p.name ?? p.action}`,
    }));
  return [
    ...CORE_PERMISSIONS.map((k) => ({ id: k as string, name: tr(permKey(k)) })),
    ...(await moduleRows(tx)).flatMap((m) => own(manifestOf(m))),
  ];
}

interface PermArgs {
  name?: string;
  add?: string[];
  remove?: string[];
  permissions?: string[];
}
async function permsAfter(tx: Tx, now: string[], a: PermArgs) {
  if (a.permissions) return a.permissions;
  if (!a.add && !a.remove) return undefined;
  const all = await permissionNames(tx);
  const keys = (xs: string[] = []) => xs.map((x) => namedIn(all, x, 'role.permission').id);
  const gone = keys(a.remove);
  return [...new Set([...now.filter((k) => !gone.includes(k)), ...keys(a.add)])];
}

export const addRole = defineAction({
  id: 'members.add_role',
  page: 'members',
  description: '照着一个现有的角色新建一个角色，权限先和它一样，以后再改。新角色还没有人用。',
  use_when: '人要加一个新的角色。',
  not_for: '给某个人加角色；改现有角色的权限；邀请新的人。',
  examples: [
    { say: '照着成员新建一个角色叫值班', args: { name: '值班', from: '成员' } },
    { say: '复制项目负责人，新角色叫发布负责人', args: { name: '发布负责人', from: '项目负责人' } },
    { say: '加一个叫实习生的角色，跟外部协作者一样', args: { name: '实习生', from: '外部协作者' } },
  ],
  input: Type.Object(
    {
      name: { ...Name, description: '新角色叫什么，用人说的原样' },
      from: said('照着哪个角色来，用人说的名字；人没说就先问'),
    },
    closed,
  ),
  level: 'confirm',
  permission: 'core:roles:manage',
  on: SPACE,
  ref: null,
  check: (tx, userId, _w, a) =>
    refusalFrom(async () => {
      if (!a) return;
      if (!a.name.trim()) throw new ApiFailure(400, 'role.name_empty');
      await roleTemplate(tx, userId, (await ROLE.find(tx, a.from, false)).id);
    }),
  async run(tx, ctx, userId, _w, a) {
    const from = await ROLE.find(tx, a.from, false);
    const r = await createRole(tx, ctx, userId, { name: a.name, from_role_id: from.id });
    return { name: r.name, from: from.name, role_id: r.id };
  },
  fix: 'remove',
  card: async (tx, _userId, _w, a) => ({
    text: tr('ai.card.role.add', { name: a.name.trim() }),
    fields: [row('copied', (await ROLE.find(tx, a.from, false)).name)],
  }),
});

const Permission = said('哪项权限，用角色页面上写的名字，例如「邀请成员」');

export const editRole = defineAction({
  ...same,
  id: 'members.edit_role',
  description:
    '改一个角色：改名字、加上或去掉权限，对有这个角色的每个人马上生效。内置角色只能改插件带来的权限。你不能给说话的人自己有的角色加权限。',
  use_when: '人说某个角色应该能做什么、不能做什么，或者要给角色改名。',
  not_for: '给某个人加角色或去掉角色；新建角色。',
  examples: [
    { say: '让测试员这个角色能分派工单', args: { role: '测试员', add: ['分派工单'] } },
    { say: '测试员改名叫质量员', args: { role: '测试员', name: '质量员' } },
    { say: '测试员不能再退回工单了', args: { role: '测试员', remove: ['退回工单'] } },
  ],
  input: Type.Object(
    {
      role: RoleRef,
      name: Type.Optional({ ...Name, description: '新的名字，用人说的原样；不改名就不写' }),
      add: Type.Optional(
        Type.Array(Permission, { minItems: 1, maxItems: 50, description: '加上哪些权限' }),
      ),
      remove: Type.Optional(
        Type.Array(Permission, { minItems: 1, maxItems: 50, description: '去掉哪些权限' }),
      ),
      rev: Rev,
      permissions: UpdateRoleRequest.properties.permissions,
    },
    closed,
  ),
  page_only: ['rev', 'permissions'],
  level: 'confirm',
  check: (tx, userId, r, a) =>
    refusalFrom(
      async () =>
        a &&
        roleChange(tx, userId, r.id, {
          name: a.name,
          permissions: await permsAfter(tx, r.perms, a),
        }),
    ),
  async run(tx, ctx, userId, r, a) {
    await updateRole(tx, ctx, userId, r.id, {
      name: a.name,
      permissions: await permsAfter(tx, r.perms, a),
      rev: a.rev,
    });
    return { name: a.name?.trim() ?? r.name };
  },
  fix: 'change_back',
  async card(tx, userId, r, a) {
    const after = (await permsAfter(tx, r.perms, a)) ?? r.perms;
    const added = after.filter((k) => !r.perms.includes(k));
    const gone = r.perms.filter((k) => !after.includes(k));
    const people = await boundTo(tx, r.id);
    notForSelf(added.length > 0 && people.includes(userId));
    const all = new Map((await permissionNames(tx)).map((x) => [x.id, x.name]));
    const names = (keys: string[]) => none(keys.map((k) => all.get(k) ?? extPluginOf(k) ?? k));
    return {
      text: tr('ai.card.role.edit', { name: r.name }),
      fields: [
        ...(a.name && a.name.trim() !== r.name ? [row('name', a.name.trim())] : []),
        ...(added.length ? [row('added', names(added))] : []),
        ...(gone.length ? [row('removed', names(gone))] : []),
        row('people', tr('ai.card.unit.people', { n: people.length })),
      ],
    };
  },
});

export const deleteRoleAction = defineAction({
  ...same,
  id: 'members.delete_role',
  description: '删掉一个自己建的、没有人在用的角色。还有人或者没领取的邀请在用的删不了，先换掉。',
  use_when: '人说某个角色不要了。',
  not_for: '去掉某个人的角色；删内置角色。',
  examples: [
    { say: '删掉没人用的旧角色', args: { role: '旧角色' } },
    { say: '试用岗这个角色不要了', args: { role: '试用岗' } },
    { say: '把旧角色去掉吧', args: { role: '旧角色' } },
  ],
  input: Type.Object({ role: RoleRef, rev: Rev }, closed),
  page_only: ['rev'],
  level: 'confirm',
  check: (tx, _userId, r) => refusalFrom(() => roleUnused(tx, r.id)),
  async run(tx, ctx, _userId, r, a) {
    await deleteRole(tx, ctx, r.id, a.rev);
    return { name: r.name };
  },
  fix: 'again',
  card: async (tx, _userId, r) => ({
    text: tr('ai.card.role.delete', { name: r.name }),
    fields: [row('people', tr('ai.card.unit.people', { n: await holdersOf(tx, r.id) }))],
  }),
});
