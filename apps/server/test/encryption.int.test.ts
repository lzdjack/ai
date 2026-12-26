// 数据加密 (M3r, docs/06 §2.10 end-to-end tier): the workspace key is made on the owner's computer and
// the platform only ever sees its public half and copies sealed to the holders and to executors.
// Turning it on seals the secrets the platform kept; after that a secret in clear is refused and one
// sealed to the workspace key is kept as sent. A holder who lost their device signs in on another,
// types their recovery code and opens what is stored (the ledger's acceptance: 丢设备后用恢复钥匙找回
// 密文). An executor gets the workspace key only after a holder compared its fingerprint. Turning it
// off hands every secret back to the platform and drops the key and its copies.
import crypto from 'node:crypto';
import {
  RUNNER_PATHS,
  importPrivate,
  keyHash,
  newKeyPair,
  newRecoveryCode,
  openWith,
  sealTo,
  sealedId,
  unwrapWithCode,
  vouch,
  wrapWithCode,
  type CredentialEnvelope,
  type EncryptionStatus,
  type MyHolderKey,
  type SealedSecretList,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, users, workspaceMembers } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { rpc, runnerKeys } from './runner-rpc.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
let zhouId = '';
let linId = '';
const PASSWORD = 'Env-Pass-4417';

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'e2e-a');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(new Map() as never),
  });
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const roleId = async (key: string) =>
      (await tx.select().from(roles).where(eq(roles.key, key)))[0]!.id;
    for (const [name, role] of [
      ['zhou', 'ws_admin'],
      ['lin', 'member'],
    ] as const) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}@e2e.test`, displayName: name })
        .returning();
      if (name === 'zhou') zhouId = u!.id;
      else linId = u!.id;
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: await roleId(role),
        scopeType: 'workspace',
      });
    }
  });
});
afterAll(async () => {
  await su?.end();
  await server?.close();
  await db?.close();
  await t?.drop();
});

type Res = { status: number; body: Record<string, unknown> };

/** a signed-in /admin of a user */
async function admin(userId: string) {
  const h = await server.inject({
    method: 'POST',
    url: `/v1/workspaces/${A.workspaceId}/admin-handoff`,
    headers: { authorization: `Bearer ${signAccessToken(settings, userId)}` },
  });
  expect(h.statusCode).toBeLessThan(300);
  const res = await server.inject({
    method: 'POST',
    url: '/v1/auth/admin-handoff/exchange',
    payload: { token: (h.json() as { token: string }).token },
  });
  const cookie = `cc_admin=${/cc_admin=([^;]+)/.exec(res.headers['set-cookie'] as string)![1]}`;
  const csrf = (res.json() as { csrf_token: string }).csrf_token;
  return async (method: string, url: string, payload?: unknown): Promise<Res> => {
    const r = await server.inject({
      method: method as 'GET',
      url: `/admin/api/encryption${url}`,
      payload: payload as object,
      headers: { cookie, 'x-csrf-token': csrf },
    });
    return { status: r.statusCode, body: r.body ? (r.json() as Record<string, unknown>) : {} };
  };
}

/** the workbench's calls, as a user */
async function api(userId: string, method: string, url: string, payload?: unknown): Promise<Res> {
  const r = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${signAccessToken(settings, userId)}` },
  });
  return { status: r.statusCode, body: r.body ? (r.json() as Record<string, unknown>) : {} };
}

const secretRows = async () =>
  (
    await su.query(
      `select id, protection, ciphertext, wrapped_dek, recovery_key_id from secret_items
        where workspace_id = $1 and credential_class = 'workspace_secret' order by created_at`,
      [A.workspaceId],
    )
  ).rows as {
    id: string;
    protection: string;
    ciphertext: string;
    wrapped_dek: string | null;
    recovery_key_id: string | null;
  }[];

describe('数据加密（M3r，06 §2.10）', () => {
  it('只有所有者能打开；打开后明文被拒、密文照收；丢设备后用恢复码找回密文；执行器核对后才拿到钥匙；关闭后交还平台', async () => {
    const ws = A.workspaceId;
    const accounts = `/projects/${A.projectId}/environments`;

    // a test environment account kept the managed way before it is turned on
    const e = await api(A.userId, 'POST', accounts, {
      env_code: 'test',
      name: 'test',
      env_tier: 'test_gate',
      entry_url: 'http://env.test/',
    });
    expect(e.status).toBe(201);
    const envUrl = `${accounts}/${e.body.id as string}/accounts`;
    const account = {
      role_name: 'staff',
      credential_type: 'password',
      account_name: 'emp_test01',
      data_permission: 'read_write',
    };
    expect((await api(A.userId, 'POST', envUrl, { ...account, secret: PASSWORD })).status).toBe(
      201,
    );
    expect((await secretRows())[0]).toMatchObject({ protection: 'platform' });

    // the owner's computer: the workspace key, the owner's own key wrapped with their recovery code,
    // and the owner's copy of the workspace key
    const wsKey = await newKeyPair();
    const mine = await newKeyPair();
    const code = newRecoveryCode();
    const enable = {
      public_key: wsKey.publicKey,
      holder_public_key: mine.publicKey,
      holder_private_key: await wrapWithCode(code, mine.privateKey),
      escrow: await sealTo(mine.publicKey, sealedId(ws, 'workspace_key'), {
        private_key: wsKey.privateKey,
      }),
    };

    // an admin who is not the owner may not turn it on
    const zhou = await admin(zhouId);
    expect(await zhou('POST', '/enable', enable)).toMatchObject({
      status: 403,
      body: { code: 'encryption.owner_only' },
    });
    const owner = await admin(A.userId);
    const on = await owner('POST', '/enable', enable);
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ mode: 'e2e', am_holder: true, secret_count: 1 });

    // what the platform kept is sealed to the workspace key now, nothing of it left in clear
    const [kept] = await secretRows();
    expect(kept).toMatchObject({ protection: 'workspace', wrapped_dek: null });
    expect(kept!.ciphertext).not.toContain(PASSWORD);
    expect(
      (
        await su.query(
          'select count(*)::int n from recovery_keys where workspace_id = $1 and scope = $2',
          [ws, 'workspace_recovery'],
        )
      ).rows[0].n,
    ).toBe(1);

    // any member reads the key to seal to; a secret in clear is refused, a sealed one kept as sent
    const key = (await api(linId, 'GET', '/encryption/key')).body.key as { public_key: string };
    expect(key.public_key).toBe(wsKey.publicKey);
    const clear = await api(A.userId, 'POST', envUrl, {
      ...account,
      role_name: 'lead',
      secret: PASSWORD,
    });
    expect([clear.status, clear.body.code]).toEqual([400, 'encryption.plaintext_refused']);
    const SECOND = 'Sealed-Pass-9031';
    const sealed = await api(A.userId, 'POST', envUrl, {
      ...account,
      role_name: 'lead',
      sealed_secret: await sealTo(key.public_key, sealedId(ws, 'env_account'), { secret: SECOND }),
    });
    expect(sealed.status).toBe(201);
    const stored = await secretRows();
    expect(stored).toHaveLength(2);
    expect(stored.every((r) => r.protection === 'workspace')).toBe(true);
    expect(JSON.stringify(stored)).not.toContain(SECOND);
    // sealed to a key that is not the live one: refused
    const other = await newKeyPair();
    const stale = await api(A.userId, 'POST', envUrl, {
      ...account,
      role_name: 'ops',
      sealed_secret: await sealTo(other.publicKey, sealedId(ws, 'env_account'), { secret: SECOND }),
    });
    expect([stale.status, stale.body.code]).toEqual([409, 'encryption.key_changed']);

    // the owner lost their computer: on a new one they sign in, fetch their wrapped key, type the
    // recovery code, open their copy of the workspace key and with it every stored secret
    const me = (await owner('GET', '/me')).body as unknown as MyHolderKey;
    expect(await unwrapWithCode('0000-0000-0000-0000-0000-0000', me.private_key)).toBeNull();
    const myPriv = await unwrapWithCode(code.join('-').toLowerCase(), me.private_key);
    expect(myPriv).not.toBeNull();
    const opened = await openWith(await importPrivate(myPriv!), me.escrow!);
    const wsPriv = opened.private_key as string;
    expect(wsPriv).toBe(wsKey.privateKey);
    const list = (await owner('GET', '/secrets')).body as unknown as SealedSecretList;
    const plain = await Promise.all(
      list.items.map(async (s) => openWith(await importPrivate(wsPriv), s.ciphertext)),
    );
    expect(plain.map((p) => p.secret).sort()).toEqual([PASSWORD, SECOND].sort());
    // someone who is not a holder gets nothing to open
    expect((await zhou('GET', '/secrets')).body.code).toBe('encryption.not_holder');

    // an executor registered after: waiting until a holder compared its fingerprint
    const { token } = await withWorkspaceTx(db, { userId: A.userId, workspaceId: ws }, (tx, ctx) =>
      issueEnrollToken(tx, ctx, { name: 'r-e2e' }),
    );
    const rk = runnerKeys();
    const reg = await server.inject({
      method: 'POST',
      url: RUNNER_PATHS.registerRunner,
      payload: { enroll_token: token, ...rk.fields },
    });
    expect(reg.statusCode).toBe(200);
    const runner = { id: (reg.json() as { runner_id: string }).runner_id, secret: rk.secret };
    const before = await rpc(server, runner, 'sealedKeys', {});
    expect(before.status).toBe(200);
    expect(before.body.workspace_key).toBeNull();
    const status = (await owner('GET', '')).body as unknown as EncryptionStatus;
    const row = status.runners.find((r) => r.runner_id === runner.id)!;
    expect(row).toMatchObject({ state: 'waiting', public_key: rk.execPublic });
    const grant = {
      key_id: row.key_id!,
      envelope: await sealTo(row.public_key!, sealedId(ws, 'workspace_key'), {
        private_key: wsPriv,
      }),
      vouch: await vouch(wsPriv, await keyHash(row.public_key!)),
    };
    // a copy sealed to some other key than the one compared is refused
    expect(
      (
        await owner('POST', `/runners/${runner.id}/grant`, {
          ...grant,
          envelope: await sealTo(other.publicKey, sealedId(ws, 'workspace_key'), {
            private_key: wsPriv,
          }),
        })
      ).body.code,
    ).toBe('encryption.wrong_key');
    expect((await owner('POST', `/runners/${runner.id}/grant`, grant)).status).toBe(200);
    const after = (await rpc(server, runner, 'sealedKeys', {})).body.workspace_key as {
      envelope: CredentialEnvelope;
    };
    const execKey = crypto.createPrivateKey(rk.execKey).export({ type: 'pkcs8', format: 'der' });
    const onRunner = await openWith(
      await importPrivate(execKey.toString('base64')),
      after.envelope,
    );
    expect(onRunner.private_key).toBe(wsPriv);

    // replacing the key: every secret sealed again, the holders stay as they were (same date, same
    // person who asked them), the checked executor gets the new key, the key says it was replaced
    const was = (await owner('GET', '')).body as unknown as EncryptionStatus;
    const newKey = await newKeyPair();
    const myNew = await newKeyPair();
    const rotated = await owner('POST', '/rotate', {
      public_key: newKey.publicKey,
      my_key: {
        public_key: myNew.publicKey,
        private_key: await wrapWithCode(newRecoveryCode(), myNew.privateKey),
      },
      escrows: [
        {
          user_id: A.userId,
          escrow: await sealTo(myNew.publicKey, sealedId(ws, 'workspace_key'), {
            private_key: newKey.privateKey,
          }),
        },
      ],
      runners: [
        {
          key_id: row.key_id!,
          envelope: await sealTo(row.public_key!, sealedId(ws, 'workspace_key'), {
            private_key: newKey.privateKey,
          }),
          vouch: await vouch(newKey.privateKey, await keyHash(row.public_key!)),
        },
      ],
      secrets: await Promise.all(
        list.items.map(async (s, i) => ({
          id: s.id,
          ciphertext: await sealTo(newKey.publicKey, sealedId(ws, 'env_account'), plain[i]!),
        })),
      ),
    });
    expect(rotated.status).toBe(200);
    const now = rotated.body as unknown as EncryptionStatus;
    expect(now.workspace_key).toMatchObject({ public_key: newKey.publicKey, replaced: true });
    expect(was.workspace_key).toMatchObject({ replaced: false });
    expect(now.workspace_key!.created_by).toBe(was.workspace_key!.created_by);
    expect(now.holders.map((h) => [h.user_id, h.since, h.invited_by])).toEqual(
      was.holders.map((h) => [h.user_id, h.since, h.invited_by]),
    );
    expect(now.runners.find((r) => r.runner_id === runner.id)).toMatchObject({ state: 'granted' });

    // turning it off: the owner hands every secret back opened, the key and its copies go
    const off = await owner('POST', '/disable', {
      secrets: list.items.map((s, i) => ({ id: s.id, value: plain[i]! })),
    });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ mode: 'platform', holders: [] });
    const back = await secretRows();
    expect(back.every((r) => r.protection === 'platform' && r.wrapped_dek)).toBe(true);
    expect((await api(linId, 'GET', '/encryption/key')).body.key).toBeNull();
    expect((await rpc(server, runner, 'sealedKeys', {})).body.workspace_key).toBeNull();
    expect(
      (
        await su.query(
          'select count(*)::int n from workspace_recovery_escrows where workspace_id = $1',
          [ws],
        )
      ).rows[0].n,
    ).toBe(0);
    // each copy deleted and each executor's key taken back left its record, without the copy itself
    const leaks = await su.query(
      `select p.table_name from audit_probe p
        where p.table_name in ('workspace_recovery_escrows', 'runner_keys')
          and not exists (select 1 from events e where e.entity_id = p.row_id and e.txid = p.txid)`,
    );
    expect(leaks.rows).toEqual([]);
    const dropped = await su.query<{ before: Record<string, unknown> }>(
      `select before_snapshot as before from events
        where entity_type = 'workspace_recovery_escrows' and action_kind = 'bind_change'`,
    );
    expect(dropped.rowCount).toBeGreaterThan(0);
    expect(Object.keys(dropped.rows[0]!.before).sort()).toEqual(['recovery_key_id', 'user_id']);
    // and a secret in clear is taken again
    expect(
      (await api(A.userId, 'POST', envUrl, { ...account, role_name: 'ops', secret: PASSWORD }))
        .status,
    ).toBe(201);
  });
});
