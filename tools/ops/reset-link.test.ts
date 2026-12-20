// Tests for `pnpm ops:reset-link <email>` (docs/06 §17.1 items 12, 16.10).
import crypto from 'node:crypto';
import { loadConfig } from '@cloudcraft/config';
import {
  buildApp,
  createDb,
  createWorkspace,
  ensureCheckerRole,
  events,
  migrateDatabase,
  schema,
  withWorkspaceTx,
  type AccountSettings,
  type Db,
} from '@cloudcraft/server';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueOpsResetLink } from './reset-link.ts';

async function createTempDb() {
  const c = loadConfig();
  const url = (user: string, password: string, dbName: string) =>
    `postgres://${user}:${encodeURIComponent(password)}@${c.CC_PG_HOST}:${c.CC_PG_PORT}/${dbName}`;
  const name = `cc_ops_${crypto.randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({
    connectionString: url('postgres', c.CC_PG_SUPERUSER_PASSWORD, 'postgres'),
  });
  await admin.connect();
  try {
    await ensureCheckerRole(
      url('postgres', c.CC_PG_SUPERUSER_PASSWORD, 'postgres'),
      c.CC_PG_CHECKER_PASSWORD,
    );
    await admin.query(`create database ${name} owner cc_migrator`);
  } finally {
    await admin.end();
  }
  const init = new pg.Client({
    connectionString: url('postgres', c.CC_PG_SUPERUSER_PASSWORD, name),
  });
  await init.connect();
  try {
    await init.query(`create extension if not exists pg_bigm;
      alter schema public owner to cc_migrator;
      revoke all on schema public from public;
      grant usage on schema public to cc_app;`);
  } finally {
    await init.end();
  }
  const migratorUrl = url('cc_migrator', c.CC_PG_MIGRATOR_PASSWORD, name);
  await migrateDatabase(migratorUrl);
  return {
    appUrl: url('cc_app', c.CC_PG_APP_PASSWORD, name),
    migratorUrl,
    async drop() {
      const a = new pg.Client({
        connectionString: url('postgres', c.CC_PG_SUPERUSER_PASSWORD, 'postgres'),
      });
      await a.connect();
      try {
        await a.query(`drop database if exists ${name} with (force)`);
      } finally {
        await a.end();
      }
    },
  };
}

describe('DP11d pnpm ops:reset-link', () => {
  let tdb: Awaited<ReturnType<typeof createTempDb>>;
  let db: Db;
  let userId: string;
  let workspaceId: string;
  let app: ReturnType<typeof buildApp>;

  const email = 'dp11reset@test.local';
  const accounts: AccountSettings = {
    authSecret: 'test-auth-secret-0123456789abcdef',
    otpPepper: 'test-otp-pepper-0123456789abcdef',
    rateLimitPerHour: 1000,
    ipRateLimitPerHour: 1000,
    loginLock: { failures: 5, minutes: 15 },
    mailer: { send: async () => {} },
    publicUrl: 'http://cloudcraft.test',
    deployMode: 'self_hosted',
    registerMode: 'open',
    smtpEnabled: false,
  };

  beforeAll(async () => {
    tdb = await createTempDb();
    db = createDb(tdb.appUrl);
    const [u] = await db.orm
      .insert(schema.users)
      .values({ email, displayName: 'DP11 Reset' })
      .returning();
    userId = u!.id;
    workspaceId = await db.orm.transaction(async (tx) => {
      const ctx = await createWorkspace(tx, userId, {
        kind: 'organization',
        slug: 'dp11reset',
        name: 'dp11reset',
      });
      return ctx.workspaceId;
    });
    app = buildApp({
      db,
      runner: { leaseSeconds: 30, pollMs: 100 },
      accounts,
      sources: { masterKey: crypto.randomBytes(32), connectors: new Map() },
    });
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    await tdb.drop();
  });

  it('打出可用的一次性重置链接，重设密码后能登录，再用同一链接失败，并记安全审计日志', async () => {
    const out = await issueOpsResetLink({
      appUrl: tdb.appUrl,
      migratorUrl: tdb.migratorUrl,
      settings: accounts,
      email,
    });
    expect(out.email).toBe(email);
    expect(out.url).toMatch(/^http:\/\/cloudcraft\.test\/reset\/[A-Za-z0-9_-]+$/);
    const token = out.url.split('/reset/')[1]!;

    // 1. Preview works
    const preview = await app.inject({
      method: 'GET',
      url: `/v1/auth/reset-link?token=${encodeURIComponent(token)}`,
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().email).toBe(email);

    // 2. Use once to set a new strong password -> 200 & token pair
    const newPassword = 'OpsReset!2026Strong';
    const used = await app.inject({
      method: 'POST',
      url: '/v1/auth/reset-link',
      payload: { token, password: newPassword },
    });
    expect(used.statusCode).toBe(200);
    expect(used.json().access_token).toBeTruthy();

    // 3. Reusing the same link fails with 410
    const reused = await app.inject({
      method: 'POST',
      url: '/v1/auth/reset-link',
      payload: { token, password: 'Another!2026Strong' },
    });
    expect(reused.statusCode).toBe(410);
    expect(reused.json().code).toBe('auth.reset_link_invalid');

    // 4. Login with the new password works
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email, password: newPassword },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().access_token).toBeTruthy();

    // 5. Security audit event recorded in workspace
    const auditRows = await withWorkspaceTx(db, { userId, workspaceId }, (tx) =>
      tx
        .select()
        .from(events)
        .where(
          and(
            eq(events.eventCategory, 'security_audit'),
            eq(events.entityType, 'password_reset_links'),
            eq(events.entityId, userId),
          ),
        ),
    );
    expect(auditRows.length).toBe(1);
    expect((auditRows[0]!.afterSnapshot as Record<string, unknown>)?.via).toBe('ops_cli');
  });
});
