// 设置 → 全局 AI → AI 同事能做什么（docs/06 §16.2 D10、§16.10、§16.11；01「AI 同事能做什么、被拦记录」）：
// 能力开关、动作分几档、自动审查，确认卡上「以后都允许」生成的放行规则，和被拦记录。
import { Type, type Static } from 'typebox';
import {
  AI_BLOCK_KINDS,
  AI_CAPABILITIES,
  AI_TIER_MODES,
  type AiActionTier,
  type AiCapability,
} from './ai-colleague.ts';

const closed = { additionalProperties: false } as const;
const Mode = Type.Enum(AI_TIER_MODES);

export const AiGuard = Type.Object(
  {
    /** AI 只能看、不能改：查和答照常，会改东西的一律不做；人自己点按钮不受影响 */
    read_only: Type.Boolean(),
    /** 一次回答里改满这么多处就停下来，等人说要不要接着做（docs/10 §6.4） */
    max_changes: Type.Integer({ minimum: 1, maximum: 200 }),
    /** 一次回答里要改到这么多处，不管哪一档都先问人，写明一共几处（docs/10 §4.7） */
    ask_from: Type.Integer({ minimum: 2, maximum: 200 }),
    /** 空间级开关；关掉的谁都不能用 */
    capabilities: Type.Object(
      {
        computer: Type.Boolean(),
        external_messages: Type.Boolean(),
        local_run: Type.Boolean(),
        local_direct: Type.Boolean(),
      } satisfies Record<AiCapability, unknown>,
      closed,
    ),
    tiers: Type.Object(
      {
        read: Mode,
        workspace: Mode,
        beyond: Mode,
        external_write: Mode,
        irreversible: Mode,
      } satisfies Record<AiActionTier, unknown>,
      closed,
    ),
    auto_review: Type.Object(
      {
        /** 审查用的模型；空：服务端配的 */
        model: Type.String({ maxLength: 200 }),
        /** 同一回合连续被拦几次、最近 stop_window 次里被拦 stop_in_window 次就停下这一回合 */
        stop_in_a_row: Type.Integer({ minimum: 1, maximum: 20 }),
        stop_window: Type.Integer({ minimum: 10, maximum: 500 }),
        stop_in_window: Type.Integer({ minimum: 1, maximum: 500 }),
      },
      closed,
    ),
  },
  closed,
);
export type AiGuard = Static<typeof AiGuard>;

/** 没改过设置的空间（D10；01 定稿图的默认值） */
export const AI_GUARD_DEFAULTS: AiGuard = {
  read_only: false,
  max_changes: 20,
  ask_from: 10,
  capabilities: { computer: true, external_messages: true, local_run: true, local_direct: false },
  tiers: {
    read: 'direct',
    workspace: 'direct',
    beyond: 'auto_review',
    external_write: 'ask',
    irreversible: 'ask_strong',
  },
  auto_review: { model: '', stop_in_a_row: 3, stop_window: 50, stop_in_window: 10 },
};

export const UpdateAiGuardRequest = Type.Object(
  {
    /** 全局 AI 设置那一行的版本；0：还没有这一行 */
    rev: Type.Integer({ minimum: 0 }),
    guard: AiGuard,
  },
  closed,
);
export type UpdateAiGuardRequest = Static<typeof UpdateAiGuardRequest>;

/** 我的账号：给自己再关掉的能力 */
export const SetMyAiCapabilitiesRequest = Type.Object(
  { off: Type.Array(Type.Enum(AI_CAPABILITIES), { uniqueItems: true }) },
  closed,
);
export type SetMyAiCapabilitiesRequest = Static<typeof SetMyAiCapabilitiesRequest>;

/** 我的账号：让 AI 同事在我的个人电脑上往代码仓库网站写；打开要勾「我知道」 */
export const SetMyCodeHostWriteRequest = Type.Object(
  { on: Type.Boolean(), acknowledged: Type.Optional(Type.Literal(true)) },
  closed,
);
export type SetMyCodeHostWriteRequest = Static<typeof SetMyCodeHostWriteRequest>;

/** 确认卡上点「以后都允许」生成的规则：只放一模一样的动作 */
export const AiAllowRule = Type.Object({
  id: Type.String(),
  tool: Type.String(),
  /** 系统按工具和参数写的动作 */
  action: Type.String(),
  /** 在哪台电脑上；不用电脑的动作为空 */
  where: Type.Union([Type.String(), Type.Null()]),
  owner_name: Type.Union([Type.String(), Type.Null()]),
  created_at: Type.String(),
  /** 本人或管理员能收回 */
  can_revoke: Type.Boolean(),
});
export type AiAllowRule = Static<typeof AiAllowRule>;

export const AiBlockedItem = Type.Object({
  id: Type.String(),
  kind: Type.Enum(AI_BLOCK_KINDS),
  tool: Type.String(),
  action: Type.String(),
  /** 动作的原文（参数），截断过 */
  detail: Type.String(),
  /** 为什么拦，给人看的一句话 */
  reason: Type.String(),
  session_id: Type.String(),
  session_title: Type.Union([Type.String(), Type.Null()]),
  user_name: Type.Union([Type.String(), Type.Null()]),
  created_at: Type.String(),
  /** 已经放行一次：等 AI 再做一模一样的动作时用掉 */
  released: Type.Boolean(),
  /** 硬规则拦的不能放行 */
  can_release: Type.Boolean(),
});
export type AiBlockedItem = Static<typeof AiBlockedItem>;

/** 放行一次。先没做的那一档要验证本人时，客户端在本机验过才带 strong_auth */
export const ReleaseAiBlockedRequest = Type.Object(
  { strong_auth: Type.Optional(Type.Boolean()) },
  closed,
);
export type ReleaseAiBlockedRequest = Static<typeof ReleaseAiBlockedRequest>;

export const AiBlockedQuery = Type.Object(
  {
    kind: Type.Optional(Type.Enum(['rule', 'auto_review'])),
    cursor: Type.Optional(Type.String()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  closed,
);
export type AiBlockedQuery = Static<typeof AiBlockedQuery>;

/** 被拦记录抽屉：最近 30 天 */
export const AiBlockedList = Type.Object({
  items: Type.Array(AiBlockedItem),
  /** 规则拦的（含能力开关、硬规则）、自动审查拒的各几条 */
  counts: Type.Object({ rule: Type.Integer(), auto_review: Type.Integer() }),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
});
export type AiBlockedList = Static<typeof AiBlockedList>;

export const AiGuardView = Type.Object({
  rev: Type.Integer(),
  can_edit: Type.Boolean(),
  guard: AiGuard,
  /** 我自己关掉的 */
  my_off: Type.Array(Type.Enum(AI_CAPABILITIES)),
  /** 我打开了个人电脑往代码仓库网站写（默认关） */
  my_code_host_write: Type.Boolean(),
  /** 空间接入的代码仓库所在的网站 */
  code_hosts: Type.Array(Type.String()),
  /** 这周：直接做的、自动审查放行、人批的、被拦下 */
  week: Type.Object({
    direct: Type.Integer(),
    auto_review: Type.Integer(),
    people: Type.Integer(),
    blocked: Type.Integer(),
  }),
  recent_blocked: Type.Array(AiBlockedItem),
  rules: Type.Array(AiAllowRule),
});
export type AiGuardView = Static<typeof AiGuardView>;
