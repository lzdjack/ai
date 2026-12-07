// 单点登录 (docs/06 §10.1, M3p; 01 PC-企业管理后台-单点登录, PC-登录-单点登录): a workspace points a
// verified mail domain at its identity provider (OIDC or SAML). People type their work address, sign
// in at the company's page in the system browser, and the server hands the client a one-time code by
// `cloudcraft://sso?code=…`; the client trades it with the PKCE verifier it kept. Wire fields are
// snake_case.
import { Type, type Static } from 'typebox';
import { TokenPair } from './api-accounts.ts';

const Uuid = Type.String({ format: 'uuid' });
const Url = Type.String({ maxLength: 2000, pattern: '^https?://' });

export const SSO_PROTOCOLS = ['oidc', 'saml'] as const;
export type SsoProtocol = (typeof SSO_PROTOCOLS)[number];
const Protocol = Type.Union([Type.Literal('oidc'), Type.Literal('saml')]);

/** Minutes a sign-in started in the browser stays open (the copied link too). */
export const SSO_ATTEMPT_MINUTES = 10;

// ── /admin ──

export const SsoProvider = Type.Object({
  id: Uuid,
  name: Type.String(),
  protocol: Protocol,
  domain_id: Uuid,
  domain: Type.String(),
  /** the domain is verified: only then can it be tested and switched on */
  domain_verified: Type.Boolean(),
  enabled: Type.Boolean(),
  /** 必须用单点登录: addresses at the domain cannot sign in with a password; owners still can */
  enforced: Type.Boolean(),
  /** 第一次登录的人自动加入本空间 */
  auto_join: Type.Boolean(),
  /** null: the built-in member role */
  join_role_id: Type.Union([Uuid, Type.Null()]),
  /** null: no department yet (待分配) */
  join_org_unit_id: Type.Union([Uuid, Type.Null()]),
  oidc_issuer: Type.Union([Type.String(), Type.Null()]),
  oidc_client_id: Type.Union([Type.String(), Type.Null()]),
  /** a client secret is saved; never sent back */
  oidc_secret_saved: Type.Boolean(),
  saml_metadata_url: Type.Union([Type.String(), Type.Null()]),
  /** metadata was uploaded as a file instead of a URL */
  saml_metadata_uploaded: Type.Boolean(),
  /** what to give the identity provider: the OIDC redirect address, the SAML entity ID and ACS */
  callback_url: Type.String(),
  entity_id: Type.String(),
  acs_url: Type.String(),
  metadata_url: Type.String(),
  /** the last test sign-in that passed with the settings as saved; null when none or settings changed since */
  tested_at: Type.Union([Type.String(), Type.Null()]),
  tested_email: Type.Union([Type.String(), Type.Null()]),
  last_login_at: Type.Union([Type.String(), Type.Null()]),
  rev: Type.Integer(),
});
export type SsoProvider = Static<typeof SsoProvider>;

export const SsoProviderList = Type.Object({ items: Type.Array(SsoProvider) });
export type SsoProviderList = Static<typeof SsoProviderList>;

export const AddSsoProviderRequest = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 60 }),
    protocol: Protocol,
    domain_id: Uuid,
  },
  { additionalProperties: false },
);
export type AddSsoProviderRequest = Static<typeof AddSsoProviderRequest>;

/** The connection settings: what a test sign-in tries and what saving needs a passed test of. */
export const SsoConnection = Type.Object(
  {
    protocol: Type.Optional(Protocol),
    oidc_issuer: Type.Optional(Type.Union([Url, Type.Null()])),
    oidc_client_id: Type.Optional(Type.Union([Type.String({ maxLength: 500 }), Type.Null()])),
    /** a new secret; left out keeps the saved one */
    oidc_client_secret: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
    saml_metadata_url: Type.Optional(Type.Union([Url, Type.Null()])),
    /** uploaded metadata; null clears it */
    saml_metadata_xml: Type.Optional(
      Type.Union([Type.String({ maxLength: 200_000 }), Type.Null()]),
    ),
  },
  { additionalProperties: false },
);
export type SsoConnection = Static<typeof SsoConnection>;

export const UpdateSsoProviderRequest = Type.Object(
  {
    ...SsoConnection.properties,
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })),
    enabled: Type.Optional(Type.Boolean()),
    enforced: Type.Optional(Type.Boolean()),
    auto_join: Type.Optional(Type.Boolean()),
    join_role_id: Type.Optional(Type.Union([Uuid, Type.Null()])),
    join_org_unit_id: Type.Optional(Type.Union([Uuid, Type.Null()])),
    /** the test sign-in that passed with these settings; needed to switch on, or to change a switched-on one */
    test_id: Type.Optional(Uuid),
    rev: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false, minProperties: 2 },
);
export type UpdateSsoProviderRequest = Static<typeof UpdateSsoProviderRequest>;

export const SsoTestStart = Type.Object({
  test_id: Uuid,
  /** open in a new window: the identity provider's sign-in page */
  url: Type.String(),
});
export type SsoTestStart = Static<typeof SsoTestStart>;

export const SsoTestResult = Type.Object({
  test_id: Uuid,
  status: Type.Union([Type.Literal('pending'), Type.Literal('passed'), Type.Literal('failed')]),
  /** the address the identity provider answered with */
  email: Type.Union([Type.String(), Type.Null()]),
  /** why it failed: an sso.* code */
  error: Type.Union([Type.String(), Type.Null()]),
  finished_at: Type.Union([Type.String(), Type.Null()]),
});
export type SsoTestResult = Static<typeof SsoTestResult>;

// ── the client ──

/** web: the workbench opened in a browser; the sign-in comes back to its page in the same tab */
export const SsoClient = Type.Union([
  Type.Literal('desktop'),
  Type.Literal('mobile'),
  Type.Literal('web'),
]);
export type SsoClient = Static<typeof SsoClient>;

export const SsoStartRequest = Type.Object(
  {
    email: Type.String({ minLength: 3, maxLength: 320 }),
    client: SsoClient,
    /** base64url(SHA-256(verifier)); the verifier stays on the device until the trade */
    code_challenge: Type.String({ minLength: 43, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' }),
  },
  { additionalProperties: false },
);
export type SsoStartRequest = Static<typeof SsoStartRequest>;

export const SsoStart = Type.Object({
  /** the company's sign-in page; also the 「复制登录链接」 */
  url: Type.String(),
  provider_name: Type.String(),
  expires_at: Type.String(),
});
export type SsoStart = Static<typeof SsoStart>;

export const SsoExchangeRequest = Type.Object(
  {
    code: Type.String({ minLength: 20, maxLength: 200 }),
    code_verifier: Type.String({ minLength: 43, maxLength: 128, pattern: '^[A-Za-z0-9._~-]+$' }),
    device_id: Type.Optional(Type.String({ maxLength: 200 })),
  },
  { additionalProperties: false },
);
export type SsoExchangeRequest = Static<typeof SsoExchangeRequest>;

export const SsoSignIn = Type.Object({
  tokens: TokenPair,
  /** the workspace whose sign-in this was: the client opens it */
  workspace_id: Type.String(),
});
export type SsoSignIn = Static<typeof SsoSignIn>;

/** where the web client's page gets the sign-in back: `<page>/#sso_code=…` or `#sso_error=…[&email=…]` */
export const SSO_WEB_CODE = 'sso_code';
export const SSO_WEB_ERROR = 'sso_error';

/** `cloudcraft://sso?code=…` back from the browser, or `?error=…` when the company's sign-in did not finish */
export const SSO_LINK_HOST = 'sso';
