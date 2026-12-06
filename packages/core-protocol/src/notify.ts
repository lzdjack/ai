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
    events: ['round_needs_help'],
  },
  {
    key: 'review',
    actionable: true,
    desktop: true,
    mobile: true,
    events: ['round_delivered', 'merge_review', 'release_relay'],
  },
  { key: 'retest', actionable: true, desktop: true, mobile: true, events: ['retest_ready'] },
  { key: 'test_result', desktop: true, mobile: false, events: ['retest_passed'] },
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
