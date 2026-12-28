// 操作记录与数据回滚 (docs/06 §2.11; design PC-设置-操作记录与数据回滚). Every recorded change is listed
// for whoever can still see its target; a configuration change or delete can be restored after a
// preview whose state_digest must still match when the restore is sent (nothing changed in between).
// Tickets, rounds, reviews, releases, roles and secrets are listed but never rewound.
import { Type, type Static } from 'typebox';

export const OPLOG_SEGMENTS = ['all', 'deleted'] as const;

export const OpLogQuery = Type.Object(
  {
    /** deleted: deletes that can still be restored */
    entity_type: Type.Optional(Type.String({ maxLength: 80 })),
    segment: Type.Optional(Type.Union([Type.Literal('all'), Type.Literal('deleted')])),
    project_id: Type.Optional(Type.String({ format: 'uuid' })),
    client_source: Type.Optional(Type.String({ maxLength: 32 })),
    /** the seq of the last item of the previous page */
    cursor: Type.Optional(Type.String({ pattern: '^[0-9]+$' })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    /** also what the system did by itself (流程步骤、证据、通知…); left out, only people's changes */
    include_system: Type.Optional(Type.Boolean()),
    /** the reader's midnight today: system_count is split at it */
    day_start: Type.Optional(Type.String({ format: 'date-time' })),
  },
  { additionalProperties: false },
);
export type OpLogQuery = Static<typeof OpLogQuery>;

/**
 * Why a change cannot be restored (i18n oplog.block.*): kept as a record only; already restored;
 * the deleted thing is back already; what it belongs to is deleted; the changed thing itself is
 * deleted now; past the recycle period; the version it pointed at is gone; nothing would change; the
 * settings it was granted under changed with it or since.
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
  'settings_changed',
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
  /** nobody asked for this one change: a step of a flow, a notice, what a machine reported */
  system: boolean;
  /** a flow step: whose ticket, which step and how it stands */
  step: { ticket_no: string | null; title: string | null; status: string | null } | null;
}

export interface OpLogList {
  items: OpLogItem[];
  next_cursor: string | null;
  has_more: boolean;
  /** 已删除 · 可恢复 (N) */
  deleted_count: number;
  recycle_keep_days: number;
  keep_days: number;
  /** system records in this scope and source, whether shown or not; first page only */
  system_count: { today: number; yesterday: number; earlier: number } | null;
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

/** 怎么来的（10 §6.5）：操作清单里的哪个操作改出来的，从哪来、谁确认的、哪句话、用了多久 */
export interface OpLogHow {
  /** 操作清单里的编号，名字在 i18n action.<id>.title */
  action: string;
  client_source: string;
  /** AI 照人的话做的：那句话是在电脑、手机上说的，还是拿登录钥匙说的 */
  said_via: 'pc' | 'mobile' | 'sdk' | null;
  /** 拿哪把登录钥匙说的；作废了的也写得出来 */
  access_key: { name: string; tail: string } | null;
  /** 点了确认卡的人；没有出卡的是 null */
  confirmed: { name: string; via: 'pc' | 'mobile' | 'sdk' } | null;
  /** 哪句话：原话只有说的人自己看得到，别人看到的 text 是 null，也打不开 */
  said: { session_id: string; entry_id: number; text: string | null } | null;
  took_ms: number;
}

export interface RestorePreview {
  event: OpLogItem;
  /** null：不是操作清单里的操作改的 */
  how: OpLogHow | null;
  /** 恢复后 vs 现在, by column */
  changes: Array<{ field: string; restored: unknown; current: unknown }>;
  /** more was changed than `changes` says: only who manages the row sees those values */
  hidden: boolean;
  /** names of the people those values mention by id */
  names: Record<string, string>;
  /** whose fields `target_ref`, `condition` or `config_json` are: the plugin's own field names apply */
  plugin_id: string | null;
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

export const DeleteResult = Type.Object({
  ok: Type.Literal(true),
  /** the delete's event, for the 5-second undo */
  event_id: Type.String(),
});
export type DeleteResult = Static<typeof DeleteResult>;
