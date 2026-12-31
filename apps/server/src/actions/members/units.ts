// 部门：加、改名字和上级和负责人，做完能撤回；部门能看能改哪些项目、删部门，每次先确认。
import { CreateOrgUnitRequest, UpdateOrgUnitRequest } from '@cloudcraft/core-protocol';
import { asc, inArray } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { projects } from '../../db/schema/index.ts';
import { packageProjects } from '../../service/iam-service.ts';
import { tr } from '../../service/i18n.ts';
import {
  createOrgUnit,
  deleteOrgUnit,
  peopleIn,
  unitEmpty,
  unitFits,
  updateOrgUnit,
} from '../../service/org-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import {
  changedNames,
  changes,
  PROJECT,
  ProjectRef,
  Rev,
  row,
  said,
  undoOf,
  type Change,
} from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { MEMBER, none, notForSelf, ORG_UNIT, UnitRef } from './targets.ts';

const closed = { additionalProperties: false };
const same = {
  page: 'members',
  permission: 'core:members:manage',
  on: ORG_UNIT,
  ref: 'department',
} as const;
const New = CreateOrgUnitRequest.properties;
const Edit = UpdateOrgUnitRequest.properties;

const parentOf = async (tx: Tx, a: { parent?: string | null; parent_id?: string | null }) =>
  a.parent ? (await ORG_UNIT.find(tx, a.parent, false)).id : a.parent === null ? null : a.parent_id;

export const addUnit = defineAction({
  id: 'members.add_unit',
  page: 'members',
  description: '新建一个部门，可以放在另一个部门下面。新部门里没有人，也没有能看的项目。',
  use_when: '人要加一个部门、小组。',
  not_for: '把人调进部门；给部门改名、换上级；新建项目。',
  examples: [
    { say: '新建一个部门叫运维组', args: { name: '运维组' } },
    { say: '在前端组下面加一个小程序组', args: { name: '小程序组', parent: '前端组' } },
    { say: '部门里再加一个设计组', args: { name: '设计组' } },
  ],
  input: Type.Object(
    {
      name: { ...New.name, description: '部门叫什么，用人说的原样' },
      parent: Type.Optional(said('放在哪个部门下面，用人说的名字；人没说就不写，放在最上面一级')),
      parent_id: New.parent_id,
    },
    closed,
  ),
  page_only: ['parent_id'],
  level: 'undoable',
  no_rev: 'new',
  permission: 'core:members:manage',
  on: SPACE,
  ref: null,
  check: (tx, _userId, _w, a) =>
    refusalFrom(
      async () => a && unitFits(tx, null, { name: a.name, parent_id: await parentOf(tx, a) }),
    ),
  async run(tx, ctx, _userId, _w, a) {
    const u = await createOrgUnit(tx, ctx, { name: a.name, parent_id: await parentOf(tx, a) });
    return { name: u.name, unit_id: u.id };
  },
  undo: undoOf('org_units'),
  card: async (tx, _userId, _w, a) => ({
    text: tr('ai.card.unit.add', { name: a.name.trim() }),
    fields: a.parent ? [row('parent', (await ORG_UNIT.find(tx, a.parent, false)).path)] : [],
  }),
});

interface EditArgs {
  name?: string;
  parent?: string | null;
  lead?: string | null;
  parent_id?: string | null;
  lead_user_id?: string | null;
  sort_order?: number;
}
async function edited(tx: Tx, a: EditArgs) {
  const lead = a.lead
    ? (await MEMBER.find(tx, a.lead, false)).id
    : a.lead === null
      ? null
      : a.lead_user_id;
  const parent = await parentOf(tx, a);
  return {
    ...(a.name !== undefined ? { name: a.name } : {}),
    ...(parent !== undefined ? { parent_id: parent } : {}),
    ...(lead !== undefined ? { lead_user_id: lead } : {}),
    ...(a.sort_order !== undefined ? { sort_order: a.sort_order } : {}),
  };
}

type Unit = Awaited<ReturnType<typeof ORG_UNIT.find>>;
async function unitChanges(tx: Tx, u: Unit, a: EditArgs): Promise<Change[]> {
  const to = await edited(tx, a);
  const out: Change[] = [];
  const unit = async (id: string | null) =>
    id ? (await ORG_UNIT.find(tx, id, false)).path : tr('ai.card.unit.top');
  // 负责人停用以后就不是在职成员了，名字读不到，写「没有」
  const person = async (id: string | null) =>
    id
      ? await MEMBER.find(tx, id, false).then(
          (m) => m.name,
          () => tr('ai.card.none'),
        )
      : tr('ai.card.none');
  if (to.name !== undefined && to.name.trim() !== u.name)
    out.push([tr('ai.card.f.name'), u.name, to.name.trim()]);
  if (to.parent_id !== undefined && to.parent_id !== u.parentId)
    out.push([tr('ai.card.f.parent'), await unit(u.parentId), await unit(to.parent_id)]);
  if (to.lead_user_id !== undefined && to.lead_user_id !== u.leadUserId)
    out.push([tr('ai.card.f.lead'), await person(u.leadUserId), await person(to.lead_user_id)]);
  return out;
}

export const editUnit = defineAction({
  ...same,
  id: 'members.edit_unit',
  description: '改一个部门的名字、上级部门或者负责人。负责人只是写明找谁，不带来权限。',
  use_when: '人要给部门改名、挪到别的部门下面、换负责人。',
  not_for: '改部门能看哪些项目；把人调进、调出部门；删部门。',
  examples: [
    { say: '前端组改名叫大前端', args: { department: '前端组', name: '大前端' } },
    { say: '测试组的负责人换成王敏', args: { department: '测试组', lead: '王敏' } },
    { say: '把测试组放到前端组下面', args: { department: '测试组', parent: '前端组' } },
  ],
  input: Type.Object(
    {
      department: UnitRef,
      name: Type.Optional({ ...New.name, description: '新的名字，用人说的原样' }),
      parent: Type.Optional(
        Type.Union([said('挪到哪个部门下面'), Type.Null()], {
          description: '换上级才写；放到最上面一级写 null',
        }),
      ),
      lead: Type.Optional(
        Type.Union([said('谁来负责'), Type.Null()], {
          description: '换负责人才写；不要负责人了写 null',
        }),
      ),
      rev: Rev,
      parent_id: Edit.parent_id,
      lead_user_id: Edit.lead_user_id,
      sort_order: Edit.sort_order,
    },
    closed,
  ),
  page_only: ['rev', 'parent_id', 'lead_user_id', 'sort_order'],
  level: 'undoable',
  check: (tx, _userId, u, a) =>
    refusalFrom(async () => a && unitFits(tx, u.id, await edited(tx, a))),
  async run(tx, ctx, _userId, u, a) {
    const what = changedNames(await unitChanges(tx, u, a));
    await updateOrgUnit(tx, ctx, u.id, { ...(await edited(tx, a)), rev: a.rev });
    return { name: u.name, what };
  },
  undo: undoOf('org_units'),
  card: async (tx, _userId, u, a) => ({
    text: tr('ai.card.unit.edit', { name: u.path }),
    fields: changes(await unitChanges(tx, u, a)),
  }),
});

type Grants = ReturnType<typeof packageProjects>;
const Access = Type.Union([Type.Literal('write'), Type.Literal('read'), Type.Literal('none')], {
  description: 'write 能看能改代码，read 只能看，none 收回',
});
interface GrantArgs {
  projects?: { project: string; access: 'write' | 'read' | 'none' }[];
  default_package?: { projects: Grants };
}
async function grantsAfter(tx: Tx, u: Unit, a: GrantArgs): Promise<Grants> {
  if (a.default_package) return a.default_package.projects;
  const out = new Map(packageProjects(u.defaultPackage).map((p) => [p.project_id, p.access]));
  for (const x of a.projects ?? []) {
    const { id } = await PROJECT.find(tx, x.project, false);
    if (x.access === 'none') out.delete(id);
    else out.set(id, x.access);
  }
  return [...out].map(([project_id, access]) => ({ project_id, access }));
}
const LEVEL = { none: 0, read: 1, write: 2 } as const;

export const unitProjects = defineAction({
  ...same,
  id: 'members.unit_projects',
  description:
    '改一个部门的人能看、能改哪些项目，对部门里的每个人马上生效，以后进来的人也一样。没说到的项目不变。',
  use_when: '人说让哪个部门能看、能改某个项目，或者不让哪个部门看某个项目。',
  not_for: '改某一个人的权限；给部门改名、换负责人；改项目的设置。',
  examples: [
    {
      say: '让测试组能看商城项目',
      args: { department: '测试组', projects: [{ project: '商城', access: 'read' }] },
    },
    {
      say: '前端组可以改商城的代码',
      args: { department: '前端组', projects: [{ project: '商城', access: 'write' }] },
    },
    {
      say: '测试组也要能改商城项目',
      args: { department: '测试组', projects: [{ project: '商城', access: 'write' }] },
    },
  ],
  input: Type.Object(
    {
      department: UnitRef,
      projects: Type.Optional(
        Type.Array(Type.Object({ project: ProjectRef, access: Access }, closed), {
          minItems: 1,
          maxItems: 50,
          description: '说到的每个项目，改成能看还是能改',
        }),
      ),
      rev: Rev,
      name: Edit.name,
      parent_id: Edit.parent_id,
      lead_user_id: Edit.lead_user_id,
      sort_order: Edit.sort_order,
      default_package: Edit.default_package,
    },
    closed,
  ),
  page_only: ['rev', 'name', 'parent_id', 'lead_user_id', 'sort_order', 'default_package'],
  level: 'confirm',
  check: (tx, _userId, u, a) =>
    refusalFrom(
      async () =>
        a &&
        unitFits(tx, u.id, {
          ...(await edited(tx, a)),
          default_package: { projects: await grantsAfter(tx, u, a) },
        }),
    ),
  async run(tx, ctx, _userId, u, a) {
    await updateOrgUnit(tx, ctx, u.id, {
      ...(await edited(tx, a)),
      rev: a.rev,
      default_package: { projects: await grantsAfter(tx, u, a) },
    });
    return { name: u.name };
  },
  fix: 'change_back',
  async card(tx, userId, u, a) {
    const levels = (g: Grants) => new Map(g.map((p) => [p.project_id, p.access]));
    const now = levels(packageProjects(u.defaultPackage));
    const after = levels(await grantsAfter(tx, u, a));
    const people = await peopleIn(tx, u.id);
    notForSelf(
      people.includes(userId) &&
        [...after].some(([id, x]) => LEVEL[x] > LEVEL[now.get(id) ?? 'none']),
    );
    const ids = [...new Set([...now.keys(), ...after.keys()])].filter(
      (id) => (now.get(id) ?? 'none') !== (after.get(id) ?? 'none'),
    );
    const named = ids.length
      ? await tx
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, ids))
          .orderBy(asc(projects.name))
      : [];
    const say = (x: keyof typeof LEVEL = 'none') => tr(`org.access.${x}`);
    return {
      text: tr('ai.card.unit.projects', { name: u.path }),
      fields: [
        ...changes(named.map((p) => [p.name, say(now.get(p.id)), say(after.get(p.id))])),
        row('people', tr('ai.card.unit.people', { n: people.length })),
      ],
    };
  },
});

export const deleteUnit = defineAction({
  ...same,
  id: 'members.delete_unit',
  description: '删掉一个空的部门。里面还有人或者下级部门的删不了，先移走。',
  use_when: '人说某个部门不要了、撤掉。',
  not_for: '停用成员；把人调出部门；给部门改名。',
  examples: [
    { say: '把空的临时组删了', args: { department: '临时组' } },
    { say: '老项目组不要了', args: { department: '老项目组' } },
    { say: '撤掉临时组这个部门', args: { department: '临时组' } },
  ],
  input: Type.Object({ department: UnitRef, rev: Rev }, closed),
  page_only: ['rev'],
  level: 'confirm',
  check: (tx, _userId, u) => refusalFrom(() => unitEmpty(tx, u.id)),
  async run(tx, ctx, _userId, u, a) {
    await deleteOrgUnit(tx, ctx, u.id, a.rev);
    return { name: u.name };
  },
  fix: 'restore',
  card: async (tx, _userId, u) => ({
    text: tr('ai.card.unit.delete', { name: u.path }),
    fields: [
      row(
        'projects',
        none(
          (
            await tx
              .select({ name: projects.name })
              .from(projects)
              .where(
                inArray(
                  projects.id,
                  packageProjects(u.defaultPackage).map((p) => p.project_id),
                ),
              )
          ).map((p) => p.name),
        ),
      ),
    ],
  }),
});
