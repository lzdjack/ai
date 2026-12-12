// pnpm runner:browser [B001] —— E2b 验收（docs/07 E2b，06 §5.2、§5.7）：
//   1. 把 demo-web（主分支，Bug 都在）部署到模拟服务的测试环境
//   2. 起接口服务、后台任务、执行器，跑三节点流程：准备 → 修题 → 宿主机回放判定
//      修题用演练引擎（不调模型）：在真实的本轮沙箱里打上参考修复，交付里带题库的参考浏览器复现物
//   3. 回放判定：断网容器里分别构建修前、修后的 demo-web；浏览器容器（完全断网）打开测试环境，
//      把 demo-web 的资源换成本地构建，按复现物操作和断言：修前必须停在断言上、修后必须通过，
//      两次都要满足替换四项不变量，并留修前修后截图
//   --login（06 §5.2 browser_login）：测试环境改成要登录，登记一个环境账号；修题前 Bot 先打开页面、
//      按角色名登录（执行器填密码），回放修前修后也先用这个账号登录；最后核对执行器输出里没有密码
// 需要 Docker 和 pnpm dev:up；第一次会拉 Playwright 镜像。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '@cloudcraft/config';
import { startLlmProxy } from '@cloudcraft/llm-proxy';
import {
  accountSettings,
  PLAN_SCHEMA_VERSION,
  schema,
  signAccessToken,
  type Plan,
} from '@cloudcraft/server';
import { SIM_ENV_ACCOUNTS, SIM_ENV_PASSWORD } from '@cloudcraft/sim';
import { eq } from 'drizzle-orm';
import { deployDemoEnv } from '../fixtures/env.ts';
import {
  DEMO_NAMESPACE,
  DEMO_REPOS,
  ROOT,
  browserReproOf,
  loadBugs,
  withSim,
  drillTexts,
} from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { demoRepoSpec, fail, printBrowserVerdict, sec, startHarness, waitFor } from './harness.ts';

const bugId = process.argv.slice(2).find((a) => /^B\d+$/.test(a)) ?? 'B001';
const withLogin = process.argv.includes('--login');
const ROLE = '普通员工';
const c = loadConfig();
const bug = loadBugs().find((b) => b.id === bugId) ?? fail(`题库里没有 ${bugId}`);
const repro = browserReproOf(bug) ?? fail(`${bugId} 没有参考浏览器复现物（verify.browser）`);

await seedDemoRepos(c);
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-runner-browser-'));
  // the AI node always registers its round with the model proxy; this drill never calls a model
  const proxy = await startLlmProxy({
    upstream: {
      api: 'openai-responses',
      baseUrl: 'http://127.0.0.1:9',
      apiKey: 'unused',
      model: 'none',
    },
    port: 0,
    controlSocket: path.join(scratch, 'llm-proxy.sock'),
  });
  const h = await startHarness(c, { leaseSeconds: 30 });
  // what the executor prints, to check that no password got into it
  const setLogin = (on: boolean) =>
    fetch(`${simBase}/__sim/envs/test/auth`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ require_login: on }),
    });
  /** the test environment asks to sign in; an account of it is registered the way people do */
  const loginAccount = async () => {
    const token = signAccessToken(accountSettings(c), h.team.user);
    const call = async (method: string, p: string, body?: unknown) => {
      const res = await fetch(`${h.server}${p}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json)}`);
      return json;
    };
    await setLogin(true);
    const base = `/v1/workspaces/${h.team.ws}/projects/${h.team.project}`;
    const envs = (await call('GET', `${base}/environments`)).items as {
      id: string;
      env_code: string;
    }[];
    const envId =
      envs.find((e) => e.env_code === 'test')?.id ??
      ((
        await call('POST', `${base}/environments`, {
          env_code: 'test',
          name: '测试环境',
          env_tier: 'test_gate',
          entry_url: env.url,
        })
      ).id as string);
    const user = SIM_ENV_ACCOUNTS[0].username;
    const made = await call('POST', `${base}/environments/${envId}/accounts`, {
      role_name: ROLE,
      credential_type: 'password',
      account_name: user,
      secret: SIM_ENV_PASSWORD,
      data_permission: 'read_write',
    });
    const a = made.account as { id: string };
    const [row] = await h.asOwner((tx) =>
      tx.select().from(schema.envAccounts).where(eq(schema.envAccounts.id, a.id)),
    );
    const ref = row!.secretId;
    return [
      {
        role: ROLE,
        account_name: user,
        credential_type: 'password' as const,
        credential_ref: ref,
        read_only: false,
      },
    ];
  };
  const printed: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => (printed.push(a.map(String).join(' ')), log(...a));
  try {
    const accounts = withLogin ? await loginAccount() : [];
    console.log(`· ${bug.id} [${bug.level}] ${bug.title}`);
    console.log(`· 测试环境 ${env.url}（${env.deployed === 'now' ? '刚部署' : '已部署'}）`);
    h.startExecutor({
      CC_RUNNER_GIT_TOKEN: await botToken(simBase),
      CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('runner:browser'),
      CC_LLM_PROXY_SOCKET: path.join(scratch, 'llm-proxy.sock'),
      CC_AGENT_RUNTIME: path.join(ROOT, 'tools', 'runner', 'patch-engine.ts'),
    });

    const patches = Object.fromEntries(
      [...bug.patches('fix')].map(([repo, file]) => [repo, fs.readFileSync(file, 'utf8')]),
    );
    const plan: Plan = {
      plan_schema_version: PLAN_SCHEMA_VERSION,
      repos: DEMO_REPOS.map((name) => demoRepoSpec(simBase, name)),
      nodes: [
        { key: 'prepare', kind: 'auto', node_kind: 'host_prepare' },
        {
          key: 'fix',
          kind: 'auto',
          node_kind: 'ai_agent',
          config: {
            material: { title: bug.title, body: bug.report },
            ...(withLogin
              ? {
                  allowed_tools: ['submit_delivery', 'browser'],
                  browser: { env_url: env.url, read_only: false },
                  env_accounts: accounts,
                }
              : {}),
            engine: {
              ...(withLogin ? { login: ROLE } : {}),
              patches,
              delivery: {
                ...drillTexts(bug),
                repro_tests: [],
                browser_repro: withLogin ? { ...repro, account: ROLE } : repro,
              },
            },
          },
        },
        {
          key: 'verify',
          kind: 'auto',
          node_kind: 'deterministic_verify',
          config: {
            action: 'replay',
            env_url: env.url,
            ...(withLogin ? { env_accounts: accounts } : {}),
          },
        },
        { key: 'review', kind: 'human' },
      ],
    };
    const t0 = Date.now();
    const flowId = await h.startFlow(plan);
    const runs = await waitFor(
      '三个节点走完',
      async () => {
        const rs = await h.runsOf(flowId);
        return rs.find((r) => r.status === 'failed') || rs.some((r) => r.nodeKey === 'review')
          ? rs
          : null;
      },
      20 * 60_000,
    );
    console.log('\n节点');
    for (const r of runs.filter((x) => x.nodeKey !== 'review'))
      console.log(
        `  ${r.status === 'done' ? '✓' : '✗'} ${r.nodeKey.padEnd(8)} ${sec(+r.updatedAt - +r.createdAt).padStart(7)}${r.errorRaw ? `  ${String(r.errorRaw).slice(0, 300)}` : ''}`,
      );
    const fix = runs.find((r) => r.nodeKey === 'fix');
    if (fix?.status !== 'done')
      throw new Error(`修题节点失败：${JSON.stringify(fix?.structuredOutput).slice(0, 1500)}`);
    const verify = runs.find((r) => r.nodeKey === 'verify');
    const out = (verify?.structuredOutput ?? {}) as Record<string, unknown>;
    const shots = printBrowserVerdict(
      out,
      path.join(c.CC_DATA_DIR, 'evidence', 'runner-browser', bug.id),
    );
    if (verify?.status !== 'done') throw new Error('回放判定没有通过');
    console.log(
      `\n✓ 三节点流程走完 ${sec(Date.now() - t0)}：浏览器复现物修前停在断言上、修后通过，替换四项不变量两次都满足`,
    );
    if (shots) console.log(`✓ 修前修后截图：${shots}`);
    if (withLogin) {
      const said = printed.join('\n');
      if (!/browser_login 200 .*Signed in as/.test(said))
        throw new Error('Bot 没有用环境账号登录成功');
      if (said.includes(SIM_ENV_PASSWORD)) throw new Error('执行器输出里出现了密码');
      console.log(`✓ Bot 按角色「${ROLE}」登录，回放修前修后都先登录；执行器输出里没有密码`);
    }
    console.log(`  （fix/ 分支已推到模拟 GitLab ${DEMO_NAMESPACE}/${bug.runIn}）`);
  } catch (e) {
    console.error(`\n✗ ${(e as Error).message}`);
    process.exitCode = 1;
  } finally {
    console.log = log;
    if (withLogin) await setLogin(false).catch(() => {});
    await h.close();
    await proxy.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
