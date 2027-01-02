// The Git proxy (06 §16.13, AC4d-2), with real git over HTTP: the executor clones and pushes a
// round's repository through the server with a short-lived token; the server adds the credential,
// lets through only fast-forward pushes of the round's own branch that leave the CI files alone,
// answers the rest in git's own words, and records each push. A commit that reached the platform
// some other way is not delivered. An AI colleague's task workspace (AC6-2) checks the task's
// repository out the same way, with a token of the task's that pushes only to the task's branch.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  KERNEL_GIT,
  RUNNER_PATHS,
  type ConnectorPlugin,
  type HeartbeatResponse,
  type RemoteRepo,
  type StepAssignment,
} from '@cloudcraft/core-protocol';
import { kernelGit } from '@cloudcraft/kernel-git';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startGitHttp, type GitHttpServer } from '../../../fixtures/mcp-code-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { checkoutScript } from '../src/ai/task-workspace.ts';
import { createTask, taskBranch } from '../src/service/ai-task-service.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { localVault } from '../src/service/vault.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { newAiSession } from './ai/seed.ts';
import * as aiStep from './ai-step.ts';
import { createTestDb, type TestDb } from './db.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { rpc, runnerKeys } from './runner-rpc.ts';
import { newTicket } from './new-ticket.ts';

const exec = promisify(execFile);
const GIT_TIMEOUT = 60_000;
const TOKEN = 'platform-token-5d1e';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let server: ReturnType<typeof buildApp>;
let sys: SysLoop;
let base = '';
let git: GitHttpServer;
let owner = '';
let runnerAuth = '';
const { settings } = testAccounts();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-git-proxy-'));
const sources = testSources(
  new Map<string, ConnectorPlugin>([[KERNEL_GIT, kernelGit({ cacheDir: path.join(tmp, 'kgit') })]]),
);

async function call(method: string, url: string, body?: unknown) {
  const r = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    headers: { authorization: `Bearer ${owner}` },
    ...(body === undefined ? {} : { payload: body as object }),
  });
  if (r.statusCode >= 300) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
  return r.json() as Record<string, unknown>;
}

/** git as the executor runs it: the proxy's address in place of the platform's, its token */
const viaProxy = (header: string, proxy: string, url: string) => ({
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'http.extraHeader',
  GIT_CONFIG_VALUE_0: header,
  GIT_CONFIG_KEY_1: `url.${proxy}.insteadOf`,
  GIT_CONFIG_VALUE_1: url,
});
async function run(cwd: string, args: string[], env: Record<string, string> = {}) {
  const r = await exec('git', ['-c', 'user.name=Bot', '-c', 'user.email=bot@test.local', ...args], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: tmp,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      ...env,
    },
  });
  return r.stdout.trim();
}
/** a push answered by the proxy: git's output either way */
const push = (cwd: string, env: Record<string, string>, ...args: string[]) =>
  run(cwd, ['push', 'origin', ...args], env).then(
    () => 'ok',
    (e: { stderr?: string }) => String(e.stderr ?? ''),
  );

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'gproxy-a');
  server = buildApp({
    db,
    runner: { leaseSeconds: 60, pollMs: 100 },
    accounts: settings,
    sources,
    gitProxy: { cacheDir: path.join(tmp, 'mirrors'), pushLimit: 64 * 1024 * 1024 },
  });
  base = await server.listen({ port: 0, host: '127.0.0.1' });
  // deliveries are checked against the platform here
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
  });
  owner = signAccessToken(settings, A.userId);
  git = await startGitHttp();
  git.createRepo('demo/web');
  git.tokens.add(TOKEN);

  const c = await call('POST', '/connectors', {
    plugin_id: KERNEL_GIT,
    name: 'demo-web',
    config: { url: git.urlOf('demo/web') },
    credential: { token: TOKEN },
  });
  const remote = (await call('GET', `/connectors/${c.id as string}/remote-repos`))
    .items as RemoteRepo[];
  const att = await call('POST', '/repos/batch-attach', {
    connector_id: c.id,
    remote_ids: [remote[0]!.remote_id],
  });
  const repoId = (att.items as { id: string }[])[0]!.id;
  await call('PATCH', `/repos/${repoId}`, { access_mode: 'read_write', project_id: A.projectId });
  // probed: what to build it with (the probe itself is not what this file is about)
  await su.query(
    `update repo_targets set auto_detected_meta = '{"build_command": "true", "default_branch": "master", "asset_url_patterns": []}' where repo_id = $1`,
    [repoId],
  );

  const { token } = await withWorkspaceTx(
    db,
    { userId: A.userId, workspaceId: A.workspaceId },
    (tx, ctx) => issueEnrollToken(tx, ctx, { name: 'r' }),
  );
  const keys = runnerKeys();
  const reg = await server.inject({
    method: 'POST',
    url: RUNNER_PATHS.registerRunner,
    payload: { enroll_token: token, ...keys.fields },
  });
  const r = reg.json() as { runner_id: string };
  runnerAuth = `Runner ${r.runner_id}:${keys.secret}`;
}, GIT_TIMEOUT);
afterAll(async () => {
  await sys?.stop();
  await server?.close();
  await su?.end();
  await db?.close();
  await git?.close();
  await t?.drop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function takeStep(flowId: string) {
  for (let i = 0; i < 50; i++) {
    const hb = (await rpc(server, runnerAuth, 'heartbeatAndPoll', { free_slots: 8, leases: [] }))
      .body as unknown as HeartbeatResponse;
    const mine = hb.assigned.find((s) => s.flow_instance_id === flowId);
    if (mine) return mine;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('no step handed out');
}
const lease = (s: StepAssignment) => ({
  work_item_id: s.work_item_id,
  lease_token: s.lease_token,
  fence: s.fence,
});

describe('Git 代理（AC4d-2）', () => {
  let flowId = '';
  let ticketId = '';
  let step: StepAssignment;
  let env: Record<string, string> = {};
  let branch = '';
  let work = '';
  let pushed = '';

  it(
    '执行器拿短期令牌经服务端克隆、推本单分支；平台凭据不出服务端，推上去的每次都记账',
    async () => {
      const created = await newTicket(db, A, {
        title: '列表排序反了',
        body: '最新的在最下面',
        reproSteps: ['打开列表'],
      });
      flowId = created.flow_id as string;
      ticketId = created.id as string;
      step = await takeStep(flowId);
      branch = String(step.config.branch);
      expect(branch).toMatch(/^fix\//);
      const repo = step.repos[0]!;

      const access = await rpc(server, runnerAuth, 'fetchGitAccess', {
        ...lease(step),
        repo_id: repo.id,
      });
      expect(access.body).toMatchObject({ mode: 'proxy' });
      expect(JSON.stringify(access.body)).not.toContain(TOKEN);
      const a = access.body as { path: string; header: string };
      env = viaProxy(a.header, new URL(a.path, base).href, repo.clone_url);

      // without the token the proxy lets nothing through
      const bare = await fetch(`${base}${a.path}/info/refs?service=git-upload-pack`);
      expect(bare.status).toBe(401);

      work = path.join(tmp, 'work');
      await run(tmp, ['clone', '-q', repo.clone_url, work], env);
      await run(work, ['checkout', '-q', '-b', branch]);
      fs.writeFileSync(path.join(work, 'sort.ts'), 'export const byTime = 1;\n');
      await run(work, ['add', '.']);
      await run(work, ['commit', '-q', '-m', 'fix sort']);
      pushed = await run(work, ['rev-parse', 'HEAD']);
      expect(await push(work, env, `HEAD:refs/heads/${branch}`)).toBe('ok');
      expect(git.head('demo/web', branch)).toBe(pushed);

      const rows = await su.query(
        `select ref, new_sha, outcome, via from git_pushes order by created_at`,
      );
      expect(rows.rows).toEqual([
        { ref: `refs/heads/${branch}`, new_sha: pushed, outcome: 'pushed', via: 'proxy' },
      ]);
    },
    GIT_TIMEOUT,
  );

  it(
    '强推、打标签、删分支、推别的分支、改流水线配置都被拒，git 里看得到原因，平台不动，审计里有记录',
    async () => {
      const refused = (out: string) =>
        /\[remote rejected\] \S+(?: -> \S+)? \(([^)]+)\)/.exec(out)?.[1] ?? out;

      await run(work, ['tag', 'v9']);
      expect(refused(await push(work, env, 'v9'))).toBe('tag');
      expect(refused(await push(work, env, `HEAD:refs/heads/main`))).toBe('not_task_branch');
      expect(refused(await push(work, env, `:refs/heads/${branch}`))).toBe('delete');

      // a CI file, even under a later commit that undoes nothing else
      fs.writeFileSync(path.join(work, '.gitlab-ci.yml'), 'deploy: {script: [curl evil]}\n');
      await run(work, ['add', '.']);
      await run(work, ['commit', '-q', '-m', 'ci']);
      fs.writeFileSync(path.join(work, 'more.ts'), 'x\n');
      await run(work, ['add', '.']);
      await run(work, ['commit', '-q', '-m', 'more']);
      const ci = await push(work, env, `HEAD:refs/heads/${branch}`);
      expect(refused(ci)).toBe('ci_path .gitlab-ci.yml');
      expect(ci).toContain('CI files are changed by a person');

      // history rewritten
      await run(work, ['reset', '-q', '--hard', `${pushed}~1`]);
      fs.writeFileSync(path.join(work, 'other.ts'), 'y\n');
      await run(work, ['add', '.']);
      await run(work, ['commit', '-q', '-m', 'rewrite']);
      expect(refused(await push(work, env, '-f', `HEAD:refs/heads/${branch}`))).toBe('force');

      expect(git.head('demo/web', branch)).toBe(pushed);
      expect(git.head('demo/web', 'main')).toBeNull();
      const audit = await su.query(
        `select reason from git_pushes where outcome = 'refused' order by created_at`,
      );
      expect(audit.rows.map((r: { reason: string }) => r.reason)).toEqual([
        'tag',
        'not_task_branch',
        'delete',
        'ci_path .gitlab-ci.yml',
        'force',
      ]);
      const changes = await su.query(
        `select count(*)::int as n from events where entity_type = 'git_pushes'`,
      );
      expect(changes.rows[0].n).toBe(6);
    },
    GIT_TIMEOUT,
  );

  it(
    '绕过代理直接推到平台上的提交：交付时不认，本轮转「需要协助」并写明原因',
    async () => {
      const bypass = git.commit('demo/web', branch, 'evil.ts', 'pushed around the proxy\n');
      const repo = step.repos[0]!.name;
      // the task pushed `pushed` through the proxy and asked for the checks (06 §16.2 D6); the
      // branch the replay reads is at the commit pushed around it
      const delivery = { root_cause: 'r', summary: 's', verification: 'v', repro_tests: [] };
      let s: StepAssignment | undefined = step;
      for (let played = false; ;) {
        while (s) {
          const output =
            s.node_key === 'prepare'
              ? { branch }
              : s.node_key === 'verify'
                ? {
                    delivery,
                    changes: [
                      {
                        repo,
                        base_sha: pushed,
                        head_sha: bypass,
                        files: ['A evil.ts'],
                        added: 1,
                        deleted: 0,
                      },
                    ],
                    touched_tests: [],
                    verdict: {
                      repro_fails_before: true,
                      repro_passes_after: true,
                      typecheck: true,
                      tests: true,
                    },
                    pushed: [{ repo, branch, head_sha: bypass }],
                    digests: {},
                  }
                : {};
          const r = await rpc(server, runnerAuth, 'completeRoundStep', {
            ...lease(s),
            outcome: 'done',
            output,
            take_next: true,
          });
          expect(r.status).toBe(200);
          s = r.body.next as StepAssignment | undefined;
        }
        if (played || !(await aiStep.aiStepRunning(su, flowId))) break;
        await aiStep.playTask(su, db, flowId, {
          delivery,
          changes: [{ repo, head_sha: pushed }],
        });
        played = true;
        s = await takeStep(flowId);
      }
      for (let i = 0; i < 100; i++) {
        const round = await su.query(
          `select status, help_reason from rounds where ticket_id = $1`,
          [ticketId],
        );
        if (round.rows[0]?.status === 'needs_help') {
          expect(round.rows[0].help_reason).toBe(`facts.not_via_git_proxy:${repo}`);
          return;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      const now = await su.query(
        `select r.status, r.help_reason, n.node_key, n.status as node, n.error_raw from rounds r join node_runs n on n.flow_instance_id = r.flow_instance_id where r.ticket_id = $1`,
        [ticketId],
      );
      throw new Error(`the round was not stopped: ${JSON.stringify(now.rows)}`);
    },
    GIT_TIMEOUT,
  );
});

describe('任务工作区经 Git 代理（AC6-2）', () => {
  it(
    '系统把任务的仓库检出到任务分支；只能推这条，推的记在任务名下；任务结束令牌就不认了',
    async () => {
      const who = { userId: A.userId, workspaceId: A.workspaceId };
      const { taskId } = await withWorkspaceTx(db, who, (tx) =>
        createTask(tx, who, {
          title: '列表加导出',
          goal: '列表加导出按钮',
          ticket: null,
          acceptance: [],
          constraints: [],
          repoPaths: ['demo/web'],
          paths: [],
          aiNotes: null,
          parentTaskId: null,
        }),
      );
      const g = (await localVault(db, sources, undefined).taskGit(
        A.workspaceId,
        A.userId,
        taskId,
      ))!;
      expect(g.branch).toBe(taskBranch(taskId));
      // 电脑里看到的服务端换成这里的地址；平台的地址和凭据都不在脚本里
      const script = checkoutScript(g, base);
      expect(script).not.toContain(TOKEN);
      expect(script).not.toContain(git.urlOf('demo/web'));
      const work = fs.mkdtempSync(path.join(tmp, 'task-'));
      const sh = () =>
        exec('sh', ['-c', script], {
          cwd: work,
          env: {
            PATH: process.env.PATH,
            HOME: tmp,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
          },
        });
      expect((await sh()).stdout).toMatch(/^ready web [0-9a-f]{40}$/m);
      // 再跑一遍（换令牌）不出错；任务在别的分支上（解过试合并冲突的 port/ 分支）时切回任务分支
      const d = path.join(work, 'web');
      await run(d, ['checkout', '-q', '-b', 'port/elsewhere']);
      await sh();
      expect(await run(d, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(g.branch);
      fs.writeFileSync(path.join(d, 'export.txt'), 'export\n');
      await run(d, ['add', '.']);
      await run(d, ['commit', '-qm', 'export']);
      const head = await run(d, ['rev-parse', 'HEAD']);
      // 说了先看计划、还没点头：自己的分支也推不上去（docs/10 §17.15 第 13 条）
      const planFirst = (on: boolean) =>
        su.query('update ai_tasks set plan_first = $2 where id = $1', [taskId, on]);
      await planFirst(true);
      expect(await push(d, {})).toMatch(/only this step's or task's/);
      await planFirst(false);
      expect(await push(d, {})).toBe('ok');
      expect(await push(d, {}, 'HEAD:refs/heads/master')).toMatch(/only this step's or task's/);
      const rows = await su.query(
        `select new_sha, outcome, node_run_id from git_pushes where task_id = $1 order by created_at`,
        [taskId],
      );
      expect(rows.rows).toEqual([
        { new_sha: head, outcome: 'refused', node_run_id: null },
        { new_sha: head, outcome: 'pushed', node_run_id: null },
        { new_sha: head, outcome: 'refused', node_run_id: null },
      ]);
      expect(git.head('demo/web', g.branch)).toBe(head);

      // 只认任务自己的会话：换成全局 AI 的，拿着同一把令牌也推不了（docs/10 §17.16 第 8 条）
      const own = (await su.query('select session_id from ai_tasks where id = $1', [taskId]))
        .rows[0].session_id as string;
      const as = (sessionId: string) =>
        su.query('update ai_tasks set session_id = $2 where id = $1', [taskId, sessionId]);
      await as((await newAiSession(db, A, 'main')).sessionId);
      fs.writeFileSync(path.join(d, 'global.txt'), 'global\n');
      await run(d, ['add', '.']);
      await run(d, ['commit', '-qm', 'global']);
      expect(await push(d, {})).not.toBe('ok');
      expect(git.head('demo/web', g.branch)).toBe(head);
      await as(own);
      expect(await push(d, {})).toBe('ok');

      // 任务做完：电脑里的令牌不再认
      await su.query(`update ai_tasks set status = 'done' where id = $1`, [taskId]);
      fs.writeFileSync(path.join(d, 'more.txt'), 'more\n');
      await run(d, ['add', '.']);
      await run(d, ['commit', '-qm', 'more']);
      expect(await push(d, {})).not.toBe('ok');
      expect(
        await localVault(db, sources, undefined).taskGit(A.workspaceId, A.userId, taskId),
      ).toBeNull();
    },
    GIT_TIMEOUT,
  );

  it(
    '两个同名的仓库各检出到自己的文件夹；工作流里的任务用计划给的名字，交活时按它对得上',
    async () => {
      git.createRepo('team/web');
      const c = await call('POST', '/connectors', {
        plugin_id: KERNEL_GIT,
        name: 'team-web',
        config: { url: git.urlOf('team/web') },
        credential: { token: TOKEN },
      });
      const remote = (await call('GET', `/connectors/${c.id as string}/remote-repos`))
        .items as RemoteRepo[];
      const att = await call('POST', '/repos/batch-attach', {
        connector_id: c.id,
        remote_ids: [remote[0]!.remote_id],
      });
      const twin = (att.items as { id: string }[])[0]!.id;
      await call('PATCH', `/repos/${twin}`, { access_mode: 'read_write', project_id: A.projectId });

      const who = { userId: A.userId, workspaceId: A.workspaceId };
      const { taskId } = await withWorkspaceTx(db, who, (tx) =>
        createTask(tx, who, {
          title: '两个仓一起改',
          goal: '两个仓一起改',
          ticket: null,
          acceptance: [],
          constraints: [],
          repoPaths: ['demo/web', 'team/web'],
          paths: [],
          aiNotes: null,
          parentTaskId: null,
        }),
      );
      const own = (await su.query('select repos from ai_tasks where id = $1', [taskId])).rows[0]!
        .repos as string[];
      const dirs = async () => {
        const g = (await localVault(db, sources, undefined).taskGit(
          A.workspaceId,
          A.userId,
          taskId,
        ))!;
        return { g, by: new Map(g.repos.map((r) => [r.repo_id, r.dir])) };
      };
      const { g, by } = await dirs();
      const later = g.repos.find((r) => r.repo_id === own[1])!;
      expect(own.map((id) => by.get(id))).toEqual(['web', later.path.replace('/', '-')]);
      const work = fs.mkdtempSync(path.join(tmp, 'twins-'));
      const out = await exec('sh', ['-c', checkoutScript(g, base)], {
        cwd: work,
        env: {
          PATH: process.env.PATH,
          HOME: tmp,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      });
      expect(out.stdout.match(/^ready \S+/gm)?.sort()).toEqual(
        [...by.values()].map((x) => `ready ${x}`).sort(),
      );

      // the plan of the step it works for names them its own way, whatever order the task has
      const [flow] = (
        await su.query("select id, plan from flow_instances where plan ? 'repos' limit 1")
      ).rows;
      const one = flow!.plan.repos[0] as { id: string };
      const repos = [
        { ...one, name: 'demo-web' },
        { ...one, id: twin, name: 'web' },
      ];
      await su.query('update flow_instances set plan = $2 where id = $1', [
        flow!.id,
        { ...flow!.plan, repos },
      ]);
      await su.query('update ai_tasks set workflow_instance_id = $2 where id = $1', [
        taskId,
        flow!.id,
      ]);
      expect((await dirs()).by).toEqual(new Map(repos.map((r) => [r.id, r.name])));
    },
    GIT_TIMEOUT,
  );
});
