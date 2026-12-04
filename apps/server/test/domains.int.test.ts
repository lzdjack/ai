// 域名验证 in /admin (docs/06 §10.1 workspace_domains): a workspace claims a mail domain and proves it
// with a DNS TXT record. The lookups go to the simulated DNS (sim/src/dns), in a process of its own,
// through the same resolver code as a real one: only the server address differs. Writing the record
// verifies the domain, deleting it fails the next check, another value is a mismatch, a lookup that
// gets no answer leaves the status alone. One workspace at a time may hold a domain verified. Every
// change goes to the security audit; only /admin may see or touch the domains.
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, users, workspaceMembers } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let sim: ChildProcess;
let simUrl = '';
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
/** the same server, asking a DNS server that never answers */
let deaf: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
let linId = '';

type Dom = {
  id: string;
  domain: string;
  status: string;
  record_host: string;
  record_value: string;
  verified_at: string | null;
  checked_at: string | null;
  last_error: string | null;
  rev: number;
};

/** The simulated inner systems, in a process of their own: no product code may depend on them. */
function startSim() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-dns-'));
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
  return new Promise<{ url: string; dns: string }>((resolve, reject) => {
    sim.once('exit', (code) => reject(new Error(`sim exited: ${code}`)));
    sim.stdout!.on('data', (d: Buffer) => {
      out += d.toString();
      const url = /(http:\/\/127\.0\.0\.1:\d+)/.exec(out);
      const dns = /模拟 DNS\s+(127\.0\.0\.1:\d+)/.exec(out);
      if (url && dns) resolve({ url: url[1]!, dns: dns[1]! });
    });
  });
}

async function setTxt(name: string, values: string[]) {
  const res = await fetch(`${simUrl}/__sim/dns/txt`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, values }),
  });
  expect(res.status).toBe(200);
}

beforeAll(async () => {
  const s = await startSim();
  simUrl = s.url;
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'dom-a');
  B = await seedSpace(db, 'dom-b');
  const app = (dnsServers: string[]) =>
    buildApp({
      db,
      runner: { leaseSeconds: 30, pollMs: 100 },
      accounts: { ...settings, dnsServers },
      sources: testSources(new Map() as never),
    });
  server = app([s.dns]);
  // a port nobody listens on: the lookup is refused or times out
  deaf = app(['127.0.0.1:9']);
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const [member] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    const [u] = await db.orm
      .insert(users)
      .values({ email: 'lin@dom.test', displayName: 'lin' })
      .returning();
    linId = u!.id;
    await insertRow(tx, ctx, workspaceMembers, { userId: linId });
    await insertRow(tx, ctx, roleBindings, {
      userId: linId,
      roleId: member!.id,
      scopeType: 'workspace',
    });
  });
});
afterAll(async () => {
  sim?.kill();
  await su?.end();
  await server?.close();
  await deaf?.close();
  await db?.close();
  await t?.drop();
});

async function inject(
  app: ReturnType<typeof buildApp>,
  method: string,
  url: string,
  headers: Record<string, string>,
  payload?: unknown,
) {
  const res = await app.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers,
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Record<string, unknown> };
}

/** a signed-in /admin of a user in a workspace */
async function admin(userId: string, wsId: string, app = server) {
  const h = await inject(app, 'POST', `/v1/workspaces/${wsId}/admin-handoff`, {
    authorization: `Bearer ${signAccessToken(settings, userId)}`,
  });
  if (h.status !== 201 && h.status !== 200) return null;
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/admin-handoff/exchange',
    payload: { token: h.body.token as string },
  });
  const cookie = `cc_admin=${/cc_admin=([^;]+)/.exec(res.headers['set-cookie'] as string)![1]}`;
  const csrf = (res.json() as { csrf_token: string }).csrf_token;
  return (method: string, url: string, payload?: unknown, o: { csrf?: boolean } = {}) =>
    inject(
      app,
      method,
      `/admin/api${url}`,
      o.csrf === false ? { cookie } : { cookie, 'x-csrf-token': csrf },
      payload,
    );
}

describe('域名验证（M2p-4，06 §10.1）', () => {
  it('写入 TXT 记录后验证通过，删掉后重验失败，值不对算不符；一个域名同时只归一个空间', async () => {
    const a = (await admin(A.userId, A.workspaceId))!;
    const b = (await admin(B.userId, B.workspaceId))!;

    // what is accepted: the part after @, lower case; public providers and non-domains are not
    expect((await a('POST', '/domains', { domain: 'qq.com' })).body.code).toBe('domain.public');
    expect((await a('POST', '/domains', { domain: 'not a domain' })).body.code).toBe(
      'domain.invalid',
    );
    expect((await a('POST', '/domains', { domain: '10.0.0.1' })).status).toBe(400);
    const added = await a('POST', '/domains', { domain: 'lin@Company.COM' });
    expect(added.status).toBe(201);
    let d = added.body as unknown as Dom;
    expect(d).toMatchObject({
      domain: 'company.com',
      status: 'pending',
      record_host: '_cloudcraft-challenge',
      checked_at: null,
    });
    expect(d.record_value).toMatch(/^cloudcraft-verification=[a-z2-7]{24}$/);
    expect((await a('POST', '/domains', { domain: 'company.com' })).body.code).toBe(
      'domain.exists',
    );
    const name = `${d.record_host}.company.com`;
    const verify = async (who = a, id = d.id) => {
      const r = await who('POST', `/domains/${id}/verify`);
      return { status: r.status, d: r.body as unknown as Dom, code: r.body.code };
    };

    // nothing at the DNS yet
    let r = await verify();
    expect(r.d).toMatchObject({ status: 'failed', last_error: 'not_found', verified_at: null });
    expect(r.d.checked_at).not.toBeNull();
    // a record, but another value only
    await setTxt(name, ['cloudcraft-verification=somethingelse']);
    expect((await verify()).d).toMatchObject({ status: 'failed', last_error: 'mismatch' });
    // the right value among others
    await setTxt(name, ['v=spf1 -all', d.record_value]);
    r = await verify();
    expect(r.d).toMatchObject({ status: 'verified', last_error: null });
    const firstVerified = r.d.verified_at;
    expect(firstVerified).not.toBeNull();

    // the record deleted: the next check fails, and says it was verified before
    await setTxt(name, []);
    r = await verify();
    expect(r.d).toMatchObject({ status: 'failed', last_error: 'not_found' });
    expect(r.d.verified_at).toBe(firstVerified);
    // put back: verified again
    await setTxt(name, [d.record_value]);
    expect((await verify()).d.status).toBe('verified');

    // the DNS does not answer: the status stays as it was
    const deafA = (await admin(A.userId, A.workspaceId, deaf))!;
    r = await verify(deafA);
    expect(r.d).toMatchObject({ status: 'verified', last_error: 'dns_error' });
    r = await verify();
    expect(r.d).toMatchObject({ status: 'verified', last_error: null });

    // B claims the same domain with its own record: taken while A holds it, not saying by whom
    const bd = (await b('POST', '/domains', { domain: 'company.com' })).body as unknown as Dom;
    expect(bd.record_value).not.toBe(d.record_value);
    await setTxt(name, [d.record_value, bd.record_value]);
    r = await verify(b, bd.id);
    expect(r.status).toBe(409);
    expect(r.code).toBe('domain.taken');
    expect(JSON.stringify(r.d)).not.toContain(A.workspaceId);
    expect(((await b('GET', '/domains')).body.items as Dom[])[0]!.status).toBe('pending');
    // neither sees nor touches the other's
    expect(((await b('GET', '/domains')).body.items as Dom[]).map((x) => x.id)).toEqual([bd.id]);
    expect((await verify(b, d.id)).status).toBe(404);

    // A lets go: B may verify it now; A adding it back gets a new value
    d = ((await a('GET', '/domains')).body.items as Dom[])[0]!;
    expect((await a('DELETE', `/domains/${d.id}?rev=${d.rev - 1}`)).status).toBe(409);
    expect((await a('DELETE', `/domains/${d.id}?rev=${d.rev}`)).status).toBe(204);
    expect((await verify(b, bd.id)).d.status).toBe('verified');
    const again = (await a('POST', '/domains', { domain: 'company.com' })).body as unknown as Dom;
    expect(again.record_value).not.toBe(d.record_value);
    await setTxt(name, [bd.record_value, again.record_value]);
    expect((await verify(a, again.id)).code).toBe('domain.taken');

    // the security audit: added, every check, deleted, added again (A's side)
    const audit = await su.query(
      `select action_kind, before_snapshot, after_snapshot from events
        where event_category = 'security_audit' and entity_type = 'workspace_domains'
          and workspace_id = $1 order by seq`,
      [A.workspaceId],
    );
    expect(audit.rows.map((x) => x.action_kind)).toEqual([
      'create',
      'update',
      'update',
      'update',
      'update',
      'update',
      'update',
      'update',
      'soft_delete',
      'create',
    ]);
    expect(audit.rows[3].before_snapshot).toMatchObject({ status: 'failed' });
    expect(audit.rows[3].after_snapshot).toMatchObject({
      domain: 'company.com',
      status: 'verified',
    });
  }, 30_000);

  it('只有能进 /admin 的人能看和改；写要带 CSRF', async () => {
    expect(await admin(linId, A.workspaceId)).toBeNull();
    const a = (await admin(A.userId, A.workspaceId))!;
    const res = await a('POST', '/domains', { domain: 'csrf.example' }, { csrf: false });
    expect(res.status).toBe(403);
    expect(((await a('GET', '/domains')).body.items as Dom[]).map((x) => x.domain)).not.toContain(
      'csrf.example',
    );
  });
});
