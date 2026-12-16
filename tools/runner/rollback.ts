// pnpm rollback:try [B001 B003 B004] —— M2c-1 验收（docs/07 M2c-1；06 §7.4 第 4 项）：
//   1. 演示团队的项目、正式环境、发布连接器（模拟 Apollo + OSS），工作流换成「极简单主干」（跑完换回去）
//   2. 两张单各走一遍：修复 → 审核 → 合主干 → 发正式；真实的 Bot 执行器和发布执行器
//   3. 启用「紧急回滚」插件，给自己授权；看历史 → 预览 → 确认码不对被拒 → 回滚到上一次
//      → 模拟正式站点显示上一版、回读一致
//   4. 正在发的一次发布：回滚时它做完当前这一步就停，回滚走完，人点重试才继续
//   5. 插件停用：回滚接口 403，内置发布照常（第 4 步的发布在停用之后走完）
// AI 步是任务会话，接本机假模型（drill-model.ts，打参考修复，不调模型）。需要 Docker、pnpm dev:up、在跑的模拟服务
// （pnpm dev 里的 sim）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DeliveryView,
  RollbackHistory,
  RollbackPreview,
  RollbackRow,
} from '@cloudcraft/core-protocol';
import { loadConfig } from '@cloudcraft/config';
import { accountSettings, signAccessToken } from '@cloudcraft/server';
import { deployDemoEnv } from '../fixtures/env.ts';
import { loadBugs, withSim, type Bug } from '../fixtures/lib.ts';
import { DEMO_TEST_BRANCH, botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { apolloBaseline, ensurePlugin, setupDemoProject } from './demo-project.ts';
import { DRILL_NAMESPACE } from './drill-db.ts';
import { confirmAcceptance, startDrillAi } from './drill-model.ts';
import { fail, sec, startHarness, waitFor } from './harness.ts';

const PLUGIN = 'module-rollback-apollo';
const c = loadConfig();
// three bugs whose reference fixes still apply to the demo repository (`pnpm rollback:try B010 B014 B015`)
const asked = process.argv.slice(2).filter((a) => /^B\d+$/.test(a));
const bugs = (asked.length === 3 ? asked : ['B001', 'B003', 'B004']).map(
  (id) => loadBugs().find((b) => b.id === id) ?? fail(`题库里没有 ${id}`),
);
type Json = Record<string, unknown>;

// the drill's own copy of the demo repos, every bug in it again (drill-db.ts DRILL_NAMESPACE)
await seedDemoRepos(c, { namespace: DRILL_NAMESPACE, reset: true });
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-rollback-'));
  const ai = await startDrillAi(c, { bugs, model: false, dir: scratch });
  const h = await startHarness(c, {
    leaseSeconds: 20,
    integrations: true,
    tasks: { llmProxySocket: ai.llmProxySocket },
  });
  const token = signAccessToken(accountSettings(c), h.team.user);
  const request = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`${h.server}${p}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await request(method, p, body);
    if (r.status >= 300) throw new Error(`${method} ${p} → ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  };
  const sim = async (p: string) => (await (await fetch(`${simBase}${p}`)).json()) as Json;
  const ws = `/v1/workspaces/${h.team.ws}`;
  const ok: string[] = [];
  let restoreWorkflow: (() => Promise<unknown>) | null = null;
  try {
    // 1. project, production environment, release settings, own accounts
    const { project, webRepoId } = await setupDemoProject({
      call,
      ws,
      simBase,
      botToken: await botToken(simBase),
      testEnvUrl: env.url,
      namespace: DRILL_NAMESPACE,
    });
    const base = await apolloBaseline(simBase, DRILL_NAMESPACE, await botToken(simBase));
    if (base.length)
      console.log(`· 模拟 Apollo ${base.join('、')} 对到演练仓主分支（之前的演练发过别的版本）`);
    const envs = (await sim('/__sim/envs')) as Record<string, { url: string }>;
    await call('POST', `${ws}/projects/${project}/environments`, {
      env_code: 'prod',
      name: '正式环境',
      env_tier: 'production',
      entry_url: envs.prod!.url,
    }).catch(() => null);
    await ensurePlugin(call, ws, 'connector-tita-apollo');
    const conns = (await call('GET', `${ws}/connectors`)).items as Json[];
    const oss = await sim('/__sim/oss');
    const rel =
      conns.find(
        (x) => x.plugin_id === 'connector-tita-apollo' && (x.config as Json).apollo_url === simBase,
      ) ??
      (await call('POST', `${ws}/connectors`, {
        plugin_id: 'connector-tita-apollo',
        name: '模拟 Apollo',
        config: { apollo_url: simBase, oss_url: simBase },
        credential: { oss_access_key: oss.access_key },
      }));
    await call('PUT', `${ws}/projects/${project}/release-config`, {
      repo_id: webRepoId,
      provider_connector_id: rel.id,
      target_ref: {
        app_id: 'demo-web',
        cluster: 'default',
        namespace: 'application',
        config_key: 'demo-web',
        oss_bucket: 'ux',
        oss_prefix: 'demo-web/release/',
        env_map: { test: 'TEST', prod: 'PRO' },
      },
      test_branch: DEMO_TEST_BRANCH,
    });
    const gl = conns.find(
      (x) => x.plugin_id === 'connector-gitlab' && (x.config as Json).base_url === simBase,
    )!;
    const users = (await sim('/__sim/gitlab/users')) as unknown as {
      username: string;
      token: string;
    }[];
    await call('PUT', `${ws}/me/accounts/${gl.id}`, {
      credential: { token: users.find((u) => u.username === 'qa-reviewer')!.token },
    });
    await call('PUT', `${ws}/me/accounts/${rel.id}`, {
      credential: { username: 'qa-releaser', password: 'sim-apollo-pass' },
    });
    const wfUrl = `${ws}/projects/${project}/workflow`;
    const usePreset = async (preset_key: string) => {
      const w = await call('GET', wfUrl);
      const d = await call('POST', `${wfUrl}/preset`, { preset_key, rev: w.rev });
      await call('POST', `${wfUrl}/publish`, { rev: d.rev });
    };
    await usePreset('single_trunk');
    restoreWorkflow = () => usePreset('standard_frontend');

    // 2. executors, two production releases
    h.startExecutor({ CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('rollback:try bot') });
    h.startReleaseExecutor({
      CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('rollback:try release', ['release']),
    });
    const view = (id: unknown) =>
      call('GET', `${ws}/tickets/${id}/delivery`) as unknown as Promise<DeliveryView>;
    const waitNode = (id: unknown, key: string, status: string) =>
      waitFor(
        `${key} ${status}`,
        async () => {
          const v = await view(id);
          const n = v.nodes.find((x) => x.key === key);
          if (n?.status === 'failed' && status !== 'failed') fail(`${key} 失败：${n.error}`);
          return n?.status === status ? v : null;
        },
        10 * 60_000,
      );
    /** A ticket fixed, approved and merged into main, its production release clicked. */
    const toProduction = async (bug: Bug) => {
      const t = await call('POST', `${ws}/projects/${project}/tickets`, {
        title: bug.title,
        body: bug.report.trim(),
        repro_steps: bug.repro,
        priority: 'P1',
      });
      console.log(`\n▶ ${t.no} ${bug.id} ${bug.title}`);
      const d = await waitFor(
        '进入待我审核',
        async () => {
          const x = await call('GET', `${ws}/tickets/${t.id}`);
          if (x.status === 'needs_help') fail(`需要协助：${(x.rounds as Json[])[0]!.reason}`);
          return x.status === 'in_review' ? x : null;
        },
        20 * 60_000,
      );
      const r1 = (d.rounds as Json[])[0]!;
      await confirmAcceptance(h.acceptanceOf, call, ws, t.id as string);
      await call('POST', `${ws}/tickets/${t.id}/review`, {
        decision: 'approve',
        round_no: 1,
        delivery_digest: (r1.delivery as Json).delivery_digest,
        review_rev: r1.review_rev,
      });
      await call('POST', `${ws}/tickets/${t.id}/delivery/test`, { round_no: 1 });
      const v = await waitNode(t.id, 'main_mr_review', 'waiting_human');
      await call('POST', `${ws}/tickets/${t.id}/delivery/merge-review`, {
        decision: 'approve',
        expected_head_sha: v.merge_requests[0]!.head_sha,
      });
      await waitNode(t.id, 'prod_request', 'waiting_human');
      await call('POST', `${ws}/tickets/${t.id}/delivery/production`);
      return t.id;
    };
    const released = async (id: unknown) => {
      const v = await waitFor(
        '发布流程完成',
        async () => {
          const x = await view(id);
          const f = x.nodes.find((n) => n.status === 'failed');
          if (f) fail(`${f.key} 失败：${f.error}`);
          return x.flow?.status === 'done' ? x : null;
        },
        10 * 60_000,
      );
      const task = v.release_tasks.find((x) => x.environment.tier === 'production')!;
      console.log(`  已发正式：${task.version}`);
      return task;
    };
    const live = async () =>
      (await (await fetch(`${envs.prod!.url}__version`)).json()) as {
        version: string;
        commit: string | null;
      };
    const t0 = Date.now();
    const first = await released(await toProduction(bugs[0]!));
    const second = await released(await toProduction(bugs[1]!));
    if ((await live()).commit !== second.build_commit) fail('正式站点不是第二次发布的版本');
    ok.push(`✓ 发两次正式：${first.version} → ${second.version}（${sec(Date.now() - t0)}）`);

    // 3. the plugin, granted to this person, and a rollback to the first release
    const market = `${ws}/modules/${PLUGIN}`;
    const found = (await call('GET', `${ws}/modules`)).items as Json[];
    const mine = found.find((m) => m.id === PLUGIN) ?? fail('插件市场里没有紧急回滚');
    if (!mine.installed_version)
      await call('POST', `${market}/install`, {
        host_scopes: ['releases:read', 'releases.rollback'],
      });
    else await call('PUT', `${market}/state`, { state: 'enabled' });
    await grant(call, ws, h.team.user, [`ext:${PLUGIN}:view`, `ext:${PLUGIN}:run`]);
    const press = async (tool: string, args: object) => {
      const r = await request('POST', `${market}/tools/${tool}/call`, {
        project_id: project,
        arguments: args,
      });
      return { ...r, data: r.json.structuredContent as Json | undefined };
    };
    const must = async <T>(tool: string, args: object) => {
      const r = await press(tool, args);
      if (!r.data) throw new Error(`${tool} → ${r.status} ${JSON.stringify(r.json)}`);
      return r.data as T;
    };
    const prodEnv = (
      (await must<{ items: Json[] }>('targets', {})).items.find(
        (x) => x.repo_id === webRepoId && x.env_tier === 'production',
      ) ?? fail('没有可以回滚的正式环境')
    ).environment_id;
    const place = { repo_id: webRepoId, environment_id: prodEnv };
    const history = await must<RollbackHistory>('history', place);
    console.log('\n▶ 发布历史');
    for (const e of history.items.slice(0, 4))
      console.log(
        `  ${e.revision} ${e.version} ${e.release_no ?? '—'} ${e.ticket_no ?? ''}${e.active ? ' 当前生效' : ''}${e.verified ? ' 云匠验证过' : ''}`,
      );
    const to =
      history.items.find((e) => e.commit === first.build_commit) ?? fail('历史里没有第一次发布');
    if (!to.verified) fail('第一次发布没有标成验证过');
    const preview = async (revision: string) =>
      must<RollbackPreview & { preview_id: string }>('preview', {
        ...place,
        target_revision: revision,
      });
    const p = await preview(to.revision);
    console.log(`▶ 预览 ${p.live.version} → ${p.target.version}`);
    for (const r of p.rows.filter((x) => x.kind !== 'same')) console.log(`  ${r.kind} ${r.key}`);
    const confirm = { preview_id: p.preview_id, reason: '演练：这一版登录页白屏' };
    const wrong = await press('rollback', { ...confirm, env_code: 'test' });
    if (!JSON.stringify(wrong.json).includes('rollback.env_code_mismatch'))
      fail(`确认码不对没有被拒：${JSON.stringify(wrong.json)}`);
    ok.push('✓ 确认码不对被拒');
    const t1 = Date.now();
    const started = await must<RollbackRow>('rollback', { ...confirm, env_code: 'prod' });
    const finished = async (id: string) => {
      const r = await waitFor(
        '回滚完成',
        async () => {
          const x = await must<RollbackRow>('status', { rollback_id: id });
          return x.finished_at ? x : null;
        },
        5 * 60_000,
      );
      if (r.status !== 'done') fail(`回滚没有完成：${r.status} ${r.error}`);
      if (r.verification.readback !== 'matched') fail(`回读不一致：${JSON.stringify(r)}`);
      return r;
    };
    const done = await finished(started.id);
    const back = await live();
    if (back.commit !== first.build_commit) fail(`正式站点是 ${back.version}，不是上一版`);
    ok.push(
      `✓ 回滚到上一次：正式站点显示 ${back.version}，回读一致（${done.method}，${sec(Date.now() - t1)}）`,
    );

    // 4. a rollback while a release is under way
    const late = await toProduction(bugs[2]!);
    await waitFor(
      '第三次发布开始打包',
      async () =>
        (await view(late)).nodes.find((n) => n.key === 'prod_build')?.status === 'running',
      5 * 60_000,
    );
    const third = history.items.find((e) => e.commit === second.build_commit)!;
    const p2 = await preview(third.revision);
    const again = await must<RollbackRow>('rollback', {
      preview_id: p2.preview_id,
      env_code: 'prod',
      reason: '演练：换回第二版',
    });
    if (!again.paused_releases.length) fail('进行中的发布没有被暂停');
    console.log(`▶ 第三次发布进行中回滚，暂停了 ${again.paused_releases.join('、')}`);
    const r2 = await finished(again.id);
    if ((await live()).commit !== second.build_commit) fail('第二次回滚后正式站点不对');
    const v = await waitFor(
      '第三次发布停在打包之后',
      async () => {
        const x = await view(late);
        return x.release_tasks[0]!.status === 'paused' ? x : null;
      },
      10 * 60_000,
    );
    ok.push(`✓ 回滚时进行中的发布暂停，等人点重试；回滚 ${r2.method} 完成，回读一致`);

    // 5. the plugin off: nothing to roll back with, releases go on
    await call('PUT', `${market}/state`, { state: 'disabled' });
    const off = await press('rollback', { ...place });
    if (off.status !== 403) fail(`插件停用后回滚接口返回 ${off.status}`);
    const stopped = v.nodes.find((n) => n.status === 'failed')!;
    await call('POST', `${ws}/tickets/${late}/delivery/retry`, { node_key: stopped.key });
    const last = await released(late);
    if ((await live()).commit !== last.build_commit) fail('停用插件后发布没有生效');
    ok.push(
      `✓ 插件停用：回滚接口 403；内置发布照常（从「${stopped.title}」续上，${last.version}）`,
    );
    console.log(`\n${ok.join('\n')}`);
  } catch (e) {
    // a failed fetch says only "fetch failed": where, and why (refused, reset), is in the stack and the cause
    console.error(`\n✗ ${(e as Error).stack}`, (e as Error).cause ?? '');
    process.exitCode = 1;
  } finally {
    await restoreWorkflow?.().catch((e: Error) => console.error(`工作流没换回去：${e.message}`));
    await h.close();
    await ai.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

/** No role has a plugin's permissions until someone grants them: a cloned role, given to this person. */
async function grant(
  call: (method: string, p: string, body?: unknown) => Promise<Json>,
  ws: string,
  user: string,
  permissions: string[],
) {
  const name = '紧急回滚演练';
  const list = async () => (await call('GET', `${ws}/roles`)).items as Json[];
  const all = await list();
  if (!all.some((r) => r.name === name))
    await call('POST', `${ws}/roles`, {
      name,
      from_role_id: all.find((r) => r.key === 'member')!.id,
    });
  const role = (await list()).find((r) => r.name === name)!;
  await call('PATCH', `${ws}/roles/${role.id}`, {
    rev: role.rev,
    permissions: [...new Set([...(role.permissions as string[]), ...permissions])],
  });
  const me = ((await call('GET', `${ws}/members`)).items as Json[]).find(
    (m) => m.user_id === user,
  )!;
  const keys = me.roles as string[];
  const ids = all.filter((r) => keys.includes(r.key as string)).map((r) => r.id);
  await call('PUT', `${ws}/members/${user}/roles`, { role_ids: [...new Set([...ids, role.id])] });
}
