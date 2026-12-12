// 单点登录 (docs/06 §10.1, M3p): an organization workspace points a verified mail domain at its
// identity provider. The provider is the simulated one (sim/src/sso), in a process of its own, reached
// through the same discovery, redirects, token trade and signature checks as a real one: only the
// addresses differ. What is checked: a provider is switched on only after a test sign-in passes with
// the settings as they are, and the test lets nobody in; the first sign-in of a new person makes the
// account and puts it in the workspace; later ones find it by the outside identity; the code the
// browser hands the client works once and only with the client's verifier; 「必须用单点登录」 refuses
// the password for the domain but not for an owner, and switching the provider off brings the
// password back; a SAML answer is taken once; one workspace never sees another's provider.
import { type ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  roleBindings,
  roles,
  userAuthMethods,
  users,
  workspaceDomains,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { hashPassword, signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

// the simulated provider's one client (sim/src/sso SIM_OIDC_CLIENT / SIM_OIDC_SECRET)
const CLIENT = 'cloudcraft';
const SECRET = 'sim-oidc-secret';

let t: TestDb;
let db: Db;
let su: pg.Client;
let sim: ChildProcess;
let simUrl = '';
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts({ ssoAllowHttp: true });
const domainIds: Record<string, string> = {};

type Provider = {
  id: string;
  slug?: string;
  enabled: boolean;
  rev: number;
  callback_url: string;
  acs_url: string;
  metadata_url: string;
};
type Res = {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, unknown>;
  text: string;
};

function startSim() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-sso-'));
  sim = spawn(process.execPath, ['--import', 'tsx', path.resolve('sim/src/main.ts')], {
    env: {
      ...process.env,
      CC_DATA_DIR: dataDir,
      CC_SIM_PORT: '0',
      CC_SIM_ENV_PORT: '0',
      CC_SIM_PROD_PORT: '0',
      CC_SIM_DNS_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  return new Promise<string>((resolve, reject) => {
    sim.once('exit', (code) => reject(new Error(`sim exited: ${code}`)));
    sim.stdout!.on('data', (d: Buffer) => {
      out += d.toString();
      const url = /(http:\/\/127\.0\.0\.1:\d+)/.exec(out);
      if (url && /模拟 DNS/.test(out)) resolve(url[1]!);
    });
  });
}

async function call(
  method: string,
  url: string,
  payload?: unknown,
  headers: Record<string, string> = {},
): Promise<Res> {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers,
  });
  let body: Record<string, unknown> = {};
  try {
    body = res.body ? (res.json() as Record<string, unknown>) : {};
  } catch {
    /* a page */
  }
  return { status: res.statusCode, body, headers: res.headers, text: res.body };
}

/** a signed-in /admin of a user in a workspace */
async function admin(userId: string, wsId: string) {
  const h = await call('POST', `/v1/workspaces/${wsId}/admin-handoff`, undefined, {
    authorization: `Bearer ${signAccessToken(settings, userId)}`,
  });
  const res = await server.inject({
    method: 'POST',
    url: '/v1/auth/admin-handoff/exchange',
    payload: { token: h.body.token as string },
  });
  const cookie = `cc_admin=${/cc_admin=([^;]+)/.exec(res.headers['set-cookie'] as string)![1]}`;
  const csrf = (res.json() as { csrf_token: string }).csrf_token;
  return (method: string, url: string, payload?: unknown) =>
    call(method, `/admin/api${url}`, payload, { cookie, 'x-csrf-token': csrf });
}

async function verifiedDomain(s: Space, domain: string) {
  const d = await withWorkspaceTx(db, { userId: s.userId, workspaceId: s.workspaceId }, (tx, ctx) =>
    insertRow(tx, ctx, workspaceDomains, {
      domain,
      status: 'verified',
      token: crypto.randomBytes(12).toString('hex'),
      verifiedAt: new Date(),
    }),
  );
  domainIds[domain] = d.id;
}

const pkce = () => {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
};

/** at the simulated provider's page: sign in as `email`, or refuse; where the browser is sent next */
async function atProvider(
  url: string,
  email: string,
  o: { deny?: boolean; unverified?: boolean } = {},
) {
  const u = new URL(url);
  const form = new URLSearchParams(u.searchParams);
  form.set('email', email);
  form.set('decision', o.deny ? 'deny' : 'allow');
  if (!o.unverified) form.set('verified', '1');
  const res = await fetch(`${u.origin}${u.pathname}`, {
    method: 'POST',
    body: form,
    redirect: 'manual',
  });
  return res;
}

/** the browser comes back to this server: the page (or the phone's redirect) it is shown */
async function backHere(res: Response): Promise<Res> {
  if (res.status === 302) {
    const to = new URL(res.headers.get('location')!);
    expect(to.origin).toBe(settings.publicUrl);
    return call('GET', `${to.pathname}${to.search}`);
  }
  // SAML: the provider's page posts the answer to the ACS
  const html = await res.text();
  const field = (n: string) => new RegExp(`name="${n}" value="([^"]*)"`).exec(html)?.[1] ?? '';
  const acs = /action="([^"]+)"/.exec(html)?.[1];
  if (!acs) throw new Error(`the provider gave no page to come back with: ${res.status} ${html}`);
  const form = new URLSearchParams({
    SAMLResponse: field('SAMLResponse'),
    RelayState: field('RelayState'),
  });
  return call('POST', new URL(acs).pathname, form.toString(), {
    'content-type': 'application/x-www-form-urlencoded',
  });
}

const codeOf = (page: Res) => {
  const link = page.status === 302 ? String(page.headers.location) : page.text;
  return /(?:cloudcraft:\/\/sso\?code=|#sso_code=)([A-Za-z0-9_-]+)/.exec(link)?.[1] ?? null;
};
const errorOf = (page: Res) =>
  /cloudcraft:\/\/sso\?error=([a-z_.]+)/.exec(String(page.headers.location ?? page.text))?.[1] ??
  null;

/** the whole sign-in from the client: start, the provider's page, back here, the trade */
async function signIn(
  email: string,
  o: { client?: 'desktop' | 'mobile' | 'web'; deny?: boolean } = {},
) {
  const p = pkce();
  const start = await call('POST', '/v1/auth/sso/start', {
    email,
    client: o.client ?? 'desktop',
    code_challenge: p.challenge,
  });
  if (start.status !== 200)
    return { start, page: null, code: null, tokens: null, verifier: p.verifier };
  const page = await backHere(await atProvider(start.body.url as string, email, o));
  const code = codeOf(page);
  const tokens = code
    ? await call('POST', '/v1/auth/sso/exchange', { code, code_verifier: p.verifier })
    : null;
  return { start, page, code, tokens, verifier: p.verifier };
}

/** 测试登录 from /admin: the provider's page as `email`, then what the admin's poll says */
async function testSignIn(
  a: Awaited<ReturnType<typeof admin>>,
  id: string,
  email: string,
  draft: object = {},
) {
  const t0 = await a('POST', `/sso/${id}/test`, draft);
  expect(t0.status).toBe(200);
  const page = await backHere(await atProvider(t0.body.url as string, email));
  const r = await a('GET', `/sso/tests/${t0.body.test_id}`);
  return { id: t0.body.test_id as string, page, result: r.body };
}

const memberOf = async (userId: string, wsId: string) =>
  (
    await su.query(
      'select 1 from workspace_members where user_id = $1 and workspace_id = $2 and deleted_at is null',
      [userId, wsId],
    )
  ).rowCount === 1;

beforeAll(async () => {
  simUrl = await startSim();
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'sso-a');
  B = await seedSpace(db, 'sso-b');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(new Map() as never),
  });
  await verifiedDomain(A, 'acme.test');
  await verifiedDomain(B, 'beta.test');
});
afterAll(async () => {
  sim?.kill();
  await su?.end();
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('单点登录（M3p，06 §10.1）', () => {
  let oidcId = '';
  let rev = 0;
  let newbieId = '';

  it('OIDC：测试登录通过才能打开，测试不放人进来；第一次登录自动加入，之后按外部身份认人', async () => {
    const a = await admin(A.userId, A.workspaceId);
    const added = await a('POST', '/sso', {
      name: '公司账号',
      protocol: 'oidc',
      domain_id: domainIds['acme.test'],
    });
    expect(added.status).toBe(201);
    const p = added.body as unknown as Provider;
    expect(p.callback_url).toMatch(/^http:\/\/cloudcraft\.test\/sso\/[a-z0-9]+\/callback$/);
    oidcId = p.id;
    // one provider per domain
    expect(
      (
        await a('POST', '/sso', {
          name: '又一个',
          protocol: 'saml',
          domain_id: domainIds['acme.test'],
        })
      ).body.code,
    ).toBe('sso.domain_taken');

    let r = await a('PATCH', `/sso/${oidcId}`, {
      oidc_issuer: `${simUrl}/sso/oidc`,
      oidc_client_id: CLIENT,
      oidc_client_secret: SECRET,
      rev: p.rev,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ oidc_secret_saved: true, enabled: false });
    rev = r.body.rev as number;
    // switched off, nobody can start a sign-in at the domain
    expect(
      (
        await call('POST', '/v1/auth/sso/start', {
          email: 'x@acme.test',
          client: 'desktop',
          code_challenge: pkce().challenge,
        })
      ).body.code,
    ).toBe('sso.not_enabled');
    expect((await a('PATCH', `/sso/${oidcId}`, { enabled: true, rev })).body.code).toBe(
      'sso.test_required',
    );

    // a test with an address outside the domain fails; one inside passes and makes no account
    const wrong = await testSignIn(a, oidcId, 'someone@elsewhere.test');
    expect(wrong.result).toMatchObject({ status: 'failed', error: 'sso.wrong_domain' });
    expect(wrong.page.text).not.toContain('cloudcraft://');
    const ok = await testSignIn(a, oidcId, 'tester@acme.test');
    expect(ok.result).toMatchObject({ status: 'passed', email: 'tester@acme.test' });
    expect(ok.page.text).toContain('tester@acme.test');
    expect((await su.query(`select 1 from users where email = 'tester@acme.test'`)).rowCount).toBe(
      0,
    );
    // a test of other settings does not count for these
    const other = await testSignIn(a, oidcId, 'tester@acme.test', {
      oidc_client_secret: 'another-secret',
    });
    expect(other.result).toMatchObject({ status: 'failed', error: 'sso.answer_invalid' });
    expect(
      (await a('PATCH', `/sso/${oidcId}`, { enabled: true, test_id: other.id, rev })).body.code,
    ).toBe('sso.test_required');

    r = await a('PATCH', `/sso/${oidcId}`, { enabled: true, test_id: ok.id, rev });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ enabled: true, tested_email: 'tester@acme.test' });
    rev = r.body.rev as number;
    // a switched-on provider's connection changes only with a passed test of the change
    expect(
      (await a('PATCH', `/sso/${oidcId}`, { oidc_client_secret: 'changed-secret', rev })).body.code,
    ).toBe('sso.test_required');

    // the first sign-in of someone new: an account, in the workspace with the member role
    const first = await signIn('Newbie@Acme.test');
    expect(first.page!.text).toContain('cloudcraft://sso?code=');
    expect(first.tokens!.status).toBe(200);
    const [u] = await db.orm.select().from(users).where(eq(users.email, 'newbie@acme.test'));
    newbieId = u!.id;
    expect(await memberOf(newbieId, A.workspaceId)).toBe(true);
    const bound = await su.query(
      `select r.key from role_bindings b join roles r on r.id = b.role_id
       where b.user_id = $1 and b.workspace_id = $2 and b.deleted_at is null`,
      [newbieId, A.workspaceId],
    );
    expect(bound.rows.map((x) => x.key)).toEqual(['member']);
    const [m] = await su
      .query(`select provider, tenant_key, subject from user_auth_methods where user_id = $1`, [
        newbieId,
      ])
      .then((x) => x.rows);
    expect(m).toMatchObject({ provider: 'oidc', tenant_key: oidcId });
    void userAuthMethods;

    // again: the same account, found by the outside identity
    const again = await signIn('newbie@acme.test', { client: 'mobile' });
    // the phone's sign-in session ends at the client's scheme
    expect(again.page!.status).toBe(302);
    expect(again.tokens!.status).toBe(200);
    expect((await su.query(`select 1 from users where email = 'newbie@acme.test'`)).rowCount).toBe(
      1,
    );
    // the workbench in a browser: back to its own page in the same tab, the code after `#`
    const web = await signIn('newbie@acme.test', { client: 'web' });
    expect(String(web.page!.headers.location)).toBe(
      `${settings.publicUrl.replace(/\/+$/, '')}/#sso_code=${web.code}`,
    );
    expect(web.tokens!.body.workspace_id).toBe(A.workspaceId);

    // refused at the provider: the client is told why
    const denied = await signIn('newbie@acme.test', { deny: true });
    expect(denied.code).toBeNull();
    expect(errorOf(denied.page!)).toBe('sso.denied');
  });

  it('浏览器交回的码只能用一次，而且只认发起登录的那个客户端', async () => {
    const s = await signIn('newbie@acme.test');
    expect(s.tokens!.status).toBe(200);
    // used once already
    const reuse = await call('POST', '/v1/auth/sso/exchange', {
      code: s.code,
      code_verifier: s.verifier,
    });
    expect(reuse).toMatchObject({ status: 401, body: { code: 'sso.code_invalid' } });

    // someone else holding the code (a copied link, a planted page) has no verifier: and the code is gone
    const p = pkce();
    const start = await call('POST', '/v1/auth/sso/start', {
      email: 'newbie@acme.test',
      client: 'desktop',
      code_challenge: p.challenge,
    });
    const code = codeOf(
      await backHere(await atProvider(start.body.url as string, 'newbie@acme.test')),
    )!;
    expect(
      (await call('POST', '/v1/auth/sso/exchange', { code, code_verifier: pkce().verifier }))
        .status,
    ).toBe(401);
    expect(
      (await call('POST', '/v1/auth/sso/exchange', { code, code_verifier: p.verifier })).status,
    ).toBe(401);
  });

  it('必须用单点登录：这个域名的密码登录被拒，空间拥有者照常；关掉单点登录后回到邮箱登录', async () => {
    const a = await admin(A.userId, A.workspaceId);
    await db.orm
      .update(users)
      .set({ passwordHash: await hashPassword('pass-1234') })
      .where(eq(users.id, newbieId));
    // the owner's address is at the domain too
    await su.query(`update users set email = 'boss@acme.test', password_hash = $2 where id = $1`, [
      A.userId,
      await hashPassword('boss-1234'),
    ]);
    const login = (email: string, password: string) =>
      call('POST', '/v1/auth/login', { email, password });
    expect((await login('newbie@acme.test', 'pass-1234')).status).toBe(200);

    let r = await a('PATCH', `/sso/${oidcId}`, { enforced: true, rev });
    expect(r.status).toBe(200);
    rev = r.body.rev as number;
    expect(await login('newbie@acme.test', 'pass-1234')).toMatchObject({
      status: 403,
      body: { code: 'auth.sso_required', data: { domain: 'acme.test' } },
    });
    expect((await login('boss@acme.test', 'boss-1234')).status).toBe(200);
    // a wrong password is still just wrong, not a hint that the address exists
    expect((await login('newbie@acme.test', 'wrong-pass')).status).toBe(401);

    r = await a('PATCH', `/sso/${oidcId}`, { enabled: false, rev });
    expect(r.status).toBe(200);
    rev = r.body.rev as number;
    expect((await login('newbie@acme.test', 'pass-1234')).status).toBe(200);
    expect((await signIn('newbie@acme.test')).start.body.code).toBe('sso.not_enabled');
    // switched off, it may be deleted
    expect((await a('DELETE', `/sso/${oidcId}?rev=${rev}`)).status).toBe(204);
  });

  it('SAML：读元数据、验断言签名，一个回应只收一次；不自动加入时新人进不来；别的空间看不到这项设置', async () => {
    const b = await admin(B.userId, B.workspaceId);
    const added = await b('POST', '/sso', {
      name: '公司账号',
      protocol: 'saml',
      domain_id: domainIds['beta.test'],
    });
    const p = added.body as unknown as Provider;
    let r = await b('PATCH', `/sso/${p.id}`, {
      saml_metadata_url: `${simUrl}/sso/saml/metadata`,
      auto_join: false,
      rev: p.rev,
    });
    expect(r.status).toBe(200);
    const t1 = await testSignIn(b, p.id, 'it@beta.test');
    expect(t1.result).toMatchObject({ status: 'passed', email: 'it@beta.test' });
    r = await b('PATCH', `/sso/${p.id}`, { enabled: true, test_id: t1.id, rev: r.body.rev });
    expect(r.status).toBe(200);
    // what the identity provider reads about this deployment
    const md = await call('GET', new URL(p.metadata_url).pathname);
    expect(md.text).toContain(p.acs_url);

    // without automatic joining, someone new is refused and no account is left behind
    const nobody = await signIn('stranger@beta.test');
    expect(errorOf(nobody.page!)).toBe('sso.not_member');
    expect(
      (await su.query(`select 1 from users where email = 'stranger@beta.test'`)).rowCount,
    ).toBe(0);

    // a member signs in; the very same answer posted again is refused
    const [lin] = await db.orm
      .insert(users)
      .values({ email: 'lin@beta.test', displayName: 'lin' })
      .returning();
    await withWorkspaceTx(db, { userId: B.userId, workspaceId: B.workspaceId }, async (tx, ctx) => {
      const [member] = await tx.select().from(roles).where(eq(roles.key, 'member'));
      await insertRow(tx, ctx, workspaceMembers, { userId: lin!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: lin!.id,
        roleId: member!.id,
        scopeType: 'workspace',
      });
    });
    const p2 = pkce();
    const start = await call('POST', '/v1/auth/sso/start', {
      email: 'lin@beta.test',
      client: 'desktop',
      code_challenge: p2.challenge,
    });
    const answer = await atProvider(start.body.url as string, 'lin@beta.test');
    const html = await answer.text();
    const replay = () => backHere(new Response(html, { status: 200 }));
    const first = await replay();
    expect(codeOf(first)).not.toBeNull();
    expect(
      (
        await call('POST', '/v1/auth/sso/exchange', {
          code: codeOf(first),
          code_verifier: p2.verifier,
        })
      ).status,
    ).toBe(200);
    const second = await replay();
    expect(codeOf(second)).toBeNull();
    const links = await db.orm
      .select()
      .from(userAuthMethods)
      .where(and(eq(userAuthMethods.userId, lin!.id), eq(userAuthMethods.provider, 'saml')));
    expect(links).toHaveLength(1);

    // workspace A's admin cannot see or touch it
    const a = await admin(A.userId, A.workspaceId);
    expect(((await a('GET', '/sso')).body.items as Provider[]).map((x) => x.id)).not.toContain(
      p.id,
    );
    expect((await a('PATCH', `/sso/${p.id}`, { name: '改名', rev: 0 })).status).toBe(404);
    expect((await a('POST', `/sso/${p.id}/test`, {})).status).toBe(404);
  });
});
