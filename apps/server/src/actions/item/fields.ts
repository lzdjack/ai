// 团队自己加的字段（docs/10 §8.5）：填一张单上的，给一种事项加、改、去掉一个。填受「谁能改」限制；加、改、去掉和改
// 种类一样，要管理权限，AI 来做每次都要人确认。页面上改字段走 kind.edit，一次存一整份。
import {
  FIELD_NAME_MAX,
  FIELD_OPTION_MAX,
  ITEM_FIELD_TYPES,
  ItemFieldGiven,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { ActorCtx, Tx } from '../../db/client.ts';
import { tr } from '../../service/i18n.ts';
import { fieldIn, valueText } from '../../service/item-field-service.ts';
import { fieldLine } from '../../service/item-field-spec.ts';
import {
  setField as write,
  toSet,
  undoSetField,
  type FieldDone,
} from '../../service/item-field-write.ts';
import {
  dropField,
  fieldsUsedBy,
  putField,
  toDropField,
  toPutField,
  undoEdit,
  type KindDone,
} from '../../service/item-kind-service.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom, type ActionRun } from '../define.ts';
import { row, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { field, itemCard, ItemRef, TICKET } from './ticket.ts';

const closed = { additionalProperties: false };

export const setField = defineAction({
  id: 'item.set_field',
  edits_item: true,
  page: 'tickets',
  description:
    '填一张单上团队自己加的字段，或者改掉、清空它。有哪些字段、各是哪一种，查这张单就看得到。日期写成 2026-12-31；选一个、选几个写选项的文字；成员写名字。',
  use_when:
    '人说把某张单的某个字段填成、改成什么，这个字段是团队自己加的，例如「现在几秒」「客户」。',
  not_for: '改类型、严重程度、负责人、标签、项目；给一种事项加一个字段；改原单带来的字段。',
  examples: [
    { say: 'P-15 现在几秒填 5', args: { item: 'P-15', field: '现在几秒', value: 5 } },
    {
      say: 'P-15 影响的页面是首页和列表页',
      args: { item: 'P-15', field: '影响的页面', value: ['首页', '列表页'] },
    },
    { say: '把 M-8 的上线日期清掉', args: { item: 'M-8', field: '上线日期', value: null } },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      field: said('哪个字段，用它的名字'),
      value: { ...ItemFieldGiven, description: '填什么；选几个写成数组，清空写 null' },
      was: Type.Optional(ItemFieldGiven),
    },
    closed,
  ),
  page_only: ['was'],
  level: 'undoable',
  permission: 'core:tickets:assign',
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(async () => a && toSet(tx, userId, t, a)),
  run: async (tx, ctx, userId, t, a) => ({
    item: ticketNo(t),
    ...(await write(tx, ctx, userId, t, a)),
  }),
  undo: async (tx: Tx, ctx: ActorCtx, { targetId, result }: ActionRun) =>
    undoSetField(tx, ctx, await TICKET.find(tx, targetId, true), result as unknown as FieldDone),
  async card(tx, userId, t, a) {
    const { f, now, to } = await toSet(tx, userId, t, a);
    return itemCard('item.set_field', t, [
      field('what', f.name),
      field('now', (await valueText(tx, f, now)) || tr('ai.card.empty')),
      field('after', (await valueText(tx, f, to)) || tr('ai.card.empty')),
    ]);
  },
});

const ofKind = {
  page: 'tickets',
  level: 'confirm',
  permission: 'core:workspace:manage',
  whole_space: true,
  on: SPACE,
  ref: null,
  undo: (tx: Tx, ctx: ActorCtx, run: ActionRun) =>
    undoEdit(tx, ctx, run.result as unknown as KindDone),
} as const;
const Which = said('哪一种事项，用人说的名字，例如「Bug」「性能优化」');

export const kindSetField = defineAction({
  ...ofKind,
  id: 'kind.set_field',
  no_rev: 'checked',
  description:
    '给一种事项加一个团队自己的字段，或者改它的名字、能选哪些、要不要必填，也能把以前去掉的加回来。字段是哪一种定了就不能改：要换，加一个新的。加了以后，以前的单也看得到它，是空的。',
  use_when:
    '人说某一种单子要多填一样东西、字段改个名、多一个选项、改成必填，或者把去掉的字段加回来。',
  not_for: '填一张单上的字段；去掉一个字段；加一种新的事项；加标签。',
  examples: [
    {
      say: '性能优化加一个字段「现在几秒」，填数字，必填',
      args: { kind: '性能优化', field: '现在几秒', type: 'number', required: true },
    },
    {
      say: 'Bug 加一个「影响范围」，从全部用户、部分用户、个别用户里选一个',
      args: {
        kind: 'Bug',
        field: '影响范围',
        type: 'one',
        options: ['全部用户', '部分用户', '个别用户'],
      },
    },
    {
      say: '把需求里去掉的「客户」加回来',
      args: { kind: '需求', field: '客户', back: true },
    },
  ],
  input: Type.Object(
    {
      kind: Which,
      field: said('哪个字段；新加的就是它叫什么'),
      type: Type.Optional(
        Type.Enum([...ITEM_FIELD_TYPES], {
          description:
            '新加的才写：text 文字，number 数字，date 日期，one 选一个，many 选几个，person 一个成员，link 网址',
        }),
      ),
      name: Type.Optional(
        Type.String({ minLength: 1, maxLength: FIELD_NAME_MAX, description: '改成叫什么' }),
      ),
      options: Type.Optional(
        Type.Array(Type.String({ minLength: 1, maxLength: FIELD_OPTION_MAX }), {
          minItems: 1,
          maxItems: 200,
          description: '能选哪些，写全；没写到的就不能再选，以前选了的还留着',
        }),
      ),
      required: Type.Optional(
        Type.Boolean({ description: '必填：没填的会标出来，不挡提单；填了就不能清空' }),
      ),
      back: Type.Optional(Type.Literal(true, { description: '把以前去掉的加回来' })),
    },
    closed,
  ),
  check: (tx, _userId, _w, a) => refusalFrom(async () => a && toPutField(tx, a.kind, a)),
  async run(tx, ctx, _userId, _w, { kind, ...a }) {
    const done = await putField(tx, ctx, kind, a);
    return { ...done, field: a.name ?? a.field };
  },
  async card(tx, _userId, _w, { kind, ...a }) {
    const { k, spec } = await toPutField(tx, kind, a);
    const to = spec.item_fields.find(
      (f) =>
        !f.off && JSON.stringify(f) !== JSON.stringify(k.item_fields.find((x) => x.key === f.key)),
    );
    const was = k.item_fields.find((f) => f.key === to?.key);
    return {
      text: tr('ai.card.kind_set_field', { name: k.name }),
      fields: [
        ...(was && !was.off ? [row('now', fieldLine(was))] : []),
        row('after', to ? fieldLine(to) : ''),
      ],
    };
  },
});

export const kindDropField = defineAction({
  ...ofKind,
  id: 'kind.drop_field',
  no_rev: 'checked',
  description:
    '去掉一种事项里团队自己加的一个字段：不再显示，也不能再填；以前填的都留着，加回来就又有了。',
  use_when: '人说某个字段不要了、别再让人填。',
  not_for: '清空一张单上填的；改字段的名字或选项；删掉一种事项。',
  examples: [
    { say: '性能优化里的「目标几秒」去掉吧', args: { kind: '性能优化', field: '目标几秒' } },
    { say: 'Bug 不用填客户了，把这个字段去掉', args: { kind: 'Bug', field: '客户' } },
    { say: '需求的「上线日期」不要了', args: { kind: '需求', field: '上线日期' } },
  ],
  input: Type.Object({ kind: Which, field: said('哪个字段，用它的名字') }, closed),
  check: (tx, _userId, _w, a) => refusalFrom(async () => a && toDropField(tx, a.kind, a.field)),
  async run(tx, ctx, _userId, _w, a) {
    const { k } = await toDropField(tx, a.kind, a.field);
    const { name } = fieldIn(k, a.field);
    return { ...(await dropField(tx, ctx, a.kind, a.field)), field: name };
  },
  async card(tx, _userId, _w, a) {
    const { k } = await toDropField(tx, a.kind, a.field);
    const f = fieldIn(k, a.field);
    const used = (await fieldsUsedBy(tx, k)).get(f.key) ?? 0;
    return {
      text: tr('ai.card.kind_drop_field', { name: k.name, field: f.name }),
      fields: [
        row('kind_used', tr('item_field.used', { n: used })),
        row('after', tr('item_field.after_drop')),
      ],
    };
  },
});
