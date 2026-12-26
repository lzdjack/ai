// Server logs the AI may look in while it fixes a ticket (docs/06 §16.23.1; 01 §10.25): the logs of a
// project (设置 → 项目 → 服务器日志), what was looked for in them, and the calls an executor answers for the
// files on its computer. What a log says goes to the model masked and is shown to people in one answer
// alone (LogLookupEntries); every other answer says what was looked for and how much was found.
import { Type, type Static } from 'typebox';
import type { SlotResult } from '@cloudcraft/slot-contract';
import { Nullable, Page } from './schema-kit.ts';

const uuid = Type.String({ format: 'uuid' });

/** files on an executor's computer, or a service that fills logs.search@1 */
export const LOG_SOURCE_KINDS = ['files', 'service'] as const;
/** who may read what was found: the project's managers, or everyone who may read the ticket */
export const LOG_RAW_VIEWERS = ['managers', 'ticket_viewers'] as const;
/**
 * How looking went. Only `none` says there is nothing; offline, timeout, failed and not_allowed (that
 * computer does not let the folder be read) say nobody looked.
 */
export const LOG_LOOKUP_OUTCOMES = [
  'found',
  'none',
  'offline',
  'timeout',
  'failed',
  'not_allowed',
] as const;
export type LogLookupOutcome = (typeof LOG_LOOKUP_OUTCOMES)[number];
/** what is wrong with a location, as the part of its error code after `log_source.` */
export const LOG_PATH_PROBLEMS = [
  'path_invalid',
  'path_not_allowed',
  'not_readable',
  'no_files',
] as const;
export type LogPathProblem = (typeof LOG_PATH_PROBLEMS)[number];

export const LogMaskField = Type.String({ pattern: '^[A-Za-z0-9_.-]{1,40}$' });

/** projects.log_settings */
export const LogSettings = Type.Object({
  raw_viewers: Type.Enum([...LOG_RAW_VIEWERS]),
  /** more names whose values are masked, beside passwords, tokens and personal numbers */
  mask_fields: Type.Array(LogMaskField, { maxItems: 30 }),
});
export type LogSettings = Static<typeof LogSettings>;
export const DEFAULT_LOG_SETTINGS: LogSettings = { raw_viewers: 'managers', mask_fields: [] };

const Name = Type.String({ minLength: 1, maxLength: 40, pattern: '\\S' });
/** an IANA name; null: the timezone of that computer */
const Timezone = Nullable(Type.String({ minLength: 1, maxLength: 60 }));
const LogPath = Type.String({ minLength: 1, maxLength: 500 });

/** Where a log is read from: `runner_id` and `paths` of files, `module_id` and `remote_source` of a service. */
export const LogLocation = Type.Object(
  {
    kind: Type.Enum([...LOG_SOURCE_KINDS]),
    runner_id: Nullable(uuid),
    /** absolute; `*` only in the last part */
    paths: Nullable(Type.Array(LogPath, { minItems: 1, maxItems: 10 })),
    module_id: Nullable(Type.String({ minLength: 1, maxLength: 100 })),
    /** what the log is called in the service */
    remote_source: Nullable(Type.String({ minLength: 1, maxLength: 200 })),
  },
  { additionalProperties: false },
);
export type LogLocation = Static<typeof LogLocation>;

/** One record of a log, masked. */
export const LogEntry = Type.Object({
  at: Nullable(Type.String()),
  text: Type.String(),
});
export type LogEntry = Static<typeof LogEntry>;

/** 试一下: what is at each location, and its last record. */
export const LogCheck = Type.Object({
  ok: Type.Boolean(),
  /** each location of files, in order; empty for a service */
  paths: Type.Array(
    Type.Object({
      path: Type.String(),
      files: Type.Integer({ minimum: 0 }),
      /** when the newest of them was last written */
      latest_at: Nullable(Type.String()),
      /** an error's code and words (`log_source.no_files`); null: it can be read */
      problem: Nullable(Type.Object({ code: Type.String(), message: Type.String() })),
    }),
  ),
  /** its last record; null: nothing in it yet */
  last: Nullable(LogEntry),
  /** whether the time of a record was made out; without it words are found, a time span is not */
  timed: Type.Boolean(),
  /** says this place was tried: sent back when it is saved; null when it could not be read */
  checked: Nullable(Type.String()),
});
export type LogCheck = Static<typeof LogCheck>;

export const CheckLogSourceRequest = Type.Object(
  { location: LogLocation, timezone: Timezone },
  { additionalProperties: false },
);
export type CheckLogSourceRequest = Static<typeof CheckLogSourceRequest>;

export const CreateLogSourceRequest = Type.Object(
  {
    name: Name,
    environment_id: uuid,
    location: LogLocation,
    timezone: Timezone,
    /** LogCheck.checked of the same location */
    checked: Type.String({ maxLength: 2000 }),
  },
  { additionalProperties: false },
);
export type CreateLogSourceRequest = Static<typeof CreateLogSourceRequest>;

export const UpdateLogSourceRequest = Type.Object(
  {
    rev: Type.Integer({ minimum: 0 }),
    name: Type.Optional(Name),
    environment_id: Type.Optional(uuid),
    location: Type.Optional(LogLocation),
    timezone: Type.Optional(Timezone),
    /** needed when the location changes */
    checked: Type.Optional(Type.String({ maxLength: 2000 })),
  },
  { additionalProperties: false },
);
export type UpdateLogSourceRequest = Static<typeof UpdateLogSourceRequest>;

export const DeleteLogSourceQuery = Type.Object(
  { rev: Type.Integer({ minimum: 0 }) },
  { additionalProperties: false },
);
export type DeleteLogSourceQuery = Static<typeof DeleteLogSourceQuery>;

/** The last time the AI looked in a log, on the log's own row. */
export const LogLastLookup = Type.Object({
  at: Type.String(),
  outcome: Type.Enum([...LOG_LOOKUP_OUTCOMES]),
  found: Type.Integer({ minimum: 0 }),
});
export type LogLastLookup = Static<typeof LogLastLookup>;

export const LogSourceRow = Type.Object({
  id: Type.String(),
  name: Type.String(),
  environment_id: Type.String(),
  environment_name: Type.String(),
  env_tier: Type.String(),
  kind: Type.Enum([...LOG_SOURCE_KINDS]),
  enabled: Type.Boolean(),
  timezone: Nullable(Type.String()),
  /** the computer or the service it is on, by name; online: it can be asked now */
  place: Type.Object({
    name: Type.String(),
    online: Type.Boolean(),
    /** how many locations; 0 for a service */
    paths: Type.Integer({ minimum: 0 }),
  }),
  /** null to who may not change it */
  location: Nullable(LogLocation),
  /** the last time it was tried; `line`: its last record, null to who may not change it */
  last_check: Nullable(
    Type.Object({ at: Type.String(), timed: Type.Boolean(), line: Nullable(Type.String()) }),
  ),
  /** the last time the AI looked in it */
  last_lookup: Nullable(LogLastLookup),
  rev: Type.Integer(),
});
export type LogSourceRow = Static<typeof LogSourceRow>;

/** An executor whose computer's files can be chosen. */
export const LogRunner = Type.Object({
  id: Type.String(),
  name: Type.String(),
  online: Type.Boolean(),
  /** folders that computer lets be read; null: its executor is too old to say */
  log_roots: Nullable(Type.Array(Type.String())),
  /** what to run on that computer to allow one */
  log_command: Nullable(Type.String()),
});
export type LogRunner = Static<typeof LogRunner>;

/** A service that can be chosen: enabled, not a person's own, logs.search@1 ticked. */
export const LogService = Type.Object({ module_id: Type.String(), name: Type.String() });
export type LogService = Static<typeof LogService>;

export const LogSourceList = Type.Object({
  items: Type.Array(LogSourceRow),
  settings: LogSettings,
  /** what PUT /log-settings compares */
  rev: Type.Integer(),
  can_manage: Type.Boolean(),
  /** who can change it, for who cannot */
  managers: Type.Array(Type.String()),
  /** what can be chosen; empty to who may not change it */
  runners: Type.Array(LogRunner),
  services: Type.Array(LogService),
  /** how often the AI looked in the last 30 days */
  recent_lookups: Type.Integer({ minimum: 0 }),
});
export type LogSourceList = Static<typeof LogSourceList>;

export const SaveLogSettingsRequest = Type.Object(
  {
    rev: Type.Integer({ minimum: 0 }),
    raw_viewers: LogSettings.properties.raw_viewers,
    mask_fields: LogSettings.properties.mask_fields,
    /** log id → on or off; one left out stays as it is */
    enabled: Type.Record(Type.String(), Type.Boolean()),
  },
  { additionalProperties: false },
);
export type SaveLogSettingsRequest = Static<typeof SaveLogSettingsRequest>;

// ---------- what was looked for ----------

/** One time the AI looked in a log: what for, in which, how it went; never what the log says. */
export const LogLookup = Type.Object({
  id: Type.String(),
  at: Type.String(),
  ticket_id: Type.String(),
  ticket_no: Type.String(),
  /** the log's and its environment's names then */
  source_name: Type.String(),
  environment_name: Type.String(),
  env_tier: Nullable(Type.String()),
  /** the computer or the service it is on now, to say which one did not answer */
  place_name: Nullable(Type.String()),
  /** masked */
  query: Type.String(),
  time_from: Nullable(Type.String()),
  time_to: Nullable(Type.String()),
  /** when the earliest record found was written */
  first_at: Nullable(Type.String()),
  found: Type.Integer({ minimum: 0 }),
  /** only the latest were given back */
  truncated: Type.Boolean(),
  outcome: Type.Enum([...LOG_LOOKUP_OUTCOMES]),
  /** whether the caller may read what was found (GET …/log-lookups/:id/entries) */
  can_see_raw: Type.Boolean(),
});
export type LogLookup = Static<typeof LogLookup>;

export const LogLookupList = Page(LogLookup);
export type LogLookupList = Static<typeof LogLookupList>;

export const LogLookupQuery = Type.Object(
  {
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    cursor: Type.Optional(Type.String({ maxLength: 200 })),
  },
  { additionalProperties: false },
);
export type LogLookupQuery = Static<typeof LogLookupQuery>;

/** 看原文: what the AI was given that time, newest first. */
export const LogLookupEntries = Type.Object({
  items: Type.Array(LogEntry),
  truncated: Type.Boolean(),
});
export type LogLookupEntries = Static<typeof LogLookupEntries>;

// ---------- files on an executor's computer ----------

/** What both calls down the tunnel say (KERNEL_LOGS): `/check` and `/search`. */
export const RunnerLogPlace = Type.Object({
  paths: Type.Array(LogPath, { minItems: 1, maxItems: 10 }),
  timezone: Timezone,
  mask_fields: LogSettings.properties.mask_fields,
});
export type RunnerLogPlace = Static<typeof RunnerLogPlace>;
export const RunnerLogSearch = Type.Object({
  ...RunnerLogPlace.properties,
  query: Type.String({ minLength: 1, maxLength: 200 }),
  from: Nullable(Type.String()),
  to: Nullable(Type.String()),
  limit: Type.Integer({ minimum: 1, maximum: 500 }),
});
export type RunnerLogSearch = Static<typeof RunnerLogSearch>;
export const RunnerLogCheck = Type.Object({
  paths: Type.Array(
    Type.Object({
      path: Type.String(),
      files: Type.Integer({ minimum: 0 }),
      latest_at: Nullable(Type.String()),
      problem: Nullable(Type.Enum([...LOG_PATH_PROBLEMS])),
    }),
  ),
  last: Nullable(LogEntry),
  timed: Type.Boolean(),
});
export type RunnerLogCheck = Static<typeof RunnerLogCheck>;
/** `/search` answers like logs.search@1, or why no file of any location could be read */
export type RunnerLogFound = SlotResult<'logs.search@1'> | { problem: LogPathProblem };
