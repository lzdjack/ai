// 单点登录 (docs/06 §10.1, M3p; 02 「单点登录」; designs PC-企业管理后台-单点登录(-SAML), PC-登录-单点登录):
// a workspace points one of its verified mail domains at its identity provider, OIDC or SAML.
// - Sign-in: the client sends the work address and a PKCE challenge; we answer with the company's
//   sign-in page, which the client opens in the system browser. The provider comes back to
//   /sso/<slug>/callback (OIDC) or /sso/<slug>/acs (SAML); we check the answer, find or make the
//   account, let the person into the workspace, and hand the browser a one-time code for
//   `cloudcraft://sso?code=…`. Only the client holding the PKCE verifier can trade it for tokens, so a
//   sign-in link sent to someone else gives the sender nothing.
// - The address the provider answers with must be at the provider's domain. Known by the outside
//   identity (user_auth_methods) once linked; the first time, an account with the address is linked,
//   or one is made when the provider lets newcomers in.
// - Admins test the settings as typed, in a new window, before switching on or changing a switched-on
//   provider: the test checks the answer and the address, and creates nobody.
// Calls to the identity provider (discovery, the token request, metadata) happen outside any write
// transaction, through the outbound guard.
import crypto from 'node:crypto';
import {
  SSO_ATTEMPT_MINUTES,
  type AddSsoProviderRequest,
  type SsoClient,
  type SsoSignIn,
  type SsoConnection,
  type SsoProvider,
  type SsoProviderList,
  type SsoStart,
  type SsoStartRequest,
  type SsoTestResult,
  type SsoTestStart,
  type UpdateSsoProviderRequest,
} from '@cloudcraft/core-protocol';
import { SAML, ValidateInResponseTo, generateServiceProviderMetadata } from '@node-saml/node-saml';
import { DOMParser } from '@xmldom/xmldom';
import { and, eq, isNull, sql } from 'drizzle-orm';
import * as oidc from 'openid-client';
import { fetch as ufetch } from 'undici';
import { dbNow, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import {
  orgUnitMembers,
  orgUnits,
  roleBindings,
  roles,
  ssoLoginAttempts,
  userAuthMethods,
  users,
  workspaceDomains,
  workspaceMembers,
  workspaceSsoProviders,
  workspaces,
} from '../db/schema/index.ts';
import { insertRow, recordEvent, recordWritten, softDelete, updateRow } from '../db/write.ts';
import { admitBySso, lookupProvider, type SsoProviderRow } from '../repo/sso-repo.ts';
import { issueTokens, limit, type AccountSettings } from './account-service.ts';
import { asAdmin } from './admin-service.ts';
import { normEmail, randomToken, sha256 } from './auth-crypto.ts';
import { publish } from './changes.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { outboundDispatcher, urlAllowed } from './outbound.ts';
import { openSecret, sealSecret } from './secrets.ts';

export interface SsoSettings {
  accounts: AccountSettings;
  masterKey: Buffer;
}

/** a test that passed counts for an hour: long enough to finish the form, not to forget what was tried */
const TEST_VALID_MINUTES = 60;
const FETCH_TIMEOUT_MS = 10_000;
const METADATA_MAX_BYTES = 1_000_000;
const CLOCK_SKEW_MS = 3 * 60_000;
const MD = 'urn:oasis:names:tc:SAML:2.0:metadata';
const DS = 'http://www.w3.org/2000/09/xmldsig#';
const REDIRECT_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';

type ProviderRow = typeof workspaceSsoProviders.$inferSelect;

/** the connection settings, with the secret in clear: what a test tries and the hash a save checks */
interface Connection {
  protocol: 'oidc' | 'saml';
  oidcIssuer: string | null;
  oidcClientId: string | null;
  oidcSecret: string | null;
  samlMetadataUrl: string | null;
  samlMetadataXml: string | null;
}

const domainOf = (email: string) => email.split('@')[1] ?? '';

/** the addresses the identity provider is given; all under the deployment's public address */
export function addressesOf(s: AccountSettings, slug: string) {
  const base = `${s.publicUrl.replace(/\/+$/, '')}/sso/${slug}`;
  return {
    callback: `${base}/callback`,
    entityId: base,
    acs: `${base}/acs`,
    metadata: `${base}/metadata`,
  };
}

function hashOf(c: Connection): string {
  const parts =
    c.protocol === 'oidc'
      ? ['oidc', c.oidcIssuer, c.oidcClientId, c.oidcSecret ? sha256(c.oidcSecret) : null]
      : [
          'saml',
          c.samlMetadataXml ? null : c.samlMetadataUrl,
          c.samlMetadataXml ? sha256(c.samlMetadataXml) : null,
        ];
  return sha256(JSON.stringify(parts));
}

function secretOf(ss: SsoSettings, r: { ciphertext: string | null; wrappedDek: string | null }) {
  if (!r.ciphertext || !r.wrappedDek) return null;
  return String(
    openSecret(ss.masterKey, { ciphertext: r.ciphertext, wrappedDek: r.wrappedDek }).secret,
  );
}

function savedConnection(ss: SsoSettings, p: ProviderRow | SsoProviderRow): Connection {
  const snake = 'workspace_id' in p;
  const r = p as Record<string, unknown>;
  const get = (camel: string, sn: string) => (snake ? r[sn] : r[camel]) as string | null;
  return {
    protocol: p.protocol as 'oidc' | 'saml',
    oidcIssuer: get('oidcIssuer', 'oidc_issuer'),
    oidcClientId: get('oidcClientId', 'oidc_client_id'),
    oidcSecret: secretOf(ss, {
      ciphertext: get('oidcSecretCiphertext', 'oidc_secret_ciphertext'),
      wrappedDek: get('oidcSecretWrappedDek', 'oidc_secret_wrapped_dek'),
    }),
    samlMetadataUrl: get('samlMetadataUrl', 'saml_metadata_url'),
    samlMetadataXml: get('samlMetadataXml', 'saml_metadata_xml'),
  };
}

/** the saved settings with what the form changed laid over them */
function withChanges(base: Connection, c: SsoConnection): Connection {
  return {
    protocol: c.protocol ?? base.protocol,
    oidcIssuer: c.oidc_issuer !== undefined ? c.oidc_issuer : base.oidcIssuer,
    oidcClientId: c.oidc_client_id !== undefined ? c.oidc_client_id : base.oidcClientId,
    oidcSecret: c.oidc_client_secret ?? base.oidcSecret,
    samlMetadataUrl: c.saml_metadata_url !== undefined ? c.saml_metadata_url : base.samlMetadataUrl,
    samlMetadataXml: c.saml_metadata_xml !== undefined ? c.saml_metadata_xml : base.samlMetadataXml,
  };
}

function complete(c: Connection): boolean {
  return c.protocol === 'oidc'
    ? !!c.oidcIssuer && !!c.oidcClientId
    : !!c.samlMetadataXml || !!c.samlMetadataUrl;
}

// ── calls to the identity provider ──

/** every call to the identity provider, discovered addresses too: judged by the outbound guard */
async function guarded(url: string, init: object = {}) {
  if (!urlAllowed(url)) throw new Error(`address refused: ${new URL(url).host}`);
  return ufetch(url, {
    ...init,
    dispatcher: outboundDispatcher,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  } as never);
}
const guardedFetch = ((url: string, init: object) =>
  guarded(url, init)) as unknown as oidc.CustomFetch;

function insecureOk(s: AccountSettings, url: string) {
  return url.startsWith('http:') && !!s.ssoAllowHttp;
}

async function oidcConfig(s: AccountSettings, c: Connection): Promise<oidc.Configuration> {
  try {
    return await oidc.discovery(
      new URL(c.oidcIssuer!),
      c.oidcClientId!,
      c.oidcSecret ?? undefined,
      c.oidcSecret ? undefined : oidc.None(),
      {
        [oidc.customFetch]: guardedFetch,
        execute: insecureOk(s, c.oidcIssuer!) ? [oidc.allowInsecureRequests] : [],
        timeout: FETCH_TIMEOUT_MS / 1000,
      },
    );
  } catch (e) {
    throw new ApiFailure(502, 'sso.provider_unreachable', { reason: String((e as Error).message) });
  }
}

interface IdpInfo {
  entityId: string;
  entryPoint: string;
  certs: string[];
}

async function metadataXml(s: AccountSettings, c: Connection): Promise<string> {
  if (c.samlMetadataXml) return c.samlMetadataXml;
  const url = c.samlMetadataUrl!;
  if (url.startsWith('http:') && !insecureOk(s, url))
    throw new ApiFailure(400, 'sso.https_required');
  try {
    const r = await guarded(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const text = await r.text();
    if (text.length > METADATA_MAX_BYTES) throw new Error('too large');
    return text;
  } catch (e) {
    throw new ApiFailure(502, 'sso.provider_unreachable', { reason: String((e as Error).message) });
  }
}

/** the identity provider's entity ID, sign-in address (HTTP-Redirect) and signing certificates */
export function parseIdpMetadata(xml: string): IdpInfo {
  const bad = () => new ApiFailure(400, 'sso.metadata_invalid');
  let doc: Document;
  try {
    doc = new DOMParser({
      errorHandler: {
        warning: () => {},
        error: (m) => {
          throw new Error(m);
        },
        fatalError: (m) => {
          throw new Error(m);
        },
      },
    }).parseFromString(xml, 'text/xml') as unknown as Document;
  } catch {
    throw bad();
  }
  const ed = doc.getElementsByTagNameNS(MD, 'EntityDescriptor')[0];
  const idp = ed?.getElementsByTagNameNS(MD, 'IDPSSODescriptor')[0];
  if (!ed || !idp) throw bad();
  const sso = Array.from(idp.getElementsByTagNameNS(MD, 'SingleSignOnService')).find(
    (e) => e.getAttribute('Binding') === REDIRECT_BINDING,
  );
  const certs = Array.from(idp.getElementsByTagNameNS(MD, 'KeyDescriptor'))
    .filter((k) => !k.getAttribute('use') || k.getAttribute('use') === 'signing')
    .flatMap((k) => Array.from(k.getElementsByTagNameNS(DS, 'X509Certificate')))
    .map((x) => (x.textContent ?? '').replace(/\s+/g, ''))
    .filter(Boolean);
  const entityId = ed.getAttribute('entityID') ?? '';
  const entryPoint = sso?.getAttribute('Location') ?? '';
  if (!entityId || !/^https?:\/\//.test(entryPoint) || certs.length === 0) throw bad();
  return { entityId, entryPoint, certs };
}

/**
 * One SAML exchange. The request id lives in the attempt row and is taken once when the answer comes,
 * so an answer is accepted only for the sign-in it was asked for, and only once, whichever process
 * gets it.
 */
function samlOf(
  db: Db,
  s: AccountSettings,
  slug: string,
  idp: IdpInfo,
  o: { requestId?: string; attemptId?: string },
): SAML {
  const a = addressesOf(s, slug);
  return new SAML({
    entryPoint: idp.entryPoint,
    idpCert: idp.certs,
    idpIssuer: idp.entityId,
    issuer: a.entityId,
    audience: a.entityId,
    callbackUrl: a.acs,
    identifierFormat: null,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    acceptedClockSkewMs: CLOCK_SKEW_MS,
    validateInResponseTo: ValidateInResponseTo.always,
    generateUniqueId: () => o.requestId ?? `_${crypto.randomBytes(20).toString('hex')}`,
    // the library reads the value as when the request was made: the attempt's own time
    cacheProvider: {
      // the id is written with the attempt; nothing to keep here
      saveAsync: async (key, value) => ({ value, createdAt: Date.now(), key }) as never,
      getAsync: async (key) => {
        if (!o.attemptId) return null;
        const [r] = await db.orm
          .select({ at: ssoLoginAttempts.createdAt })
          .from(ssoLoginAttempts)
          .where(
            and(eq(ssoLoginAttempts.id, o.attemptId), eq(ssoLoginAttempts.samlRequestId, key)),
          );
        return r ? r.at.toISOString() : null;
      },
      removeAsync: async (key) => {
        if (o.attemptId && key)
          await db.orm
            .update(ssoLoginAttempts)
            .set({ samlRequestId: null })
            .where(
              and(eq(ssoLoginAttempts.id, o.attemptId), eq(ssoLoginAttempts.samlRequestId, key)),
            );
        return key;
      },
      consumeAsync: async (key) => {
        if (!o.attemptId) return null;
        const r = await db.orm
          .update(ssoLoginAttempts)
          .set({ samlRequestId: null })
          .where(and(eq(ssoLoginAttempts.id, o.attemptId), eq(ssoLoginAttempts.samlRequestId, key)))
          .returning({ at: ssoLoginAttempts.createdAt });
        return r[0] ? r[0].at.toISOString() : null;
      },
    },
  });
}

/** SAML: this deployment's metadata for the identity provider (public, at /sso/<slug>/metadata) */
export async function spMetadata(db: Db, s: AccountSettings, slug: string): Promise<string> {
  const p = await lookupProvider(db.orm, { slug });
  if (!p || p.protocol !== 'saml') throw new ApiFailure(404, 'sso.not_found');
  const a = addressesOf(s, slug);
  return generateServiceProviderMetadata({
    issuer: a.entityId,
    callbackUrl: a.acs,
    identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    wantAssertionsSigned: true,
  });
}

// ── starting a sign-in or a test ──

interface Begin {
  kind: 'login' | 'test';
  workspaceId: string;
  providerId: string;
  slug: string;
  connection: Connection;
  client?: SsoClient;
  clientChallenge?: string;
  loginHint?: string;
  testerId?: string;
}

async function begin(
  db: Db,
  ss: SsoSettings,
  b: Begin,
): Promise<{ id: string; url: string; expiresAt: Date }> {
  const s = ss.accounts;
  const c = b.connection;
  const id = crypto.randomUUID();
  const state = randomToken(24);
  const row: typeof ssoLoginAttempts.$inferInsert = {
    id,
    workspaceId: b.workspaceId,
    providerId: b.providerId,
    kind: b.kind,
    client: b.client ?? null,
    stateHash: sha256(state),
    clientChallenge: b.clientChallenge ?? null,
    testerId: b.testerId ?? null,
    expiresAt: sql`now() + make_interval(mins => ${SSO_ATTEMPT_MINUTES})` as never,
  };
  if (b.kind === 'test') {
    const sealed = sealSecret(ss.masterKey, { connection: c });
    row.draftCiphertext = sealed.ciphertext;
    row.draftWrappedDek = sealed.wrappedDek;
    row.draftHash = hashOf(c);
  }
  let url: string;
  if (c.protocol === 'oidc') {
    if (c.oidcIssuer!.startsWith('http:') && !insecureOk(s, c.oidcIssuer!))
      throw new ApiFailure(400, 'sso.https_required');
    const config = await oidcConfig(s, c);
    const verifier = oidc.randomPKCECodeVerifier();
    const nonce = oidc.randomNonce();
    row.codeVerifier = verifier;
    row.nonce = nonce;
    url = oidc
      .buildAuthorizationUrl(config, {
        redirect_uri: addressesOf(s, b.slug).callback,
        scope: 'openid email profile',
        response_type: 'code',
        state,
        nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        ...(b.loginHint ? { login_hint: b.loginHint } : {}),
      })
      .toString();
  } else {
    const idp = parseIdpMetadata(await metadataXml(s, c));
    const requestId = `_${crypto.randomBytes(20).toString('hex')}`;
    row.samlRequestId = requestId;
    url = await samlOf(db, s, b.slug, idp, { requestId }).getAuthorizeUrlAsync(
      state,
      undefined,
      {},
    );
  }
  const [r] = await db.orm.insert(ssoLoginAttempts).values(row).returning();
  return { id, url, expiresAt: r!.expiresAt };
}

/** the client's 「用单点登录」: the company's sign-in page for the domain of the address */
export async function startSso(
  db: Db,
  ss: SsoSettings,
  req: SsoStartRequest,
  ip: string,
): Promise<SsoStart> {
  const email = normEmail(req.email);
  const domain = domainOf(email);
  await limit(db, ss.accounts, 'sso_start', [`ip:${ip}`, `email:${email}`]);
  const p = domain ? await lookupProvider(db.orm, { domain }) : null;
  if (!p) throw new ApiFailure(404, 'sso.not_enabled', { domain });
  const started = await begin(db, ss, {
    kind: 'login',
    workspaceId: p.workspace_id,
    providerId: p.id,
    slug: p.slug,
    connection: savedConnection(ss, p),
    client: req.client,
    clientChallenge: req.code_challenge,
    loginHint: email,
  });
  return { url: started.url, provider_name: p.name, expires_at: started.expiresAt.toISOString() };
}

// ── the identity provider comes back ──

export type SsoOutcome =
  | { kind: 'login'; client: SsoClient; code: string }
  | { kind: 'test'; email: string }
  | { kind: 'failed'; test: boolean; client: SsoClient | null; error: string; email?: string };

type Attempt = typeof ssoLoginAttempts.$inferSelect;

async function attemptOf(
  db: Db,
  slug: string,
  state: string | null,
): Promise<{ a: Attempt; p: SsoProviderRow } | null> {
  if (!state || state.length > 200) return null;
  const [a] = await db.orm
    .select()
    .from(ssoLoginAttempts)
    .where(
      and(
        eq(ssoLoginAttempts.stateHash, sha256(state)),
        eq(ssoLoginAttempts.status, 'pending'),
        sql`${ssoLoginAttempts.expiresAt} > now()`,
      ),
    );
  if (!a) return null;
  const p = await lookupProvider(db.orm, { slug });
  if (!p || p.id !== a.providerId) return null;
  return { a, p };
}

function connectionFor(ss: SsoSettings, a: Attempt, p: SsoProviderRow): Connection {
  if (a.kind === 'test' && a.draftCiphertext && a.draftWrappedDek)
    return openSecret(ss.masterKey, {
      ciphertext: a.draftCiphertext,
      wrappedDek: a.draftWrappedDek,
    }).connection as Connection;
  return savedConnection(ss, p);
}

async function fail(db: Db, a: Attempt, error: string, email?: string): Promise<SsoOutcome> {
  await db.orm
    .update(ssoLoginAttempts)
    .set({ status: 'failed', error, email: email ?? null, finishedAt: sql`now()` })
    .where(and(eq(ssoLoginAttempts.id, a.id), eq(ssoLoginAttempts.status, 'pending')));
  return {
    kind: 'failed',
    test: a.kind === 'test',
    client: (a.client as SsoClient | null) ?? null,
    error,
    ...(email ? { email } : {}),
  };
}

const expired: SsoOutcome = {
  kind: 'failed',
  test: false,
  client: null,
  error: 'sso.attempt_expired',
};

/** OIDC: GET /sso/<slug>/callback?code&state (or ?error&state) */
export async function finishOidc(
  db: Db,
  ss: SsoSettings,
  slug: string,
  query: string,
): Promise<SsoOutcome> {
  const s = ss.accounts;
  const params = new URLSearchParams(query);
  const found = await attemptOf(db, slug, params.get('state'));
  if (!found) return expired;
  const { a, p } = found;
  if (params.get('error'))
    return fail(
      db,
      a,
      params.get('error') === 'access_denied' ? 'sso.denied' : 'sso.provider_error',
    );
  const c = connectionFor(ss, a, p);
  let claims: oidc.IDToken | undefined;
  try {
    const config = await oidcConfig(s, c);
    const tokens = await oidc.authorizationCodeGrant(
      config,
      new URL(`${addressesOf(s, slug).callback}?${query}`),
      {
        pkceCodeVerifier: a.codeVerifier!,
        expectedState: params.get('state')!,
        expectedNonce: a.nonce!,
        idTokenExpected: true,
      },
    );
    claims = tokens.claims();
  } catch (e) {
    return fail(db, a, e instanceof ApiFailure ? e.code : 'sso.answer_invalid');
  }
  const email = typeof claims?.email === 'string' ? normEmail(claims.email) : '';
  if (!email || !claims?.sub) return fail(db, a, 'sso.no_email');
  if (claims.email_verified === false) return fail(db, a, 'sso.email_unverified', email);
  const name = typeof claims.name === 'string' ? claims.name : null;
  return finish(db, ss, a, p, { subject: claims.sub, email, name });
}

/** SAML: POST /sso/<slug>/acs with SAMLResponse and RelayState */
export async function finishSaml(
  db: Db,
  ss: SsoSettings,
  slug: string,
  body: Record<string, string>,
): Promise<SsoOutcome> {
  const s = ss.accounts;
  const found = await attemptOf(db, slug, body.RelayState ?? null);
  if (!found) return expired;
  const { a, p } = found;
  const c = connectionFor(ss, a, p);
  let profile: Awaited<ReturnType<SAML['validatePostResponseAsync']>>['profile'];
  try {
    const idp = parseIdpMetadata(await metadataXml(s, c));
    ({ profile } = await samlOf(db, s, slug, idp, { attemptId: a.id }).validatePostResponseAsync({
      SAMLResponse: body.SAMLResponse ?? '',
    }));
  } catch (e) {
    const status = (e as { statusXml?: string }).statusXml ?? '';
    if (/AuthnFailed|RequestDenied/.test(status)) return fail(db, a, 'sso.denied');
    return fail(db, a, e instanceof ApiFailure ? e.code : 'sso.answer_invalid');
  }
  if (!profile) return fail(db, a, 'sso.answer_invalid');
  const emailFormat = /emailAddress$/.test(profile.nameIDFormat ?? '');
  const raw =
    profile.email ??
    profile.mail ??
    profile['urn:oid:0.9.2342.19200300.100.1.3'] ??
    (emailFormat ? profile.nameID : undefined);
  const email = typeof raw === 'string' ? normEmail(raw) : '';
  if (!email) return fail(db, a, 'sso.no_email');
  // a transient id changes every sign-in: the address is then the stable one
  const subject = /transient$/.test(profile.nameIDFormat ?? '') ? email : profile.nameID;
  const name =
    typeof (profile as Record<string, unknown>).displayName === 'string'
      ? ((profile as Record<string, unknown>).displayName as string)
      : null;
  return finish(db, ss, a, p, { subject, email, name });
}

interface Identity {
  subject: string;
  email: string;
  name: string | null;
}

async function finish(
  db: Db,
  ss: SsoSettings,
  a: Attempt,
  p: SsoProviderRow,
  who: Identity,
): Promise<SsoOutcome> {
  if (domainOf(who.email) !== p.domain) return fail(db, a, 'sso.wrong_domain', who.email);
  if (a.kind === 'test') {
    const r = await db.orm
      .update(ssoLoginAttempts)
      .set({ status: 'passed', email: who.email, finishedAt: sql`now()` })
      .where(and(eq(ssoLoginAttempts.id, a.id), eq(ssoLoginAttempts.status, 'pending')))
      .returning({ id: ssoLoginAttempts.id });
    return r.length ? { kind: 'test', email: who.email } : expired;
  }
  if (!p.enabled) return fail(db, a, 'sso.not_enabled');
  const code = randomToken(32);
  const outcome = await db.orm.transaction(async (tx) => {
    const [method] = await tx
      .select()
      .from(userAuthMethods)
      .where(
        and(
          eq(userAuthMethods.provider, p.protocol),
          eq(userAuthMethods.tenantKey, p.id),
          eq(userAuthMethods.subject, who.subject),
        ),
      );
    let [user] = method
      ? await tx.select().from(users).where(eq(users.id, method.userId))
      : await tx
          .select()
          .from(users)
          .where(sql`lower(${users.email}) = ${who.email}`);
    if (user && user.status !== 'active') return 'sso.account_disabled';
    let created = false;
    if (!user) {
      if (!p.auto_join) return 'sso.not_member';
      [user] = await tx
        .insert(users)
        .values({
          email: who.email,
          displayName: who.name?.trim() || who.email.split('@')[0]!,
          emailVerifiedAt: sql`now()`,
        })
        .onConflictDoNothing()
        .returning();
      if (!user) return 'sso.answer_invalid';
      created = true;
    }
    if (!method)
      await tx
        .insert(userAuthMethods)
        .values({ userId: user.id, provider: p.protocol, tenantKey: p.id, subject: who.subject })
        .onConflictDoNothing();
    const admitted = await admitBySso(tx, p.id, user.id);
    if (admitted === 'outside' && created) return 'sso.not_member';
    if (admitted === 'joined')
      await recordAdmitted(
        tx,
        { workspaceId: p.workspace_id, actorUserId: user.id, clientSource: 'api' },
        user.id,
        p,
      );
    const r = await tx
      .update(ssoLoginAttempts)
      .set({
        status: 'passed',
        userId: user.id,
        email: who.email,
        codeHash: sha256(code),
        finishedAt: sql`now()`,
      })
      .where(and(eq(ssoLoginAttempts.id, a.id), eq(ssoLoginAttempts.status, 'pending')))
      .returning({ id: ssoLoginAttempts.id });
    return r.length ? 'ok' : 'sso.attempt_expired';
  });
  if (outcome !== 'ok') return fail(db, a, outcome, who.email);
  return { kind: 'login', client: (a.client as SsoClient) ?? 'desktop', code };
}

/** the rows a first sign-in wrote (membership, role, department), for the record and /admin */
async function recordAdmitted(tx: Tx, ctx: ActorCtx, userId: string, p: SsoProviderRow) {
  const [member] = await tx
    .select()
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, userId));
  await recordWritten(tx, ctx, workspaceMembers, member!);
  for (const b of await tx
    .select()
    .from(roleBindings)
    .where(and(eq(roleBindings.userId, userId), sql`${roleBindings.createdAt} = now()`)))
    await recordWritten(tx, ctx, roleBindings, b);
  for (const m of await tx
    .select()
    .from(orgUnitMembers)
    .where(and(eq(orgUnitMembers.userId, userId), sql`${orgUnitMembers.createdAt} = now()`)))
    await recordWritten(tx, ctx, orgUnitMembers, m);
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: 'create',
    entityType: 'workspace_members',
    entityId: userId,
    display: p.name,
    after: { joined_by: 'sso', provider_id: p.id, user_id: userId },
  });
  const [me] = await tx.select().from(users).where(eq(users.id, userId));
  await publish(tx, ctx, {
    entity: 'member',
    entityId: userId,
    op: 'upsert',
    rev: member!.rev,
    row: { user_id: userId, display_name: me!.displayName },
  });
}

/** the client trades the code from `cloudcraft://sso?code=…` and its PKCE verifier for tokens; once */
export async function exchangeSso(
  db: Db,
  ss: SsoSettings,
  req: { code: string; code_verifier: string; device_id?: string },
  ip: string,
): Promise<SsoSignIn> {
  await limit(db, ss.accounts, 'sso_exchange', [`ip:${ip}`]);
  const [a] = await db.orm
    .update(ssoLoginAttempts)
    .set({ usedAt: sql`now()` })
    .where(
      and(
        eq(ssoLoginAttempts.codeHash, sha256(req.code)),
        eq(ssoLoginAttempts.kind, 'login'),
        eq(ssoLoginAttempts.status, 'passed'),
        isNull(ssoLoginAttempts.usedAt),
        sql`${ssoLoginAttempts.expiresAt} > now()`,
      ),
    )
    .returning();
  const challenge = crypto.createHash('sha256').update(req.code_verifier).digest('base64url');
  const same =
    !!a?.clientChallenge &&
    a.clientChallenge.length === challenge.length &&
    crypto.timingSafeEqual(Buffer.from(a.clientChallenge), Buffer.from(challenge));
  if (!a || !same || !a.userId) throw new ApiFailure(401, 'sso.code_invalid');
  const [u] = await db.orm.select().from(users).where(eq(users.id, a.userId));
  if (!u || u.status !== 'active') throw new ApiFailure(401, 'sso.code_invalid');
  return {
    tokens: await issueTokens(db, ss.accounts, a.userId, req.device_id),
    workspace_id: a.workspaceId,
  };
}

// ── /admin ──

async function providerRow(tx: Tx, id: string, lock = false): Promise<ProviderRow> {
  const q = tx
    .select()
    .from(workspaceSsoProviders)
    .where(and(eq(workspaceSsoProviders.id, id), isNull(workspaceSsoProviders.deletedAt)));
  const [r] = await (lock ? q.for('update') : q);
  if (!r) throw new ApiFailure(404, 'sso.not_found');
  return r;
}

async function toWire(tx: Tx, s: AccountSettings, rows: ProviderRow[]): Promise<SsoProvider[]> {
  const domains = new Map(
    (await tx.select().from(workspaceDomains)).map((d) => [d.id, d] as const),
  );
  return rows.map((r) => {
    const d = domains.get(r.domainId);
    const a = addressesOf(s, r.slug);
    const tested = !!r.testedHash && r.testedHash === hashOfRow(r);
    return {
      id: r.id,
      name: r.name,
      protocol: r.protocol as 'oidc' | 'saml',
      domain_id: r.domainId,
      domain: d?.domain ?? '',
      domain_verified: !!d && !d.deletedAt && d.status === 'verified',
      enabled: r.enabled,
      enforced: r.enforced,
      auto_join: r.autoJoin,
      join_role_id: r.joinRoleId,
      join_org_unit_id: r.joinOrgUnitId,
      oidc_issuer: r.oidcIssuer,
      oidc_client_id: r.oidcClientId,
      oidc_secret_saved: !!r.oidcSecretCiphertext,
      saml_metadata_url: r.samlMetadataUrl,
      saml_metadata_uploaded: !!r.samlMetadataXml,
      callback_url: a.callback,
      entity_id: a.entityId,
      acs_url: a.acs,
      metadata_url: a.metadata,
      tested_at: tested ? (r.testedAt?.toISOString() ?? null) : null,
      tested_email: tested ? r.testedEmail : null,
      last_login_at: r.lastLoginAt?.toISOString() ?? null,
      rev: r.rev,
    };
  });
}

/**
 * The hash of a row's settings without opening its secret: the secret's ciphertext stands for it.
 * Only compared with testedHash, which is written the same way (see hashForRow).
 */
function hashOfRow(r: ProviderRow): string {
  return hashForRow(r.protocol as 'oidc' | 'saml', {
    issuer: r.oidcIssuer,
    clientId: r.oidcClientId,
    secret: r.oidcSecretCiphertext,
    metadataUrl: r.samlMetadataUrl,
    metadataXml: r.samlMetadataXml,
  });
}
function hashForRow(
  protocol: 'oidc' | 'saml',
  v: {
    issuer: string | null;
    clientId: string | null;
    secret: string | null;
    metadataUrl: string | null;
    metadataXml: string | null;
  },
) {
  return sha256(
    JSON.stringify(
      protocol === 'oidc'
        ? ['oidc', v.issuer, v.clientId, v.secret]
        : [
            'saml',
            v.metadataXml ? null : v.metadataUrl,
            v.metadataXml ? sha256(v.metadataXml) : null,
          ],
    ),
  );
}

/** what the security audit keeps of a provider: the settings, never the secret or the metadata file */
const audited = (r: ProviderRow) => ({
  name: r.name,
  protocol: r.protocol,
  domain_id: r.domainId,
  enabled: r.enabled,
  enforced: r.enforced,
  auto_join: r.autoJoin,
  join_role_id: r.joinRoleId,
  join_org_unit_id: r.joinOrgUnitId,
  oidc_issuer: r.oidcIssuer,
  oidc_client_id: r.oidcClientId,
  oidc_secret_changed_at: r.oidcSecretCiphertext ? r.updatedAt.toISOString() : null,
  saml_metadata_url: r.samlMetadataUrl,
  saml_metadata_uploaded: !!r.samlMetadataXml,
});

export function listProviders(
  db: Db,
  s: AccountSettings,
  actorId: string,
  wsId: string,
): Promise<SsoProviderList> {
  return asAdmin(db, actorId, wsId, async (tx) => {
    const rows = await tx
      .select()
      .from(workspaceSsoProviders)
      .where(isNull(workspaceSsoProviders.deletedAt))
      .orderBy(workspaceSsoProviders.createdAt);
    return { items: await toWire(tx, s, rows) };
  });
}

const SLUG = 'abcdefghjkmnpqrstuvwxyz23456789';
const newSlug = () => Array.from(crypto.randomBytes(8), (b) => SLUG[b % SLUG.length]).join('');

export function addProvider(
  db: Db,
  s: AccountSettings,
  actorId: string,
  wsId: string,
  req: AddSsoProviderRequest,
): Promise<SsoProvider> {
  return asAdmin(db, actorId, wsId, async (tx, ctx) => {
    // a personal workspace has no colleagues to sign in
    const [w] = await tx
      .select({ kind: workspaces.kind })
      .from(workspaces)
      .where(eq(workspaces.id, wsId));
    if (w?.kind !== 'organization') throw new ApiFailure(403, 'sso.organization_only');
    const [d] = await tx
      .select({ id: workspaceDomains.id })
      .from(workspaceDomains)
      .where(and(eq(workspaceDomains.id, req.domain_id), isNull(workspaceDomains.deletedAt)));
    if (!d) throw new ApiFailure(400, 'sso.domain_invalid');
    try {
      const r = await insertRow(tx, ctx, workspaceSsoProviders, {
        name: req.name.trim(),
        protocol: req.protocol,
        domainId: req.domain_id,
        slug: newSlug(),
      });
      await recordEvent(tx, ctx, {
        category: 'security_audit',
        action: 'create',
        entityType: 'workspace_sso_providers',
        entityId: r.id,
        display: r.name,
        after: audited(r),
      });
      return (await toWire(tx, s, [r]))[0]!;
    } catch (e) {
      if (pgCode(e) === '23505') throw new ApiFailure(409, 'sso.domain_taken');
      throw e;
    }
  });
}

async function checkJoinTargets(tx: Tx, req: UpdateSsoProviderRequest) {
  if (req.join_role_id) {
    const [r] = await tx
      .select({ isOwner: roles.isOwner })
      .from(roles)
      .where(and(eq(roles.id, req.join_role_id), isNull(roles.deletedAt)));
    // nobody becomes an owner by signing in
    if (!r || r.isOwner) throw new ApiFailure(400, 'sso.join_role_invalid');
  }
  if (req.join_org_unit_id) {
    const [u] = await tx
      .select({ id: orgUnits.id })
      .from(orgUnits)
      .where(and(eq(orgUnits.id, req.join_org_unit_id), isNull(orgUnits.deletedAt)));
    if (!u) throw new ApiFailure(400, 'sso.join_org_unit_invalid');
  }
}

async function domainVerified(tx: Tx, domainId: string) {
  const [d] = await tx
    .select({ status: workspaceDomains.status })
    .from(workspaceDomains)
    .where(and(eq(workspaceDomains.id, domainId), isNull(workspaceDomains.deletedAt)));
  return d?.status === 'verified';
}

/**
 * Saves the form. Switching on, or changing the connection of a switched-on provider, needs the test
 * that passed with exactly these settings (test_id), unless the saved settings passed one already.
 */
export function updateProvider(
  db: Db,
  ss: SsoSettings,
  actorId: string,
  wsId: string,
  id: string,
  req: UpdateSsoProviderRequest,
): Promise<SsoProvider> {
  const s = ss.accounts;
  return asAdmin(db, actorId, wsId, async (tx, ctx) => {
    const before = await providerRow(tx, id, true);
    await checkJoinTargets(tx, req);
    const next = withChanges(savedConnection(ss, before), req);
    const nextHash = hashOf(next);
    const connectionChanged = nextHash !== hashOf(savedConnection(ss, before));
    const enabled = req.enabled ?? before.enabled;
    const patch: Partial<typeof workspaceSsoProviders.$inferInsert> = {};
    if (req.name !== undefined) patch.name = req.name.trim();
    if (req.protocol !== undefined) patch.protocol = req.protocol;
    if (req.oidc_issuer !== undefined) patch.oidcIssuer = req.oidc_issuer;
    if (req.oidc_client_id !== undefined) patch.oidcClientId = req.oidc_client_id;
    if (req.oidc_client_secret !== undefined) {
      const sealed = sealSecret(ss.masterKey, { secret: req.oidc_client_secret });
      patch.oidcSecretCiphertext = sealed.ciphertext;
      patch.oidcSecretWrappedDek = sealed.wrappedDek;
    }
    if (req.saml_metadata_url !== undefined) patch.samlMetadataUrl = req.saml_metadata_url;
    if (req.saml_metadata_xml !== undefined) {
      if (req.saml_metadata_xml) parseIdpMetadata(req.saml_metadata_xml);
      patch.samlMetadataXml = req.saml_metadata_xml;
    }
    if (req.enabled !== undefined) patch.enabled = req.enabled;
    if (req.enforced !== undefined) patch.enforced = req.enforced;
    if (req.auto_join !== undefined) patch.autoJoin = req.auto_join;
    if (req.join_role_id !== undefined) patch.joinRoleId = req.join_role_id;
    if (req.join_org_unit_id !== undefined) patch.joinOrgUnitId = req.join_org_unit_id;
    // the row as it will be, to hash its settings the way testedHash is kept
    const rowAfter = { ...before, ...patch } as ProviderRow;
    const testedBefore = !!before.testedHash && before.testedHash === hashOfRow(before);
    if (enabled) {
      if (!(await domainVerified(tx, before.domainId)))
        throw new ApiFailure(400, 'sso.domain_unverified');
      if (!complete(next)) throw new ApiFailure(400, 'sso.settings_incomplete');
      const needsTest = connectionChanged || !testedBefore;
      if (needsTest) {
        const t = req.test_id
          ? (
              await tx
                .select()
                .from(ssoLoginAttempts)
                .where(
                  and(
                    eq(ssoLoginAttempts.id, req.test_id),
                    eq(ssoLoginAttempts.kind, 'test'),
                    eq(ssoLoginAttempts.workspaceId, wsId),
                    eq(ssoLoginAttempts.providerId, id),
                    eq(ssoLoginAttempts.status, 'passed'),
                    sql`${ssoLoginAttempts.finishedAt} > now() - make_interval(mins => ${TEST_VALID_MINUTES})`,
                  ),
                )
            )[0]
          : undefined;
        if (!t || t.draftHash !== nextHash) throw new ApiFailure(409, 'sso.test_required');
        patch.testedHash = hashOfRow(rowAfter);
        patch.testedAt = t.finishedAt!;
        patch.testedEmail = t.email;
      }
    }
    // saved off after a passed test: switching on later needs no second one
    if (!enabled && req.test_id) {
      const [t] = await tx
        .select()
        .from(ssoLoginAttempts)
        .where(
          and(
            eq(ssoLoginAttempts.id, req.test_id),
            eq(ssoLoginAttempts.kind, 'test'),
            eq(ssoLoginAttempts.workspaceId, wsId),
            eq(ssoLoginAttempts.providerId, id),
            eq(ssoLoginAttempts.status, 'passed'),
          ),
        );
      if (t && t.draftHash === nextHash) {
        patch.testedHash = hashOfRow(rowAfter);
        patch.testedAt = t.finishedAt!;
        patch.testedEmail = t.email;
      }
    }
    const r = await updateRow(tx, ctx, workspaceSsoProviders, id, patch as never, {
      expectedRev: req.rev,
      revertMode: 'non_revertible',
    });
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'update',
      entityType: 'workspace_sso_providers',
      entityId: id,
      display: r.name,
      before: audited(before),
      after: audited(r),
    });
    return (await toWire(tx, s, [r]))[0]!;
  });
}

export function deleteProvider(
  db: Db,
  actorId: string,
  wsId: string,
  id: string,
  rev: number,
): Promise<void> {
  return asAdmin(db, actorId, wsId, async (tx, ctx) => {
    const before = await providerRow(tx, id, true);
    if (before.enabled) throw new ApiFailure(409, 'sso.disable_first');
    await softDelete(tx, ctx, workspaceSsoProviders, id, { expectedRev: rev });
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'soft_delete',
      entityType: 'workspace_sso_providers',
      entityId: id,
      display: before.name,
      before: audited(before),
    });
  });
}

/** 「测试登录」: the settings as typed, tried in a new window */
export async function startTest(
  db: Db,
  ss: SsoSettings,
  actorId: string,
  wsId: string,
  id: string,
  draft: SsoConnection,
): Promise<SsoTestStart> {
  const { row, connection } = await asAdmin(db, actorId, wsId, async (tx) => {
    const row = await providerRow(tx, id);
    if (!(await domainVerified(tx, row.domainId)))
      throw new ApiFailure(400, 'sso.domain_unverified');
    return { row, connection: withChanges(savedConnection(ss, row), draft) };
  });
  if (!complete(connection)) throw new ApiFailure(400, 'sso.settings_incomplete');
  if (connection.protocol === 'saml' && connection.samlMetadataXml)
    parseIdpMetadata(connection.samlMetadataXml);
  const t = await begin(db, ss, {
    kind: 'test',
    workspaceId: wsId,
    providerId: row.id,
    slug: row.slug,
    connection,
    testerId: actorId,
  });
  return { test_id: t.id, url: t.url };
}

export function testResult(
  db: Db,
  actorId: string,
  wsId: string,
  testId: string,
): Promise<SsoTestResult> {
  return asAdmin(db, actorId, wsId, async (tx) => {
    const [t] = await tx
      .select()
      .from(ssoLoginAttempts)
      .where(
        and(
          eq(ssoLoginAttempts.id, testId),
          eq(ssoLoginAttempts.kind, 'test'),
          eq(ssoLoginAttempts.workspaceId, wsId),
        ),
      );
    if (!t) throw new ApiFailure(404, 'sso.not_found');
    // written by the database's clock: compared with it
    const lapsed = t.status === 'pending' && t.expiresAt.getTime() <= (await dbNow(tx)).getTime();
    return {
      test_id: t.id,
      status: lapsed ? 'failed' : (t.status as SsoTestResult['status']),
      email: t.email,
      error: lapsed ? 'sso.attempt_expired' : t.error,
      finished_at: t.finishedAt?.toISOString() ?? null,
    };
  });
}
