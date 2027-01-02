// 统一任务列表（docs/10 §17.16 第 18～27 条）：单子、没有单号的任务、还不知道放哪个项目的问题、在等人答的项目对话，合成一份。
// 一件在哪一组、第二行写什么、底部放哪个按钮、下面那句话去哪，都由服务端按「看的人是谁」现算，两端照着显示。
import { Type, type Static } from 'typebox';
import { AI_TASK_STATES } from './ai-colleague.ts';
import { ITEM_PHASES, TicketFieldQuery, TicketSource } from './api-tickets.ts';
import { Nullable, Page } from './schema-kit.ts';
import { TicketKind } from './ticket-kinds.ts';

const uuid = Type.String({ format: 'uuid' });

/** ticket 有单号的；task 没有单号的任务；request 还没变成单的问题；talk 项目对话里有一张卡在等人答 */
export const WORK_TYPES = ['ticket', 'task', 'request', 'talk'] as const;
export type WorkType = (typeof WORK_TYPES)[number];
/** 指着一件；talk 的编号是那段对话的 */
export const WorkRef = Type.Object({ type: Type.Enum([...WORK_TYPES]), id: uuid });
export type WorkRef = Static<typeof WorkRef>;

/** 等你处理、进行中、停下的、已完成；列表就按这个次序 */
export const WORK_GROUPS = ['needs_you', 'going', 'stopped', 'done'] as const;
export type WorkGroup = (typeof WORK_GROUPS)[number];

/** 「已完成」只列最近这么多件；更早的按 `group=done` 读 */
export const WORK_DONE_SHOWN = 20;
/** 没有单号的任务说完话、没留问题，这么多天没人接着说就当看过了，不再算「等你处理」 */
export const WORK_RESULT_DAYS = 7;
/** 还不知道放哪的，最多列几个项目；别的搜 */
export const WORK_PLACES_SHOWN = 5;
/** 不是从哪个平台收来的 */
export const WORK_BY_HAND = 'manual';
/** 还没人修 */
export const WORK_NO_FIXER = 'none';

/** 一句话：词条和参数。叫 `at` 的参数是时间，各端按自己的时区写；`child` 是拆出来的那一件的名字 */
export const WorkLine = Type.Object({
  key: Type.String(),
  params: Type.Record(Type.String(), Type.Union([Type.String(), Type.Number()])),
});
export type WorkLine = Static<typeof WorkLine>;

const WorkPerson = Type.Object({ id: Type.String(), name: Type.String(), me: Type.Boolean() });
export type WorkPerson = Static<typeof WorkPerson>;

export const WorkRow = Type.Object({
  ref: WorkRef,
  /** 没有单号的是空的 */
  no: Nullable(Type.String()),
  title: Type.String(),
  /** 还不知道放哪的是空的 */
  project: Nullable(Type.Object({ id: Type.String(), name: Type.String() })),
  /** 提的人：成员的名字，或者原平台上那个人的 */
  by: Nullable(Type.String()),
  /** 收来的才有 */
  source: Nullable(TicketSource),
  /** 谁在修；还没人的是空的 */
  fixer: Nullable(WorkPerson),
  group: Type.Enum([...WORK_GROUPS]),
  /** 第二行 */
  line: WorkLine,
  /** 第二行要醒目：停下来了、没成、回滚了 */
  warn: Type.Boolean(),
  /** 问放哪个项目的：AI 觉得像的排在前面，只列看得到的；别的行没有 */
  places: Type.Optional(
    Type.Array(Type.Object({ id: Type.String(), name: Type.String(), why: Type.String() })),
  ),
  updated_at: Type.String({ format: 'date-time' }),
});
export type WorkRow = Static<typeof WorkRow>;

export const WorkQuery = Type.Object(
  {
    /** 只看这个项目的；还不知道放哪的不在里面 */
    project: Type.Optional(uuid),
    /** me：和我有关的（我修的、我提的、等我的）；all：看得到的 */
    scope: Type.Optional(Type.Enum(['me', 'all'] as const)),
    /** 哪个连接器收来的；不是收来的写 `manual` */
    source: Type.Optional(Type.Union([uuid, Type.Literal(WORK_BY_HAND)])),
    /** 只看这一组；`done` 能一页页翻到最早的 */
    group: Type.Optional(Type.Enum([...WORK_GROUPS])),
    /** 谁在修；还没人修的写 `none` */
    fixer: Type.Optional(Type.Union([uuid, Type.Literal(WORK_NO_FIXER)])),
    kind: Type.Optional(TicketKind),
    phase: Type.Optional(Type.Enum([...ITEM_PHASES])),
    label: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
    field: TicketFieldQuery,
    /** 单号、标题里的几个字 */
    q: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    cursor: Type.Optional(Type.String({ maxLength: 200 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  { additionalProperties: false },
);
export type WorkQuery = Static<typeof WorkQuery>;

export const WorkList = Type.Object({
  ...Page(WorkRow).properties,
  /** 每组一共几件；`needs_you` 就是角标 */
  counts: Type.Object({
    needs_you: Type.Integer(),
    going: Type.Integer(),
    stopped: Type.Integer(),
    done: Type.Integer(),
  }),
});
export type WorkList = Static<typeof WorkList>;

/** 拆出来的一件 */
export const WorkChild = Type.Object({
  session_id: Type.String(),
  name: Type.String(),
  /** 做完几步、一共几步、现在这一步 */
  steps: Type.Object({
    done: Type.Integer(),
    total: Type.Integer(),
    now: Nullable(Type.String()),
  }),
  state: Type.Enum([...AI_TASK_STATES]),
  /** 它停下来问，看的人能答 */
  answerable: Type.Boolean(),
});
export type WorkChild = Static<typeof WorkChild>;

/**
 * 底部那一个主按钮能是哪几个操作，按这个次序取第一个看的人能做的（第 24 条）。都是操作清单里的，只有 `task.stop` 不是：
 * 停下那段对话正在跑的回合（AI 对话的 `stop` 命令）
 */
export const WORK_MAIN_ACTIONS = [
  'task.agree_plan',
  'item.change',
  'item.approve',
  'release.to_test',
  'release.approve_merge',
  'release.retest',
  'release.approve',
  'release.merge_main',
  'release.to_production',
  'release.retry',
  'item.platform_done',
  'item.hand_in',
  'item.stop',
  'task.stop',
] as const;
export type WorkMainAction = (typeof WORK_MAIN_ACTIONS)[number];

export const WorkFoot = Type.Object({
  /** 按钮旁边的一句；没有按钮时写现在在等谁 */
  note: Nullable(WorkLine),
  action: Nullable(Type.Enum([...WORK_MAIN_ACTIONS])),
  /** 点的时候原样交回去：哪张单、看到的是哪一版。交给 AI 检查还要人填根因这几样，点了先填 */
  args: Type.Record(Type.String(), Type.Unknown()),
});
export type WorkFoot = Static<typeof WorkFoot>;

/** 下面那句话去哪（第 25 条） */
export const WorkSay = Type.Object({
  to: Type.Object({
    /**
     * task 那个任务的对话；project 本人在这个项目的对话，带上 `ref` 指着的这一件；request 还不知道放哪的，这句话拿去再
     * 找一遍（request.answer）
     */
    kind: Type.Enum(['task', 'project', 'request'] as const),
    /** 那段对话、那个项目、那个问题的编号 */
    id: Type.String(),
    ref: Nullable(WorkRef),
  }),
  hint: WorkLine,
});
export type WorkSay = Static<typeof WorkSay>;

/** 本人在项目对话里说起这一件的一句，或者 AI 答的一句 */
export const WorkSaid = Type.Object({
  /** 那段对话里的条目编号 */
  id: Type.Integer(),
  by: Type.Enum(['me', 'ai'] as const),
  text: Type.String(),
  at: Nullable(Type.String()),
});
export type WorkSaid = Static<typeof WorkSaid>;

export const WorkDetail = Type.Object({
  row: WorkRow,
  /** 看的人自己那个任务的对话，任务详情按它读；没有的是空的。`talk` 的就是那段项目对话 */
  session_id: Nullable(Type.String()),
  foot: WorkFoot,
  /** 没地方说的是空的：以前没记项目的任务做完了 */
  say: Nullable(WorkSay),
  children: Type.Array(WorkChild),
  /** 本人在项目对话里带着这一件说的那几句和答的，旧的在前；只是再显示一次，不另存 */
  said: Type.Array(WorkSaid),
});
export type WorkDetail = Static<typeof WorkDetail>;
