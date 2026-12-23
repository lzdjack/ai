// The desktop → /admin handoff and the /admin session (docs/06 §10.1): a 60-second one-time code,
// traded once for an HttpOnly cookie; /admin never takes a Bearer token, writes need the CSRF token,
// and the permission to manage the workspace is checked again on every request.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, users, workspaceMembers } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { hashPassword, signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
let ownerTok = '';
let memberTok = '';
let memberId = '';
const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-admin-web-'));
const deskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-desktop-web-'));
const updDir = path.join(deskDir, 'updates');
const bundleDir = path.join(deskDir, 'runner-bundles');
const hostFile = path.join(deskDir, 'host', 'app-host-mobile.html');
// big enough for the build to compress; the small files above stay as they are
const BIG_JS = `export const words = '${'cloudcraft '.repeat(400)}';`;
const BIG_HTML = `<!doctype html><title>host</title><p>${'cloudcraft '.repeat(400)}</p>`;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'admin-a');
  fs.mkdirSync(path.join(webDir, 'assets'));
  fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>admin</title>');
  fs.writeFileSync(path.join(webDir, 'assets', 'app-1a2b.js'), 'export {};');
  fs.mkdirSync(path.join(deskDir, 'web', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(deskDir, 'web', 'index.html'), '<!doctype html><title>desk</title>');
  fs.writeFileSync(path.join(deskDir, 'web', 'assets', 'main-9z.js'), 'export {};');
  fs.writeFileSync(path.join(webDir, 'assets', 'big-3c.js'), BIG_JS);
  fs.writeFileSync(path.join(deskDir, 'web', 'assets', 'big-4d.js'), BIG_JS);
  fs.mkdirSync(path.dirname(hostFile));
  fs.writeFileSync(hostFile, BIG_HTML);
  // the last step of each page's build
  const precompress = fileURLToPath(new URL('../../../tools/web/precompress.mjs', import.meta.url));
  for (const dir of [webDir, path.join(deskDir, 'web'), path.dirname(hostFile)])
    execFileSync(process.execPath, [precompress, dir]);
  server = buildApp({
    adminWebDir: webDir,
    mobileHostFile: hostFile,
    desktopWebDir: path.join(deskDir, 'web'),
    desktopUpdatesDir: updDir,
    runnerBundleDir: bundleDir,
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  ownerTok = signAccessToken(settings, A.userId);
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const [m] = await db.orm
      .insert(users)
      .values({ email: 'member@admin.test', displayName: 'member' })
      .returning();
    memberId = m!.id;
    const [r] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    await insertRow(tx, ctx, workspaceMembers, { userId: memberId });
    await insertRow(tx, ctx, roleBindings, {
      userId: memberId,
      roleId: r!.id,
      scopeType: 'workspace',
    });
  });
  memberTok = signAccessToken(settings, memberId);
});
afterAll(async () => {
  await su?.end();
  await server?.close();
  await db?.close();
  await t?.drop();
  fs.rmSync(webDir, { recursive: true, force: true });
  fs.rmSync(deskDir, { recursive: true, force: true });
});

type Res = { status: number; body: Record<string, unknown>; cookie: string | undefined };
async function call(
  method: string,
  url: string,
  o: { bearer?: string; cookie?: string; csrf?: string; payload?: unknown } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (o.bearer) headers.authorization = `Bearer ${o.bearer}`;
  if (o.cookie) headers.cookie = `other=1; cc_admin=${o.cookie}`;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: o.payload as object,
    headers,
  });
  return {
    status: res.statusCode,
    body: (res.body ? res.json() : {}) as Record<string, unknown>,
    cookie: res.headers['set-cookie'] as string | undefined,
  };
}

const handoff = async (tok = ownerTok) =>
  call('POST', `/v1/workspaces/${A.workspaceId}/admin-handoff`, { bearer: tok });
const exchange = (token: string) =>
  call('POST', '/v1/auth/admin-handoff/exchange', { payload: { token } });

/** a signed-in /admin: its cookie value and CSRF token */
async function signIn() {
  const h = await handoff();
  const r = await exchange(h.body.token as string);
  expect(r.status).toBe(200);
  const cookie = /cc_admin=([^;]+)/.exec(r.cookie!)![1]!;
  return { cookie, csrf: r.body.csrf_token as string };
}

describe('desktop → /admin handoff (06 §10.1)', () => {
  it('signs a 60-second code for someone who may manage the workspace, and nobody else', async () => {
    const h = await handoff();
    expect(h.status).toBe(201);
    expect(h.body.expires_in).toBe(60);
    expect(await handoff(memberTok)).toMatchObject({
      status: 403,
      body: { code: 'admin.forbidden' },
    });
    expect((await call('POST', `/v1/workspaces/${A.workspaceId}/admin-handoff`)).status).toBe(401);
  });

  it('names the workspace before use, then trades the code once for an HttpOnly cookie', async () => {
    const token = (await handoff()).body.token as string;
    const p = await call('POST', '/v1/auth/admin-handoff/preview', { payload: { token } });
    expect(p).toMatchObject({
      status: 200,
      body: { workspace_id: A.workspaceId, workspace_name: 'admin-a' },
    });
    const r = await exchange(token);
    expect(r.status).toBe(200);
    expect(r.cookie).toMatch(
      /^cc_admin=[A-Za-z0-9_-]{40,}; Path=\/admin; HttpOnly; SameSite=Lax; Max-Age=28800$/,
    );
    expect(r.body).toMatchObject({
      user: { id: A.userId },
      workspace: { id: A.workspaceId, name: 'admin-a' },
    });
    expect(r.body.csrf_token).toEqual(expect.any(String));
    // used: refused, and no longer previewable
    expect(await exchange(token)).toMatchObject({
      status: 410,
      body: { code: 'admin.handoff_invalid' },
    });
    expect(
      (await call('POST', '/v1/auth/admin-handoff/preview', { payload: { token } })).status,
    ).toBe(410);
  });

  it('refuses an expired code, and a WebSocket ticket passed off as one', async () => {
    const token = (await handoff()).body.token as string;
    await su.query(
      `update ws_tickets set expires_at = now() - interval '1 second' where channel = 'admin_handoff' and used_at is null`,
    );
    expect(await exchange(token)).toMatchObject({
      status: 410,
      body: { code: 'admin.handoff_invalid' },
    });
    const ws = await call('POST', '/v1/ws-ticket', {
      bearer: ownerTok,
      payload: { workspace_id: A.workspaceId },
    });
    expect((await exchange(ws.body.ticket as string)).status).toBe(410);
  });

  it('checks the permission as it is when the code is used', async () => {
    const token = (await handoff()).body.token as string;
    await su.query(
      `update role_bindings set role_id = (select id from roles where workspace_id = $1 and key = 'member')
       where workspace_id = $1 and user_id = $2`,
      [A.workspaceId, A.userId],
    );
    try {
      expect(await exchange(token)).toMatchObject({
        status: 403,
        body: { code: 'admin.forbidden', data: { workspace_name: 'admin-a' } },
      });
    } finally {
      await su.query(
        `update role_bindings set role_id = (select id from roles where workspace_id = $1 and key = 'ws_admin')
         where workspace_id = $1 and user_id = $2`,
        [A.workspaceId, A.userId],
      );
    }
    // the code was spent all the same
    expect((await exchange(token)).status).toBe(410);
  });
});

describe('/admin session (06 §10.1)', () => {
  it('authenticates by the cookie only; writes need the CSRF token', async () => {
    const { cookie, csrf } = await signIn();
    expect(await call('GET', '/admin/api/session', { cookie })).toMatchObject({
      status: 200,
      body: { workspace: { id: A.workspaceId }, csrf_token: csrf },
    });
    expect(await call('GET', '/admin/api/session')).toMatchObject({
      status: 401,
      body: { code: 'admin.signed_out' },
    });
    // the desktop's Bearer token does not open /admin, alone or next to the cookie
    expect((await call('GET', '/admin/api/session', { bearer: ownerTok })).status).toBe(400);
    expect(await call('GET', '/admin/api/session', { cookie, bearer: ownerTok })).toMatchObject({
      status: 400,
      body: { code: 'admin.bearer_refused' },
    });
    // a write without the CSRF token, or with another session's, is refused
    expect(await call('POST', '/admin/api/ws-ticket', { cookie })).toMatchObject({
      status: 403,
      body: { code: 'admin.csrf_invalid' },
    });
    const other = await signIn();
    expect((await call('POST', '/admin/api/ws-ticket', { cookie, csrf: other.csrf })).status).toBe(
      403,
    );
    expect((await call('POST', '/admin/api/ws-ticket', { cookie, csrf })).body).toMatchObject({
      ticket: expect.any(String),
      expires_in: 15,
    });
    const units = await call('GET', '/admin/api/org-units', { cookie });
    expect(units.status).toBe(200);
    expect((await call('GET', '/admin/api/members', { cookie })).body.items).toHaveLength(2);
    expect((await call('GET', '/admin/api/roles', { cookie })).body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'ws_admin' })]),
    );
  });

  it('an /admin WebSocket ticket is not a workbench one', async () => {
    const { cookie, csrf } = await signIn();
    const tk = (await call('POST', '/admin/api/ws-ticket', { cookie, csrf })).body.ticket as string;
    const r = await su.query(
      `select channel from ws_tickets where token_hash = encode(sha256($1::bytea), 'hex')`,
      [tk],
    );
    expect(r.rows[0].channel).toBe('admin');
  });

  it('losing the permission, signing out, or a password change ends access', async () => {
    const { cookie, csrf } = await signIn();
    await su.query(
      `update role_bindings set role_id = (select id from roles where workspace_id = $1 and key = 'member')
       where workspace_id = $1 and user_id = $2`,
      [A.workspaceId, A.userId],
    );
    try {
      expect(await call('GET', '/admin/api/session', { cookie })).toMatchObject({
        status: 403,
        body: { code: 'admin.forbidden' },
      });
    } finally {
      await su.query(
        `update role_bindings set role_id = (select id from roles where workspace_id = $1 and key = 'ws_admin')
         where workspace_id = $1 and user_id = $2`,
        [A.workspaceId, A.userId],
      );
    }
    expect((await call('GET', '/admin/api/session', { cookie })).status).toBe(200);
    // signing out needs the CSRF token too, then the cookie is cleared and dead
    expect((await call('POST', '/admin/api/logout', { cookie })).status).toBe(403);
    const out = await call('POST', '/admin/api/logout', { cookie, csrf });
    expect(out.status).toBe(204);
    expect(out.cookie).toMatch(/^cc_admin=; Path=\/admin;.*Max-Age=0/);
    expect((await call('GET', '/admin/api/session', { cookie })).status).toBe(401);
    // the account's sessions ending (password reset or change) ends /admin as well
    const again = await signIn();
    expect((await call('GET', '/admin/api/session', { cookie: again.cookie })).status).toBe(200);
    await db.orm
      .update(users)
      .set({ passwordHash: await hashPassword('old-pass-123') })
      .where(eq(users.id, A.userId));
    const changed = await call('POST', '/v1/me/password', {
      bearer: ownerTok,
      payload: { current_password: 'old-pass-123', password: 'new-pass-456' },
    });
    expect(changed.status).toBe(200);
    expect((await call('GET', '/admin/api/session', { cookie: again.cookie })).status).toBe(401);
  });
});

describe('/admin page served by cc-app (06 §10.1)', () => {
  it('serves the page on its own paths, never framed or cached, and keeps /admin/api apart', async () => {
    const page = await server.inject({ url: '/admin/org?x=1' });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<title>admin</title>');
    expect(page.headers['content-type']).toMatch(/^text\/html/);
    expect(page.headers['cache-control']).toBe('public, max-age=0');
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(page.headers['content-security-policy']).toContain("script-src 'self';");
    expect((await server.inject({ url: '/admin/' })).body).toBe(page.body);
    expect((await server.inject({ url: '/admin' })).headers.location).toBe('/admin/');
    const js = await server.inject({ url: '/admin/assets/app-1a2b.js' });
    expect(js.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect((await server.inject({ url: '/admin/assets/gone.js' })).statusCode).toBe(404);
    expect((await server.inject({ url: '/admin/../package.json' })).body).not.toContain('"name"');
    // an unknown API path is a 404, not the page; known ones answer as before
    const api = await server.inject({ url: '/admin/api/nope' });
    expect(api.statusCode).toBe(404);
    expect(api.headers['content-type']).toMatch(/json/);
    expect((await server.inject({ url: '/admin/api/session' })).statusCode).toBe(401);
  });
});

describe('built pages are sent compressed (07 §4.7)', () => {
  // what browsers send over https, and over plain http
  const BR = 'gzip, deflate, br, zstd';
  const GZIP = 'gzip, deflate';
  const get = (url: string, accept?: string) =>
    server.inject({ url, headers: accept ? { 'accept-encoding': accept } : {} });

  it.each([
    ['/assets/big-4d.js', BIG_JS, 'public, max-age=31536000, immutable', /javascript/],
    ['/admin/assets/big-3c.js', BIG_JS, 'public, max-age=31536000, immutable', /javascript/],
    ['/app-host/mobile.html', BIG_HTML, 'no-cache', /^text\/html/],
  ])(
    '%s: br first, then gzip, else as it is; other headers the same',
    async (url, text, cache, type) => {
      const plain = await get(url);
      expect(plain.headers['content-encoding']).toBeUndefined();
      expect(plain.body).toBe(text);
      const br = await get(url, BR);
      expect(br.headers['content-encoding']).toBe('br');
      expect(zlib.brotliDecompressSync(br.rawPayload).toString()).toBe(text);
      const gz = await get(url, GZIP);
      expect(gz.headers['content-encoding']).toBe('gzip');
      expect(zlib.gunzipSync(gz.rawPayload).toString()).toBe(text);
      for (const r of [plain, br, gz]) {
        expect(r.statusCode).toBe(200);
        expect(r.headers.vary).toBe('accept-encoding');
        expect(r.headers['content-type']).toMatch(type);
        expect(r.headers['cache-control']).toBe(cache);
        expect(r.headers['x-content-type-options']).toBe('nosniff');
        expect(r.headers['content-security-policy']).toBe(plain.headers['content-security-policy']);
        expect(r.headers['content-length']).toBe(String(r.rawPayload.length));
      }
    },
  );

  it('sends a file without compressed copies as it is; the copies have no address; the API is untouched', async () => {
    for (const url of ['/assets/main-9z.js', '/', '/admin/org']) {
      const r = await get(url, BR);
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-encoding']).toBeUndefined();
    }
    expect((await get('/', BR)).headers['x-frame-options']).toBe('DENY');
    expect((await get('/assets/big-4d.js.br')).statusCode).toBe(404);
    expect((await get('/admin/assets/big-3c.js.gz')).statusCode).toBe(404);
    const api = await get('/v1/nope', BR);
    expect(api.headers['content-encoding']).toBeUndefined();
    expect(api.headers.vary).toBeUndefined();
  });
});

describe('desktop client page and update feed served by cc-app (06 §1.3)', () => {
  it('serves the workbench at the root and its link paths, never cached; /v1 stays the API', async () => {
    for (const url of ['/', '/join/abc', '/reset/xyz?e=1']) {
      const page = await server.inject({ url });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('<title>desk</title>');
      expect(page.headers['cache-control']).toBe('no-cache');
      expect(page.headers['x-frame-options']).toBe('DENY');
      expect(page.headers['content-security-policy']).toContain("media-src 'self' blob:");
    }
    const js = await server.inject({ url: '/assets/main-9z.js' });
    expect(js.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect((await server.inject({ url: '/index.html' })).statusCode).toBe(404);
    expect((await server.inject({ url: '/elsewhere' })).statusCode).toBe(404);
    const api = await server.inject({ url: '/v1/nope' });
    expect(api.statusCode).toBe(404);
    expect(api.headers['content-type']).toMatch(/json/);
  });

  it('publishes an update by copying files in, without a restart, and never caches the feed', async () => {
    expect((await server.inject({ url: '/desktop/updates/latest-mac.yml' })).statusCode).toBe(404);
    fs.writeFileSync(path.join(updDir, 'latest-mac.yml'), 'version: 0.1.1\n');
    fs.writeFileSync(path.join(updDir, '.secret'), 'x');
    const feed = await server.inject({ url: '/desktop/updates/latest-mac.yml' });
    expect(feed.statusCode).toBe(200);
    expect(feed.body).toBe('version: 0.1.1\n');
    expect(feed.headers['cache-control']).toBe('no-cache');
    expect((await server.inject({ url: '/desktop/updates/.secret' })).statusCode).toBe(404);
    const up = await server.inject({ url: '/desktop/updates/../web/index.html' });
    expect(up.body).not.toContain('<title>desk</title>');
  });

  it('serves the executor packages the enrollment command installs, and not one still being written', async () => {
    // 404 is what install.sh tells apart: 「这套部署还没放 … 的执行器安装包」
    const url = '/runner/bundle/linux-x64.tar.gz';
    expect((await server.inject({ url })).statusCode).toBe(404);
    // the folder itself is not there either (it used to answer 500 and write the error log)
    expect((await server.inject({ url: '/runner/bundle/' })).statusCode).toBe(404);
    fs.writeFileSync(path.join(bundleDir, 'linux-x64.tar.gz.part'), 'half');
    expect((await server.inject({ url: `${url}.part` })).statusCode).toBe(404);
    fs.renameSync(
      path.join(bundleDir, 'linux-x64.tar.gz.part'),
      path.join(bundleDir, 'linux-x64.tar.gz'),
    );
    const got = await server.inject({ url });
    expect(got.statusCode).toBe(200);
    expect(got.body).toBe('half');
    expect(got.headers['cache-control']).toBe('no-cache');
  });
});
