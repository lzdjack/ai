// 服务端电脑的提供方测试（06 §16.8、§16.14），docker（AC5-2）和 k8s（AC5-3）跑同一套：AI 第一次用个人电脑时排队、
// 环境控制器起电脑，电脑里的执行器拿这次开机的码登记、连回网关，命令以普通用户跑、读不到执行器自己的钥匙；休眠删掉
// 电脑、磁盘留着，再用时叫醒、文件还在。出网（AC4d-3）：电脑直接连不出去，经中继到出口代理，密钥只是占位符、发往
// 规则写的地址时才换成真值，云元数据拦下。开发机没装 gVisor，用 runc（隔离程度照实记 container）。
import https from 'node:https';
import os from 'node:os';
import type net from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMPUTER_TOOL_DEFAULTS, computerTools } from '../src/ai/computer-tools.ts';
import { throughOutlet } from '../src/ai/outlet.ts';
import type { AiSessionLease } from '../src/ai/sessions.ts';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { updateAiEgress } from '../src/service/ai-egress-service.ts';
import { startEgressProxy, type EgressProxy } from '../src/service/egress-proxy.ts';
import { refOf } from '../src/service/computer-inside.ts';
import { egressCa } from '../src/service/egress-tls.ts';
import type { EnvProvider } from '../src/service/env-provider.ts';
import type { ComputerIsolation, ComputerProvider } from '@cloudcraft/core-protocol';
import {
  ENV_CONTROLLER_DEFAULTS,
  startEnvController,
  type EnvController,
} from '../src/service/env-controller.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { claimOnly, newAiSession, type AiSession } from './ai/seed.ts';

export interface ProviderUnderTest {
  title: string;
  name: ComputerProvider;
  provider: EnvProvider;
  /** 提供方那边还有没有这台电脑在跑的东西 */
  alive: (envId: string) => Promise<boolean>;
  /** 每台电脑一个 microVM（kata）：电脑里是自己的内核，不是宿主机的 */
  ownKernel?: boolean;
  /** 新电脑记的隔离程度，和服务端同一个算法（Docker 的 auto 要先查这台机器）；不填按提供方报的 */
  isolation?: () => Promise<ComputerIsolation>;
}

/** 同一套提供方测试（AC5-2 docker、AC5-3 k8s）：本机没有对应环境时整组跳过 */
export function serverComputerSuite(p: ProviderUnderTest | null, skipTitle: string) {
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
  let egress: EgressProxy;
  let upstream: https.Server;
  let upPort = 0;
  const seen: string[] = [];
  const { settings } = testAccounts();
  const sources = testSources();

  async function use(name: string, args: object) {
    const tool = computerTools(db, {
      ...COMPUTER_TOOL_DEFAULTS,
      offlineWaitMs: 120_000,
      servers: {
        provider: p!.name,
        isolation: p!.isolation ?? (async () => p!.provider.capabilities().isolation),
        pilots: null,
      },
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

  describe.skipIf(!p)(p?.title ?? skipTitle, () => {
    const provider = p?.provider as EnvProvider;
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
      // a site on this machine the rules let the personal computer reach, with a secret
      const upCa = await egressCa(testSources().masterKey);
      upstream = https.createServer(await upCa.leafFor('localhost'), (req, res) => {
        seen.push(`${req.url} ${req.headers.authorization}`);
        res.end('site-ok');
      });
      await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
      upPort = (upstream.address() as net.AddressInfo).port;
      await updateAiEgress(db, sources.masterKey, A.userId, A.workspaceId, {
        rev: 0,
        upload_limit_mb: 20,
        rules: [
          {
            host: `localhost:${upPort}`,
            path_prefix: '/api',
            write: false,
            kinds: ['personal'],
            secret_env: 'SITE_TOKEN',
            secret_value: 'site-secret-0042',
            note: '',
          },
        ],
      });
      const ca = await egressCa(sources.masterKey);
      egress = await startEgressProxy({
        db,
        masterKey: sources.masterKey,
        ca,
        settings: { host: '127.0.0.1', port: 0, extraCaPem: upCa.certPem },
        onError: (e) => console.error('egress', e),
      });
      controller = startEnvController({
        db,
        provider,
        masterKey: sources.masterKey,
        ca,
        settings: {
          ...ENV_CONTROLLER_DEFAULTS,
          gatewayUrl: `http://host.docker.internal:${base.port}`,
          egressAddress: `host.docker.internal:${egress.port}`,
        },
        onError: (e) => console.error('controller', e),
      });
      session = await newAiSession(db, A);
      lease = await claimOnly(su, db, session);
    }, 120_000);

    afterAll(async () => {
      await controller?.stop();
      if (env) await provider.destroy(refOf(env)).catch(() => undefined);
      await egress?.close();
      upstream?.close();
      await server?.close();
      await su?.end();
      await db?.close();
      await t?.drop();
    });

    it('第一次用时起容器、执行器连回来；命令以普通用户跑，碰不到执行器的钥匙', async () => {
      const out = await use('computer_run', {
        command:
          'id -u; echo kept > note.txt; ls /var/lib/cc-computer 2>&1 | head -1; touch /usr/x 2>&1 | head -1; echo "kernel $(uname -r)"',
        wait_seconds: 60,
      });
      expect(out).toContain('Exit code 0.');
      expect(out).toMatch(/^1000$/m);
      expect(out).toMatch(/Permission denied/);
      expect(out).toMatch(/Read-only file system/);
      const kernel = /^kernel (.+)$/m.exec(out)?.[1];
      if (p!.ownKernel) expect(kernel).not.toBe(os.release());
      const [{ id }] = (
        await su.query<{ id: string }>(`select id from ai_environments where env_key = $1`, [
          `personal:${A.userId}`,
        ])
      ).rows as [{ id: string }];
      env = id;
      expect(await row()).toMatchObject({
        state: 'online',
        isolation_level: await (p!.isolation?.() ?? p!.provider.capabilities().isolation),
        provider_ref: refOf(env),
      });
      expect(await p!.alive(env)).toBe(true);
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
      expect(await provider.status(refOf(env))).toBe('missing');
      expect(await p!.alive(env)).toBe(false);

      const out = await use('computer_run', {
        command: 'cat note.txt; echo $HOME',
        wait_seconds: 60,
      });
      expect(out).toContain('Exit code 0.');
      expect(out).toContain('kept');
      expect(out).toContain('/home/work');
      expect((await row()).state).toBe('online');
    }, 240_000);

    it('出网只经出口代理：直接连不出去；占位符发往规则写的地址换成真值；云元数据拦下', async () => {
      const js = (code: string) => `NODE_USE_ENV_PROXY=1 node -e ${JSON.stringify(code)}`;
      const out = await use('computer_run', {
        command: [
          'echo "token=$SITE_TOKEN"',
          // straight out, around the proxy: the computer's network has no way out
          `${js(`fetch('http://host.docker.internal:${upPort}/',{signal:AbortSignal.timeout(5000)}).then(()=>console.log('direct-open'),()=>console.log('direct-closed'))`).replace('NODE_USE_ENV_PROXY=1 ', '')}`,
          js(
            `fetch('https://localhost:${upPort}/api/x',{headers:{authorization:'Bearer '+process.env.SITE_TOKEN}}).then(r=>r.text()).then(t=>console.log('site='+t),e=>console.log('site-failed',e.cause?.code??e.message))`,
          ),
          js(
            `fetch('http://169.254.169.254/latest/meta-data/').then(r=>console.log('metadata-open',r.status),e=>console.log('metadata-closed',e.cause?.message))`,
          ),
        ].join('; '),
        wait_seconds: 60,
      });
      expect(out).toMatch(/token=ccph_[A-Za-z0-9_-]{40}/);
      expect(out).not.toContain('site-secret-0042');
      expect(out).toContain('direct-closed');
      expect(out).toContain('site=site-ok');
      expect(seen.at(-1)).toBe('/api/x Bearer site-secret-0042');
      // Node tunnels plain HTTP too: the proxy refuses the tunnel and says why in its record
      expect(out).toContain('metadata-closed');
      await expect
        .poll(async () =>
          (
            await su.query<{ reason: string }>(
              `select reason from ai_egress_events where env_id = $1 and outcome = 'blocked'`,
              [env],
            )
          ).rows.map((r) => r.reason),
        )
        .toContain('egress.metadata_address');
    }, 240_000);
  });
}
