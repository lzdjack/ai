// 说一句就行 (docs/06 §16.20.1 第 29～32、46～48 条): a problem as it was said or collected, before
// anyone knows whose code it is. A ticket is made from it as soon as the place is known.
import { Type, type Static } from 'typebox';
import { ATTACHMENTS_PER_REQUEST, TicketFile, UploadAttachmentQuery } from './api-attachments.ts';
import { TicketKind } from './api-item-kinds.ts';
import { TICKET_STATUSES } from './api-tickets.ts';
import { TICKET_PRIORITIES, UncoveredValue } from './intake.ts';
import { Nullable, Page } from './schema-kit.ts';

const Uuid = Type.String({ format: 'uuid' });

/** who it came from: written by a person, said to the AI colleague, collected from a source */
export const REQUEST_ORIGINS = ['manual', 'chat', 'collect'] as const;
export type RequestOrigin = (typeof REQUEST_ORIGINS)[number];

/**
 * finding: the AI looks for the code; asking: nothing found, one question is open; waiting: stopped until a
 * person says where; ticketed: the ticket is made; joined: someone said the same before, it is fixed with
 * theirs (06 §16.22); archived: not going to be fixed.
 */
export const REQUEST_STATUSES = [
  'finding',
  'asking',
  'waiting',
  'ticketed',
  'joined',
  'archived',
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** why it waits. 看不到的和不存在的都是 not_found (第 38 条) */
export const REQUEST_REASONS = [
  'not_found',
  'handed_over',
  'not_connected',
  'no_model',
  'quota',
  /** 用量到了上限（docs/10 §12.5），等管理员加或者到了下一天、下个月 */
  'used_up',
  'failed',
  /** no rule's field conditions hold (06 §4.8) */
  'field_unmatched',
  /** came and went while collection was down (06 §4.1) */
  'skipped_transient',
] as const;
export type RequestReason = (typeof REQUEST_REASONS)[number];

/** where its code is and who said so: a person, the collection rule, there is only one place, the AI */
export const REQUEST_PLACE_BY = ['person', 'rule', 'only', 'ai'] as const;
// what has no name of its own is numbered in the phone's client and pushes other classes' names on
export const RequestPlaceBy = Type.Enum([...REQUEST_PLACE_BY]);
export const RequestPlace = Type.Object({
  project_id: Type.String(),
  by: RequestPlaceBy,
  /** by ai: what it goes by points here and nowhere else (第 35 条); false: 「先按考勤修了」 */
  sure: Type.Boolean(),
  /** by ai: how long it looked */
  took_sec: Type.Optional(Type.Integer()),
});
export type RequestPlace = Static<typeof RequestPlace>;

/** what a place goes by, checked by the system (第 35 条): code that is there, something taught, a ticket approved there */
export const REQUEST_EVIDENCE_KINDS = ['code', 'lesson', 'similar'] as const;
export const RequestEvidenceKind = Type.Enum([...REQUEST_EVIDENCE_KINDS]);
export const RequestEvidenceFrom = Type.Enum(['report', 'picture']);
export const RequestEvidence = Type.Object({
  kind: RequestEvidenceKind,
  /** a repository that waits to be connected has no project yet: this is no project's id then */
  project_id: Type.String(),
  /** code: the repository's path on its platform, the file in it, the line, and the words found there */
  repo: Type.Optional(Type.String()),
  path: Type.Optional(Type.String()),
  line: Type.Optional(Type.Integer()),
  text: Type.Optional(Type.String()),
  quote: Type.Optional(Type.String()),
  /** where the words come from: what was written, or a screenshot */
  from: Type.Optional(RequestEvidenceFrom),
  /** lesson, similar: which one; `label` is what people call it */
  ref: Type.Optional(Type.String()),
  label: Type.Optional(Type.String()),
  /** lesson: who taught it */
  by: Type.Optional(Type.String()),
});
export type RequestEvidence = Static<typeof RequestEvidence>;

/** Another place that fits, or one offered when nothing was found, and why. */
export const RequestCandidate = Type.Object({ project_id: Type.String(), why: Type.String() });
export type RequestCandidate = Static<typeof RequestCandidate>;

export const RequestLooked = Type.Object({ project_id: Type.String(), looked: Type.Boolean() });

/** What was found out before a person is asked (第 36 条); only places its reader sees. */
export const RequestQuestion = Type.Object({
  /** the places gone through; looked: false: its code could not be read yet, which is not 「没找到」 */
  looked: Type.Array(RequestLooked),
  candidates: Type.Array(RequestCandidate),
  /** a name in the person's own words that nothing they see goes by */
  named: Nullable(Type.String()),
});
export type RequestQuestion = Static<typeof RequestQuestion>;

/** All its author hears of a request someone else looks into (第 38 条). */
export const REQUEST_PROGRESS = ['looking', 'fixing', 'review', 'done', 'dropped'] as const;
export const RequestProgress = Type.Enum([...REQUEST_PROGRESS]);
export type RequestProgress = (typeof REQUEST_PROGRESS)[number];

export const REQUEST_TEXT_MAX = 4000;

/** 「自己填更多」: what a person fills in stays as it is; the rest is filled in for them. */
export const RequestFields = Type.Object(
  {
    project_id: Type.Optional(Uuid),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    kind: Type.Optional(TicketKind),
    priority: Type.Optional(Type.Enum([...TICKET_PRIORITIES])),
    assignee_user_id: Type.Optional(Uuid),
    /** the environment to reproduce it in; null: none, by tests only; left out: the first test one */
    repro_env_code: Type.Optional(Nullable(Type.String({ minLength: 1, maxLength: 32 }))),
  },
  { additionalProperties: false },
);
export type RequestFields = Static<typeof RequestFields>;

/** POST …/requests: words, files, or both. */
export const CreateRequest = Type.Object(
  {
    /** made by the caller, who may send the same request again when no answer came: it is kept once */
    id: Type.Optional(Uuid),
    text: Type.Optional(Type.String({ maxLength: REQUEST_TEXT_MAX })),
    /** the caller's own uploads (POST …/request-files) */
    file_ids: Type.Optional(
      Type.Array(Uuid, { maxItems: ATTACHMENTS_PER_REQUEST, uniqueItems: true }),
    ),
    fields: Type.Optional(RequestFields),
  },
  { additionalProperties: false },
);
export type CreateRequest = Static<typeof CreateRequest>;

/** POST …/requests/:id/answer: where the code is, or a few more words to look again with. */
export const AnswerRequest = Type.Object(
  {
    place: Type.Optional(Uuid),
    text: Type.Optional(Type.String({ maxLength: REQUEST_TEXT_MAX })),
    rev: Type.Integer(),
  },
  { additionalProperties: false },
);
export type AnswerRequest = Static<typeof AnswerRequest>;

/** POST …/requests/:id/not-here (第 37 条): the right place, or nothing: it is looked for again. */
export const NotHere = AnswerRequest;
export type NotHere = AnswerRequest;

/** POST …/requests/:id/hand-over, …/restart and …/split. */
export const RequestRev = Type.Object({ rev: Type.Integer() }, { additionalProperties: false });
export type RequestRev = Static<typeof RequestRev>;

/** POST …/requests/:id/attach-repo (第 40 条): connect the repository and go on, or 「不是这个」. */
export const AttachRequestRepo = Type.Object(
  { accept: Type.Boolean(), rev: Type.Integer() },
  { additionalProperties: false },
);
export type AttachRequestRepo = Static<typeof AttachRequestRepo>;

/** GET …/requests/stats (第 44 条), over the last `days`. */
export const RequestStatsQuery = Type.Object({
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 365 })),
});
export type RequestStatsQuery = Static<typeof RequestStatsQuery>;
export const RequestStats = Type.Object({
  /** those the AI looked for and that are tickets now; said by a person at once or the only place: not counted */
  total: Type.Integer(),
  /** of them, found by the AI and never moved */
  first_right: Type.Integer(),
  /** of them, a person was asked */
  asked: Type.Integer(),
  /** how often a ticket stopped for a person, on average */
  stops_per_ticket: Type.Number(),
  /** put with a ticket that was there already, so not fixed a second time (06 §16.22) */
  joined: Type.Integer(),
  /** taken apart again */
  split: Type.Integer(),
});
export type RequestStats = Static<typeof RequestStats>;

/** POST …/request-files: the file is the body; one sent again under the same `file_id` is kept once. */
export const UploadRequestFileQuery = Type.Object({
  ...UploadAttachmentQuery.properties,
  file_id: Type.Optional(Uuid),
});
export type UploadRequestFileQuery = Static<typeof UploadRequestFileQuery>;

export const DeleteRequestQuery = Type.Object({ rev: Type.Integer() });
export type DeleteRequestQuery = Static<typeof DeleteRequestQuery>;

export const RequestListQuery = Type.Object({
  /** as its reader is told: one that someone else looks into waits, until it is fixed or dropped */
  status: Type.Optional(
    Type.Array(Type.Enum([...REQUEST_STATUSES]), {
      minItems: 1,
      maxItems: REQUEST_STATUSES.length,
    }),
  ),
  /** those a ticket came from, whoever said it first and the others; whoever reads the ticket reads them */
  ticket_id: Type.Optional(Uuid),
  /** the last row of the page before */
  cursor: Type.Optional(Uuid),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});
export type RequestListQuery = Static<typeof RequestListQuery>;

export const RequestLookingFor = Type.Enum(['place', 'same']);
export const RequestLooking = Type.Object({
  /** whose code it is, or, its place known, only whether someone said the same before (06 §16.22) */
  for: RequestLookingFor,
  similar: Type.Integer(),
  query: Nullable(Type.String()),
});
export const RequestMovedBy = Type.Enum(['person', 'ai']);
export const RequestMoved = Type.Object({ by: RequestMovedBy, at: Type.String() });
export const RequestHelper = Type.Object({ user_id: Type.String(), name: Type.String() });
export const RequestHandedTo = Type.Object({
  user_id: Type.String(),
  name: Type.String(),
  at: Nullable(Type.String()),
});
export const RequestAttachState = Type.Enum(['ask', 'added', 'no_build']);
/** The repository its code is in was not connected (第 40 条); told only to those who manage projects. */
export const RequestAttach = Type.Object({
  /** its name on the platform */
  repo: Type.String(),
  /**
   * ask: 「要加进来吗？」 is waiting for them; added: it was connected on the way; no_build: it is connected, and
   * its build command has to be filled in before the ticket can be made
   */
  state: RequestAttachState,
  /** added without asking: whose grant it went by */
  granted_by: Nullable(RequestHelper),
});
export type RequestAttach = Static<typeof RequestAttach>;
export const RequestCan = Type.Object({
  answer: Type.Boolean(),
  restart: Type.Boolean(),
  move: Type.Boolean(),
  /** 「加进来，开始修 / 不是这个」 waits for the reader; the repository's name is in `attach` */
  attach: Type.Boolean(),
  /** 「不是同一个 / 分开 / 还没好 / 单独修我这个」 */
  split: Type.Boolean(),
});

/**
 * Why two reports are the same problem, checked by the system (06 §16.22 第 8 条): the ticket is named in
 * the words, the same file, the same words, the same line of code, or the same change.
 */
export const SAME_EVIDENCE_KINDS = ['named', 'picture', 'words', 'code', 'change'] as const;
export const SameEvidenceKind = Type.Enum([...SAME_EVIDENCE_KINDS]);
export const SameEvidence = Type.Object({
  kind: SameEvidenceKind,
  text: Type.Optional(Type.String()),
  path: Type.Optional(Type.String()),
  line: Type.Optional(Type.Integer()),
});
export type SameEvidence = Static<typeof SameEvidence>;

/** ai: judged before the ticket was made; person: 「合到一起」; fix: found out while fixing it */
export const SAME_BY = ['ai', 'person', 'fix'] as const;
export const SameBy = Type.Enum([...SAME_BY]);
export const RequestFirst = Type.Object({
  /** null: nobody known by name */
  name: Nullable(Type.String()),
  at: Type.String(),
  /** the reader said it themselves, earlier */
  me: Type.Boolean(),
});
export const RequestJoined = Type.Object({
  by: SameBy,
  /** by person: who */
  by_name: Nullable(Type.String()),
  at: Type.String(),
  /** whoever said it first */
  first: RequestFirst,
  evidence: Type.Array(SameEvidence),
  /** 合过来之前那张单上填的团队字段；没填过是空的 */
  filled: Type.Array(Type.Object({ name: Type.String(), text: Type.String() })),
});
export type RequestJoined = Static<typeof RequestJoined>;

/** What was remembered of the place a person named: the entry, and the words of the report it goes by. */
export const RequestRemembered = Type.Object({
  id: Type.String(),
  match: Type.String(),
  /** the reader may take it back */
  can_undo: Type.Boolean(),
  rev: Type.Integer(),
});
export type RequestRemembered = Static<typeof RequestRemembered>;

export const RequestView = Type.Object({
  id: Type.String(),
  origin: Type.Enum([...REQUEST_ORIGINS]),
  status: Type.Enum([...REQUEST_STATUSES]),
  reason: Nullable(Type.Enum([...REQUEST_REASONS])),
  title: Type.String(),
  /** as it was said, with what looked like a password masked */
  text: Type.String(),
  /** something in it was masked */
  masked: Type.Boolean(),
  files: Type.Array(TicketFile),
  /** the report it was collected from */
  source: Nullable(
    Type.Object({
      connector_id: Type.String(),
      external_id: Type.String(),
      key: Type.String(),
      url: Nullable(Type.String()),
    }),
  ),
  /** where it was said to go, or went; null also when the reader does not see that place */
  place: Nullable(RequestPlace),
  /** what the place goes by, and the other places that fit too; only of places the reader sees */
  evidence: Type.Array(RequestEvidence),
  others: Type.Array(RequestCandidate),
  /** finding: what it is at */
  looking: Nullable(RequestLooking),
  question: Nullable(RequestQuestion),
  /** it was somewhere else before (「不是这里」): who moved it, and when */
  moved: Nullable(RequestMoved),
  /** a person said where it is, and reports with the same words go there from now on (第 37 条) */
  remembered: Nullable(RequestRemembered),
  /** who may be asked to look (第 38 条); named whether or not there is anything to be found */
  helper: Nullable(RequestHelper),
  /** who was asked to look; `at`: when they had seen to it that it is being fixed */
  handed_to: Nullable(RequestHandedTo),
  /** its author, once someone else looks into it: the only thing told */
  progress: Nullable(RequestProgress),
  attach: Nullable(RequestAttach),
  /** someone said the same before: `ticket` is the one made of what they said (06 §16.22) */
  joined: Nullable(RequestJoined),
  /** the reader may answer, look again, or say 「不是这里」 now */
  can: RequestCan,
  /** the collection rules that found it name these; only those the reader sees */
  candidate_project_ids: Type.Array(Type.String()),
  /** field_unmatched: the values no rule takes */
  uncovered: Type.Array(UncoveredValue),
  /** what it became; null also when the reader does not see that ticket */
  ticket: Nullable(
    Type.Object({
      id: Type.String(),
      no: Type.String(),
      title: Type.String(),
      status: Type.Enum([...TICKET_STATUSES]),
      /** the reader fixes it: its result waits for them */
      mine: Type.Boolean(),
      /** being fixed, but stopped until the model account is topped up */
      no_credit: Type.Boolean(),
    }),
  ),
  created_by: Nullable(Type.String()),
  /** who said it, by name: its author, or whoever reported it on its platform */
  said_by: Nullable(Type.String()),
  created_at: Type.String(),
  rev: Type.Integer(),
});
export type RequestView = Static<typeof RequestView>;
export const RequestList = Page(RequestView);
export type RequestList = Static<typeof RequestList>;
