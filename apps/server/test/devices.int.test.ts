// Scenario test of phone pushes (docs/06 §2.8 devices, §3.7 D10, §13.6 item 4; 07 M3e): a phone signs
// up with the session it is signed in with; a notice for the phone is pushed to it, with the ticket it
// opens; the person's 「推送到这台手机」 switch keeps a kind off the phone; a refresh keeps the phone
// signed up; signing out stops the pushes; a token the push service calls gone is cleared; another
// account signing in on the same phone takes it over.
import type { DeviceList, PhonePush, PushChannel } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { runPhonePushes } from '../src/service/device-service.ts';
import { notify } from '../src/service/notify-service.ts';
import type { PushChannelAdapter, PushResult } from '../src/service/push-channels.ts';
import { createTestDb, type TestDb } from './db.ts';
import { testAccounts, testSources } from './fixtures.ts';

let t: TestDb;
let db: Db;
let server: ReturnType<typeof buildApp>;
const { settings, mails } = testAccounts();

/** the push service: what it got, and what it answers per token */
const sent: { token: string; push: PhonePush }[] = [];
const answer = new Map<string, PushResult>();
const apns: PushChannelAdapter = {
  channel: 'apns',
  send: async (token, push) => {
    sent.push({ token, push });
    return answer.get(token) ?? 'ok';
  },
};
const channels = new Map<PushChannel, PushChannelAdapter>([['apns', apns]]);
const flush = () => runPhonePushes(db, 'test', channels);

type Json = Record<string, unknown>;
async function call(method: 'GET' | 'POST' | 'PUT', url: string, body?: object, token?: string) {
  const res = await server.inject({
    method,
    url,
    ...(body ? { payload: body } : {}),
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: res.statusCode, body: (res.body ? res.json() : null) as Json };
}

async function signUp(email: string) {
  await call('POST', '/v1/auth/otp', { email, purpose: 'register' });
  const code = /\b(\d{6})\b/.exec([...mails].reverse().find((m) => m.to === email)!.text)![1];
  const r = await call('POST', '/v1/auth/register', {
    email,
    code,
    password: 'correct horse battery 9',
    display_name: email.split('@')[0],
  });
  expect(r.status).toBe(201);
  const tk = r.body.tokens as Json;
  return {
    access: tk.access_token as string,
    refresh: tk.refresh_token as string,
    userId: r.body.user_id as string,
    workspaceId: r.body.workspace_id as string,
  };
}

const tell = (u: { userId: string; workspaceId: string }, eventType: string, ticket: string) =>
  withWorkspaceTx(db, { userId: u.userId, workspaceId: u.workspaceId }, (tx, ctx) =>
    notify(tx, ctx, u.userId, {
      eventType,
      dedupeKey: `${eventType}:${ticket}`,
      refType: 'ticket',
      refId: ticket,
      title: 'TK-7 需要你审核',
      body: '登录页按钮错位',
      severity: 'normal',
    }),
  );

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
});

afterAll(async () => {
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('锁屏推送（M3e）', () => {
  it('登记后推送带工单；按类型关掉不推；续签照推；退出登录后不再推', async () => {
    const u = await signUp('push-a@test.local');
    const phone = crypto.randomUUID();
    const reg = (refresh: string, token = 'tok-a') =>
      call(
        'PUT',
        `/v1/me/devices/${phone}`,
        { platform: 'ios', refresh_token: refresh, push_channel: 'apns', push_token: token },
        u.access,
      );

    // someone else's session or a made-up one is refused
    expect((await reg('x'.repeat(40))).status).toBe(401);
    expect((await reg(u.refresh)).status).toBe(204);
    const list = (await call('GET', '/v1/me/devices', undefined, u.access))
      .body as unknown as DeviceList;
    expect(list.items).toMatchObject([{ id: phone, platform: 'ios', push_on: true }]);

    const ticket = crypto.randomUUID();
    await tell(u, 'merge_review', ticket);
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      token: 'tok-a',
      push: {
        ref_type: 'ticket',
        ref_id: ticket,
        kind: 'review',
        workspace_id: u.workspaceId,
        title: 'TK-7 需要你审核',
      },
    });

    // 「测试结果」 is off for the phone by default, and the person turns 「审核」 off too
    expect(
      (
        await call(
          'PUT',
          `/v1/workspaces/${u.workspaceId}/notify-settings`,
          { kinds: [{ key: 'review', mobile: false }] },
          u.access,
        )
      ).status,
    ).toBe(200);
    await tell(u, 'retest_passed', crypto.randomUUID());
    await tell(u, 'round_delivered', crypto.randomUUID());
    await flush();
    expect(sent).toHaveLength(1);

    // a refreshed session keeps the phone signed up
    const r = await call('POST', '/v1/auth/refresh', { refresh_token: u.refresh });
    const refreshed = r.body.refresh_token as string;
    await tell(u, 'retest_ready', crypto.randomUUID());
    await flush();
    expect(sent).toHaveLength(2);

    // signed out: no more pushes, and the list says so
    expect((await call('POST', '/v1/auth/logout', { refresh_token: refreshed })).status).toBe(204);
    await tell(u, 'retest_ready', crypto.randomUUID());
    await flush();
    expect(sent).toHaveLength(2);
    const after = (await call('GET', '/v1/me/devices', undefined, u.access))
      .body as unknown as DeviceList;
    expect(after.items[0]!.push_on).toBe(false);
  });

  it('推送服务说令牌失效就清掉；同一台手机换账号登录归新账号', async () => {
    const a = await signUp('push-b@test.local');
    const b = await signUp('push-c@test.local');
    const phone = crypto.randomUUID();
    const put = (u: typeof a, token: string) =>
      call(
        'PUT',
        `/v1/me/devices/${phone}`,
        { platform: 'ios', refresh_token: u.refresh, push_channel: 'apns', push_token: token },
        u.access,
      );

    expect((await put(a, 'gone-1')).status).toBe(204);
    answer.set('gone-1', 'gone');
    const before = sent.length;
    await tell(a, 'merge_review', crypto.randomUUID());
    await flush();
    expect(sent.length).toBe(before + 1);
    await tell(a, 'retest_ready', crypto.randomUUID());
    await flush();
    expect(sent.length).toBe(before + 1);

    // b signs in on the same phone: a's list no longer has it, b's pushes go to it
    expect((await put(b, 'tok-c')).status).toBe(204);
    expect(
      ((await call('GET', '/v1/me/devices', undefined, a.access)).body as unknown as DeviceList)
        .items,
    ).toEqual([]);
    await tell(a, 'merge_review', crypto.randomUUID());
    await tell(b, 'merge_review', crypto.randomUUID());
    await flush();
    expect(sent.slice(before + 1).map((s) => s.token)).toEqual(['tok-c']);
  });
});
