// 「AI 记住的」契约（docs/06 §16.20.1 第 9～16、47 条）：全队共用的（shared_lessons）、只有本人的
// （memory_items）和本人记住的要求（constraints）拼成一个列表；改、删、点头走各自的写接口。
import { Type, type Static } from 'typebox';
import { Nullable, Page } from './schema-kit.ts';

const closed = { additionalProperties: false } as const;
const Uuid = Type.String({ format: 'uuid' });
const At = Type.String({ format: 'date-time' });
const Rev = Type.Integer({ minimum: 0 });

/** fix：修单和回答问题时用；triage：分单时用 */
export const LESSON_USES = ['fix', 'triage'] as const;
export type LessonUse = (typeof LESSON_USES)[number];
/** disabled：被新的一条换掉了 */
export const LESSON_STATUSES = ['pending', 'active', 'rejected', 'disabled'] as const;
export type LessonStatus = (typeof LESSON_STATUSES)[number];
/** 从哪学来的：对话里教的、打回时勾了「以后都这样」、AI 自己从纠正里学的（没有教的人）、告诉它代码在哪、自己写的 */
export const LESSON_SOURCES = ['chat', 'review', 'feedback', 'place', 'manual'] as const;
export type LessonSource = (typeof LESSON_SOURCES)[number];
/** 个人记忆要不要给全队用：suggested 等本人点头，点头之前别人看不到 */
export const AI_MEMORY_SHARES = ['private', 'suggested', 'declined'] as const;
export type AiMemoryShare = (typeof AI_MEMORY_SHARES)[number];

export const LESSON_TEXT_MAX = 300;
export const LESSON_MATCH_MAX = 60;
/** one character alone would take in tickets that have nothing to do with it */
export const LESSON_MATCH_MIN = 2;
/** 生效的上限：每个项目、全团队（修单用的），分单用的全空间合计 */
export const LESSON_ACTIVE_MAX = { project: 50, team: 30, triage: 100 } as const;
export const LESSON_PENDING_PER_USER_MAX = 10;
/** 同一范围同一用途里像到这个程度，默认换掉旧的 */
export const LESSON_SIMILAR_MIN = 0.6;

/** 这一轮带上的一条（rounds.lessons_snapshot）；via：开轮时带的、修单时自己查的、检查没过系统查的 */
export const LESSON_VIAS = ['start', 'recall', 'stuck'] as const;
export type LessonVia = (typeof LESSON_VIAS)[number];
export interface RoundLesson {
  id: string;
  text: string;
  scope: 'project' | 'team';
  via: LessonVia;
}

// ---------- 列表 ----------

export const REMEMBERED_KINDS = ['shared', 'mine', 'rule'] as const;
export type RememberedKind = (typeof REMEMBERED_KINDS)[number];
export const REMEMBERED_FILTERS = ['all', 'pending', 'mine'] as const;

export const RememberedQuery = Type.Object(
  {
    filter: Type.Optional(Type.Enum([...REMEMBERED_FILTERS])),
    q: Type.Optional(Type.String({ maxLength: 100 })),
    /** 只要记在这个项目上的 */
    project: Type.Optional(Uuid),
    cursor: Type.Optional(
      Type.String({ pattern: '^[01]\\|[0-9T:.Z-]{20,32}\\|[0-9a-f-]{36}$', maxLength: 80 }),
    ),
  },
  closed,
);
export type RememberedQuery = Static<typeof RememberedQuery>;

/** 是哪一条：改、删、点头按 kind 走各自的写接口 */
export const RememberedRef = Type.Object({ kind: Type.Enum([...REMEMBERED_KINDS]), id: Uuid });
/** 从哪学来的，和当时的单子（只列本人看得到的） */
export const RememberedFrom = Type.Object({
  kind: Type.Enum([...LESSON_SOURCES]),
  ticket_refs: Type.Array(Type.String()),
  /** AI 自己学来、还在等点头的：是从哪几次打回里看出来的，点头的人照着原话判断 */
  said: Type.Array(
    Type.Object({
      ticket_id: Uuid,
      ticket_ref: Type.String(),
      text: Type.String(),
      by: Type.Object({ user_id: Uuid, name: Type.String() }),
      at: At,
    }),
  ),
});
export const RememberedRow = Type.Object({
  ref: RememberedRef,
  text: Type.String(),
  /** 什么时候用、谁用：按请求语言拼好，两端不自己判断 */
  scope_text: Type.String(),
  by: Nullable(
    Type.Object({
      user_id: Uuid,
      name: Type.String(),
      /** 已经离开这个空间 */
      left: Type.Boolean(),
    }),
  ),
  from: RememberedFrom,
  status: Type.Enum(['active', 'pending']),
  /** 近 60 天带在几张单上；只有本人的不算，为空 */
  used_60d: Nullable(Type.Integer({ minimum: 0 })),
  expires_at: Nullable(At),
  can: Type.Object({
    edit: Type.Boolean(),
    delete: Type.Boolean(),
    decide: Type.Boolean(),
  }),
  /** 等点头而我点不了时，能点头的人 */
  deciders: Type.Array(Type.String()),
  rev: Rev,
  updated_at: At,
});
export type RememberedRow = Static<typeof RememberedRow>;

export const RememberedList = Type.Object({
  ...Page(RememberedRow).properties,
  /** 我看得到的一共几条、其中几条等我点头（不受筛选和搜索影响） */
  total: Type.Integer({ minimum: 0 }),
  to_decide: Type.Integer({ minimum: 0 }),
  /** 其中全队共用、已经生效的（新成员第一屏那一行，第 17 条） */
  taught: Type.Integer({ minimum: 0 }),
});
export type RememberedList = Static<typeof RememberedList>;

// ---------- 全队共用的：提、改、点头 ----------

export const CreateLessonRequest = Type.Object(
  {
    /** 写了 match 时不用传，由系统拼 */
    text: Type.Optional(Type.String({ maxLength: 2000 })),
    /** 不传就是全队都用 */
    project_id: Type.Optional(Nullable(Uuid)),
    used_for: Type.Optional(Type.Enum([...LESSON_USES])),
    /** 分单用、说的是代码在哪：原单里逐字的一小段，要同时传 project_id 和 source_ticket_id */
    match: Type.Optional(Type.String({ minLength: 1, maxLength: LESSON_MATCH_MAX })),
    source_ticket_id: Type.Optional(Nullable(Uuid)),
    /** 打回时勾了「以后都这样」：哪张单写在 source_ticket_id；不写就是自己写的 */
    source: Type.Optional(Type.Literal('review')),
    /** 换掉哪一条；不传就换掉最像的那条，传 null 两条都留 */
    replaces_id: Type.Optional(Nullable(Uuid)),
  },
  closed,
);
export type CreateLessonRequest = Static<typeof CreateLessonRequest>;

const Similar = Type.Object({ id: Uuid, text: Type.String() });
export const LessonRow = Type.Object({
  id: Uuid,
  text: Type.String(),
  status: Type.Enum([...LESSON_STATUSES]),
  used_for: Type.Enum([...LESSON_USES]),
  project_id: Nullable(Uuid),
  /** 生效时换掉的那条 */
  replaces: Nullable(Similar),
  rev: Rev,
});
export type LessonRow = Static<typeof LessonRow>;
/** 提的时候把很像的一起列出来；要别人点头的写上等谁 */
export const CreatedLesson = Type.Object({
  ...LessonRow.properties,
  similar: Type.Array(Similar),
  deciders: Type.Array(Type.String()),
});
export type CreatedLesson = Static<typeof CreatedLesson>;

/** 说代码在哪的改 match（原话里那一小段，句子由系统重新拼），别的改 text */
export const UpdateLessonRequest = Type.Object(
  {
    text: Type.Optional(Type.String({ maxLength: 2000 })),
    match: Type.Optional(Type.String({ minLength: 1, maxLength: LESSON_MATCH_MAX })),
    rev: Rev,
  },
  closed,
);
export type UpdateLessonRequest = Static<typeof UpdateLessonRequest>;

/** 点头时可以改字，也可以改成两条都留 */
export const ApproveLessonRequest = Type.Object(
  {
    rev: Rev,
    text: Type.Optional(Type.String({ maxLength: 2000 })),
    replaces_id: Type.Optional(Nullable(Uuid)),
  },
  closed,
);
export type ApproveLessonRequest = Static<typeof ApproveLessonRequest>;

export const RejectLessonRequest = Type.Object(
  { rev: Rev, reason: Type.Optional(Nullable(Type.String({ maxLength: 200 }))) },
  closed,
);
export type RejectLessonRequest = Static<typeof RejectLessonRequest>;

/** undo：刚教的撤销掉，它换掉的那条接着用（第 22 条） */
export const DeleteLessonQuery = Type.Object(
  { rev: Rev, undo: Type.Optional(Type.Boolean()) },
  closed,
);
export type DeleteLessonQuery = Static<typeof DeleteLessonQuery>;

// ---------- 告诉全队（第 20 条） ----------

export const ShareMemory = Type.Object(
  { memory_id: Uuid, rev: Rev, text: Type.Optional(Type.String({ maxLength: 2000 })) },
  closed,
);
export type ShareMemory = Static<typeof ShareMemory>;
/** AI 记下、只有本人在用的几条交给全队；去掉勾选的放进 declined，以后不再问 */
export const ShareMemoriesRequest = Type.Object(
  {
    items: Type.Array(ShareMemory, { maxItems: 100 }),
    declined: Type.Optional(Type.Array(Uuid, { maxItems: 100 })),
  },
  closed,
);
export type ShareMemoriesRequest = Static<typeof ShareMemoriesRequest>;

/** 一条的结果；refused 的留在本人这里，写明为什么 */
export const SharedMemory = Type.Object({
  memory_id: Uuid,
  state: Type.Enum(['active', 'pending', 'refused']),
  /** pending：能点头的人 */
  deciders: Type.Array(Type.String()),
  /** refused：错误编号和按请求语言写好的原因 */
  refused: Nullable(Type.Object({ code: Type.String(), message: Type.String() })),
});
export type SharedMemory = Static<typeof SharedMemory>;
export const SharedMemories = Type.Object({ items: Type.Array(SharedMemory) });
export type SharedMemories = Static<typeof SharedMemories>;

// ---------- 教一次（第 21～23 条） ----------

/** 把一张单换到另一处；还没开修的原地换，已经开修的换一张新单、单号跟着走 */
export const ChangeTicketProjectRequest = Type.Object({ project_id: Uuid }, closed);
export type ChangeTicketProjectRequest = Static<typeof ChangeTicketProjectRequest>;
export const ChangedTicketProject = Type.Object({ ticket_id: Uuid, project_id: Uuid });
export type ChangedTicketProject = Static<typeof ChangedTicketProject>;

const Place = Type.Object({ id: Uuid, name: Type.String() });

/** 结果卡上「改到哪」那一项 */
export const TaughtTicket = Type.Object({
  no: Type.String(),
  /** 本人还看得到时才有 */
  ticket_id: Nullable(Uuid),
  /** moved：现在就在那儿；undone：换回去了；elsewhere：后来又去了别处；refused：没换成 */
  state: Type.Enum(['moved', 'undone', 'elsewhere', 'refused']),
  to: Nullable(Place),
  from: Nullable(Place),
  /** refused 时为什么（错误编号） */
  refused: Nullable(Type.String()),
  can_undo: Type.Boolean(),
});
export type TaughtTicket = Static<typeof TaughtTicket>;

/** 结果卡上「记住了」那一项 */
export const TaughtLesson = Type.Object({
  /** 没记成时为空 */
  id: Nullable(Uuid),
  /**
   * active：全队马上能用；pending：等人点头；unsaid：认不定是本人说的，点头之前谁都不用；replaced：后来
   * 被别的换掉；removed：撤销、删掉、没同意或看不到了；refused：没记成
   */
  state: Type.Enum(['active', 'pending', 'unsaid', 'replaced', 'removed', 'refused']),
  text: Type.String(),
  /** 说的是代码在哪：原话里的那一小段，「改」改的是它 */
  match: Nullable(Type.String()),
  /** 说的是代码在哪：在哪个地方 */
  place: Nullable(Type.String()),
  refused: Nullable(Type.String()),
  /** unsaid 时：这一轮读过外面来的内容 */
  outside: Type.Boolean(),
  /** 以前就有一模一样的，没有另记 */
  known: Type.Boolean(),
  /** 换掉了哪一条、谁教的、什么时候 */
  replaced: Nullable(
    Type.Object({
      text: Type.String(),
      by: Nullable(Type.String()),
      at: At,
      /** 教那条的是别人、还在团队里：已经发通知告诉他了 */
      told: Type.Boolean(),
    }),
  ),
  deciders: Type.Array(Type.String()),
  can_edit: Type.Boolean(),
  can_undo: Type.Boolean(),
  rev: Rev,
});
export type TaughtLesson = Static<typeof TaughtLesson>;

/** 对话里「教一次」的结果卡：会话里只存编号，每次读按本人此刻的权限补 */
export const AiTaught = Type.Object({
  ticket: Nullable(TaughtTicket),
  lesson: Nullable(TaughtLesson),
});
export type AiTaught = Static<typeof AiTaught>;
