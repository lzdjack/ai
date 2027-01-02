// Contracts of accounts, workspaces, invitations, notifications and the change stream
// (docs/06 §2.3, §3.7, §10.1). Wire fields are snake_case.
import { Type, type Static } from 'typebox';
import { ActionGate } from './permissions.ts';
import { Page } from './schema-kit.ts';

const Email = Type.String({ minLength: 3, maxLength: 254, pattern: '^[^@\\s]+@[^@\\s]+$' });
const Uuid = Type.String({ format: 'uuid' });

export const OtpRequest = Type.Object({
  email: Email,
  purpose: Type.Union([Type.Literal('register'), Type.Literal('password_reset')]),
});
export type OtpRequest = Static<typeof OtpRequest>;

/** What the sign-in pages may offer on this instance (06 §10.1) */
export const Bootstrap = Type.Object({
  deploy_mode: Type.Union([Type.Literal('saas'), Type.Literal('self_hosted')]),
  register_mode: Type.Union([Type.Literal('open'), Type.Literal('invite_only')]),
  /** false: no codes by mail — join by invitation, a forgotten password goes through an admin */
  smtp_enabled: Type.Boolean(),
});
export type Bootstrap = Static<typeof Bootstrap>;

export const RegisterRequest = Type.Object({
  email: Email,
  /** the mailed code; left out only where no mail is sent, and then an invitation is required */
  code: Type.Optional(Type.String({ pattern: '^[0-9]{6}$' })),
  password: Type.String({ minLength: 8, maxLength: 200 }),
  display_name: Type.String({ minLength: 1, maxLength: 40 }),
  /** optional team name: creates a team workspace instead of the personal one (01 §9) */
  workspace_name: Type.Optional(Type.String({ maxLength: 60 })),
  /** an invitation link token or short code to join right after registering (06 §10.1) */
  invitation: Type.Optional(Type.String({ maxLength: 200 })),
});
export type RegisterRequest = Static<typeof RegisterRequest>;

/** 8 characters or more with a letter and a digit (01 §9) */
export const isStrongPassword = (p: string) =>
  p.length >= 8 && /[A-Za-z]/.test(p) && /[0-9]/.test(p);

export const ResetPasswordRequest = Type.Object({
  email: Email,
  code: Type.String({ pattern: '^[0-9]{6}$' }),
  password: Type.String({ minLength: 8, maxLength: 200 }),
});
export type ResetPasswordRequest = Static<typeof ResetPasswordRequest>;

/** First admin of an empty instance: the change-only token from the refused sign-in, and a new password */
export const InitialPasswordRequest = Type.Object({
  change_token: Type.String({ minLength: 20, maxLength: 1000 }),
  password: Type.String({ minLength: 1, maxLength: 200 }),
});
export type InitialPasswordRequest = Static<typeof InitialPasswordRequest>;

/** A one-time reset link an admin made (self-hosted without mail): who it is for, until when */
export const ResetLinkPreview = Type.Object({ email: Type.String(), expires_at: Type.String() });
export type ResetLinkPreview = Static<typeof ResetLinkPreview>;
export const ResetLinkRequest = Type.Object({
  token: Type.String({ minLength: 20, maxLength: 200 }),
  password: Type.String({ minLength: 1, maxLength: 200 }),
});
export type ResetLinkRequest = Static<typeof ResetLinkRequest>;
/** made by an admin for a member: shown once, works once, for 30 minutes */
export interface ResetLink {
  url: string;
  expires_at: string;
}

/** 设置 → 我的账号 → 改密码: answers a fresh token pair, every other sign-in ends */
export const ChangePasswordRequest = Type.Object({
  current_password: Type.String({ minLength: 1, maxLength: 200 }),
  password: Type.String({ minLength: 1, maxLength: 200 }),
});
export type ChangePasswordRequest = Static<typeof ChangePasswordRequest>;

/** how many other sign-ins of mine are live (they end when the password changes) */
export interface MySessions {
  others: number;
}

export const LoginRequest = Type.Object({
  email: Email,
  password: Type.String({ minLength: 1, maxLength: 200 }),
  device_id: Type.Optional(Type.String({ maxLength: 100 })),
});
export type LoginRequest = Static<typeof LoginRequest>;

export const RefreshRequest = Type.Object({ refresh_token: Type.String({ minLength: 20 }) });

export const TokenPair = Type.Object({
  access_token: Type.String(),
  /** seconds */
  expires_in: Type.Integer(),
  refresh_token: Type.String(),
});
export type TokenPair = Static<typeof TokenPair>;

/**
 * 同域同事自动加入 (M3o), as the person sees it: the workspace that verified the domain of their
 * address, joined at once or asked to join. The admin's name only once joined.
 */
export const DomainJoin = Type.Object({
  id: Uuid,
  workspace_id: Uuid,
  workspace_name: Type.String(),
  domain: Type.String(),
  status: Type.Union([
    Type.Literal('joined'),
    Type.Literal('pending'),
    Type.Literal('rejected'),
    Type.Literal('withdrawn'),
    Type.Literal('expired'),
  ]),
  member_count: Type.Integer(),
  admin_name: Type.Union([Type.String(), Type.Null()]),
  admin_count: Type.Integer(),
  role_key: Type.String(),
  /** a custom role's own name; null for a built-in role (named from its key) */
  role_name: Type.Union([Type.String(), Type.Null()]),
  /** null: no department yet */
  org_unit_name: Type.Union([Type.String(), Type.Null()]),
  created_at: Type.String(),
  decided_at: Type.Union([Type.String(), Type.Null()]),
  /** a request waiting: when it lapses */
  expires_at: Type.Union([Type.String(), Type.Null()]),
  /** refused: when the person may ask this workspace again */
  retry_after: Type.Union([Type.String(), Type.Null()]),
});
export type DomainJoin = Static<typeof DomainJoin>;
export const MyDomainJoin = Type.Object({ join: Type.Union([DomainJoin, Type.Null()]) });
export type MyDomainJoin = Static<typeof MyDomainJoin>;

/**
 * signed up: signed in at once, into the personal workspace or the one the invitation names; with a
 * proven address, also the workspace that lets the domain join (domain_join)
 */
export const RegisterResult = Type.Object({
  tokens: TokenPair,
  user_id: Type.String(),
  workspace_id: Type.String(),
  domain_join: Type.Union([DomainJoin, Type.Null()]),
});
export type RegisterResult = Static<typeof RegisterResult>;

export const WorkspaceSummary = Type.Object({
  id: Uuid,
  kind: Type.Union([Type.Literal('personal'), Type.Literal('organization')]),
  name: Type.String(),
  slug: Type.String(),
  unread_notifications: Type.Integer(),
});
export type WorkspaceSummary = Static<typeof WorkspaceSummary>;

export const Me = Type.Object({
  id: Uuid,
  email: Type.String(),
  display_name: Type.String(),
  /** 'system' follows the device (06 §9.1) */
  locale: Type.String(),
  /** a plugin skin `<module_id>/<theme id>`; null: the default look */
  theme_id: Type.Union([Type.String(), Type.Null()]),
  /** 「个性化」：本人写给 AI 同事的一段话（06 §16.20.1 第 18 条），只有本人读得到 */
  ai_instructions: Type.Union([Type.String(), Type.Null()]),
  workspaces: Type.Array(WorkspaceSummary),
});
export type Me = Static<typeof Me>;

export const LOCALES = ['system', 'zh-CN', 'en-US'] as const;
export type LocalePref = (typeof LOCALES)[number];
/** 「个性化」 去首尾空格以后最多几个字 */
export const AI_INSTRUCTIONS_MAX = 1500;
/** 「我的账号」 language, skin and 「个性化」; saved on the account, so every device follows */
export const UpdatePreferencesRequest = Type.Object(
  {
    locale: Type.Optional(
      Type.Union([Type.Literal('system'), Type.Literal('zh-CN'), Type.Literal('en-US')]),
    ),
    theme_id: Type.Optional(
      Type.Union([Type.String({ pattern: '^[a-z0-9-]{1,64}/[a-z0-9-]{1,64}$' }), Type.Null()]),
    ),
    /** null 或空串清掉；像有密码的不收（account.ai_instructions_secret） */
    ai_instructions: Type.Optional(
      Type.Union([Type.String({ maxLength: AI_INSTRUCTIONS_MAX * 4 }), Type.Null()]),
    ),
  },
  { additionalProperties: false, minProperties: 1 },
);
export type UpdatePreferencesRequest = Static<typeof UpdatePreferencesRequest>;

export const CreateWorkspaceRequest = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 60 }),
  slug: Type.String({ pattern: '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' }),
});
export const CreatedWorkspace = Type.Object({ id: Type.String() });
export type CreatedWorkspace = Static<typeof CreatedWorkspace>;

export const WorkspaceDetail = Type.Object({
  id: Uuid,
  kind: Type.String(),
  name: Type.String(),
  slug: Type.String(),
  permissions: Type.Array(Type.String()),
  actions: Type.Object({
    invite_members: ActionGate,
    manage_members: ActionGate,
    manage_roles: ActionGate,
    create_project: ActionGate,
  }),
});
export type WorkspaceDetail = Static<typeof WorkspaceDetail>;

export const Member = Type.Object({
  user_id: Uuid,
  display_name: Type.String(),
  email: Type.String(),
  roles: Type.Array(Type.String()),
  /** active, or disabled after 停用交接 (kept in the list, history keeps their name) */
  status: Type.Union([Type.Literal('active'), Type.Literal('disabled')]),
  /** departments: the primary one and secondments still running (06 §2.3) */
  org_units: Type.Array(
    Type.Object({
      org_unit_id: Uuid,
      is_primary: Type.Boolean(),
      expires_at: Type.Union([Type.String(), Type.Null()]),
    }),
  ),
  joined_at: Type.String(),
});
export type Member = Static<typeof Member>;
export const MemberList = Page(Member);
export type MemberList = Static<typeof MemberList>;

export const CreateInvitationRequest = Type.Object({
  /** optional: bind the invitation to one address */
  email: Type.Optional(Email),
  role_key: Type.String({ minLength: 1, maxLength: 40 }),
  project_ids: Type.Optional(Type.Array(Uuid, { maxItems: 50 })),
  ttl_hours: Type.Optional(Type.Integer({ minimum: 1, maximum: 24 * 14 })),
  /** a department invitation link: the new member joins this department */
  org_unit_id: Type.Optional(Uuid),
});
export type CreateInvitationRequest = Static<typeof CreateInvitationRequest>;

export const CreatedInvitation = Type.Object({
  id: Uuid,
  /** shown once: https://<host>/join/<token> */
  token: Type.String(),
  /** shown once: #CC-XXXX-XXXX-XXXX# */
  short_code: Type.String(),
  /** shown once: the join page of this invitation */
  link: Type.String(),
  expires_at: Type.String(),
});
export type CreatedInvitation = Static<typeof CreatedInvitation>;

export const InvitationRow = Type.Object({
  id: Uuid,
  invited_email: Type.Union([Type.String(), Type.Null()]),
  role_key: Type.String(),
  created_by: Type.String(),
  expires_at: Type.String(),
  rev: Type.Integer(),
});

export const InvitationList = Page(InvitationRow);
export type InvitationList = Static<typeof InvitationList>;

export const InvitationPreview = Type.Object({
  /** lets a client that is already in this workspace say so instead of asking again */
  workspace_id: Uuid,
  workspace_name: Type.String(),
  workspace_kind: Type.String(),
  owner_name: Type.String(),
  inviter_name: Type.String(),
  role_key: Type.String(),
  /** a custom role's own name; null for a built-in role (named from its key) */
  role_name: Type.Union([Type.String(), Type.Null()]),
  /** the department a department invitation link joins */
  org_unit_name: Type.Union([Type.String(), Type.Null()]),
  /** the preset projects, by name */
  project_names: Type.Array(Type.String()),
  /** bound to one address: only that account can accept it (shown so the holder can switch) */
  invited_email: Type.Union([Type.String(), Type.Null()]),
  expires_at: Type.String(),
});
export type InvitationPreview = Static<typeof InvitationPreview>;

export const AcceptInvitationRequest = Type.Object({
  invitation: Type.String({ minLength: 8, maxLength: 200 }),
});
/** the workspace joined */
export const AcceptedInvitation = Type.Object({ workspace_id: Type.String() });
export type AcceptedInvitation = Static<typeof AcceptedInvitation>;

export const Notification = Type.Object({
  id: Uuid,
  event_type: Type.String(),
  title: Type.String(),
  body: Type.String(),
  link: Type.Union([Type.String(), Type.Null()]),
  /** what it is about (`ticket`, …): the desktop client opens it when the notice is clicked */
  ref_type: Type.Union([Type.String(), Type.Null()]),
  ref_id: Type.Union([Uuid, Type.Null()]),
  read_at: Type.Union([Type.String(), Type.Null()]),
  created_at: Type.String(),
  rev: Type.Integer(),
  /** critical notices go through do-not-disturb (06 §3.7 D10) */
  severity: Type.Union([Type.Literal('normal'), Type.Literal('critical')]),
  /**
   * pops up outside the app (a desktop notification): decided when written from the person's
   * switches, do-not-disturb and bursts — the rest of a burst stays in the bell drawer
   */
  push: Type.Boolean(),
});
export type Notification = Static<typeof Notification>;

export const WsTicketRequest = Type.Object({ workspace_id: Uuid });
export const WsTicket = Type.Object({ ticket: Type.String(), expires_in: Type.Integer() });
export type WsTicket = Static<typeof WsTicket>;

/** One change pushed over the WebSocket (06 §3.7): an RLS-filtered row summary or a tombstone. */
export interface ChangeData {
  seq: number;
  entity: string;
  entity_id: string;
  op: 'upsert' | 'tombstone';
  rev: number;
  row: Record<string, unknown> | null;
  /** the AI colleague made it, for someone who asked */
  by_ai: boolean;
}

export type WsEnvelope =
  | { v: 1; op: 'change'; ts: string; data: ChangeData }
  | { v: 1; op: 'resync_required'; ts: string; data: { from: number } }
  /**
   * 任务列表（GET …/work）里有东西变了：只说是哪个项目的，空的是不在哪个项目里的，收到再读（docs/10 §17.16 第 21 条）。
   * 本人自己的任务和对话变了也推，那一半要先发过 `ai.watch` 才收得到；断线重连时自己重读一次
   */
  | { v: 1; op: 'work_updated'; ts: string; data: { project_id: string | null } }
  /** `seq`: changes after it follow; `head`: the latest there was, so those up to it are from before */
  | { v: 1; op: 'hello'; ts: string; data: { workspace_id: string; seq: number; head: number } };
