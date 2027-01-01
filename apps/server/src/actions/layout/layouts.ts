// 团队自己搭的页面（docs/10 §6.2 页面布局）：保存、恢复默认、回到以前的一版，做完都能撤回。看一眼草稿是 draft_layout，
// 什么都不改，不在这里。
import { ITEM_PAGE_SLOT, kindOfPage, LayoutRevert, LayoutSave } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { tr } from '../../service/i18n.ts';
import { PageChange } from '../../service/item-page-service.ts';
import {
  arrangeIn,
  toArrange,
  removeIn,
  revertIn,
  saveIn,
  slotName,
  slotNamed,
  toRemove,
  toRevert,
  toSave,
  undoRemove,
  undoSave,
} from '../../service/layout-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { row, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';

const closed = { additionalProperties: false };
const same = {
  page: 'layout',
  level: 'undoable',
  permission: 'core:layouts:manage',
  whole_space: true,
  on: SPACE,
  ref: null,
} as const;
const Slot = said(
  '哪一处：团队看板、团队区块（工单页旁边）、团队小部件（对话旁边）、事项页（打开一张单看到的标签、按钮、列表和右栏）；某一种单独改过的事项页写「性能优化的事项页」',
);

export const saveLayout = defineAction({
  ...same,
  id: 'layout.save',
  at_hand: 'save_layout',
  description:
    '把 draft_layout 起草好、人看过的那份界面存成新的一版，团队里的人打开就是新样子。旧的一版留着。',
  use_when: '人看过草稿以后说可以、就这样、保存。',
  not_for: '起草或者改草稿（用 draft_layout）；人还没看过的草稿；退回以前的一版。',
  examples: [
    { say: '这个看板可以，保存吧', args: {} },
    { say: '就用刚才那份小部件', args: {} },
  ],
  input: Type.Object(
    {
      draft_id: Type.Optional(
        Type.String({ format: 'uuid', description: 'draft_layout 给的草稿编号' }),
      ),
      slot: Type.Optional(Type.String()),
      spec: Type.Optional(LayoutSave.properties.spec),
      note: LayoutSave.properties.note,
      base_version_no: Type.Optional(LayoutSave.properties.base_version_no),
    },
    closed,
  ),
  page_only: ['slot', 'spec', 'note', 'base_version_no'],
  check: (tx, userId, _w, a) => refusalFrom(async () => a && toSave(tx, userId, a)),
  async run(tx, ctx, userId, w, a, { host }) {
    const who = { userId, ws: w.id, plugins: host.plugins };
    return named(tx, await saveIn(tx, ctx, who, a));
  },
  undo: (tx, ctx, run) => undoSave(tx, ctx, run.result as never),
  async card(tx, userId, _w, a) {
    const { slot, no } = await toSave(tx, userId, a);
    return {
      text: tr('ai.card.layout_save', { name: await slotName(tx, slot) }),
      fields: [row('version', tr('ly.version', { n: no })), row('note', tr('ai.card.layout_seen'))],
    };
  },
});

export const arrangePage = defineAction({
  ...same,
  id: 'layout.arrange',
  // 锁住以后在最新的一版上只改说到的几处，别人刚存的不会被盖掉
  no_rev: 'checked',
  description:
    '改全队打开一张单看到的页面：上面的标签、旁边的按钮、右栏、左边的列表，挪位置、改名、去掉、放回来，把插件的标签放上去，或者让列表每行显示团队自己加的字段。只改某一种事项的就写 kind，不写是所有种类一起改。直接改好，能撤回。去掉按钮只是不显示，权限和确认照旧。',
  use_when: '人说清楚了要动哪一样、怎么动：把证据放到第一个、代码改动改叫代码、右栏的历史去掉。',
  not_for:
    '没说清要动什么（弄简单点、好看点）或者要新搭一个标签：用 draft_layout 起草，slot 写 item_page；改团队看板；只想自己看的时候不一样；退回以前的一版。',
  examples: [
    {
      say: '把证据放到第一个，代码改动改叫代码',
      args: {
        changes: [
          { where: 'tabs', do: 'move', what: '证据', to: 'first' },
          { where: 'tabs', do: 'rename', what: '代码改动', name: '代码' },
        ],
      },
    },
    {
      say: '工单页右边的经过不要了',
      args: { changes: [{ where: 'side', do: 'remove', what: '经过' }] },
    },
    {
      say: '看原单那个按钮换个名字，叫打开客户的单；左边列表每行把备注加回来',
      args: {
        changes: [
          { where: 'actions', do: 'rename', what: '看原单', name: '打开客户的单' },
          { where: 'fields', do: 'add', what: '备注' },
        ],
      },
    },
    {
      say: '性能优化的列表每行别写来源了，换成现在几秒',
      args: {
        kind: '性能优化',
        changes: [
          { where: 'fields', do: 'remove', what: '来源' },
          { where: 'fields', do: 'add', what: '现在几秒' },
        ],
      },
    },
  ],
  input: Type.Object(
    {
      kind: Type.Optional(said('只改哪一种事项的页面，用人说的名字；没说哪一种就不写')),
      changes: Type.Array(PageChange, {
        minItems: 1,
        maxItems: 20,
        description: '一处一条，按先后做',
      }),
    },
    closed,
  ),
  check: (tx, userId, _w, a) =>
    refusalFrom(async () => a && toArrange(tx, userId, a.changes, a.kind)),
  async run(tx, ctx, userId, w, a, { host }) {
    const who = { userId, ws: w.id, plugins: host.plugins };
    const done = await arrangeIn(tx, ctx, who, a.changes, a.kind);
    return { ...(await named(tx, done)), changes: done.changes.join(tr('ip.did_sep')) };
  },
  undo: (tx, ctx, run) => undoSave(tx, ctx, run.result as never),
  async card(tx, userId, _w, a) {
    const { lines, no, slot } = await toArrange(tx, userId, a.changes, a.kind);
    return {
      text: kindOfPage(slot)
        ? tr('ai.card.layout_arrange_kind', { name: await slotName(tx, slot) })
        : tr('ai.card.layout_arrange'),
      fields: [
        row('version', tr('ly.version', { n: no })),
        row('after', lines.join(tr('ip.did_sep'))),
      ],
    };
  },
});

export const revertLayout = defineAction({
  ...same,
  id: 'layout.revert',
  description: '让团队自己搭的一处页面回到以前的某一版：照那一版存成新的一版，中间的都留着。',
  use_when: '人说搭的页面改坏了、要上一版，或者说了第几版。',
  not_for: '全部去掉、恢复成没搭过的样子；重新起草；撤回刚做的别的事。',
  examples: [
    { say: '团队小部件退回第 1 版', args: { slot: '团队小部件', version_no: 1 } },
    { say: '团队区块改坏了，回到上一版', args: { slot: '团队区块' } },
  ],
  input: Type.Object(
    {
      slot: Slot,
      version_no: Type.Optional({
        ...LayoutRevert.properties.version_no,
        description: '第几版；不写就是现在这版的前一版',
      }),
      base_version_no: Type.Optional(LayoutRevert.properties.base_version_no),
    },
    closed,
  ),
  page_only: ['base_version_no'],
  check: (tx, userId, _w, a) =>
    refusalFrom(async () => a && toRevert(tx, await slotNamed(tx, userId, a.slot), a)),
  async run(tx, ctx, userId, w, a, { host }) {
    const slot = await slotNamed(tx, userId, a.slot);
    return named(tx, await revertIn(tx, ctx, { userId, ws: w.id, plugins: host.plugins }, slot, a));
  },
  undo: (tx, ctx, run) => undoSave(tx, ctx, run.result as never),
  async card(tx, userId, _w, a) {
    const slot = await slotNamed(tx, userId, a.slot);
    const { current, old } = await toRevert(tx, slot, a);
    return {
      text: tr('ai.card.layout_revert', { name: await slotName(tx, slot) }),
      fields: [
        row('now', tr('ly.version', { n: current.v.versionNo })),
        row('after', tr('ai.card.layout_like', { n: old.v.versionNo })),
      ],
    };
  },
});

export const defaultLayout = defineAction({
  ...same,
  id: 'layout.default',
  no_rev: 'pick',
  description: '去掉团队自己搭的一处页面，回到没搭过的样子。',
  use_when: '人说团队搭的那块不要了、恢复默认。',
  not_for: '回到以前的某一版；只去掉里面的一张卡（重新起草）；改自己的外观和语言。',
  examples: [
    { say: '团队小部件不要了，恢复默认', args: { slot: '团队小部件' } },
    { say: '把团队看板清掉，回到原来没搭的样子', args: { slot: '团队看板' } },
  ],
  input: Type.Object({ slot: Slot }, closed),
  check: (tx, userId, _w, a) =>
    refusalFrom(async () => {
      if (a) await toRemove(tx, await slotNamed(tx, userId, a.slot));
    }),
  async run(tx, ctx, userId, _w, a) {
    return named(tx, await removeIn(tx, ctx, await slotNamed(tx, userId, a.slot)));
  },
  undo: (tx, ctx, run) => undoRemove(tx, ctx, run.result as never),
  async card(tx, userId, _w, a) {
    const slot = await slotNamed(tx, userId, a.slot);
    const current = await toRemove(tx, slot);
    return {
      text: tr('ai.card.layout_default', { name: await slotName(tx, slot) }),
      fields: [
        row('now', tr('ly.version', { n: current.v.versionNo })),
        row(
          'after',
          tr(
            kindOfPage(slot)
              ? 'ip.shared_page'
              : slot === ITEM_PAGE_SLOT
                ? 'ip.default'
                : 'ly.empty_slot',
          ),
        ),
      ],
    };
  },
});

const named = async (tx: Tx, x: { slot: string }): Promise<Record<string, unknown>> => ({
  ...x,
  name: await slotName(tx, x.slot),
});
