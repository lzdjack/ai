// 事项的种类（docs/10 §8.7、§8.9）：加、改、停用、删、回到以前的一版，都能撤回。AI 来改每次都要人点确认，也不能把
// 说话的人自己的角色加进「谁能建、谁能改」。
import { ItemFieldsSaid, ItemKindSpec, type ItemKindField } from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import type { ActorCtx, Tx } from '../../db/client.ts';
import { tr } from '../../service/i18n.ts';
import { fieldsText } from '../../service/item-field-spec.ts';
import {
  addKind,
  assertNotOwnRole,
  deleteKind,
  editKind,
  kindUse,
  revertKind,
  rolesText,
  switchKind,
  toAdd,
  toDelete,
  toEdit,
  toRevert,
  toSwitch,
  undoAdd,
  undoDelete,
  undoEdit,
  undoSwitch,
  type Kind,
} from '../../service/item-kind-service.ts';
import { defineAction, refusalFrom, type ActionRun } from '../define.ts';
import { changes, row, said, type Change } from '../settings/targets.ts';
import { SPACE } from '../space.ts';

const closed = { additionalProperties: false };
const same = {
  page: 'tickets',
  level: 'confirm',
  permission: 'core:workspace:manage',
  whole_space: true,
  on: SPACE,
  ref: null,
} as const;
const Which = said('哪一种，用人说的名字，例如「Bug」「性能优化」');

const P = ItemKindSpec.properties;
const rolesOf = (what: string) =>
  Type.Array(said('角色的名字'), {
    maxItems: 50,
    description: `只有哪些角色能${what}。空的是不另外限制。只能在这个人本来的权限里再收紧`,
  });
const Fields = {
  name: { ...P.name, description: '叫什么；列表、筛选都显示它' },
  prefix: { ...P.prefix, description: '编号开头的字母，1 到 4 个；只管以后新建的' },
  hint: { ...P.hint, description: '什么样的事算这一种，AI 靠它判断；一两句' },
  create_roles: rolesOf('建'),
  edit_roles: rolesOf('改'),
};

const NONE: Record<'create_roles' | 'edit_roles', string> = {
  create_roles: 'item_kind.anyone_creates',
  edit_roles: 'item_kind.anyone_edits',
};
const valueOf = (tx: Tx, s: Static<typeof ItemKindSpec>, f: ItemKindField) =>
  f === 'create_roles' || f === 'edit_roles'
    ? rolesText(tx, s[f], tr(NONE[f]))
    : f === 'item_fields'
      ? fieldsText(s[f])
      : s[f];
const label = (f: ItemKindField) => tr(`item_kind.f.${f}`);

/** 改了哪几样，从什么改成什么 */
async function changed(
  tx: Tx,
  x: { k: Kind; spec: Static<typeof ItemKindSpec>; fields: ItemKindField[] },
) {
  const out: Change[] = [];
  for (const f of x.fields)
    out.push([label(f), await valueOf(tx, x.k, f), await valueOf(tx, x.spec, f)]);
  return changes(out);
}
const byAi = (ctx: ActorCtx) => ctx.clientSource === 'ai';
const resultOf = <T>(run: ActionRun) => run.result as T;

export const kindAdd = defineAction({
  ...same,
  id: 'kind.add',
  no_rev: 'new',
  description:
    '给整个工作空间加一种事项（和 Bug、需求并列），流程和 Bug 一样。名字、开头字母、说明人没说全的，自己拟好写进来，人在确认卡上看。',
  use_when: '人说要多一种单子、一类事项，例如「加一种叫性能优化的」。',
  not_for: '新建一张单；给一张单换种类；加标签；改已经有的种类；给一种加一个要填的字段。',
  examples: [
    {
      say: '加一种叫性能优化的事项，编号用 P 开头',
      args: {
        name: '性能优化',
        prefix: 'P',
        hint: '页面或接口慢，要改代码才能变快。报错的算 Bug。',
      },
    },
    {
      say: '再加一种客户反馈，编号 F 开头，只让客服建',
      args: {
        name: '客户反馈',
        prefix: 'F',
        hint: '客户提的意见，要改代码才能解决。明确说坏了的算 Bug。',
        create_roles: ['客服'],
      },
    },
    {
      say: '新建一种事项叫安全问题，字母用 S，会泄露数据、能被人钻空子的都算',
      args: { name: '安全问题', prefix: 'S', hint: '会泄露数据、能被人钻空子的问题，要改代码。' },
    },
  ],
  input: Type.Object(
    {
      name: Fields.name,
      prefix: Fields.prefix,
      hint: Fields.hint,
      create_roles: Type.Optional(Fields.create_roles),
      edit_roles: Type.Optional(Fields.edit_roles),
      item_fields: Type.Optional(ItemFieldsSaid),
    },
    closed,
  ),
  page_only: ['item_fields'],
  check: (tx, _userId, _w, a) => refusalFrom(async () => a && toAdd(tx, a)),
  async run(tx, ctx, userId, _w, a) {
    if (byAi(ctx)) await assertNotOwnRole(tx, userId, null, await toAdd(tx, a));
    return { ...(await addKind(tx, ctx, a)) };
  },
  undo: (tx, ctx, run) => undoAdd(tx, ctx, resultOf(run)),
  async card(tx, userId, _w, a) {
    const spec = await toAdd(tx, a);
    await assertNotOwnRole(tx, userId, null, spec);
    return {
      text: tr('ai.card.kind_add', { name: spec.name }),
      fields: [
        { label: label('prefix'), value: spec.prefix },
        { label: label('hint'), value: spec.hint },
        { label: label('create_roles'), value: await valueOf(tx, spec, 'create_roles') },
        { label: label('edit_roles'), value: await valueOf(tx, spec, 'edit_roles') },
      ],
    };
  },
});

export const kindEdit = defineAction({
  ...same,
  id: 'kind.edit',
  description:
    '改一种事项：名字、编号开头的字母、给 AI 的说明、谁能建、谁能改。只写要改的几项，没说的照旧；存成新的一版。改字母不动以前的编号。',
  use_when: '人说把某一种改个名、换个开头字母、改说明，或者只让哪些角色建、改。',
  not_for: '改一张单是哪一种；停用或删除；加一种新的；给人加权限；加、改、去掉它要填的字段。',
  examples: [
    { say: '把「性能优化」改名叫「性能」', args: { kind: '性能优化', name: '性能' } },
    { say: '需求只让项目经理建', args: { kind: '需求', create_roles: ['项目经理'] } },
    { say: '性能优化以后编号用 X 开头', args: { kind: '性能优化', prefix: 'X' } },
  ],
  input: Type.Object(
    {
      kind: Which,
      ...Type.Partial(Type.Object(Fields)).properties,
      item_fields: Type.Optional(ItemFieldsSaid),
      base_version_no: Type.Optional(Type.Integer({ minimum: 0 })),
    },
    closed,
  ),
  page_only: ['item_fields', 'base_version_no'],
  check: (tx, _userId, _w, a) =>
    refusalFrom(async () => a && toEdit(tx, a.kind, a, a.base_version_no)),
  async run(tx, ctx, userId, _w, a) {
    if (byAi(ctx)) {
      const { k, spec } = await toEdit(tx, a.kind, a);
      await assertNotOwnRole(tx, userId, k, spec);
    }
    return { ...(await editKind(tx, ctx, a.kind, a, a.base_version_no)) };
  },
  undo: (tx, ctx, run) => undoEdit(tx, ctx, resultOf(run)),
  async card(tx, userId, _w, a) {
    const to = await toEdit(tx, a.kind, a);
    await assertNotOwnRole(tx, userId, to.k, to.spec);
    return { text: tr('ai.card.kind_edit', { name: to.k.name }), fields: await changed(tx, to) };
  },
});

export const kindSwitch = defineAction({
  ...same,
  id: 'kind.switch',
  no_rev: 'pick',
  description: '停用或重新启用一种事项。停用以后不能再新建，已经在走的照常走完，以前的照样查得到。',
  use_when: '人说某一种先不用了、别让人再建，或者重新打开。',
  not_for: '删除一种；关掉一张单。',
  examples: [
    { say: '性能优化先停用', args: { kind: '性能优化', on: false } },
    { say: '把需求重新打开', args: { kind: '需求', on: true } },
    { say: '以后不让再建文案调整了，在做的照样做完', args: { kind: '文案调整', on: false } },
  ],
  input: Type.Object(
    { kind: Which, on: Type.Boolean({ description: '启用写 true，停用写 false' }) },
    closed,
  ),
  check: (tx, _userId, _w, a) => refusalFrom(async () => a && toSwitch(tx, a.kind, a.on)),
  async run(tx, ctx, _userId, _w, a) {
    const done = await switchKind(tx, ctx, a.kind, a.on);
    return { ...done, did: tr(a.on ? 'item_kind.did_on' : 'item_kind.did_off') };
  },
  undo: (tx, ctx, run) => undoSwitch(tx, ctx, resultOf(run)),
  async card(tx, _userId, _w, a) {
    const k = await toSwitch(tx, a.kind, a.on);
    return {
      text: tr(a.on ? 'ai.card.kind_on' : 'ai.card.kind_off', { name: k.name }),
      fields: [
        ...(a.on ? [] : [row('kind_used', await kindUse(tx, k.kind))]),
        row('after', tr(a.on ? 'item_kind.after_on' : 'item_kind.after_off')),
      ],
    };
  },
});

export const kindDelete = defineAction({
  ...same,
  id: 'kind.delete',
  no_rev: 'checked',
  description:
    '删掉团队自己加的一种事项。还有没做完的不能删；用过它的单都还在，编号和内容不变。自带的 Bug、需求不能删。',
  use_when: '人说某一种不要了、删掉。',
  not_for: '先不让人建（用停用）；删一张单；恢复自带的默认。',
  examples: [
    { say: '「文案调整」这一种删掉吧', args: { kind: '文案调整' } },
    { say: '不要性能优化这种事项了', args: { kind: '性能优化' } },
    { say: '把性能优化从事项的种类里去掉', args: { kind: '性能优化' } },
  ],
  input: Type.Object({ kind: Which }, closed),
  check: (tx, _userId, _w, a) => refusalFrom(async () => a && toDelete(tx, a.kind)),
  run: async (tx, ctx, _userId, _w, a) => ({ ...(await deleteKind(tx, ctx, a.kind)) }),
  undo: (tx, ctx, run) => undoDelete(tx, ctx, resultOf(run)),
  async card(tx, _userId, _w, a) {
    const { k, used } = await toDelete(tx, a.kind);
    return {
      text: tr('ai.card.kind_delete', { name: k.name }),
      fields: [
        row('kind_used', tr('item_kind.used', { used, open: 0 })),
        row('after', tr('item_kind.after_delete')),
      ],
    };
  },
});

export const kindRevert = defineAction({
  ...same,
  id: 'kind.revert',
  no_rev: 'checked',
  description:
    '把一种事项的名字、字母、说明、谁能建能改、要填的字段，换回以前的某一版；自带的 Bug、需求写第 0 版就是恢复默认。照那一版存成新的一版，中间的都留着。',
  use_when: '人说某一种改坏了、换回上一版、恢复默认。',
  not_for: '找回删掉的种类（用操作记录恢复）；重新启用；撤回刚做的别的事。',
  examples: [
    { say: 'Bug 这一种恢复默认', args: { kind: 'Bug', version_no: 0 } },
    { say: '性能优化改坏了，回到上一版', args: { kind: '性能优化' } },
    { say: '把性能优化换回第 1 版', args: { kind: '性能优化', version_no: 1 } },
  ],
  input: Type.Object(
    {
      kind: Which,
      version_no: Type.Optional(
        Type.Integer({
          minimum: 0,
          description: '第几版；不写是现在这版的前一版，0 是自带的样子',
        }),
      ),
    },
    closed,
  ),
  check: (tx, _userId, _w, a) => refusalFrom(async () => a && toRevert(tx, a.kind, a.version_no)),
  async run(tx, ctx, userId, _w, a) {
    if (byAi(ctx)) {
      const { k, spec } = await toRevert(tx, a.kind, a.version_no);
      await assertNotOwnRole(tx, userId, k, spec);
    }
    return { ...(await revertKind(tx, ctx, a.kind, a.version_no)) };
  },
  undo: (tx, ctx, run) => undoEdit(tx, ctx, resultOf(run)),
  async card(tx, userId, _w, a) {
    const to = await toRevert(tx, a.kind, a.version_no);
    await assertNotOwnRole(tx, userId, to.k, to.spec);
    return {
      text: to.to
        ? tr('ai.card.kind_revert', { name: to.k.name, n: to.to })
        : tr('ai.card.kind_default', { name: to.k.name }),
      fields: await changed(tx, to),
    };
  },
});
