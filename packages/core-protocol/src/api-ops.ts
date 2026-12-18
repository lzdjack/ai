// Operations baseline (docs/06 §13.5): the workspace's health numbers with their alert thresholds,
// and the executors with drain_mode, which an admin turns on before upgrading or restarting one.
import { Type, type Static } from 'typebox';
import { RunnerComputerSlots, RunnerHost } from './runner-transport.ts';

/** What each metric measures (i18n ops.metric.*); thresholds come from the server's config. */
export const OPS_METRICS = [
  /** steps waiting for an executor, and how long the oldest one has waited */
  'queue_length',
  'queue_oldest_wait',
  /** how long a round's execution nodes took, last 24 hours (average) */
  'round_duration',
  /** machine checks that failed, last 24 hours */
  'check_failure_rate',
  /** host replays that passed, last 24 hours */
  'replay_pass_rate',
  /** the longest time since a collecting connector last succeeded */
  'collect_age',
  /** how long the oldest change has waited for the change stream */
  'stream_lag',
  /** the data directory's free space and the host's free memory */
  'disk_free',
  'memory_free',
] as const;
export type OpsMetricKey = (typeof OPS_METRICS)[number];

export const OpsMetric = Type.Object({
  key: Type.Enum(OPS_METRICS),
  /** null: nothing to measure yet (no rounds, no collecting connector …) */
  value: Type.Union([Type.Number(), Type.Null()]),
  unit: Type.Union([
    Type.Literal('count'),
    Type.Literal('seconds'),
    Type.Literal('ratio'),
    Type.Literal('bytes'),
  ]),
  /** alert above it (below it for pass rate and free space); null: no alert for this metric */
  threshold: Type.Union([Type.Number(), Type.Null()]),
  over: Type.Boolean(),
  /** what the number is about, by name: the ticket waiting longest, the connector; null: nothing */
  subject: Type.Union([Type.String(), Type.Null()]),
  /** how many samples of the last 24 hours it rests on; null: it is not an average or a rate */
  samples: Type.Union([Type.Integer(), Type.Null()]),
});
export type OpsMetric = Static<typeof OpsMetric>;

export const OpsMetrics = Type.Object({
  items: Type.Array(OpsMetric),
  measured_at: Type.String({ format: 'date-time' }),
});
export type OpsMetrics = Static<typeof OpsMetrics>;

export const RunnerSummary = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  scope: Type.Union([Type.Literal('personal'), Type.Literal('team'), Type.Literal('cloud')]),
  roles: Type.Array(Type.String()),
  status: Type.Union([Type.Literal('pending'), Type.Literal('online'), Type.Literal('revoked')]),
  /** online: a heartbeat within the last minute */
  online: Type.Boolean(),
  drain_mode: Type.Boolean(),
  /** steps it holds a live lease on; 0 while draining means it can be restarted */
  running_steps: Type.Integer(),
  /** the tickets those steps belong to */
  running_tickets: Type.Array(Type.String()),
  /** those steps by name */
  running: Type.Array(
    Type.Object({
      ticket_no: Type.Union([Type.String(), Type.Null()]),
      title: Type.String(),
    }),
  ),
  /** while drain_mode is on: who turned it on and when */
  drain: Type.Union([
    Type.Object({
      by: Type.Union([Type.String(), Type.Null()]),
      at: Type.String({ format: 'date-time' }),
    }),
    Type.Null(),
  ]),
  /** what its last heartbeat said about its machine; null: it never did */
  host: Type.Union([RunnerHost, Type.Null()]),
  /** 管理员自定义的 AI 同事电脑容量覆盖；null 表示按执行器上报的默认值（AC8c） */
  computer_slots: Type.Union([RunnerComputerSlots, Type.Null()]),
  /** 这台执行器上当前醒着的 AI 同事电脑台数（AC8c） */
  running_computers: RunnerComputerSlots,
  /** a pending one: until when its enrollment token works */
  enroll_expires_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  last_heartbeat_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  rev: Type.Integer(),
});
export type RunnerSummary = Static<typeof RunnerSummary>;

export const RunnerList = Type.Object({
  items: Type.Array(RunnerSummary),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
});
export type RunnerList = Static<typeof RunnerList>;

export const SetRunnerDrainRequest = Type.Object(
  { drain_mode: Type.Boolean() },
  { additionalProperties: false },
);
export type SetRunnerDrainRequest = Static<typeof SetRunnerDrainRequest>;
