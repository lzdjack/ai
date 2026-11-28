// 操作记录与数据回滚 (docs/06 §2.11; design PC-设置-操作记录与数据回滚). Every recorded change is listed
// for whoever can still see its target; a configuration change or delete can be restored after a
// preview whose state_digest must still match when the restore is sent (nothing changed in between).
// Tickets, rounds, reviews, releases, roles and secrets are listed but never rewound.
import { Type, type Static } from 'typebox';

export const OPLOG_SEGMENTS = ['all', 'deleted'] as const;

export const OpLogQuery = Type.Object(
  {
    /** deleted: deletes that can still be restored */
    segment: Type.Optional(Type.Union([Type.Literal('all'), Type.Literal('deleted')])),
    project_id: Type.Optional(Type.String({ format: 'uuid' })),
    client_source: Type.Optional(Type.String({ maxLength: 32 })),
    /** the seq of the last item of the previous page */
    cursor: Type.Optional(Type.String({ pattern: '^[0-9]+$' })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  { additionalProperties: false },
);
export type OpLogQuery = Static<typeof OpLogQuery>;

/**
 * Why a change cannot be restored (i18n oplog.block.*): kept as a record only; already restored;
 * the deleted thing is back already; what it belongs to is deleted; the changed thing itself is
 * deleted now; past the recycle period; the version it pointed at is gone; nothing would change.
 */
export const RESTORE_BLOCKS = [
  'record_only',
  'already_restored',
  'not_deleted',
  'parent_deleted',
  'target_deleted',
  'expired',
  'version_missing',
  'no_change',
] as const;
export type RestoreBlock = (typeof RESTORE_BLOCKS)[number];

export interface OpLogItem {
  id: string;
  seq: number;
  action: string;
  entity_type: string;
  entity_id: string;
  entity_display: string | null;
  project_id: string | null;
  actor: { id: string; name: string } | null;
  client_source: string;
  created_at: string;
  changed_fields: string[];
  revert_mode: 'soft_undelete' | 'version_pointer' | 'restore_before' | 'non_revertible';
  restorable: boolean;
  block: RestoreBlock | null;
  /** the delete took these too (a parent's batch) */
  batch_size: number;
}

export interface OpLogList {
  items: OpLogItem[];
  next_cursor: string | null;
  has_more: boolean;
  /** 已删除 · 可恢复 (N) */
  deleted_count: number;
  recycle_keep_days: number;
  keep_days: number;
}

/** What a restore would do, step by step (i18n oplog.step.*). */
export interface RestoreStep {
  code:
    | 'undelete'
    | 'children'
    | 'write_back'
    | 'switch_version'
    | 'collect_from_now'
    | 'needs_reauth'
    | 'disabled_until_checked';
  data?: Record<string, string | number>;
}

export interface RestorePreview {
  event: OpLogItem;
  /** 恢复后 vs 现在, by column */
  changes: Array<{ field: string; restored: unknown; current: unknown }>;
  steps: RestoreStep[];
  /** 恢复前请留意 (i18n oplog.warn.*) */
  warnings: Array<'key_conflict' | 'later_changes' | 'secret_purged'>;
  /** send it back with the restore; a different one means something changed meanwhile */
  state_digest: string;
}

export const RestoreRequest = Type.Object(
  { state_digest: Type.String({ minLength: 64, maxLength: 64 }) },
  { additionalProperties: false },
);
export type RestoreRequest = Static<typeof RestoreRequest>;

export interface RestoreResult {
  /** the restore's own event */
  event_id: string;
  entity_type: string;
  entity_id: string;
  /** rows that came back with it (same delete batch) */
  restored_children: number;
}

/** Deleting a connector or an environment account (06 §2.11 track C). */
export const DeleteConfigQuery = Type.Object(
  {
    reason: Type.Optional(Type.String({ maxLength: 200 })),
    /** the secret leaked: destroy it now; a later restore brings back an empty shell to re-enter */
    purge_secret: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type DeleteConfigQuery = Static<typeof DeleteConfigQuery>;

export interface DeleteResult {
  ok: true;
  /** the delete's event, for the 5-second undo */
  event_id: string;
}
