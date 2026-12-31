// 操作清单给页面看的样子（docs/10 第 3 章）。操作本身登记在服务端 apps/server/src/actions/。
import { Type, type Static } from 'typebox';
import { Nullable, Page } from './schema-kit.ts';

/** direct 直接做；undoable 做完能撤回；confirm 先确认；person AI 准备好，差的那一步由人自己填（10 §1.3） */
export const ACTION_LEVELS = ['direct', 'undoable', 'confirm', 'person'] as const;
export type ActionLevel = (typeof ACTION_LEVELS)[number];
/** 会动到云匠外面的操作重复做有没有关系：safe 没关系，once 只能做一次（10 §13.2） */
export const ACTION_REPEATS = ['safe', 'once'] as const;
export type ActionRepeat = (typeof ACTION_REPEATS)[number];

/** 每次操作的编号放在这个请求头里：同一个编号送两次只做一次，第二次得到上次的结果 */
export const ACTION_KEY_HEADER = 'idempotency-key';
/** 是 502，但已经有了回答：说清楚了没做成，或者不确定。人看过再点，是新的一次，换新的编号 */
export const ANSWERED_CODES: readonly string[] = ['capability.failed', 'capability.unsure'];
/** 看过第几版以后，仍然要「改成我写的」（docs/10 §13.4） */
export const OVER_REV_HEADER = 'x-cc-over-rev';
export const ActionHeaders = Type.Object({
  [ACTION_KEY_HEADER]: Type.Optional(Type.String()),
});

/** 一个操作现在能不能做；不能时 why 是给人看的原因 */
export const ActionState = Type.Object({
  id: Type.String(),
  can: Type.Boolean(),
  why: Nullable(Type.String()),
});
export type ActionState = Static<typeof ActionState>;

/** 「能做的操作」里的一条：说明就是发给 AI 的那一份 */
export const ActionView = Type.Object({
  id: Type.String(),
  title: Type.String(),
  /** 在哪一页，列表按它分组；插件的按插件分 */
  page: Type.Object({ key: Type.String(), title: Type.String() }),
  /** 哪个插件的；自带的为空 */
  plugin: Nullable(Type.Object({ id: Type.String(), name: Type.String() })),
  description: Type.String(),
  /** 普通 MCP 服务没写清单的，这两项是空的 */
  use_when: Nullable(Type.String()),
  not_for: Nullable(Type.String()),
  /** 真实的说法 */
  says: Type.Array(Type.String()),
  /** 谁能做 */
  who: Type.String(),
  level: Type.Enum([...ACTION_LEVELS]),
  level_name: Type.String(),
  /** 要不要确认，写成一句话 */
  level_note: Type.String(),
  /** 不让 AI 做了；人自己点按钮不受影响 */
  off: Type.Boolean(),
  /** 我能不能开关它；插件的在插件详情里勾 */
  can_switch: Type.Boolean(),
});
export type ActionView = Static<typeof ActionView>;

/** PUT …/actions/:id/ai：让不让 AI 做这一个 */
export const SwitchActionRequest = Type.Object(
  { on: Type.Boolean() },
  { additionalProperties: false },
);
export type SwitchActionRequest = Static<typeof SwitchActionRequest>;

/** GET …/actions：同一页的排在一起 */
export const ActionList = Page(ActionView);
export type ActionList = Static<typeof ActionList>;

/** can 能撤回；undone 已经撤回；changed 后来又改过，不动它；no 撤不回（10 §6.8） */
export const UNDO_STATES = ['can', 'undone', 'changed', 'no'] as const;
export type UndoState = (typeof UNDO_STATES)[number];

/** 「做过的事」里的一件 */
export const DidItem = Type.Object({
  id: Type.String({ format: 'uuid' }),
  title: Type.String(),
  /** 做完说的那句话；没有的为空 */
  text: Type.String(),
  at: Type.String(),
  state: Type.Enum([...UNDO_STATES]),
  /** 没撤回的原因，撤不回的写怎么补救 */
  why: Nullable(Type.String()),
});
export type DidItem = Static<typeof DidItem>;

/** GET …/action-runs：一次对话或一把登录钥匙做过的，后做的在前，最多一百件 */
export const DidList = Type.Object({ items: Type.Array(DidItem), has_more: Type.Boolean() });
export type DidList = Static<typeof DidList>;
export const DidQuery = Type.Object({
  session_id: Type.Optional(Type.String({ format: 'uuid' })),
  key_id: Type.Optional(Type.String({ format: 'uuid' })),
});

/** POST …/action-runs/undo：撤回这几件；回的是它们各自怎么样了 */
export const UndoRunsRequest = Type.Object({
  runs: Type.Array(Type.String({ format: 'uuid' }), { minItems: 1, maxItems: 100 }),
});
export type UndoRunsRequest = Static<typeof UndoRunsRequest>;
