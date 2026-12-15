// 服务端电脑跑在真的 Docker 里（06 §16.8 docker、§16.14，AC5-2）：AI 第一次用个人电脑时排队、环境控制器起容器，
// 容器里的执行器拿这次开机的码登记、连回网关，命令以普通用户跑、读不到执行器自己的钥匙；休眠删掉容器、磁盘留着，
// 再用时叫醒、文件还在。本机没有 Docker 时跳过；开发机没装 gVisor，用 runc（隔离程度照实记 container）。
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMPUTER_TOOL_DEFAULTS, computerTools } from '../src/ai/computer-tools.ts';
import { throughOutlet } from '../src/ai/outlet.ts';
import type { AiSessionLease } from '../src/ai/sessions.ts';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { COMPUTER_LABEL, dockerProvider } from '../src/service/docker-provider.ts';
import {
  ENV_CONTROLLER_DEFAULTS,
  startEnvController,
  type EnvController,
} from '../src/service/env-controller.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { claimOnly, newAiSession, type AiSession } from './ai/seed.ts';

const REPO = path.resolve(import.meta.dirname, '../../..');
const hasDocker = (() => {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
})();

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
let controller: EnvController;
let session: AiSession;
let lease: AiSessionLease;
let env = '';
let call = 0;
const { settings } = testAccounts();
const sources = testSources();
const provider = dockerProvider({ runtime: 'runc', executorDir: REPO });

async function use(name: string, args: object) {
  const tool = computerTools(db, {
    ...COMPUTER_TOOL_DEFAULTS,
    offlineWaitMs: 120_000,
    servers: { provider: 'docker', isolation: 'container' },
  }).find((x) => x.name === name)!;
  const who = { sessionId: session.sessionId, userId: A.userId, workspaceId: A.workspaceId };
  const envId = (await tool.env!(who)) ?? undefined;
  const callKey = `d${++call}`;
  const r = await throughOutlet(
    db,
    {
      lease,
      callKey,
      sessionId: session.sessionId,
      tool: { name: tool.name, version: tool.version, effect: tool.effect },
      args,
      envId,
    },
    async (idempotencyKey) => {
      const out = await tool.run(args, {
        ...who,
        idempotencyKey,
        outlet: { durableSessionId: lease.durableSessionId, token: lease.token, callKey },
        envId,
        signal: AbortSignal.timeout(180_000),
      });
      return { value: out.text };
    },
  );
  return String(r);
}

const row = async () =>
  (
    await su.query<{ state: string; provider_ref: string | null; isolation_level: string }>(
      'select state, provider_ref, isolation_level from ai_environments where id = $1',
      [env],
    )
  ).rows[0]!;

describe.skipIf(!hasDocker)('Docker 里的服务端电脑', () => {
  beforeAll(async () => {
    t = await createTestDb();
    db = createDb(t.appUrl, { max: 8 });
    su = new pg.Client({ connectionString: t.superUrl });
    await su.connect();
    A = await seedSpace(db, 'docker-computer');
    server = buildApp({
      db,
      runner: { leaseSeconds: 60, pollMs: 100 },
      accounts: settings,
      sources,
    });
    // the gateway has to be reachable from the containers
    const base = new URL(await server.listen({ port: 0, host: '127.0.0.1' }));
    controller = startEnvController({
      db,
      provider,
      masterKey: sources.masterKey,
      settings: {
        ...ENV_CONTROLLER_DEFAULTS,
        gatewayUrl: `http://host.docker.internal:${base.port}`,
      },
      onError: (e) => console.error('controller', e),
    });
    session = await newAiSession(db, A);
    lease = await claimOnly(su, db, session);
  }, 120_000);

  afterAll(async () => {
    await controller?.stop();
    if (env) await provider.destroy(`cc-env-${env}`).catch(() => undefined);
    await server?.close();
    await su?.end();
    await db?.close();
    await t?.drop();
  });

  it('第一次用时起容器、执行器连回来；命令以普通用户跑，碰不到执行器的钥匙', async () => {
    const out = await use('computer_run', {
      command:
        'id -u; echo kept > note.txt; ls /var/lib/cc-computer 2>&1 | head -1; touch /usr/x 2>&1 | head -1',
      wait_seconds: 60,
    });
    expect(out).toContain('Exit code 0.');
    expect(out).toMatch(/^1000$/m);
    expect(out).toMatch(/Permission denied/);
    expect(out).toMatch(/Read-only file system/);
    const [{ id }] = (
      await su.query<{ id: string }>(`select id from ai_environments where env_key = $1`, [
        `personal:${A.userId}`,
      ])
    ).rows as [{ id: string }];
    env = id;
    expect(await row()).toMatchObject({
      state: 'online',
      isolation_level: 'container',
      provider_ref: `cc-env-${env}`,
    });
    expect(
      execFileSync('docker', ['ps', '-q', '--filter', `label=${COMPUTER_LABEL}=${env}`])
        .toString()
        .trim(),
    ).not.toBe('');
  }, 240_000);

  it('休眠删掉容器、留下磁盘；再用时叫醒，文件还在', async () => {
    await su.query(
      `update ai_environments set last_active_at = now() - interval '1 hour' where id = $1`,
      [env],
    );
    await su.query(
      `update ai_env_leases set expires_at = now() - interval '1 second' where env_id = $1`,
      [env],
    );
    await controller.tick();
    expect((await row()).state).toBe('suspended');
    expect(await provider.status(`cc-env-${env}`)).toBe('missing');

    const out = await use('computer_run', {
      command: 'cat note.txt; echo $HOME',
      wait_seconds: 60,
    });
    expect(out).toContain('Exit code 0.');
    expect(out).toContain('kept');
    expect(out).toContain('/home/work');
    expect((await row()).state).toBe('online');
  }, 240_000);
});
