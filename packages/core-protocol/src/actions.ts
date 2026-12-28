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
  /** 插件的清单里还没有这两项 */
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
});
export type ActionView = Static<typeof ActionView>;

/** GET …/actions：同一页的排在一起 */
export const ActionList = Page(ActionView);
export type ActionList = Static<typeof ActionList>;
