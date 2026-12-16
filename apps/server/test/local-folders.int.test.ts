// 本机代码目录 (M3k; docs/06 §10, §13.6 第 3 项): folders on the computer a personal space's desktop
// client runs on, as the space's kernel.local connector. The server reaches them only through that
// computer's Bot executor tunnel (answered here by the executor's own code on real repositories in a
// temporary folder); only folders picked there are readable; the repositories' Bot steps go to that
// executor only; a merge into a checked-out branch with uncommitted changes is refused.
// (A computer that is not connected answers local_folder.offline once the call times out: no other
// process holds its tunnel either. Not waited for here.)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  KERNEL_LOCAL,
  MergeRefused,
  RUNNER_PATHS,
  pluginParts,
  type HeartbeatResponse,
  type RemoteRepo,
  type StepAssignment,
  type TunnelPluginCall,
} from '@cloudcraft/core-protocol';
import { mrIid } from '@cloudcraft/kernel-git';
import { answerLocalCall, localFolders } from '@cloudcraft/kernel-git/local';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { connectors, projects, repos, users } from '../src/db/schema/index.ts';
import { createWorkspace, insertRow } from '../src/db/write.ts';
import { PLAN_SCHEMA_VERSION, type Plan } from '../src/orchestrator/advance.ts';
import { pgOrchestrator } from '../src/orchestrator/flow.ts';
import { kernelLocal } from '../src/service/local-folders.ts';
import { kernelConnectors } from '../src/service/plugins.ts';
import { createThisComputer } from '../src/service/runner-admin-service.ts';
import {
  attachRepos,
  createConnector,
  remoteRepos,
  updateConnector,
} from '../src/service/source-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { openTunnel, rpc, runnerKeys } from './runner-rpc.ts';

let t: TestDb;
let db: Db;
const sources = testSources(kernelConnectors());
const app = () =>
  buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: testAccounts().settings,
    sources,
  });
let server: ReturnType<typeof app>;
let base: string;

const g = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .toString()
    .trim();

/** a repository with one commit on main, and hooks that would show if a push ran them */
function repoAt(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  g(dir, 'add', '.');
  g(dir, 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, '.git/hooks/pre-receive'), '#!/bin/sh\nexit 1\n', {
    mode: 0o755,
  });
  fs.writeFileSync(path.join(dir, '.git/hooks/post-receive'), '#!/bin/sh\ntouch HOOK_RAN\n', {
    mode: 0o755,
  });
  return dir;
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  server = app();
  await server.ready();
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-local-')));
}, 60_000);

afterAll(async () => {
  await server?.close();
  await db?.close();
  await t?.drop();
  fs.rmSync(base, { recursive: true, force: true });
});

const asUser = <T>(s: Space, fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: s.userId, workspaceId: s.workspaceId }, fn);

async function personalSpace(slug: string): Promise<Space> {
  const [user] = await db.orm
    .insert(users)
    .values({ email: `${slug}@test.local`, displayName: slug })
    .returning();
  const { workspaceId, projectId } = await db.orm.transaction(async (tx) => {
    const ctx = await createWorkspace(tx, user!.id, { kind: 'personal', slug, name: slug });
    const p = await insertRow(tx, ctx, projects, { name: `${slug} project`, slug: 'main' });
    return { workspaceId: ctx.workspaceId, projectId: p.id };
  });
  return { userId: user!.id, workspaceId, projectId, flowId: '' };
}

interface Runner {
  id: string;
  secret: string;
}
async function thisComputer(s: Space, name: string): Promise<Runner> {
  const made = await createThisComputer(db, s.userId, s.workspaceId, { name, role: 'bot' });
  const keys = runnerKeys();
  const res = await server.inject({
    method: 'POST',
    url: RUNNER_PATHS.registerRunner,
    payload: { enroll_token: made.token, ...keys.fields },
  });
  expect(res.statusCode).toBe(200);
  return { id: made.runner.id, secret: keys.secret };
}

const heartbeat = async (r: Runner) => {
  const res = await rpc(server, r, 'heartbeatAndPoll', { free_slots: 1, leases: [] });
  expect(res.status).toBe(200);
  return (res.body as unknown as HeartbeatResponse).assigned as StepAssignment[];
};

/**
 * The executor's tunnel answering kernel.local calls with its own code, for `allowed` folders; its
 * heartbeats go over it too, as the executor's do (another tunnel would take its place).
 */
async function answering(r: Runner, allowed: string[]) {
  const tunnel = await openTunnel(server, r);
  if ('refused' in tunnel) throw new Error(`refused ${tunnel.refused}`);
  const c = localFolders({ allowed: () => allowed });
  const incoming = new Map<string, { got: string[]; head?: TunnelPluginCall['head'] }>();
  const waiting = new Map<number, (r: { result?: HeartbeatResponse }) => void>();
  let seq = 0;
  tunnel.ws.on('message', (d: Buffer) => {
    const f = JSON.parse(d.toString()) as TunnelPluginCall;
    if (f.op !== 'plugin_call')
      return waiting.get((f as unknown as { id: number }).id)?.(f as never);
    const got = incoming.get(f.id) ?? { got: [] };
    incoming.set(f.id, got);
    got.got[f.part] = f.data;
    got.head ??= f.head;
    if (got.got.filter((x) => x !== undefined).length < f.parts || !got.head) return;
    incoming.delete(f.id);
    expect(got.head.module_id).toBe(KERNEL_LOCAL);
    void answerLocalCall(c, got.head.path, Buffer.from(got.got.join(''), 'base64')).then((a) => {
      const parts = pluginParts(Buffer.from(JSON.stringify(a.body)));
      parts.forEach((data, part) =>
        tunnel.ws.send(
          JSON.stringify({
            op: 'plugin_reply',
            id: f.id,
            part,
            parts: parts.length,
            ...(part === 0
              ? { head: { status: a.status, headers: { 'content-type': 'application/json' } } }
              : {}),
            data,
          }),
        ),
      );
    });
  });
  const beat = () =>
    new Promise<StepAssignment[]>((resolve) => {
      const id = ++seq;
      waiting.set(id, (reply) => resolve((reply.result?.assigned ?? []) as StepAssignment[]));
      tunnel.ws.send(
        JSON.stringify({ id, method: 'heartbeatAndPoll', body: { free_slots: 1, leases: [] } }),
      );
    });
  return { heartbeat: beat };
}

describe('本机代码目录（M3k）', () => {
  it(
    '只能加自己这台电脑上选过的目录；仓库只派给这台电脑；合入时目录有没提交的改动就不合',
    { timeout: 60_000 },
    async () => {
      const root = path.join(base, 'work');
      const app1 = repoAt(path.join(root, 'app'));
      repoAt(path.join(root, 'group', 'lib'));
      const elsewhere = repoAt(path.join(base, 'elsewhere'));

      const me = await personalSpace('lf-me');
      const mac = await thisComputer(me, '我的 MacBook');
      const allowed = [root];
      const on = await answering(mac, allowed);
      const config = { runner_id: mac.id, computer: '我的 MacBook', roots: [root] };
      const create = (s: Space, c: object) =>
        createConnector(db, sources, s.userId, s.workspaceId, {
          plugin_id: KERNEL_LOCAL,
          name: '本机代码目录',
          config: c as Record<string, unknown>,
          credential: {},
        });

      // a team space has none; nor someone else's computer
      const team = await seedSpace(db, 'lf-team');
      await expect(create(team, config)).rejects.toMatchObject({
        status: 409,
        code: 'local_folder.personal_only',
      });
      const other = await personalSpace('lf-other');
      await expect(create(other, config)).rejects.toMatchObject({
        status: 409,
        code: 'local_folder.not_your_computer',
      });
      // a folder the executor was not given is refused by the computer itself
      await expect(create(me, { ...config, roots: [elsewhere] })).rejects.toMatchObject({
        status: 400,
        code: 'connector.verify_failed',
      });

      const conn = await create(me, config);
      expect(conn.verify).toMatchObject({ ok: true, visible_repo_count: 2 });
      const listed = (await remoteRepos(db, sources, me.userId, me.workspaceId, conn.id, {
        page: 1,
        refresh: true,
      })) as { items: RemoteRepo[] };
      expect(listed.items.map((r) => r.path).sort()).toEqual([
        app1,
        path.join(root, 'group', 'lib'),
      ]);
      expect(listed.items.find((r) => r.path === app1)).toMatchObject({ default_branch: 'main' });

      const {
        items: [row],
      } = await attachRepos(db, sources, me.userId, me.workspaceId, {
        connector_id: conn.id,
        remote_ids: [app1],
      });
      const [stored] = await asUser(me, (tx) =>
        tx.select().from(repos).where(eq(repos.id, row!.id)),
      );
      expect(stored).toMatchObject({ sourceType: 'local', localPath: app1 });

      // reads stay inside the picked folders, whatever path is asked for
      const lc = kernelLocal();
      await expect(lc.readFile(config, {}, elsewhere, 'a.txt', 'main')).rejects.toMatchObject({
        code: 'local_folder.not_picked',
      });
      expect(await lc.readFile(config, {}, app1, 'a.txt', 'main')).toBe('one\n');

      // the repository's Bot steps go to this computer's executor, not another of the owner's
      const [made] = await asUser(me, (tx) =>
        tx.select().from(connectors).where(eq(connectors.id, conn.id)),
      );
      const secretId = made!.secretId!;
      const plan: Plan = {
        plan_schema_version: PLAN_SCHEMA_VERSION,
        repos: [
          {
            id: row!.id,
            name: 'app',
            clone_url: app1,
            ref: 'main',
            build_command: 'true',
            credential_ref: secretId,
          },
        ],
        nodes: [
          {
            key: 'trial_build',
            kind: 'auto',
            node_kind: 'deterministic_verify',
            config: { action: 'trial_build' },
          },
          { key: 'review', kind: 'human' },
        ],
      };
      const start = () =>
        asUser(me, (tx, ctx) =>
          pgOrchestrator.startFlow(tx, ctx, { projectId: me.projectId, kind: 'round', plan }),
        );
      const laptop = await thisComputer(me, '另一台电脑');
      const first = await start();
      const [step] = await on.heartbeat();
      expect(step?.flow_instance_id).toBe(first);
      // the folder is on that computer, out of the Git proxy's reach: the executor checks the push
      // rules itself and reports the push
      const lease = {
        work_item_id: step!.work_item_id,
        lease_token: step!.lease_token,
        fence: step!.fence,
        repo_id: row!.id,
      };
      const access = await rpc(server, mac, 'fetchGitAccess', lease);
      expect(access.status).toBe(200);
      expect(access.body).toMatchObject({ mode: 'local', policy: expect.any(Object) });
      const sha = 'a'.repeat(40);
      const reported = await rpc(server, mac, 'reportPush', {
        ...lease,
        ref: 'refs/heads/fix/x',
        old_sha: '0'.repeat(40),
        new_sha: sha,
      });
      expect(reported.status).toBe(200);
      await start();
      expect(await heartbeat(laptop)).toEqual([]);

      // a fix branch pushed back from a copy, then merged on that computer
      const copy = path.join(base, 'copy');
      g(base, 'clone', '-q', '--no-local', '--branch', 'main', app1, copy);
      g(
        copy,
        'config',
        'remote.origin.receivepack',
        'git -c core.hooksPath=/dev/null receive-pack',
      );
      g(copy, 'checkout', '-qb', 'fix/x');
      fs.writeFileSync(path.join(copy, 'b.txt'), 'fix\n');
      g(copy, 'add', '.');
      g(copy, 'commit', '-qm', 'fix');
      g(copy, 'push', '-q', 'origin', 'fix/x');
      const head = g(copy, 'rev-parse', 'HEAD');
      const iid = mrIid('fix/x', 'main');
      expect(await lc.getMergeRequest(config, {}, app1, iid)).toMatchObject({ state: 'open' });
      const merge = () =>
        lc.mergeMergeRequest(config, {}, app1, iid, { expected_sha: head, message: 'merge fix/x' });

      fs.writeFileSync(path.join(app1, 'a.txt'), 'changed here\n');
      const refused = await merge().catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(MergeRefused);
      expect(refused).toMatchObject({ reason: 'dirty_checkout' });
      expect((refused as Error).message).toContain('我的 MacBook');
      expect(fs.existsSync(path.join(app1, 'b.txt'))).toBe(false);

      g(app1, 'checkout', '-q', '--', 'a.txt');
      fs.writeFileSync(path.join(app1, 'notes.txt'), 'not tracked\n'); // untracked files do not stop it
      expect(await merge()).toMatchObject({ state: 'merged' });
      expect(fs.readFileSync(path.join(app1, 'b.txt'), 'utf8')).toBe('fix\n');
      expect(g(app1, 'status', '--porcelain')).toBe('?? notes.txt');
      expect(fs.existsSync(path.join(app1, 'HOOK_RAN'))).toBe(false);
      expect(await lc.getMergeRequest(config, {}, app1, iid)).toMatchObject({ state: 'merged' });

      // folders taken off the computer are refused there, even with the connector unchanged
      allowed.length = 0;
      await expect(lc.getRepo(config, {}, app1)).rejects.toMatchObject({
        code: 'local_folder.not_picked',
      });
      await expect(
        updateConnector(db, sources, me.userId, me.workspaceId, conn.id, { config }),
      ).rejects.toMatchObject({ code: 'connector.verify_failed' });
    },
  );
});
