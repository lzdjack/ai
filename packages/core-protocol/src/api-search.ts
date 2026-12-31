// 顶栏搜索 (docs/06 §18): tickets, merge requests and releases found by what people remember of them.
import { Type, type Static } from 'typebox';
import { MR_STATES, RELEASE_STATUSES, ReleaseStage } from './api-delivery.ts';
import { ITEM_PHASES, TICKET_STATUSES } from './api-tickets.ts';
import { Nullable, Page } from './schema-kit.ts';

/** what each group lists at most; there is no next page, more words narrow it */
export const SEARCH_GROUP_MAX = 6;
export const SEARCH_TEXT_MAX = 200;

export const SearchQuery = Type.Object({
  q: Type.String({ maxLength: SEARCH_TEXT_MAX }),
});
export type SearchQuery = Static<typeof SearchQuery>;

export const TicketHit = Type.Object({
  id: Type.String(),
  /** M-12 */
  no: Type.String(),
  /** its number on the platform it came from */
  external_key: Nullable(Type.String()),
  title: Type.String(),
  status: Type.Enum(TICKET_STATUSES),
  phase: Type.Enum(ITEM_PHASES),
  close_reason: Nullable(Type.String()),
  current_round: Type.Integer(),
  project_name: Type.String(),
  /** the words around the hit, when only the report itself has it */
  excerpt: Nullable(Type.String()),
  updated_at: Type.String(),
});
export type TicketHit = Static<typeof TicketHit>;

/** the ticket and round a merge request or release belongs to: where a click on it goes */
const OfTicket = {
  ticket_id: Type.String(),
  ticket_no: Type.String(),
  ticket_title: Type.String(),
  round_no: Type.Integer(),
  repo_path: Type.String(),
  updated_at: Type.String(),
};

export const MergeRequestHit = Type.Object({
  id: Type.String(),
  ...OfTicket,
  /** 42, its number on the code platform; null: that platform has no numbers for them */
  number: Nullable(Type.String()),
  state: Type.Enum(MR_STATES),
  source_branch: Type.String(),
  target_branch: Type.String(),
  stage: ReleaseStage,
});
export type MergeRequestHit = Static<typeof MergeRequestHit>;

export const ReleaseHit = Type.Object({
  id: Type.String(),
  ...OfTicket,
  /** R-18 */
  no: Type.String(),
  status: Type.Enum(RELEASE_STATUSES),
  version: Nullable(Type.String()),
  environment_name: Type.String(),
  stage: ReleaseStage,
});
export type ReleaseHit = Static<typeof ReleaseHit>;

export const SearchResult = Type.Object({
  tickets: Page(TicketHit),
  merge_requests: Page(MergeRequestHit),
  releases: Page(ReleaseHit),
});
export type SearchResult = Static<typeof SearchResult>;
