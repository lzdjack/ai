// 说一句就行 (docs/06 §16.20.1 第 29～32、46～48 条): a problem as it was said or collected, before
// anyone knows whose code it is. A ticket is made from it as soon as the place is known.
import { Type, type Static } from 'typebox';
import { ATTACHMENTS_PER_REQUEST, TicketFile, UploadAttachmentQuery } from './api-attachments.ts';
import { TICKET_KINDS, TICKET_STATUSES } from './api-tickets.ts';
import { TICKET_PRIORITIES, UncoveredValue } from './intake.ts';
import { Nullable, Page } from './schema-kit.ts';

const Uuid = Type.String({ format: 'uuid' });

/** who it came from: written by a person, said to the AI colleague, collected from a source */
export const REQUEST_ORIGINS = ['manual', 'chat', 'collect'] as const;
export type RequestOrigin = (typeof REQUEST_ORIGINS)[number];

/**
 * finding: the AI looks for the code; asking: nothing found, one question is open; waiting: stopped until a
 * person says where; ticketed: the ticket is made; archived: not going to be fixed.
 */
export const REQUEST_STATUSES = ['finding', 'asking', 'waiting', 'ticketed', 'archived'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** why it waits. 看不到的和不存在的都是 not_found (第 38 条) */
export const REQUEST_REASONS = [
  'not_found',
  'handed_over',
  'not_connected',
  'no_model',
  'quota',
  'failed',
  /** no rule's field conditions hold (06 §4.8) */
  'field_unmatched',
  /** came and went while collection was down (06 §4.1) */
  'skipped_transient',
] as const;
export type RequestReason = (typeof REQUEST_REASONS)[number];

/** where its code is and who said so: a person, the collection rule, or there is only one place */
export const REQUEST_PLACE_BY = ['person', 'rule', 'only'] as const;
export const RequestPlace = Type.Object({
  project_id: Type.String(),
  by: Type.Enum([...REQUEST_PLACE_BY]),
});
export type RequestPlace = Static<typeof RequestPlace>;

export const REQUEST_TEXT_MAX = 4000;

/** 「自己填更多」: what a person fills in stays as it is; the rest is filled in for them. */
export const RequestFields = Type.Object(
  {
    project_id: Type.Optional(Uuid),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    kind: Type.Optional(Type.Enum([...TICKET_KINDS])),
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

/** POST …/requests/:id/answer: where the code is. */
export const AnswerRequest = Type.Object(
  { place: Uuid, rev: Type.Integer() },
  { additionalProperties: false },
);
export type AnswerRequest = Static<typeof AnswerRequest>;

/** POST …/request-files: the file is the body; one sent again under the same `file_id` is kept once. */
export const UploadRequestFileQuery = Type.Object({
  ...UploadAttachmentQuery.properties,
  file_id: Type.Optional(Uuid),
});
export type UploadRequestFileQuery = Static<typeof UploadRequestFileQuery>;

export const DeleteRequestQuery = Type.Object({ rev: Type.Integer() });
export type DeleteRequestQuery = Static<typeof DeleteRequestQuery>;

export const RequestListQuery = Type.Object({
  status: Type.Optional(Type.Enum([...REQUEST_STATUSES])),
  /** the last row of the page before */
  cursor: Type.Optional(Uuid),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});
export type RequestListQuery = Static<typeof RequestListQuery>;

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
    }),
  ),
  created_by: Nullable(Type.String()),
  created_at: Type.String(),
  rev: Type.Integer(),
});
export type RequestView = Static<typeof RequestView>;
export const RequestList = Page(RequestView);
export type RequestList = Static<typeof RequestList>;
