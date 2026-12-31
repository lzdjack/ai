// Notifications: what each person is told about, how often, and when not (docs/06 §2.8, §3.7 D10;
// 01 §10.8). A notice lives in the bell drawer; whether it also pops up outside the app (desktop
// notification, later the phone) is decided once, when it is written: the person's switch for its
// kind, do-not-disturb in their time zone (critical notices go through), and bursts — the same kind
// of notice about the same thing within the window — merge into one entry that pops up once.
import { Type, type Static } from 'typebox';
import { ConfirmCard } from './plugin-views.ts';

const Uuid = Type.String({ format: 'uuid' });

/**
 * One row of 「什么事通知我」. Core kinds are listed in NOTIFY_KINDS; a plugin adds its own through its
 * manifest (`notifyKinds`), shown only while one of its connectors is enabled in the workspace.
 */
export interface NotifyKindSpec {
  key: string;
  /** may not be switched off (a missed one costs too much); the switches show greyed out */
  locked?: boolean;
  /** asks the person to do something: counted under 「待我处理」 while unread */
  actionable?: boolean;
  /**
   * errors and questions that come in bursts: the same event about the same thing within the
   * person's window merges into one entry and pops up once (06 §3.7 D10)
   */
  burst?: boolean;
  /** recommended defaults of the two switches */
  desktop: boolean;
  mobile: boolean;
  /** event types of notices of this kind */
  events: readonly string[];
}

/** Core kinds in the order of the settings page; names and hints are i18n `notify.kind.<key>.*`. */
export const NOTIFY_KINDS: readonly NotifyKindSpec[] = [
  { key: 'new_ticket', desktop: true, mobile: true, events: ['ticket_assigned'] },
  {
    key: 'bot_asks',
    actionable: true,
    burst: true,
    desktop: true,
    mobile: true,
    events: [
      'round_needs_help',
      'request_asking',
      'request_handed_over',
      'model_no_credit',
      'ai_usage',
    ],
  },
  {
    key: 'review',
    actionable: true,
    desktop: true,
    mobile: true,
    events: ['round_delivered', 'merge_review', 'approval_waiting', 'release_relay'],
  },
  { key: 'retest', actionable: true, desktop: true, mobile: true, events: ['retest_ready'] },
  {
    key: 'test_result',
    desktop: true,
    mobile: false,
    events: ['retest_passed', 'request_fixed', 'request_dropped'],
  },
  {
    key: 'release_failed',
    locked: true,
    burst: true,
    desktop: true,
    mobile: true,
    events: ['delivery_failed'],
  },
  /** gathered once a day at the person's digest hour (01 §10.8) */
  { key: 'platform_confirm', desktop: false, mobile: true, events: ['platform_confirm'] },
  /** AI 同事的定时（AC7a）：跑完了、没跑成、自动暂停了；没跑成和停了照样受免打扰管，结束时汇总 */
  {
    key: 'ai_routine',
    desktop: true,
    mobile: true,
    events: ['routine_done', 'routine_failed', 'routine_paused'],
  },
  /** AI 同事的确认卡（06 §16.10）：出卡时告诉能批的人；卡有了结论，这条通知跟着已读 */
  {
    key: 'ai_approval',
    actionable: true,
    desktop: true,
    mobile: true,
    events: ['ai_card', 'ai_later'],
  },
  /**
   * AI 同事的主动检查（AC7d）：默认关，有新发现、没写成卡（额度、模型出错）或连续未看自动暂停时通知；免打扰时段只进
   * 动态不推送，结束时汇总一条
   */
  {
    key: 'ai_proactive',
    desktop: true,
    mobile: true,
    events: ['proactive_finding', 'proactive_failed', 'proactive_paused'],
  },
  /** 团队同事（AC9b，06 §16.18.10）：分诊连续失败、有人教了 AI 新东西等着点头、你教的那句被换掉了 */
  {
    key: 'team_agent',
    desktop: true,
    mobile: false,
    events: ['triage_failing', 'lesson_pending', 'lesson_replaced'],
  },
  /** 补充信息请求（AC9c，06 §16.18.8）：团队同事请提单人补充复现步骤、账号、环境等缺失信息 */
  {
    key: 'info_request',
    actionable: true,
    desktop: true,
    mobile: true,
    events: ['info_requested'],
  },
];

/**
 * 「发到 PC」 (01 §16.4 item 2): the phone hands a review to the person's own computer; not a kind of
 * its own (asked for by the person, it always pops up) and it opens the ticket's change.
 */
export const SEND_TO_PC = 'send_to_pc';

/** What a plugin declares in its manifest for a kind of its own (names come with the plugin). */
export interface PluginNotifyKind {
  /** unique within the plugin; the event type of its notices is `ext:<plugin_id>:<key>` */
  key: string;
  name: string;
  hint: string;
  locked?: boolean;
  actionable?: boolean;
  desktop?: boolean;
  mobile?: boolean;
}

export const pluginEventType = (pluginId: string, key: string) => `ext:${pluginId}:${key}`;

export const NotifySeverity = Type.Union([Type.Literal('normal'), Type.Literal('critical')]);
export type NotifySeverity = Static<typeof NotifySeverity>;

/** One entry of the bell drawer: a notice, or several of the same burst merged in place. */
export const NotificationItem = Type.Object({
  id: Uuid,
  event_type: Type.String(),
  /** the kind it belongs to (a row of 「什么事通知我」); null for notices nobody can switch off */
  kind: Type.Union([Type.String(), Type.Null()]),
  title: Type.String(),
  body: Type.String(),
  link: Type.Union([Type.String(), Type.Null()]),
  ref_type: Type.Union([Type.String(), Type.Null()]),
  ref_id: Type.Union([Uuid, Type.Null()]),
  severity: NotifySeverity,
  actionable: Type.Boolean(),
  /** notices merged into this entry (1 = on its own) */
  count: Type.Integer({ minimum: 1 }),
  /** null while any of the merged notices is unread */
  read_at: Type.Union([Type.String(), Type.Null()]),
  /** the latest of the merged notices */
  created_at: Type.String(),
  /** a plugin asks to confirm one of its actions (ref_type plugin_confirm) */
  confirm: Type.Union([ConfirmCard, Type.Null()]),
});
export type NotificationItem = Static<typeof NotificationItem>;

export const NotificationList = Type.Object({
  items: Type.Array(NotificationItem),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
  /** unread entries, and how many of them ask the person to do something (「待我处理」) */
  unread: Type.Integer(),
  unread_actionable: Type.Integer(),
  /** the merge window the entries were merged with, in seconds (the drawer says 「N 分钟内…」) */
  burst_window_sec: Type.Integer(),
});
export type NotificationList = Static<typeof NotificationList>;

const Clock = Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' });

export const NotifyKindSetting = Type.Object({
  key: Type.String(),
  source: Type.Union([Type.Literal('core'), Type.Literal('plugin')]),
  /** plugin kinds carry their own text; core kinds are named by the client's i18n */
  name: Type.Union([Type.String(), Type.Null()]),
  hint: Type.Union([Type.String(), Type.Null()]),
  locked: Type.Boolean(),
  desktop: Type.Boolean(),
  mobile: Type.Boolean(),
});
export type NotifyKindSetting = Static<typeof NotifyKindSetting>;

/** A person's own notification settings in one workspace (设置 → 通知). */
export const NotifySettingsView = Type.Object({
  /** IANA zone the quiet hours and the digest hour are read in */
  timezone: Type.String(),
  dnd_enabled: Type.Boolean(),
  dnd_start: Clock,
  dnd_end: Clock,
  /** hour of the daily digest (待原平台确认), in `timezone` */
  digest_hour: Type.Integer({ minimum: 0, maximum: 23 }),
  /** same kind about the same thing within this window merges into one entry */
  burst_window_sec: Type.Integer(),
  kinds: Type.Array(NotifyKindSetting),
});
export type NotifySettingsView = Static<typeof NotifySettingsView>;

export const NOTIFY_BURST_WINDOW_DEFAULT = 300;

export const UpdateNotifySettings = Type.Object({
  timezone: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  dnd_enabled: Type.Optional(Type.Boolean()),
  dnd_start: Type.Optional(Clock),
  dnd_end: Type.Optional(Clock),
  digest_hour: Type.Optional(Type.Integer({ minimum: 0, maximum: 23 })),
  burst_window_sec: Type.Optional(Type.Integer({ minimum: 60, maximum: 3600 })),
  kinds: Type.Optional(
    Type.Array(
      Type.Object({
        key: Type.String({ minLength: 1, maxLength: 120 }),
        desktop: Type.Optional(Type.Boolean()),
        mobile: Type.Optional(Type.Boolean()),
      }),
      { maxItems: 100 },
    ),
  ),
});
export type UpdateNotifySettings = Static<typeof UpdateNotifySettings>;

// ---------- phone push (06 §2.8 devices, §3.7 D10, §13.6 item 4; 07 M3e) ----------

/** How a device is pushed to (devices.push_channel); the phone app uses apns on iOS, fcm on Android. */
export const PushChannel = Type.Union([
  Type.Literal('apns'),
  Type.Literal('fcm'),
  Type.Literal('vendor_push_proxy'),
  Type.Literal('webhook'),
]);
export type PushChannel = Static<typeof PushChannel>;

export const DevicePlatform = Type.Union([
  Type.Literal('ios'),
  Type.Literal('android'),
  Type.Literal('mac'),
  Type.Literal('windows'),
]);
export type DevicePlatform = Static<typeof DevicePlatform>;

/** A phone signs itself up under an id of its own, kept on the phone across sign-ins. */
export const RegisterDeviceRequest = Type.Object({
  platform: DevicePlatform,
  /**
   * the session this phone is signed in with (any way of signing in): pushes go to the device only
   * while that session lives, so signing out, a password reset or an ended session stops them
   */
  refresh_token: Type.String({ minLength: 20 }),
  /** null: the person did not allow notifications on this phone */
  push_channel: Type.Union([PushChannel, Type.Null()]),
  push_token: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
});
export type RegisterDeviceRequest = Static<typeof RegisterDeviceRequest>;

/** One of the caller's devices (「已登录的设备」); the token itself never goes back out. */
export const DeviceRow = Type.Object({
  id: Uuid,
  platform: DevicePlatform,
  /** a token is on file: notices are pushed to it */
  push_on: Type.Boolean(),
  last_seen_at: Type.Union([Type.String(), Type.Null()]),
});
export type DeviceRow = Static<typeof DeviceRow>;

export const DeviceList = Type.Object({ items: Type.Array(DeviceRow) });
export type DeviceList = Static<typeof DeviceList>;

/** What a phone push carries besides its words: the phone opens the thing it is about. */
export interface PhonePush {
  title: string;
  body: string;
  /** opened on tap (`ticket`, `ai_session` …, as in the notice); null when it is about nothing */
  ref_type: string | null;
  ref_id: string | null;
  /** the notice's kind (NOTIFY_KINDS key, or the plugin event): the phone opens 发布 for retest / release_failed */
  kind: string | null;
  workspace_id: string;
  notification_id: string;
  critical: boolean;
}
