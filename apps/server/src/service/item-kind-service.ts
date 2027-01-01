// 事项的种类（docs/10 §8.7、§8.9）：自带的 Bug、需求默认值在这里，团队改过的和自己加的在库里。能不能建、能不能改
// 只在这里判断，按钮、说话、接口走的是同一处。
import {
  BUILTIN_KINDS,
  BUILTIN_PREFIX,
  grants,
  isBuiltinKind,
  fieldsOn,
  ITEM_KIND_FIELDS,
  RESERVED_PREFIXES,
  TRIAGE_FIELD_KEYS,
  optionsOn,
  type ItemField,
  type ItemFieldSaid,
  type ItemFieldsUsed,
  type ItemKindField,
  type ItemKindList,
  type ItemKindOpen,
  type ItemKindSpec,
  type ItemKindStale,
  type ItemKindVersions,
} from '@cloudcraft/core-protocol';
import { plain } from '@cloudcraft/ui-spec';
import type { ActorCtx, Db, Orm, Tx } from '../db/client.ts';
import * as repo from '../repo/item-kind-repo.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import {
  assertFields,
  fieldOf,
  fieldOff,
  fieldPut,
  fieldsBack,
  fieldsWanted,
  sameFields,
  type FieldSaid,
} from './item-field-spec.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { tr } from './i18n.ts';
import { namedIn } from './named.ts';

const MANAGE = 'core:workspace:manage';
/** 版本一次给几条 */
const VERSIONS = 20;
/** 没做完的点几张的名 */
const OPEN_NAMED = 5;

let limits = { max: 20, maxFields: 30, maxOptions: 50, recycleDays: 30 };
/** 启动时按 CC_ITEM_KINDS_MAX、CC_ITEM_FIELDS_MAX、CC_ITEM_FIELD_OPTIONS_MAX、CC_RECYCLE_KEEP_DAYS 定一次 */
export function configureItemKinds(o: Partial<typeof limits>) {
  limits = { ...limits, ...o };
}

export interface Kind extends ItemKindSpec {
  kind: string;
  builtin: boolean;
  off: boolean;
  deleted: boolean;
  version_no: number;
  /** 库里的那一行；自带的没动过就没有 */
  row: repo.KindRow | null;
  changed: { by: string; at: string; fields: ItemKindField[] } | null;
}

const specOf = (k: ItemKindSpec): ItemKindSpec => ({
  name: k.name,
  prefix: k.prefix,
  hint: k.hint,
  create_roles: k.create_roles,
  edit_roles: k.edit_roles,
  item_fields: k.item_fields.map(fieldOf),
});
/** 自带的原来是什么样 */
const defaultSpec = (kind: string): ItemKindSpec => ({
  name: tr(`item_kind.${kind}.name`),
  prefix: BUILTIN_PREFIX,
  hint: tr(`item_kind.${kind}.hint`),
  create_roles: [],
  edit_roles: [],
  item_fields: [],
});
const same = (f: ItemKindField, a: ItemKindSpec, b: ItemKindSpec) => {
  if (f === 'item_fields') return sameFields(a[f], b[f]);
  if (f === 'create_roles' || f === 'edit_roles')
    return JSON.stringify([...a[f]].sort()) === JSON.stringify([...b[f]].sort());
  return a[f] === b[f];
};
const diff = (a: ItemKindSpec | null, b: ItemKindSpec) =>
  a ? ITEM_KIND_FIELDS.filter((f) => !same(f, a, b)) : [];

/** 全部的种类：自带的在前，再按加的先后；删掉的也在，以前的事项还要显示它的名字 */
export async function kindsNow(tx: Tx | Orm): Promise<Kind[]> {
  const rows = await repo.kindRows(tx);
  const from = (kind: string, r: (typeof rows)[number] | undefined): Kind => {
    const first = isBuiltinKind(kind) ? defaultSpec(kind) : null;
    const spec = r?.v?.spec ?? first!;
    return {
      ...specOf(spec),
      kind,
      builtin: !!first,
      off: r?.row.off ?? false,
      deleted: !!r?.row.deletedAt,
      version_no: r?.row.currentVersionNo ?? 0,
      row: r?.row ?? null,
      changed: r?.v
        ? {
            by: r.by ?? '',
            at: r.v.createdAt.toISOString(),
            fields: diff(r.before ?? first, spec),
          }
        : null,
    };
  };
  return [
    ...BUILTIN_KINDS.map((k) =>
      from(
        k,
        rows.find((r) => r.row.kind === k),
      ),
    ),
    ...rows.filter((r) => !isBuiltinKind(r.row.kind)).map((r) => from(r.row.kind, r)),
  ];
}
export const live = (all: readonly Kind[]) => all.filter((k) => !k.deleted);
/** 还能新建的 */
export const usable = (all: readonly Kind[]) => all.filter((k) => !k.deleted && !k.off);

/** 这一种还在，停用了的也算 */
export const kindLives = async (tx: Tx, kind: string) =>
  live(await kindsNow(tx)).some((k) => k.kind === kind);

/** 事项上写的那一种叫什么 */
export async function kindNames(tx: Tx | Orm): Promise<Map<string, string>> {
  return new Map((await kindsNow(tx)).map((k) => [k.kind, k.name]));
}
export const kindName = async (tx: Tx | Orm, kind: string) =>
  (await kindNames(tx)).get(kind) ?? kind;

/** 说的是哪一种：编号、名字都认；在用的先认，`gone` 时删掉的也能说（只是看） */
export function kindIn(all: readonly Kind[], said: string, gone = false): Kind {
  const byKind = all.find((k) => k.kind === said && (gone || !k.deleted));
  if (byKind) return byKind;
  return namedIn(
    live(all).map((k) => ({ ...k, id: k.kind })),
    said,
    'item_kind.named',
  );
}

/** AI 填的是哪一种：编号或者一样的名字，只认还能新建的；认不出就当没填 */
export async function kindSaid(tx: Tx | Orm, said: unknown): Promise<Kind | undefined> {
  if (typeof said !== 'string') return undefined;
  const want = said.trim().toLowerCase();
  const all = usable(await kindsNow(tx));
  return all.find((k) => k.kind === want) ?? all.find((k) => k.name.toLowerCase() === want);
}

/** 告诉 AI 有哪几种、各是什么意思 */
export const kindLines = (all: readonly Kind[]): string[] => [
  'Kinds of ticket (hand in the code before the colon):',
  ...usable(all).map((k) => `- ${k.kind}: ${plain(k.name)}. ${plain(k.hint)}`),
];

// ---------- 谁能建、谁能改 ----------

interface Person {
  manage: boolean;
  roles: Set<string>;
}
async function personIn(tx: Tx, userId: string, projectId?: string): Promise<Person> {
  return {
    manage: grants(await permissionsOf(tx, userId), MANAGE),
    roles: await repo.rolesHeld(tx, userId, projectId),
  };
}
/** 只收紧，不多给：没选角色的不另外限制；选的都删了，就只剩能管理空间的人 */
const within = (only: readonly string[], p: Person) =>
  !only.length || p.manage || only.some((r) => p.roles.has(r));

/** 这一种建了事项、换成了它，到提交以前都不会被停用、删掉：先拿住，再看 */
export const holdKinds = repo.holdKinds;

function assertOn(k: Kind) {
  if (k.deleted) throw new ApiFailure(409, 'item_kind.gone', { name: k.name });
  if (k.off) throw new ApiFailure(409, 'item_kind.off', { name: k.name });
}

/** 这个人能不能建这一种；还不知道在哪个项目的，在哪个项目有那个角色都算 */
export async function assertCreates(
  tx: Tx,
  userId: string,
  kind: string,
  projectId?: string,
): Promise<Kind> {
  const k = kindIn(await kindsNow(tx), kind);
  assertOn(k);
  if (!within(k.create_roles, await personIn(tx, userId, projectId)))
    throw new ApiFailure(403, 'item_kind.no_create', { name: k.name });
  return k;
}

/** 这个人在这个项目里能选的几种 */
export async function kindChoices(tx: Tx, userId: string, projectId: string): Promise<Kind[]> {
  const p = await personIn(tx, userId, projectId);
  return usable(await kindsNow(tx)).filter((k) => within(k.create_roles, p));
}

/** 没说哪一种、又一种都不能建的，先告诉他 */
export async function assertCreatesAny(tx: Tx, userId: string, projectId?: string) {
  const all = usable(await kindsNow(tx));
  if (all.every((k) => !k.create_roles.length)) return;
  const p = await personIn(tx, userId, projectId);
  if (!all.some((k) => within(k.create_roles, p)))
    throw new ApiFailure(403, 'item_kind.none_to_create');
}

/** 改这张单上写的（类型、严重程度、负责人、标签、项目、附件、合到一起）；修、审、发布照原来的权限 */
export async function editRefusal(
  tx: Tx,
  userId: string,
  t: { kind: string; projectId: string },
): Promise<ApiFailure | null> {
  const k = (await kindsNow(tx)).find((x) => x.kind === t.kind);
  if (!k?.edit_roles.length) return null;
  if (within(k.edit_roles, await personIn(tx, userId, t.projectId))) return null;
  return new ApiFailure(403, 'item_kind.no_edit', { name: k.name });
}
export async function assertEdits(...a: Parameters<typeof editRefusal>): Promise<void> {
  const no = await editRefusal(...a);
  if (no) throw no;
}
export const mayEdit = async (...a: Parameters<typeof editRefusal>): Promise<boolean> =>
  !(await editRefusal(...a));

/**
 * 建单时到底是哪一种。人说的、AI 填的能用就用它；这中间停用、删掉了的，或者他不能建的，换成第一种他能建的。
 * `userId` 为空是自动收的单，不看人。
 */
export async function kindToMake(
  tx: Tx,
  want: string | undefined,
  userId: string | null,
  projectId: string,
): Promise<Kind> {
  const all = usable(await kindsNow(tx));
  const asked = all.find((k) => k.kind === want);
  const list = asked ? [asked, ...all] : all;
  if (!userId || list[0]!.create_roles.length === 0) return list[0]!;
  const p = await personIn(tx, userId, projectId);
  return list.find((k) => within(k.create_roles, p)) ?? list[0]!;
}

// ---------- 加、改、停用、删 ----------

export interface KindArgs {
  name?: string;
  prefix?: string;
  hint?: string;
  create_roles?: string[];
  edit_roles?: string[];
  /** 页面上的全部字段；没写到的就是去掉 */
  item_fields?: ItemFieldSaid[];
}

const roleName = (r: { key: string; name: string | null }) => r.name ?? tr(`ik.role.${r.key}`);
/** 页面给编号，人说名字；原来就选着、后来删掉的角色照样留着，去掉它要人自己动手 */
async function roleIds(tx: Tx, said: string[] | undefined, was: string[]): Promise<string[]> {
  if (!said) return was;
  if (!said.length) return [];
  const all = (await repo.liveRoles(tx)).map((r) => ({ id: r.id, name: roleName(r) }));
  return [...new Set(said.map((s) => (was.includes(s) ? s : namedIn(all, s, 'role.named').id)))];
}
/** 卡上写角色的名字；空的是谁都行 */
export async function rolesText(tx: Tx, ids: string[], none: string): Promise<string> {
  if (!ids.length) return none;
  const all = new Map((await repo.liveRoles(tx, ids)).map((r) => [r.id, roleName(r)]));
  return ids.map((id) => all.get(id) ?? tr('item_kind.role_gone')).join(tr('ob.list_sep'));
}

/** 改完是什么样；没说的照旧 */
async function wanted(tx: Tx, was: ItemKindSpec, a: KindArgs): Promise<ItemKindSpec> {
  return {
    name: a.name === undefined ? was.name : plain(a.name).trim(),
    prefix: a.prefix === undefined ? was.prefix : a.prefix.toUpperCase(),
    hint: a.hint === undefined ? was.hint : plain(a.hint).trim(),
    create_roles: await roleIds(tx, a.create_roles, was.create_roles),
    edit_roles: await roleIds(tx, a.edit_roles, was.edit_roles),
    item_fields: a.item_fields ? fieldsWanted(was.item_fields, a.item_fields) : was.item_fields,
  };
}

/** 名字和开头字母不和别的重；自带的两种共用 M，不能换 */
function assertFits(all: readonly Kind[], self: string | null, s: ItemKindSpec) {
  if (!s.name || !s.hint) throw new ApiFailure(422, 'item_kind.empty');
  const others = live(all).filter((k) => k.kind !== self);
  const named = others.find((k) => k.name.toLowerCase() === s.name.toLowerCase());
  if (named) throw new ApiFailure(409, 'item_kind.name_taken', { name: named.name });
  if (self && isBuiltinKind(self)) {
    if (s.prefix !== BUILTIN_PREFIX) throw new ApiFailure(422, 'item_kind.prefix_fixed');
    return;
  }
  if (RESERVED_PREFIXES.includes(s.prefix))
    throw new ApiFailure(422, 'item_kind.prefix_reserved', { prefix: s.prefix });
  const taken = others.find((k) => k.prefix === s.prefix);
  if (taken)
    throw new ApiFailure(409, 'item_kind.prefix_taken', { prefix: s.prefix, name: taken.name });
}

const assertFieldsFit = (was: ItemKindSpec | null, s: ItemKindSpec) =>
  assertFields(
    was?.item_fields ?? [],
    s.item_fields,
    TRIAGE_FIELD_KEYS.map((k) => tr(`triage.field.${k}`)),
    limits,
  );

/** 新用的字母不能和外部编号的开头一样，不然说「OKR-9」分不清是哪张 */
async function assertNotOutside(tx: Tx, prefix: string, was?: string) {
  if (prefix !== was && prefix !== BUILTIN_PREFIX && (await repo.outsidePrefix(tx, prefix)))
    throw new ApiFailure(409, 'item_kind.prefix_outside', { prefix });
}

const assertRoom = (all: readonly Kind[]) => {
  const { max } = limits;
  if (live(all).length >= max) throw new ApiFailure(409, 'item_kind.full', { max });
};
/** 至少留一种能建的 */
const assertOthersOn = (all: readonly Kind[], kind: string) => {
  if (!usable(all).some((k) => k.kind !== kind)) throw new ApiFailure(409, 'item_kind.last_on');
};

/** 加一种：加出来是什么样 */
export async function toAdd(tx: Tx, a: KindArgs): Promise<ItemKindSpec> {
  const all = await kindsNow(tx);
  assertRoom(all);
  const spec = await wanted(
    tx,
    { name: '', prefix: '', hint: '', create_roles: [], edit_roles: [], item_fields: [] },
    a,
  );
  assertFits(all, null, spec);
  assertFieldsFit(null, spec);
  await assertNotOutside(tx, spec.prefix);
  return spec;
}

/** 改一种：是哪一种，改完是什么样。`a` 也可以照现在的样子来定（说一句话改一个字段） */
export async function toEdit(
  tx: Tx,
  said: string,
  a: KindArgs | ((now: Kind) => KindArgs),
  base?: number,
) {
  const all = await kindsNow(tx);
  const k = kindIn(all, said);
  if (base !== undefined && base !== k.version_no)
    throw new ApiFailure(409, 'item_kind.stale', {
      by: k.changed?.by ?? '',
      at: k.changed?.at ?? '',
      version_no: k.version_no,
      now: specOf(k),
      name: k.name,
    } satisfies ItemKindStale & { name: string });
  const spec = await wanted(tx, k, typeof a === 'function' ? a(k) : a);
  assertFits(all, k.kind, spec);
  assertFieldsFit(k, spec);
  await assertNotOutside(tx, spec.prefix, k.prefix);
  const fields = diff(k, spec);
  if (!fields.length) throw new ApiFailure(409, 'item_kind.same', { name: k.name });
  return { k, spec, fields };
}

/** 加、改、加回来一个字段；别的照旧 */
export const toPutField = (tx: Tx, said: string, f: FieldSaid) =>
  toEdit(tx, said, (k) => ({ item_fields: fieldPut(k.item_fields, f) }));
/** 去掉一个字段：不再显示，以前填的留着 */
export const toDropField = (tx: Tx, said: string, field: string) =>
  toEdit(tx, said, (k) => ({ item_fields: fieldOff(k.item_fields, field) }));

export async function toSwitch(tx: Tx, said: string, on: boolean) {
  const all = await kindsNow(tx);
  const k = kindIn(all, said);
  if (k.off === !on)
    throw new ApiFailure(409, on ? 'item_kind.on_already' : 'item_kind.off_already', {
      name: k.name,
    });
  if (!on) assertOthersOn(all, k.kind);
  return k;
}

type Counts = { used: number; open: number; binned: number };
const countOf = async (tx: Tx, kind: string): Promise<Counts> =>
  (await repo.kindCounts(tx, limits.recycleDays, kind)).get(kind) ?? {
    used: 0,
    open: 0,
    binned: 0,
  };

/** 用着几张、几张没做完；回收站里的分开写 */
export async function kindUse(tx: Tx, kind: string): Promise<string> {
  const c = await countOf(tx, kind);
  return tr(c.binned ? 'item_kind.used_binned' : 'item_kind.used', { ...c });
}

/** 没做完的有几张，点前几张的编号；回收站里的只说张数 */
async function openOf(tx: Tx, kind: string, c: Counts): Promise<ItemKindOpen> {
  const seen = c.open ? await repo.openOfKind(tx, kind, OPEN_NAMED) : [];
  const items = seen.map((t) => ({ id: t.id, no: t.no ?? '' }));
  const nos = items.map((t) => t.no).join(tr('ob.list_sep'));
  const list =
    nos && tr(c.open > items.length ? 'item_kind.open_some' : 'item_kind.open_all', { list: nos });
  const key = !c.binned
    ? 'item_kind.left'
    : c.open
      ? 'item_kind.left_both'
      : 'item_kind.left_binned';
  return {
    n: c.open,
    binned: c.binned,
    items,
    text: c.open || c.binned ? tr(key, { n: c.open, list, binned: c.binned }) : '',
  };
}

/** 删一种：自带的不能删，有没做完的不能删 */
export async function toDelete(tx: Tx, said: string) {
  const all = await kindsNow(tx);
  const k = kindIn(all, said);
  if (k.builtin) throw new ApiFailure(409, 'item_kind.builtin', { name: k.name });
  const c = await countOf(tx, k.kind);
  if (c.open || c.binned)
    throw new ApiFailure(409, 'item_kind.has_open', {
      name: k.name,
      ...(await openOf(tx, k.kind, c)),
    });
  assertOthersOn(all, k.kind);
  return { k, used: c.used };
}

/** 回到哪一版；没说就是前一版，0 是自带的样子 */
export async function toRevert(tx: Tx, said: string, no: number | undefined) {
  const all = await kindsNow(tx);
  const k = kindIn(all, said);
  const to = no ?? k.version_no - 1;
  const old =
    to === 0 && k.builtin
      ? defaultSpec(k.kind)
      : to > 0 && k.row
        ? await repo.versionSpec(tx, k.row.id, to)
        : undefined;
  if (!old) throw new ApiFailure(404, 'item_kind.no_version', { name: k.name });
  const spec = { ...specOf(old), item_fields: fieldsBack(old.item_fields, k.item_fields) };
  assertFits(all, k.kind, spec);
  await assertNotOutside(tx, spec.prefix, k.prefix);
  const fields = diff(k, spec);
  if (!fields.length) throw new ApiFailure(409, 'item_kind.same', { name: k.name });
  return { k, to, spec, fields };
}

/** AI 替人改时，不能把说话的人自己的角色加进「谁能建、谁能改」 */
export async function assertNotOwnRole(
  tx: Tx,
  userId: string,
  was: ItemKindSpec | null,
  now: ItemKindSpec,
) {
  const added = (['create_roles', 'edit_roles'] as const).flatMap((f) =>
    now[f].filter((r) => !was?.[f].includes(r)),
  );
  if (!added.length) return;
  const mine = await repo.rolesHeld(tx, userId);
  if (added.some((r) => mine.has(r))) throw new ApiFailure(403, 'item_kind.own_role');
}

/** 做完存在操作记录里：撤回照它找 */
export interface KindDone {
  kind: string;
  name: string;
  version_no: number;
  /** 之前是第几版 */
  was: number;
}

const tell = (tx: Tx, ctx: ActorCtx, r: repo.KindRow) =>
  publish(tx, ctx, {
    entity: 'item_kinds',
    entityId: r.id,
    op: 'upsert',
    rev: r.rev,
    row: { kind: r.kind },
  });
async function store(
  tx: Tx,
  ctx: ActorCtx,
  k: Kind,
  spec: ItemKindSpec,
  origin: repo.KindVersion['origin'],
): Promise<KindDone> {
  const row = k.row ?? (await repo.addRow(tx, ctx, k.kind, k));
  const now = await repo.addVersion(tx, ctx, row, spec, origin, specOf(k));
  await tell(tx, ctx, now);
  return { kind: k.kind, name: spec.name, version_no: now.currentVersionNo, was: k.version_no };
}

export async function addKind(tx: Tx, ctx: ActorCtx, a: KindArgs): Promise<KindDone> {
  await repo.lockKinds(tx, ctx.workspaceId);
  const spec = await toAdd(tx, a);
  const row = await repo.addRow(tx, ctx, null, spec);
  const now = await repo.addVersion(tx, ctx, row, spec, 'edit', null);
  await tell(tx, ctx, now);
  return { kind: now.kind, name: spec.name, version_no: 1, was: 0 };
}

export async function editKind(
  tx: Tx,
  ctx: ActorCtx,
  said: string,
  a: KindArgs,
  base?: number,
): Promise<KindDone> {
  await repo.lockKinds(tx, ctx.workspaceId);
  const { k, spec } = await toEdit(tx, said, a, base);
  return store(tx, ctx, k, spec, 'edit');
}
export async function putField(tx: Tx, ctx: ActorCtx, said: string, f: FieldSaid) {
  await repo.lockKinds(tx, ctx.workspaceId);
  const { k, spec } = await toPutField(tx, said, f);
  return store(tx, ctx, k, spec, 'edit');
}
export async function dropField(tx: Tx, ctx: ActorCtx, said: string, field: string) {
  await repo.lockKinds(tx, ctx.workspaceId);
  const { k, spec } = await toDropField(tx, said, field);
  return store(tx, ctx, k, spec, 'edit');
}

export async function revertKind(
  tx: Tx,
  ctx: ActorCtx,
  said: string,
  no: number | undefined,
): Promise<KindDone> {
  await repo.lockKinds(tx, ctx.workspaceId);
  const { k, to, spec } = await toRevert(tx, said, no);
  return store(tx, ctx, k, spec, to === 0 ? 'default' : 'revert');
}

export async function switchKind(tx: Tx, ctx: ActorCtx, said: string, on: boolean) {
  await repo.lockKinds(tx, ctx.workspaceId);
  const k = await toSwitch(tx, said, on);
  const row = k.row ?? (await repo.addRow(tx, ctx, k.kind, k));
  await tell(tx, ctx, await repo.switchRow(tx, ctx, row, !on, k.name));
  return { kind: k.kind, name: k.name, on };
}

export async function deleteKind(tx: Tx, ctx: ActorCtx, said: string) {
  await repo.lockKinds(tx, ctx.workspaceId);
  const { k, used } = await toDelete(tx, said);
  await tell(tx, ctx, await repo.removeRow(tx, ctx, k.row!, k.name));
  return { kind: k.kind, name: k.name, used };
}

const changedSince = (name: string) => new ApiFailure(409, 'action.changed_since', { name });

/** 撤回加的：已经有事项在用、后来改过的不动 */
export async function undoAdd(tx: Tx, ctx: ActorCtx, done: KindDone) {
  await repo.lockKinds(tx, ctx.workspaceId);
  const all = await kindsNow(tx);
  const k = all.find((x) => x.kind === done.kind);
  const c = await countOf(tx, done.kind);
  if (!k || k.deleted || k.version_no !== done.version_no || c.used || c.binned)
    throw changedSince(done.name);
  assertOthersOn(all, k.kind);
  await tell(tx, ctx, await repo.removeRow(tx, ctx, k.row!, k.name));
}

/** 撤回改的：把改之前的那一版存成新的一版 */
export async function undoEdit(tx: Tx, ctx: ActorCtx, done: KindDone) {
  await repo.lockKinds(tx, ctx.workspaceId);
  const k = (await kindsNow(tx)).find((x) => x.kind === done.kind);
  if (!k || k.deleted || k.version_no !== done.version_no) throw changedSince(done.name);
  await revertKind(tx, ctx, k.kind, done.was);
}

export async function undoSwitch(tx: Tx, ctx: ActorCtx, done: { kind: string; on: boolean }) {
  await repo.lockKinds(tx, ctx.workspaceId);
  await switchKind(tx, ctx, done.kind, !done.on);
}

/** 删掉的恢复以前看一遍：字母、名字被占了，或者已经满了，就不恢复，说清楚是谁占的 */
export async function assertPutBack(tx: Tx, kind: string): Promise<Kind> {
  const all = await kindsNow(tx);
  const k = all.find((x) => x.kind === kind);
  if (!k?.deleted) throw new ApiFailure(404, 'item_kind.not_deleted');
  assertRoom(all);
  assertFits(all, k.kind, k);
  return k;
}
export async function undoDelete(tx: Tx, ctx: ActorCtx, done: { kind: string }) {
  await repo.lockKinds(tx, ctx.workspaceId);
  const k = await assertPutBack(tx, done.kind);
  await tell(tx, ctx, await repo.putBackRow(tx, ctx, k.row!.id, k.name));
}
/** 从操作记录恢复：先锁、先查，写回由那边做；做完告诉别的页面 */
export async function beforePutBack(tx: Tx, ctx: ActorCtx, kind: string) {
  await repo.lockKinds(tx, ctx.workspaceId);
  await assertPutBack(tx, kind);
}
export const tellKind = tell;

// ---------- 给页面看 ----------

const onlyOn = (f: ItemField): ItemField => (f.options ? { ...f, options: optionsOn(f) } : f);

export function listKinds(db: Db, userId: string, ws: string): Promise<ItemKindList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const p = await personIn(tx, userId);
    const counts = p.manage ? await repo.kindCounts(tx, limits.recycleDays) : null;
    return {
      items: (await kindsNow(tx)).map((k) => ({
        ...specOf(k),
        // 去掉的字段只有能改的人用得上
        ...(p.manage ? {} : { item_fields: fieldsOn(k.item_fields).map(onlyOn) }),
        kind: k.kind,
        builtin: k.builtin,
        off: k.off,
        deleted: k.deleted,
        version_no: k.version_no,
        changed: k.changed,
        used: counts && (counts.get(k.kind)?.used ?? 0),
        open: counts && (counts.get(k.kind)?.open ?? 0),
        can_create: !k.off && !k.deleted && within(k.create_roles, p),
      })),
      next_cursor: null,
      has_more: false,
      can_manage: p.manage,
      max: limits.max,
      max_fields: limits.maxFields,
      max_options: limits.maxOptions,
      next_no: await repo.peekTicketNo(tx),
      roles: p.manage
        ? (await repo.liveRoles(tx)).map((r) => ({ id: r.id, name: roleName(r) }))
        : [],
    };
  });
}

/** 只给能管理空间的人看的 */
function managed<T>(
  db: Db,
  userId: string,
  ws: string,
  kind: string,
  read: (tx: Tx, k: Kind) => Promise<T>,
): Promise<T> {
  return inWorkspace(db, userId, ws, async (tx) => {
    if (!grants(await permissionsOf(tx, userId), MANAGE))
      throw new ApiFailure(403, 'auth.forbidden');
    return read(tx, kindIn(await kindsNow(tx), kind));
  });
}

/** 每个字段几张单填过 */
export const fieldsUsedBy = (tx: Tx, k: Kind) =>
  repo.fieldCounts(
    tx,
    k.item_fields.map((f) => f.key),
  );
/** 去掉以前看一眼 */
export const fieldsUsed = (db: Db, userId: string, ws: string, kind: string) =>
  managed(db, userId, ws, kind, async (tx, k): Promise<ItemFieldsUsed> => {
    const used = await fieldsUsedBy(tx, k);
    return {
      items: k.item_fields.map((f) => ({ key: f.key, used: used.get(f.key) ?? 0 })),
      next_cursor: null,
      has_more: false,
    };
  });

/** 没做完的是哪几张：点「删除」先看它 */
export const kindOpen = (db: Db, userId: string, ws: string, kind: string) =>
  managed(db, userId, ws, kind, async (tx, k) => openOf(tx, k.kind, await countOf(tx, k.kind)));

export function kindVersions(
  db: Db,
  userId: string,
  ws: string,
  kind: string,
  cursor: string | undefined,
): Promise<ItemKindVersions> {
  return managed(db, userId, ws, kind, async (tx, k) => {
    // 多取一条，最后一条也有前一版可以比
    const rows = k.row
      ? await repo.versionRows(tx, k.row.id, cursor ? Number(cursor) : undefined, VERSIONS + 1)
      : [];
    const more = rows.length > VERSIONS;
    const first = k.builtin ? defaultSpec(k.kind) : null;
    const items = rows.slice(0, VERSIONS).map(({ v, by }, i) => ({
      ...specOf(v.spec),
      version_no: v.versionNo,
      origin: v.origin,
      by,
      at: v.createdAt.toISOString(),
      fields: diff(rows[i + 1]?.v.spec ?? first, v.spec),
    }));
    return {
      items,
      next_cursor: more ? String(items.at(-1)!.version_no) : null,
      has_more: more,
    };
  });
}
