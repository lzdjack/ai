// 登录钥匙（docs/10 §9.3、§6.7）：让本人的程序、本人在用的别的 AI、外面的人，经 SDK 找 AI 同事说话。
import { Type, type Static } from 'typebox';
import { AI_TURN_END_REASONS } from './ai-colleague.ts';
import { Nullable } from './schema-kit.ts';

/** 谁拿着它说话：本人的程序；本人在用的别的 AI；外面的人（官网上的反馈窗口） */
export const ACCESS_KEY_USES = ['me', 'my_ai', 'others'] as const;
export type AccessKeyUse = (typeof ACCESS_KEY_USES)[number];

/** 钥匙原文的开头；服务端按它和登录令牌分开 */
export const ACCESS_KEY_PREFIX = 'cck_';

/** 查工单：不在操作清单里，给别人用的钥匙要单独勾上才能查 */
export const READ_TICKETS = 'read_tickets';

/** 对方能显示什么（10 §9.4）：只有文字；念出来 */
export const AI_SHOWS = ['text', 'voice'] as const;
export type AiShow = (typeof AI_SHOWS)[number];

export const ACCESS_KEY_DAYS_MAX = 365;
export const ACCESS_KEY_PER_MINUTE = { default: 10, max: 60 };
export const ACCESS_KEY_PER_DAY = { default: 200, max: 5000 };

const Thing = Type.String({ minLength: 1, maxLength: 80 });

export const CreateAccessKeyRequest = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 40 }),
    use: Type.Enum([...ACCESS_KEY_USES]),
    /** 能做的事（AccessKeyList.choices 的编号）；null 是本人能做的都行，给别人用的必须写 */
    allowed: Nullable(Type.Array(Thing, { maxItems: 100 })),
    /** 只有 my_ai：不用问本人就做的几件；要先确认的操作不能放进来 */
    no_ask: Type.Optional(Type.Array(Thing, { maxItems: 100 })),
    /** 只有 my_ai：能用本人的记忆 */
    use_memory: Type.Optional(Type.Boolean()),
    /** 只有 me：能用它点「确认」 */
    can_confirm: Type.Optional(Type.Boolean()),
    expires_in_days: Type.Integer({ minimum: 1, maximum: ACCESS_KEY_DAYS_MAX }),
    per_minute: Type.Integer({ minimum: 1, maximum: ACCESS_KEY_PER_MINUTE.max }),
    per_day: Type.Integer({ minimum: 1, maximum: ACCESS_KEY_PER_DAY.max }),
  },
  { additionalProperties: false },
);
export type CreateAccessKeyRequest = Static<typeof CreateAccessKeyRequest>;

export const AccessKey = Type.Object({
  id: Type.String(),
  name: Type.String(),
  use: Type.Enum([...ACCESS_KEY_USES]),
  /** 原文最后几位，认得出是哪把 */
  tail: Type.String(),
  allowed: Nullable(Type.Array(Type.String())),
  no_ask: Type.Array(Type.String()),
  use_memory: Type.Boolean(),
  can_confirm: Type.Boolean(),
  /** 停了的是过期了，还是很久没用 */
  state: Type.Enum(['active', 'expired', 'idle']),
  expires_at: Type.String(),
  last_used_at: Nullable(Type.String()),
  created_at: Type.String(),
  per_minute: Type.Integer(),
  per_day: Type.Integer(),
});
export type AccessKey = Static<typeof AccessKey>;

export const AccessKeyChoice = Type.Object({
  id: Type.String(),
  title: Type.String(),
  /** 要本人点了确认才做 */
  confirms: Type.Boolean(),
  /** 只是查 */
  reads: Type.Boolean(),
});
export type AccessKeyChoice = Static<typeof AccessKeyChoice>;

export const AccessKeyList = Type.Object({
  items: Type.Array(AccessKey),
  /** 能勾选的事，从操作清单来 */
  choices: Type.Array(AccessKeyChoice),
  /** 这么多天没用就停 */
  idle_days: Type.Integer(),
});
export type AccessKeyList = Static<typeof AccessKeyList>;

/** 原文只在这里给一次 */
export const CreatedAccessKey = Type.Object({ item: AccessKey, key: Type.String() });
export type CreatedAccessKey = Static<typeof CreatedAccessKey>;

/** 拿着钥匙的程序问：我是哪把、在哪个空间 */
export const AccessKeySelf = Type.Object({
  workspace_id: Type.String(),
  name: Type.String(),
  use: Type.Enum([...ACCESS_KEY_USES]),
  can_confirm: Type.Boolean(),
  expires_at: Type.String(),
});
export type AccessKeySelf = Static<typeof AccessKeySelf>;

/** 命令行登录（10 §9.5）：网页上的同意页，要的东西都放在 # 后面，不进服务器的日志 */
export const CLI_LOGIN_PATH = '/cli-login';
export const CLI_LOGIN_DAYS = 90;
export const CLI_LOGIN_CODE_SECONDS = 300;

/** 核对号码：终端里和同意页上显示同一个，从 challenge 算 */
export const cliLoginNumber = (challenge: string) => {
  const hex = [...atob(challenge.slice(0, 4).replace(/-/g, '+').replace(/_/g, '/'))]
    .map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `${hex.slice(0, 3)}-${hex.slice(3)}`;
};

/** 本人在网页上点了同意：给一个只能用一次的短码，不给钥匙 */
export const CliLoginRequest = Type.Object(
  {
    /** 命令行手里那串随机字的 sha256；换钥匙时要拿得出原来那串 */
    challenge: Type.String({ pattern: '^[A-Za-z0-9_-]{43}$' }),
    /** 哪台电脑，写进钥匙的名字里 */
    device: Type.String({ minLength: 1, maxLength: 200 }),
  },
  { additionalProperties: false },
);
export type CliLoginRequest = Static<typeof CliLoginRequest>;
export const CliLoginCode = Type.Object({ code: Type.String() });
export type CliLoginCode = Static<typeof CliLoginCode>;

/** 命令行拿短码换钥匙；用一次就作废，拿错了也作废 */
export const CliLoginExchange = Type.Object(
  {
    code: Type.String({ minLength: 20, maxLength: 200 }),
    verifier: Type.String({ pattern: '^[A-Za-z0-9._~-]{43,128}$' }),
  },
  { additionalProperties: false },
);
export type CliLoginExchange = Static<typeof CliLoginExchange>;
export const CliLogin = Type.Object({
  key: Type.String(),
  workspace_name: Type.String(),
  expires_at: Type.String(),
});
export type CliLogin = Static<typeof CliLogin>;

/** later：要本人点头，先记下来没做。还在后台做的不列，做完另外说 */
export const AI_DONE_OUTCOMES = ['done', 'failed', 'not_run', 'in_doubt', 'later'] as const;
export type AiDoneOutcome = (typeof AI_DONE_OUTCOMES)[number];

/** 做了的一件事 */
export const AiDoneAction = Type.Object({
  what: Type.String(),
  outcome: Type.Enum([...AI_DONE_OUTCOMES]),
});
export type AiDoneAction = Static<typeof AiDoneAction>;

/** 动过、看过的一样东西，link 是在云匠里打开的地址 */
export const AiDoneCard = Type.Object({ name: Type.String(), link: Type.String() });
export type AiDoneCard = Static<typeof AiDoneCard>;

/** 一次回答结束时系统给的（10 §9.4）：答的是哪几句话、做了什么、成没成；不是 AI 说的 */
export const AiDone = Type.Object({
  turn_id: Type.Integer(),
  /** 答的是客户端发的哪几条 */
  client_msg_ids: Type.Array(Type.String()),
  /** 没答完就结束的原因；答完了为空 */
  reason: Nullable(Type.Enum([...AI_TURN_END_REASONS])),
  actions: Type.Array(AiDoneAction),
  /** 附带的（10 §9.4）：看过、动过的单子和新提的问题；给别人用的钥匙没有 */
  cards: Type.Array(AiDoneCard),
});
export type AiDone = Static<typeof AiDone>;
