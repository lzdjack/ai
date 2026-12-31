// 域名验证 in /admin (docs/06 §10.1 workspace_domains): a workspace claims a mail domain and proves it
// with a DNS TXT record. The lookups go to the simulated DNS (sim/src/dns), in a process of its own,
// through the same resolver code as a real one: only the server address differs. Writing the record
// verifies the domain, deleting it fails the next check, another value is a mismatch, a lookup that
// gets no answer leaves the status alone. One workspace at a time may hold a domain verified. Every
// change goes to the security audit; only /admin may see or touch the domains. 同域同事自动加入 (M3o):
// a verified domain with auto-join lets people who sign up with a proven address there in, directly
// or after an admin agrees; the daily recheck pauses it when the record is gone.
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
import { runDomainRechecks } from '../src/service/domain-service.ts';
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
const { settings, mails } = testAccounts();
let dnsAddr = '';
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
  dnsAddr = s.dns;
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

describe('同域同事自动加入（M3o，06 §10.1）', () => {
  type Join = { id: string; workspace_id: string; status: string; [k: string]: unknown };
  const codeFor = (email: string) => {
    const m = [...mails].reverse().find((x) => x.to === email);
    return /\b(\d{6})\b/.exec(m?.text ?? '')?.[1] ?? '';
  };
  async function signUp(email: string, name: string) {
    expect(
      (await inject(server, 'POST', '/v1/auth/otp', {}, { email, purpose: 'register' })).status,
    ).toBe(202);
    const r = await inject(
      server,
      'POST',
      '/v1/auth/register',
      {},
      { email, code: codeFor(email), password: 'joinpass123', display_name: name },
    );
    expect(r.status).toBe(201);
    return r.body as {
      user_id: string;
      workspace_id: string;
      tokens: { access_token: string };
      domain_join: Join | null;
    };
  }
  const me = (token: string, method = 'GET', url = '/v1/me/domain-join') =>
    inject(server, method, url, { authorization: `Bearer ${token}` });
  const memberOf = async (userId: string, wsId: string) =>
    (
      await su.query(
        `select 1 from workspace_members where user_id = $1 and workspace_id = $2 and status = 'active'`,
        [userId, wsId],
      )
    ).rowCount === 1;
  const noticesOf = async (userId: string, type: string) =>
    (
      await su.query(
        `select workspace_id, ref_id from notifications where user_id = $1 and event_type = $2`,
        [userId, type],
      )
    ).rows as { workspace_id: string; ref_id: string }[];

  it('直接加入、管理员同意后加入、拒绝后冷却、撤回；复查不到记录时暂停，重新验证后恢复', async () => {
    const a = (await admin(A.userId, A.workspaceId))!;
    const d = (await a('POST', '/domains', { domain: 'join.test' })).body as unknown as Dom;
    // not verified yet: auto-join cannot be switched on
    expect((await a('PATCH', `/domains/${d.id}`, { auto_join: true, rev: d.rev })).body.code).toBe(
      'domain.not_verified',
    );
    await setTxt(`${d.record_host}.join.test`, [d.record_value]);
    let v = (await a('POST', `/domains/${d.id}/verify`)).body as unknown as Dom & {
      auto_join: boolean;
    };
    expect(v.status).toBe('verified');
    // nobody becomes an owner by their address
    const owner = (
      await su.query(`select id from roles where workspace_id = $1 and key = 'ws_owner'`, [
        A.workspaceId,
      ])
    ).rows[0] as { id: string };
    expect(
      (await a('PATCH', `/domains/${d.id}`, { join_role_id: owner.id, rev: v.rev })).body.code,
    ).toBe('domain.join_role_invalid');
    v = (await a('PATCH', `/domains/${d.id}`, { auto_join: true, rev: v.rev }))
      .body as unknown as typeof v;
    expect(v).toMatchObject({ auto_join: true, auto_join_paused: false, join_mode: 'direct' });

    // direct: in at once, as the built-in member, no department; the personal workspace stays
    const zhou = await signUp('zhou@join.test', '周宁');
    expect(zhou.domain_join).toMatchObject({
      workspace_id: A.workspaceId,
      status: 'joined',
      domain: 'join.test',
      role_key: 'member',
      org_unit_name: null,
    });
    expect(zhou.domain_join!.admin_count).toBeGreaterThan(0);
    expect(zhou.workspace_id).not.toBe(A.workspaceId);
    expect(await memberOf(zhou.user_id, A.workspaceId)).toBe(true);
    expect(await memberOf(zhou.user_id, zhou.workspace_id)).toBe(true);
    expect((await noticesOf(A.userId, 'domain_member_joined')).length).toBe(1);
    // another domain, no auto-join: nothing
    expect((await signUp('x@other-join.test', 'X')).domain_join).toBeNull();

    // with approval: a request, the admins hear; the person sees nothing of the workspace yet
    v = (await a('PATCH', `/domains/${d.id}`, { join_mode: 'approve', rev: v.rev }))
      .body as unknown as typeof v;
    const chen = await signUp('chen@join.test', '陈曦');
    expect(chen.domain_join).toMatchObject({ status: 'pending', admin_name: null });
    expect(chen.domain_join!.expires_at).not.toBeNull();
    expect(await memberOf(chen.user_id, A.workspaceId)).toBe(false);
    expect((await noticesOf(A.userId, 'domain_join_requested')).map((n) => n.ref_id)).toContain(
      chen.domain_join!.id,
    );
    const wang = await signUp('wang@join.test', '王磊');
    const li = await signUp('li@join.test', '李四');
    const pending = await a('GET', `/domains/${d.id}/joins?status=pending`);
    expect((pending.body.items as { email: string }[]).map((x) => x.email).sort()).toEqual([
      'chen@join.test',
      'li@join.test',
      'wang@join.test',
    ]);
    expect(
      ((await a('GET', '/domains')).body.items as (Dom & { pending_count: number })[]).find(
        (x) => x.id === d.id,
      )!.pending_count,
    ).toBe(3);

    // agreed: in, and hears in that workspace
    expect((await a('POST', `/domain-joins/${chen.domain_join!.id}/approve`)).status).toBe(204);
    expect(await memberOf(chen.user_id, A.workspaceId)).toBe(true);
    expect((await noticesOf(chen.user_id, 'domain_join_approved'))[0]!.workspace_id).toBe(
      A.workspaceId,
    );
    // handled already
    expect((await a('POST', `/domain-joins/${chen.domain_join!.id}/reject`)).body.code).toBe(
      'domain_join.not_found',
    );
    // refused: hears in the personal workspace, may not ask again for a while
    expect((await a('POST', `/domain-joins/${wang.domain_join!.id}/reject`)).status).toBe(204);
    expect(await memberOf(wang.user_id, A.workspaceId)).toBe(false);
    expect((await noticesOf(wang.user_id, 'domain_join_rejected'))[0]!.workspace_id).toBe(
      wang.workspace_id,
    );
    const wt = wang.tokens.access_token;
    expect(((await me(wt)).body.join as Join).status).toBe('rejected');
    expect((await me(wt, 'POST')).body.code).toBe('domain_join.refused');

    // withdrawn, then asked again
    const lt = li.tokens.access_token;
    expect(((await me(lt, 'DELETE')).body as Join).status).toBe('withdrawn');
    expect((await me(lt, 'DELETE')).body.code).toBe('domain_join.not_waiting');
    const again = (await me(lt, 'POST')).body as Join;
    expect(again.status).toBe('pending');
    expect(again.id).not.toBe(li.domain_join!.id);
    expect((await a('POST', `/domains/${d.id}/joins/approve-all`)).body).toEqual({ approved: 1 });
    expect(await memberOf(li.user_id, A.workspaceId)).toBe(true);
    const joined = await a('GET', `/domains/${d.id}/joins?status=joined&limit=2`);
    expect(joined.body.has_more).toBe(true);
    const rest = await a(
      'GET',
      `/domains/${d.id}/joins?status=joined&limit=2&cursor=${encodeURIComponent(joined.body.next_cursor as string)}`,
    );
    expect(
      [...(joined.body.items as Join[]), ...(rest.body.items as Join[])].map((x) => x.id).length,
    ).toBe(3);

    // B's admin cannot touch A's requests
    const b = (await admin(B.userId, B.workspaceId))!;
    expect((await b('GET', `/domains/${d.id}/joins?status=joined`)).status).toBe(404);

    // the record is gone: the daily recheck fails the domain, auto-join pauses, admins hear
    await setTxt(`${d.record_host}.join.test`, []);
    await su.query(`update work_items set run_after = now() where kind = 'domain_recheck'`);
    await su.query(
      `insert into work_items (workspace_id, kind, singleton_key, payload, run_after)
       select $1, 'domain_recheck', 'domain_recheck', '{}'::jsonb, now()
       where not exists (select 1 from work_items where workspace_id = $1 and kind = 'domain_recheck'
         and status in ('queued', 'leased'))`,
      [A.workspaceId],
    );
    await runDomainRechecks(db, { dnsServers: [dnsAddr], everyHours: 24 }, 'test');
    v = ((await a('GET', '/domains')).body.items as (typeof v)[]).find((x) => x.id === d.id)!;
    expect(v).toMatchObject({ status: 'failed', auto_join: true, auto_join_paused: true });
    expect((await noticesOf(A.userId, 'domain_recheck_failed')).length).toBe(1);
    expect((await signUp('late@join.test', 'Late')).domain_join).toBeNull();
    // verified again by hand: joining resumes
    await setTxt(`${d.record_host}.join.test`, [d.record_value]);
    v = (await a('POST', `/domains/${d.id}/verify`)).body as unknown as typeof v;
    expect(v).toMatchObject({ status: 'verified', auto_join_paused: false });
    expect((await signUp('later@join.test', 'Later')).domain_join).toMatchObject({
      status: 'pending',
    });
  });

  it('没有邮件服务时开不了，也没人能按域名加入', async () => {
    const quiet = buildApp({
      db,
      runner: { leaseSeconds: 30, pollMs: 100 },
      accounts: { ...settings, smtpEnabled: false, dnsServers: [dnsAddr] },
      sources: testSources(new Map() as never),
    });
    try {
      const a = (await admin(A.userId, A.workspaceId, quiet))!;
      const list = (await a('GET', '/domains')).body;
      expect(list.auto_join_available).toBe(false);
      const d = (list.items as Dom[]).find((x) => x.domain === 'join.test')!;
      expect(
        (await a('PATCH', `/domains/${d.id}`, { auto_join: true, rev: d.rev })).body.code,
      ).toBe('domain.auto_join_needs_mail');
    } finally {
      await quiet.close();
    }
  });
});
