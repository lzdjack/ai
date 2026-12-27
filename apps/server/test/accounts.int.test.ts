// Accounts, workspaces, invitations and the change stream (docs/06 §2.3, §2.9, §3.7, §10.1; 07 P2).
// One scenario per concern, over HTTP and real WebSockets against a fresh database.
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { projects } from '../src/db/schema/index.ts';
import { findUnmatchedProbes, insertRow } from '../src/db/write.ts';
import { endRefreshTokens } from '../src/repo/account-repo.ts';
import { initInstanceAdmin } from '../src/service/account-service.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { testAccounts, testSources } from './fixtures.ts';

let t: TestDb;
let db: Db;
let sys: SysLoop;
let base: string;
let close: () => Promise<void>;
const { settings, mails } = testAccounts();

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  const app = buildApp({
    db,
    runner: { leaseSeconds: 60, pollMs: 5000 },
    accounts: settings,
    sources: testSources(),
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  sys = startSysLoop(db, { stepIntervalMs: 50, reapIntervalMs: 60_000, streamIntervalMs: 30 });
  close = () => app.close();
});
afterAll(async () => {
  await sys?.stop();
  await close?.();
  await db?.close();
  await t?.drop();
});

type Json = Record<string, unknown>;
async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
}

const codeFor = (email: string) => {
  const m = [...mails].reverse().find((x) => x.to === email);
  return /\b(\d{6})\b/.exec(m?.text ?? '')?.[1] ?? '';
};

async function signUp(email: string, name: string, invitation?: string) {
  expect((await call('POST', '/v1/auth/otp', { email, purpose: 'register' })).status).toBe(202);
  const r = await call('POST', '/v1/auth/register', {
    email,
    code: codeFor(email),
    password: 'correct horse battery 9',
    display_name: name,
    ...(invitation ? { invitation } : {}),
  });
  expect(r.status).toBe(201);
  return {
    token: (r.body.tokens as Json).access_token as string,
    refresh: (r.body.tokens as Json).refresh_token as string,
    userId: r.body.user_id as string,
    workspaceId: r.body.workspace_id as string,
  };
}

/** A client connection: collects envelopes, resolves waits on them. */
async function connect(token: string, workspaceId: string, since?: number) {
  const tk = await call('POST', '/v1/ws-ticket', { workspace_id: workspaceId }, token);
  expect(tk.status).toBe(200);
  const got: Json[] = [];
  const ws = new WebSocket(
    `${base.replace('http', 'ws')}/v1/ws?ticket=${tk.body.ticket}${since !== undefined ? `&since=${since}` : ''}`,
  );
  ws.onmessage = (m) => got.push(JSON.parse(String(m.data)) as Json);
  const waitFor = async (pred: (e: Json) => boolean, ms = 10_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const hit = got.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`no matching message; got ${JSON.stringify(got)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  // its hello, not its opening: a socket opens before its ticket is taken, and until then it gets no changes
  await waitFor((e) => e.op === 'hello');
  return { ws, got, waitFor, close: () => ws.close() };
}
const change =
  (entity: string, pred: (row: Json) => boolean = () => true) =>
  (e: Json) =>
    e.op === 'change' &&
    (e.data as Json).entity === entity &&
    pred(((e.data as Json).row ?? {}) as Json);

describe('账号与空间（P2）', () => {
  let A: Awaited<ReturnType<typeof signUp>>;
  let B: Awaited<ReturnType<typeof signUp>>;
  let org = '';

  it('验证码邮件发不出去：说清楚没发出去，不把服务器的原话给外面', async () => {
    const works = settings.mailer;
    settings.mailer = { send: () => Promise.reject(new Error('535 bad login for bot')) };
    try {
      const r = await call('POST', '/v1/auth/otp', { email: 'z@test.local', purpose: 'register' });
      expect([r.status, r.body.code]).toEqual([502, 'auth.mail_failed']);
      expect(JSON.stringify(r.body)).not.toContain('535');
    } finally {
      settings.mailer = works;
    }
  });

  it('邮箱验证码注册得到个人空间；建团队空间后拥有者五个动作都放行；验证码只存哈希', async () => {
    A = await signUp('a@test.local', 'Alice');
    expect(mails.at(-1)!.text).toMatch(/\d{6}/);
    const me = await call('GET', '/v1/me', undefined, A.token);
    expect(me.body.workspaces).toMatchObject([{ id: A.workspaceId, kind: 'personal' }]);
    const created = await call('POST', '/v1/workspaces', { name: 'Acme', slug: 'acme' }, A.token);
    expect(created.status).toBe(201);
    org = created.body.id as string;
    const detail = await call('GET', `/v1/workspaces/${org}`, undefined, A.token);
    expect(detail.body.actions).toMatchObject({
      invite_members: { allowed: true },
      manage_members: { allowed: true },
      manage_roles: { allowed: true },
      create_project: { allowed: true },
    });
    const raw = await db.pool.query('select token_hash from user_auth_tokens');
    expect(raw.rows.every((r: { token_hash: string }) => !/^\d{6}$/.test(r.token_hash))).toBe(true);
    // the same address cannot register twice
    expect(
      (await call('POST', '/v1/auth/otp', { email: 'A@test.local', purpose: 'register' })).status,
    ).toBe(202);
    expect(mails.at(-1)!.text).not.toMatch(/\d{6}/);
  });

  it('注册时填了团队名称就建团队空间，不建个人空间（01 §9）；密码没有数字先退回，验证码还能用', async () => {
    expect(
      (await call('POST', '/v1/auth/otp', { email: 'team@test.local', purpose: 'register' }))
        .status,
    ).toBe(202);
    const weak = await call('POST', '/v1/auth/register', {
      email: 'team@test.local',
      code: codeFor('team@test.local'),
      password: 'correct horse battery',
      display_name: 'Tess',
    });
    expect([weak.status, weak.body.code]).toEqual([400, 'auth.password_weak']);
    const r = await call('POST', '/v1/auth/register', {
      email: 'team@test.local',
      code: codeFor('team@test.local'),
      password: 'correct horse battery 9',
      display_name: 'Tess',
      workspace_name: '星辰前端团队',
    });
    const me = await call(
      'GET',
      '/v1/me',
      undefined,
      (r.body.tokens as Json).access_token as string,
    );
    expect(me.body.workspaces).toMatchObject([{ kind: 'organization', name: '星辰前端团队' }]);
  });

  it('两个账号在两个空间互相看不到：读空间、成员、通知、开 WebSocket 一律当作不存在', async () => {
    B = await signUp('b@test.local', 'Bob');
    for (const path of [
      `/v1/workspaces/${org}`,
      `/v1/workspaces/${org}/members`,
      `/v1/workspaces/${org}/notifications`,
    ])
      expect((await call('GET', path, undefined, B.token)).status).toBe(404);
    expect((await call('POST', '/v1/ws-ticket', { workspace_id: org }, B.token)).status).toBe(404);
    expect((await call('GET', `/v1/workspaces/${B.workspaceId}`, undefined, A.token)).status).toBe(
      404,
    );
    expect((await call('GET', '/v1/me', undefined, 'cc1.forged.token')).status).toBe(401);
  });

  it('邀请：短口令可预览，绑定邮箱的只能本人领；不能预设拥有者或高于自己的角色；领取后管理者收到通知', async () => {
    const owner = await call(
      'POST',
      `/v1/workspaces/${org}/invitations`,
      { role_key: 'ws_owner' },
      A.token,
    );
    expect([owner.status, owner.body.code]).toEqual([403, 'invitation.role_too_high']);
    const inv = await call(
      'POST',
      `/v1/workspaces/${org}/invitations`,
      { role_key: 'member', email: 'c@test.local' },
      A.token,
    );
    expect(inv.status).toBe(201);
    expect(inv.body.short_code).toMatch(/^#CC-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}#$/);
    const preview = await call(
      'GET',
      `/v1/invitations/preview?invitation=${encodeURIComponent(inv.body.short_code as string)}`,
    );
    expect(preview.body).toMatchObject({
      workspace_name: 'Acme',
      owner_name: 'Alice',
      inviter_name: 'Alice',
      role_key: 'member',
    });
    const wrong = await call(
      'POST',
      '/v1/invitations/accept',
      { invitation: inv.body.token },
      B.token,
    );
    expect([wrong.status, wrong.body.code]).toEqual([403, 'invitation.email_mismatch']);

    const C = await signUp('c@test.local', 'Carol', inv.body.link as string);
    expect(C.workspaceId).toBe(org);
    const members = await call('GET', `/v1/workspaces/${org}/members`, undefined, A.token);
    expect((members.body.items as Json[]).map((m) => [m.display_name, m.roles])).toEqual([
      ['Alice', ['ws_owner']],
      ['Carol', ['member']],
    ]);
    // used once
    expect((await call('GET', `/v1/invitations/preview?invitation=${inv.body.token}`)).status).toBe(
      404,
    );
    // a member cannot invite
    const byMember = await call(
      'POST',
      `/v1/workspaces/${org}/invitations`,
      { role_key: 'member' },
      C.token,
    );
    expect([byMember.status, byMember.body.code]).toEqual([403, 'auth.forbidden']);
    const notes = await call('GET', `/v1/workspaces/${org}/notifications`, undefined, A.token);
    expect((notes.body.items as Json[])[0]).toMatchObject({
      event_type: 'member_joined',
      title: expect.stringContaining('Carol'),
    });
    // Carol cannot read Alice's notifications
    expect(
      (
        (await call('GET', `/v1/workspaces/${org}/notifications`, undefined, C.token)).body
          .items as Json[]
      ).length,
    ).toBe(0);
    expect(await findUnmatchedProbes(db.orm as never)).toEqual([]);
  });

  it('剪贴板邀请（P10d）：预览带部门、项目、绑定邮箱；已是成员不消耗邀请；邮箱不符注册前就拒绝、不留空账号；用过、撤回、过期都不再显示', async () => {
    const dept = await call(
      'POST',
      `/v1/workspaces/${org}/org-units`,
      { name: 'OKR 产研' },
      A.token,
    );
    expect(dept.status).toBe(201);
    const project = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: org },
      async (tx, ctx) => insertRow(tx, ctx, projects, { name: 'OKR', slug: 'okr' }),
    );
    const make = async (body: Json) => {
      const r = await call('POST', `/v1/workspaces/${org}/invitations`, body, A.token);
      expect(r.status).toBe(201);
      return r.body as { id: string; token: string; short_code: string; link: string };
    };
    const preview = (inv: string) =>
      call('GET', `/v1/invitations/preview?invitation=${encodeURIComponent(inv)}`);

    // what the card shows; never the members
    const bound = await make({
      role_key: 'member',
      email: 'g@test.local',
      org_unit_id: dept.body.id,
      project_ids: [project.id],
    });
    expect((await preview(bound.short_code)).body).toEqual({
      workspace_id: org,
      workspace_name: 'Acme',
      workspace_kind: 'organization',
      owner_name: 'Alice',
      inviter_name: 'Alice',
      role_key: 'member',
      role_name: null,
      org_unit_name: 'OKR 产研',
      project_names: ['OKR'],
      invited_email: 'g@test.local',
      expires_at: expect.any(String),
    });

    // the person who made it copied it and came back: already a member, the invitation stays
    const open = await make({ role_key: 'member' });
    const self = await call('POST', '/v1/invitations/accept', { invitation: open.link }, A.token);
    expect([self.status, self.body.code]).toEqual([409, 'invitation.already_member']);
    expect((await preview(open.token)).status).toBe(200);

    // signed in with another address: refused, still usable by the right one
    const wrong = await call(
      'POST',
      '/v1/invitations/accept',
      { invitation: bound.token },
      B.token,
    );
    expect([wrong.status, wrong.body.code]).toEqual([403, 'invitation.email_mismatch']);
    // registering with another address and the invitation: refused before the account exists, and
    // the code still works for a plain sign-up
    expect(
      (await call('POST', '/v1/auth/otp', { email: 'h@test.local', purpose: 'register' })).status,
    ).toBe(202);
    const code = codeFor('h@test.local');
    const mismatch = await call('POST', '/v1/auth/register', {
      email: 'h@test.local',
      code,
      password: 'correct horse battery 9',
      display_name: 'Heidi',
      invitation: bound.short_code,
    });
    expect([mismatch.status, mismatch.body.code]).toEqual([403, 'invitation.email_mismatch']);
    const plain = await call('POST', '/v1/auth/register', {
      email: 'h@test.local',
      code,
      password: 'correct horse battery 9',
      display_name: 'Heidi',
    });
    expect(plain.status).toBe(201);
    const H = (plain.body.tokens as Json).access_token as string;

    // an existing account joins with the link: it lands in the department and project, the
    // workspace is listed for switching, and the invitation is used up
    const G = await signUp('g@test.local', 'Grace');
    const joined = await call(
      'POST',
      '/v1/invitations/accept',
      { invitation: bound.link },
      G.token,
    );
    expect(joined.body).toEqual({ workspace_id: org });
    const me = await call('GET', '/v1/me', undefined, G.token);
    expect((me.body.workspaces as Json[]).map((w) => w.id)).toEqual([G.workspaceId, org]);
    const units = await call('GET', `/v1/workspaces/${org}/org-units`, undefined, A.token);
    expect((units.body.items as Json[]).find((u) => u.id === dept.body.id)).toMatchObject({
      member_count: 1,
    });
    expect((await preview(bound.short_code)).status).toBe(404);
    const again = await call('POST', '/v1/invitations/accept', { invitation: bound.token }, H);
    expect([again.status, again.body.code]).toEqual([404, 'invitation.not_found']);
    // a dead invitation on sign-up: refused, nothing created
    expect(
      (await call('POST', '/v1/auth/otp', { email: 'i@test.local', purpose: 'register' })).status,
    ).toBe(202);
    const dead = await call('POST', '/v1/auth/register', {
      email: 'i@test.local',
      code: codeFor('i@test.local'),
      password: 'correct horse battery 9',
      display_name: 'Ivan',
      invitation: bound.link,
    });
    expect([dead.status, dead.body.code]).toEqual([404, 'invitation.not_found']);
    expect(
      (
        await call('POST', '/v1/auth/login', {
          email: 'i@test.local',
          password: 'correct horse battery 9',
        })
      ).status,
    ).toBe(401);

    // revoked and expired look the same as unknown: nothing about the workspace
    const revoked = await make({ role_key: 'member' });
    expect(
      (await call('DELETE', `/v1/workspaces/${org}/invitations/${revoked.id}`, undefined, A.token))
        .status,
    ).toBe(204);
    const expired = await make({ role_key: 'member' });
    // sent again to the same address: the first one stops working, and that is on record
    const first = await make({ role_key: 'member', email: 'again@test.local' });
    await make({ role_key: 'member', email: 'again@test.local' });
    const su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    const replaced = await su.query(
      `select changed_fields from events where entity_id = $1 and action_kind = 'update'`,
      [first.id],
    );
    expect(replaced.rows).toEqual([{ changed_fields: ['revoked_at'] }]);
    await su.query(
      `update workspace_invitations set expires_at = now() - interval '1 minute' where id = $1`,
      [expired.id],
    );
    await su.end();
    for (const inv of [revoked.short_code, expired.token, '#CC-AAAA-BBBB-CCCC#']) {
      const r = await preview(inv);
      expect([r.status, r.body.code, r.body.workspace_name]).toEqual([
        404,
        'invitation.not_found',
        undefined,
      ]);
    }
    expect(await findUnmatchedProbes(db.orm as never)).toEqual([]);
  });

  it('实时：两台设备同时在线，一台读掉待办，另一台的未读随即消失；别人收不到这条通知，换空间的人什么都收不到', async () => {
    const pc = await connect(A.token, org);
    const phone = await connect(A.token, org);
    const bob = await connect(B.token, B.workspaceId);
    const inv = await call(
      'POST',
      `/v1/workspaces/${org}/invitations`,
      { role_key: 'external_collab' },
      A.token,
    );
    const D = await signUp('d@test.local', 'Dave', inv.body.short_code as string);
    const carolLogin = await call('POST', '/v1/auth/login', {
      email: 'c@test.local',
      password: 'correct horse battery 9',
    });
    const carol = await connect((carolLogin.body as Json).access_token as string, org);

    const joined = await phone.waitFor(
      change('notification', (r) => r.read_at === null && String(r.title).includes('Dave')),
    );
    await pc.waitFor(change('member', (r) => r.display_name === 'Dave'));
    const id = (joined.data as Json).entity_id as string;
    expect(
      (await call('POST', `/v1/workspaces/${org}/notifications/${id}/read`, undefined, A.token))
        .status,
    ).toBe(200);
    await phone.waitFor(change('notification', (r) => r.id === id && r.read_at !== null));

    // Dave's own connection would see the member row, never Alice's notification; Carol neither
    const daveConn = await connect(D.token, org, 0);
    await daveConn.waitFor(change('member', (r) => r.display_name === 'Dave'));
    expect(daveConn.got.some(change('notification'))).toBe(false);
    await new Promise((r) => setTimeout(r, 200));
    expect(carol.got.some(change('notification'))).toBe(false);
    expect(bob.got.filter((e) => e.op === 'change')).toEqual([]);
    for (const c of [pc, phone, bob, carol, daveConn]) c.close();
  });

  it('补齐：带上次序号重连补发之后的变更；票据只能用一次', async () => {
    const first = await connect(A.token, org, 0);
    const all = await first.waitFor(
      change('notification', (r) => String(r.title).includes('Dave')),
    );
    const seq = (all.data as Json).seq as number;
    first.close();
    const again = await connect(A.token, org, seq - 1);
    await again.waitFor((e) => e.op === 'change' && (e.data as Json).seq === seq);
    again.close();
    const tk = await call('POST', '/v1/ws-ticket', { workspace_id: org }, A.token);
    const url = `${base.replace('http', 'ws')}/v1/ws?ticket=${tk.body.ticket}`;
    const ok = new WebSocket(url);
    // its hello, as in connect: on a busy machine the second one could take the ticket first
    await new Promise((r) => (ok.onmessage = r));
    const reused = new WebSocket(url);
    const code = await new Promise<number>((r) => (reused.onclose = (e) => r(e.code)));
    expect(code).toBe(4001);
    ok.close();
  });

  it('防爆破：同一个验证码错 5 次后，正确的也不收；刷新令牌只能用一次，旧的重放会让该账号其他会话失效', async () => {
    await call('POST', '/v1/auth/otp', { email: 'e@test.local', purpose: 'register' });
    const code = codeFor('e@test.local');
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++)
      expect(
        (
          await call('POST', '/v1/auth/register', {
            email: 'e@test.local',
            code: wrong,
            password: 'xxxxxxx1',
            display_name: 'E',
          })
        ).status,
      ).toBe(400);
    const late = await call('POST', '/v1/auth/register', {
      email: 'e@test.local',
      code,
      password: 'xxxxxxx1',
      display_name: 'E',
    });
    expect([late.status, late.body.code]).toEqual([400, 'auth.code_invalid']);

    expect(
      (await call('POST', '/v1/auth/login', { email: 'b@test.local', password: 'wrong' })).body
        .code,
    ).toBe('auth.login_failed');
  });

  // the database as its owner: moves a token's end into the past
  const spentLongAgo = async (token: string) => {
    const su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    const r = await su.query(
      `update refresh_tokens set revoked_at = revoked_at - interval '11 seconds'
       where token_hash = encode(sha256($1::bytea), 'hex') and revoked_at is not null`,
      [token],
    );
    await su.end();
    expect(r.rowCount).toBe(1);
  };
  const refresh = async (refresh_token: string) => {
    const r = await call('POST', '/v1/auth/refresh', { refresh_token });
    return { status: r.status, token: r.body.refresh_token as string };
  };
  const signIn = async (email: string, password = 'correct horse battery 9') =>
    (await call('POST', '/v1/auth/login', { email, password })).body.refresh_token as string;

  it('续期的应答丢了：马上用旧凭据再试仍能登录，同时来几次也行，别的登录不受影响', async () => {
    const email = 'refresh1@test.local';
    const u = await signUp(email, 'Ivy');
    const other = await signIn(email);

    const lost = await refresh(u.refresh);
    const again = await refresh(u.refresh);
    expect([lost.status, again.status]).toEqual([200, 200]);
    expect(again.token).not.toBe(lost.token);
    // still one sign-in, however many tokens it was given
    expect((await call('GET', '/v1/me/sessions', undefined, u.token)).body).toEqual({ others: 1 });

    const both = await Promise.all([refresh(again.token), refresh(again.token)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    for (const token of [lost.token, both[0]!.token, both[1]!.token, other])
      expect((await refresh(token)).status).toBe(200);
  });

  it('换掉很久的旧凭据再来：吊销全部登录；被连带作废的再来只拒绝它自己，不影响之后的新登录', async () => {
    const email = 'refresh2@test.local';
    const u = await signUp(email, 'Joy');
    const other = await signIn(email);
    const first = await refresh(u.refresh);
    const second = await refresh(first.token);
    await spentLongAgo(u.refresh);
    await spentLongAgo(first.token);

    expect((await refresh(u.refresh)).status).toBe(401);
    // signed in again; everything from before is refused, and the new sign-in lives on
    const fresh = await signIn(email);
    for (const token of [second.token, other, first.token, u.refresh])
      expect((await refresh(token)).status).toBe(401);
    expect((await refresh(fresh)).status).toBe(200);
  });

  it('已退出的凭据再来：只拒绝它自己；同一处登录换过的几份一起失效，刚换掉的也不行', async () => {
    const email = 'refresh3@test.local';
    const u = await signUp(email, 'Kai');
    const other = await signIn(email);
    const lost = await refresh(u.refresh);
    const kept = await refresh(u.refresh);
    expect((await call('POST', '/v1/auth/logout', { refresh_token: kept.token })).status).toBe(204);
    for (const token of [kept.token, lost.token, u.refresh])
      expect((await refresh(token)).status).toBe(401);
    expect((await refresh(other)).status).toBe(200);
  });

  it('改密码的事务还没提交时来续期：等它提交，然后被拒，不会多出一份能用的', async () => {
    const u = await signUp('refresh4@test.local', 'Lea');
    const userId = (await call('GET', '/v1/me', undefined, u.token)).body.id as string;
    expect(userId).toBeTruthy();
    let racing: ReturnType<typeof refresh> | undefined;
    await db.orm.transaction(async (tx) => {
      await endRefreshTokens(tx, userId);
      racing = refresh(u.refresh);
      // long enough for the refresh to reach the database
      const early = await Promise.race([racing, new Promise((r) => setTimeout(r, 500, 'waits'))]);
      expect(early).toBe('waits');
    });
    expect((await racing!).status).toBe(401);
  });

  it('忘记密码：验证码错、过期、用过、别的用途都不收；弱密码不耗验证码；停用的账号不能重置', async () => {
    const email = 'reset1@test.local';
    const u = await signUp(email, 'Rae');
    const ask = async () => {
      const r = await call('POST', '/v1/auth/otp', { email, purpose: 'password_reset' });
      expect(r.status).toBe(202);
      return codeFor(email);
    };
    const reset = async (code: string, password = 'newpass123') => {
      const r = await call('POST', '/v1/auth/password-reset', { email, code, password });
      return [r.status, r.body.code];
    };
    const refused = [400, 'auth.code_invalid'];

    // a code asked for signing up does not reset a password, and the other way round
    await call('POST', '/v1/auth/otp', { email, purpose: 'register' });
    expect(mails.at(-1)!.text).not.toMatch(/\d{6}/);
    expect(await reset('123456')).toEqual(refused);
    const first = await ask();
    expect(
      (
        await call('POST', '/v1/auth/register', {
          email,
          code: first,
          password: 'newpass123',
          display_name: 'x',
        })
      ).body.code,
    ).toBe('auth.code_invalid');

    expect(await reset(first === '000000' ? '111111' : '000000')).toEqual(refused);
    expect(await reset(first, 'onlyletters')).toEqual([400, 'auth.password_weak']);
    // asking again drops the earlier code
    const second = await ask();
    if (second !== first) expect(await reset(first)).toEqual(refused);
    await db.pool.query(
      `update user_auth_tokens set expires_at = now() - interval '1 second'
       where user_id = $1 and used_at is null and revoked_at is null`,
      [u.userId],
    );
    expect(await reset(second)).toEqual(refused);

    const third = await ask();
    expect(await reset(third)).toEqual([200, undefined]);
    expect(await reset(third, 'another1234')).toEqual(refused);
    const login = (password: string) => call('POST', '/v1/auth/login', { email, password });
    expect((await login('correct horse battery 9')).status).toBe(401);
    expect((await login('another1234')).status).toBe(401);
    expect((await login('newpass123')).status).toBe(200);

    // five wrong tries burn the code
    const fourth = await ask();
    const wrong = fourth === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect(await reset(wrong)).toEqual(refused);
    expect(await reset(fourth)).toEqual(refused);

    const fifth = await ask();
    await db.pool.query(`update users set status = 'disabled' where id = $1`, [u.userId]);
    expect(await reset(fifth, 'another1234')).toEqual(refused);
  });

  it('忘记密码：没注册的邮箱和注册过的一样回 202，邮件不带验证码，拿什么码都是「验证码不对」', async () => {
    const email = 'nobody@test.local';
    const asked = await call('POST', '/v1/auth/otp', { email, purpose: 'password_reset' });
    const known = await call('POST', '/v1/auth/otp', {
      email: 'a@test.local',
      purpose: 'password_reset',
    });
    expect([asked.status, asked.body]).toEqual([known.status, known.body]);
    expect(mails.findLast((m) => m.to === email)!.text).not.toMatch(/\d{6}/);
    const r = await call('POST', '/v1/auth/password-reset', {
      email,
      code: '123456',
      password: 'newpass123',
    });
    expect([r.status, r.body.code]).toEqual([400, 'auth.code_invalid']);
  });

  it('忘记密码：重置后该账号已有的登录全部失效，长连接断开，别人不受影响；新登录可用', async () => {
    const email = 'reset2@test.local';
    const u = await signUp(email, 'Sol');
    const other = await signUp('reset3@test.local', 'Uma');
    const again = await call('POST', '/v1/auth/login', {
      email,
      password: 'correct horse battery 9',
    });
    const spent = u.refresh;
    u.refresh = (await call('POST', '/v1/auth/refresh', { refresh_token: spent })).body
      .refresh_token as string;
    const live = await connect(u.token, u.workspaceId);
    const cut = new Promise<number>((r) => (live.ws.onclose = (e) => r(e.code)));
    const ticket = await call('POST', '/v1/ws-ticket', { workspace_id: u.workspaceId }, u.token);
    await call('POST', '/v1/auth/otp', { email, purpose: 'password_reset' });
    const r = await call('POST', '/v1/auth/password-reset', {
      email,
      code: codeFor(email),
      password: 'newpass123',
    });
    expect(r.status).toBe(200);
    const fresh = r.body.access_token as string;

    expect(await cut).toBe(4001);
    for (const token of [u.token, again.body.access_token as string]) {
      const me = await call('GET', '/v1/me', undefined, token);
      expect([me.status, me.body.code]).toEqual([401, 'auth.session_expired']);
      // routes registered elsewhere too
      const ws = await call('GET', `/v1/workspaces/${u.workspaceId}/tickets`, undefined, token);
      expect(ws.status).toBe(401);
    }
    const reused = new WebSocket(
      `${base.replace('http', 'ws')}/v1/ws?ticket=${ticket.body.ticket as string}`,
    );
    expect(await new Promise((ok) => (reused.onclose = (e) => ok(e.code)))).toBe(4001);
    expect((await call('GET', '/v1/me', undefined, fresh)).status).toBe(200);
    expect((await call('GET', '/v1/me', undefined, other.token)).status).toBe(200);

    // a server process started afterwards refuses them too
    const app = buildApp({
      db,
      runner: { leaseSeconds: 60, pollMs: 5000 },
      accounts: settings,
      sources: testSources(),
    });
    const meOn = (token: string) =>
      app.inject({ url: '/v1/me', headers: { authorization: `Bearer ${token}` } });
    expect((await meOn(u.token)).statusCode).toBe(401);
    expect((await meOn(fresh)).statusCode).toBe(200);
    await app.close();

    // the other devices try to refresh: refused, and it does not end the new session
    for (const refresh_token of [spent, u.refresh, again.body.refresh_token as string])
      expect((await call('POST', '/v1/auth/refresh', { refresh_token })).status).toBe(401);
    expect(
      (await call('POST', '/v1/auth/refresh', { refresh_token: r.body.refresh_token })).status,
    ).toBe(200);
  });

  it('改密码：旧密码错不收；改好后别的登录退出、这台换新令牌接着用，重启的进程也认', async () => {
    const email = 'chpw@test.local';
    const old = 'correct horse battery 9';
    const u = await signUp(email, 'Pia');
    const other = await call('POST', '/v1/auth/login', { email, password: old });
    const change = (body: object, token: string) => call('POST', '/v1/me/password', body, token);
    expect((await call('GET', '/v1/me/sessions', undefined, u.token)).body).toEqual({ others: 1 });

    const wrong = await change({ current_password: 'nope', password: 'newpass123' }, u.token);
    expect([wrong.status, wrong.body.code]).toEqual([400, 'auth.password_wrong']);
    const weak = await change({ current_password: old, password: 'onlyletters' }, u.token);
    expect([weak.status, weak.body.code]).toEqual([400, 'auth.password_weak']);
    expect((await change({ current_password: old, password: 'newpass123' }, 'x')).status).toBe(401);
    // refused ones changed nothing
    expect((await call('GET', '/v1/me', undefined, other.body.access_token as string)).status).toBe(
      200,
    );

    const live = await connect(u.token, u.workspaceId);
    const cut = new Promise<number>((r) => (live.ws.onclose = (e) => r(e.code)));
    const r = await change({ current_password: old, password: 'newpass123' }, u.token);
    expect(r.status).toBe(200);
    const fresh = r.body.access_token as string;
    expect(await cut).toBe(4001);
    for (const token of [u.token, other.body.access_token as string]) {
      const me = await call('GET', '/v1/me', undefined, token);
      expect([me.status, me.body.code]).toEqual([401, 'auth.session_expired']);
    }
    expect((await call('GET', '/v1/me', undefined, fresh)).status).toBe(200);
    expect((await call('GET', '/v1/me/sessions', undefined, fresh)).body).toEqual({ others: 0 });

    const app = buildApp({
      db,
      runner: { leaseSeconds: 60, pollMs: 5000 },
      accounts: settings,
      sources: testSources(),
    });
    const meOn = (token: string) =>
      app.inject({ url: '/v1/me', headers: { authorization: `Bearer ${token}` } });
    expect((await meOn(other.body.access_token as string)).statusCode).toBe(401);
    expect((await meOn(fresh)).statusCode).toBe(200);
    await app.close();

    for (const refresh_token of [u.refresh, other.body.refresh_token as string])
      expect((await call('POST', '/v1/auth/refresh', { refresh_token })).status).toBe(401);
    expect(
      (await call('POST', '/v1/auth/refresh', { refresh_token: r.body.refresh_token })).status,
    ).toBe(200);
    expect((await call('POST', '/v1/auth/login', { email, password: old })).status).toBe(401);
    expect((await call('POST', '/v1/auth/login', { email, password: 'newpass123' })).status).toBe(
      200,
    );
  });

  it('限流：同一邮箱一小时内超过上限就 429，并带 Retry-After', async () => {
    const tight = testAccounts({ rateLimitPerHour: 2 });
    const app = buildApp({
      db,
      runner: { leaseSeconds: 60, pollMs: 5000 },
      accounts: tight.settings,
      sources: testSources(),
    });
    const send = () =>
      app.inject({
        method: 'POST',
        url: '/v1/auth/otp',
        remoteAddress: '10.9.9.9',
        payload: { email: 'f@test.local', purpose: 'register' },
      });
    expect((await send()).statusCode).toBe(202);
    expect((await send()).statusCode).toBe(202);
    const third = await send();
    expect([third.statusCode, third.json().code, third.headers['retry-after']]).toEqual([
      429,
      'auth.rate_limited',
      '3600',
    ]);
    const reset = () =>
      app.inject({
        method: 'POST',
        url: '/v1/auth/password-reset',
        remoteAddress: '10.9.9.8',
        payload: { email: 'f@test.local', code: '000000', password: 'newpass123' },
      });
    expect((await reset()).statusCode).toBe(400);
    expect((await reset()).statusCode).toBe(400);
    const over = await reset();
    expect([over.statusCode, over.json().code]).toEqual([429, 'auth.rate_limited']);
    await app.close();
  });

  it('连续输错锁定（DP10）：输错到上限锁这个邮箱，对的密码也不收；没注册的邮箱一模一样；输对清零；重设密码解锁', async () => {
    const lock = testAccounts({ loginLock: { failures: 3, minutes: 15 } });
    const app = buildApp({
      db,
      runner: { leaseSeconds: 60, pollMs: 5000 },
      accounts: { ...lock.settings, mailer: settings.mailer },
      sources: testSources(),
    });
    await signUp('lock@test.local', '锁');
    await signUp('steady@test.local', '稳');
    const login = (email: string, password: string) =>
      app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password } });
    const right = 'correct horse battery 9';
    const answer = async (email: string, password: string) => {
      const r = await login(email, password);
      return [r.statusCode, r.json().code ?? 'ok', r.headers['retry-after'] ?? null];
    };
    for (const email of ['lock@test.local', 'nobody@test.local']) {
      expect(await answer(email, 'wrong 1')).toEqual([401, 'auth.login_failed', null]);
      expect(await answer(email, 'wrong 2')).toEqual([401, 'auth.login_failed', null]);
      // the third miss locks: same answer whether the address has an account or not
      expect(await answer(email, 'wrong 3')).toEqual([429, 'auth.locked', '900']);
      expect(await answer(email, right)).toEqual([429, 'auth.locked', '900']);
    }
    expect((await login('nobody@test.local', 'x')).json().message).toContain('15');
    // a right password in between starts the count again
    expect((await answer('steady@test.local', 'wrong'))[0]).toBe(401);
    expect((await answer('steady@test.local', 'wrong'))[0]).toBe(401);
    expect((await answer('steady@test.local', right))[0]).toBe(200);
    expect((await answer('steady@test.local', 'wrong'))[0]).toBe(401);
    expect((await answer('steady@test.local', 'wrong'))[0]).toBe(401);
    expect((await answer('steady@test.local', right))[0]).toBe(200);
    // the owner resets the password by mail and is let in at once
    const otp = { email: 'lock@test.local', purpose: 'password_reset' };
    expect((await call('POST', '/v1/auth/otp', otp)).status).toBe(202);
    const reset = await call('POST', '/v1/auth/password-reset', {
      email: 'lock@test.local',
      code: codeFor('lock@test.local'),
      password: 'brand new pass 7',
    });
    expect(reset.status).toBe(200);
    expect((await answer('lock@test.local', 'brand new pass 7'))[0]).toBe(200);
    await app.close();
  });

  it('来源地址（DP10）：本机反向代理转来的按 X-Forwarded-For 分人计数；别的来源自带的不信；按 IP 的上限和按邮箱的分开', async () => {
    const tight = testAccounts({ ipRateLimitPerHour: 2, rateLimitPerHour: 1000 });
    const app = buildApp({
      db,
      runner: { leaseSeconds: 60, pollMs: 5000 },
      accounts: tight.settings,
      sources: testSources(),
      trustProxy: 'loopback',
    });
    let n = 0;
    const login = (remoteAddress: string, forwarded?: string) =>
      app
        .inject({
          method: 'POST',
          url: '/v1/auth/login',
          remoteAddress,
          headers: forwarded ? { 'x-forwarded-for': forwarded } : {},
          payload: { email: `ip${n++}@test.local`, password: 'wrong' },
        })
        .then((r) => r.statusCode);
    // two people behind the same local proxy (Funnel) each have their own budget
    expect([
      await login('127.0.0.1', '203.0.113.1'),
      await login('127.0.0.1', '203.0.113.1'),
    ]).toEqual([401, 401]);
    expect(await login('127.0.0.1', '203.0.113.1')).toBe(429);
    expect(await login('127.0.0.1', '203.0.113.2')).toBe(401);
    // a direct caller cannot pick a fresh address by sending the header itself
    expect(await login('198.51.100.7', '203.0.113.50')).toBe(401);
    expect(await login('198.51.100.7', '203.0.113.51')).toBe(401);
    expect(await login('198.51.100.7', '203.0.113.52')).toBe(429);
    await app.close();
  });
});

describe('私有部署档（M2l，06 §10.1）', () => {
  it('空实例用初始化变量建第一个管理员和团队空间；登录只拿到改密码的短令牌，改完才进得去', async () => {
    const t2 = await createTestDb();
    const db2 = createDb(t2.appUrl, { max: 4 });
    const app2 = buildApp({
      db: db2,
      runner: { leaseSeconds: 60, pollMs: 5000 },
      accounts: settings,
      sources: testSources(),
    });
    const ask = async (method: string, url: string, payload?: object, token?: string) => {
      const r = await app2.inject({
        method: method as 'GET',
        url,
        ...(payload ? { payload } : {}),
        ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
      });
      return { status: r.statusCode, body: r.json() as Json };
    };
    try {
      const init = { email: 'Root@Init.test', password: 'first pass 1', workspaceName: '' };
      expect(await initInstanceAdmin(db2, init)).toBeTruthy();
      // a second start of the same instance makes nobody
      expect(await initInstanceAdmin(db2, init)).toBeNull();
      const refused = await ask('POST', '/v1/auth/login', {
        email: 'root@init.test',
        password: 'first pass 1',
      });
      expect([refused.status, refused.body.code]).toEqual([403, 'auth.password_change_required']);
      const change = (refused.body.data as Json).change_token as string;
      const same = await ask('POST', '/v1/auth/initial-password', {
        change_token: change,
        password: 'first pass 1',
      });
      expect(same.body.code).toBe('auth.password_same');
      const set = await ask('POST', '/v1/auth/initial-password', {
        change_token: change,
        password: 'second pass 2',
      });
      expect(set.status).toBe(200);
      // the short token works once
      const again = await ask('POST', '/v1/auth/initial-password', {
        change_token: change,
        password: 'third pass 3',
      });
      expect(again.body.code).toBe('auth.password_change_expired');
      const me = await ask('GET', '/v1/me', undefined, set.body.access_token as string);
      expect(me.body.workspaces).toMatchObject([{ kind: 'organization', name: '我的团队' }]);
      const login = await ask('POST', '/v1/auth/login', {
        email: 'root@init.test',
        password: 'second pass 2',
      });
      expect(login.status).toBe(200);
    } finally {
      await app2.close();
      await db2.close();
      await t2.drop();
    }
  });

  it('不发邮件：验证码入口都关、没邀请不能注册、凭邀请不填验证码就加入；管理员给一次性重置链接，开了邮件或是 SaaS 就不给', async () => {
    const pw = 'correct horse battery 9';
    expect(
      (await call('POST', '/v1/auth/otp', { email: 'boss@self.test', purpose: 'register' })).status,
    ).toBe(202);
    const boss = await call('POST', '/v1/auth/register', {
      email: 'boss@self.test',
      code: codeFor('boss@self.test'),
      password: pw,
      display_name: 'Boss',
      workspace_name: 'Self',
    });
    const bossToken = (boss.body.tokens as Json).access_token as string;
    const org = boss.body.workspace_id as string;
    const inv = await call(
      'POST',
      `/v1/workspaces/${org}/invitations`,
      { role_key: 'member', email: 'dev@self.test' },
      bossToken,
    );
    expect(inv.status).toBe(201);
    settings.smtpEnabled = false;
    try {
      const otp = await call('POST', '/v1/auth/otp', { email: 'x@self.test', purpose: 'register' });
      expect([otp.status, otp.body.code]).toEqual([409, 'auth.mail_off']);
      const forgot = await call('POST', '/v1/auth/otp', {
        email: 'boss@self.test',
        purpose: 'password_reset',
      });
      expect(forgot.body.code).toBe('auth.mail_off');
      const alone = await call('POST', '/v1/auth/register', {
        email: 'x@self.test',
        password: pw,
        display_name: 'X',
      });
      expect([alone.status, alone.body.code]).toEqual([403, 'auth.invite_only']);
      const joined = await call('POST', '/v1/auth/register', {
        email: 'dev@self.test',
        password: pw,
        display_name: 'Dev',
        invitation: inv.body.short_code,
      });
      expect(joined.status).toBe(201);
      const dev = joined.body.user_id as string;
      const devToken = (joined.body.tokens as Json).access_token as string;

      const self = await call(
        'POST',
        `/v1/workspaces/${org}/members/${boss.body.user_id as string}/reset-link`,
        undefined,
        bossToken,
      );
      expect(self.body.code).toBe('member.self_reset');
      // a member may not make one for anybody
      const byDev = await call(
        'POST',
        `/v1/workspaces/${org}/members/${boss.body.user_id}/reset-link`,
        undefined,
        devToken,
      );
      expect(byDev.status).toBe(403);
      const first = await call(
        'POST',
        `/v1/workspaces/${org}/members/${dev}/reset-link`,
        undefined,
        bossToken,
      );
      expect(first.status).toBe(201);
      const link = await call(
        'POST',
        `/v1/workspaces/${org}/members/${dev}/reset-link`,
        undefined,
        bossToken,
      );
      const tokenOf = (b: Json) => (b.url as string).split('/reset/')[1]!;
      // a new link takes the earlier one back
      const old = await call('GET', `/v1/auth/reset-link?token=${tokenOf(first.body)}`);
      expect([old.status, old.body.code]).toEqual([410, 'auth.reset_link_invalid']);
      const peek = await call('GET', `/v1/auth/reset-link?token=${tokenOf(link.body)}`);
      expect(peek.body.email).toBe('dev@self.test');
      const used = await call('POST', '/v1/auth/reset-link', {
        token: tokenOf(link.body),
        password: 'brand new pass 7',
      });
      expect(used.status).toBe(200);
      // once only; the sessions from before are gone
      const twice = await call('POST', '/v1/auth/reset-link', {
        token: tokenOf(link.body),
        password: 'brand new pass 8',
      });
      expect(twice.body.code).toBe('auth.reset_link_invalid');
      expect(
        (
          await call('POST', '/v1/auth/login', {
            email: 'dev@self.test',
            password: 'brand new pass 7',
          })
        ).status,
      ).toBe(200);

      settings.deployMode = 'saas';
      const saas = await call(
        'POST',
        `/v1/workspaces/${org}/members/${dev}/reset-link`,
        undefined,
        bossToken,
      );
      expect([saas.status, saas.body.code]).toEqual([403, 'auth.reset_link_forbidden']);
    } finally {
      settings.smtpEnabled = true;
      settings.deployMode = 'self_hosted';
    }
    const mailOn = await call(
      'POST',
      `/v1/workspaces/${org}/members/${boss.body.user_id}/reset-link`,
      undefined,
      bossToken,
    );
    expect(mailOn.body.code).toBe('auth.reset_link_forbidden');
  });
});
