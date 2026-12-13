// pnpm runner:fix [B001] [--thinking low|medium|high] [--login] —— E2 验收（docs/07 E2，06 §5.4、§5.7、§11）：
//   1. 本进程起接口服务、后台任务和模型代理（唯一读模型密钥的地方，执行器经控制 Socket 登记每轮令牌）
//   2. 起真实的执行器进程，跑一张三节点流程：准备工作区 → AI 修题 → 宿主机回放判定
//      AI 修题：执行器按配置加载引擎插件（Pi），引擎在本轮内部网络的断网容器里跑，只能经中继连模型代理
//      和本轮的宿主工具端；交付由宿主机逐次校验，改了哪些文件、提交号由宿主机从 git 读
//      回放判定：Bot 写的复现测试修前必须失败、修后必须通过，所在仓类型检查和全部测试通过，通过才推 fix/ 分支；
//      demo-web 是浏览器验证的仓，Bot 交了浏览器复现物时还在测试环境上做产物替换回放（E2b，06 §5.2）
//   3. 用题库的隐藏测试（Bot 看不到）在推上去的分支上复核：修前失败、修后通过
// --login：测试环境改成要登录、登记一个环境账号，Bot 打开页面时要自己用 browser_login 按角色登录（06 §5.2）
// 每道题的步骤在 fix-round.ts，和 pnpm eval 共用。真实调用模型、要花钱，不进 verify。需要 Docker 和 pnpm dev:up。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '@cloudcraft/config';
import { startLlmProxy } from '@cloudcraft/llm-proxy';
import { loadBugs, withSim } from '../fixtures/lib.ts';
import { deployDemoEnv } from '../fixtures/env.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { checkRoundIsolation, fixRound, printRound } from './fix-round.ts';
import { drillSandbox, fail, sec, startHarness } from './harness.ts';
import { envLogin } from './login.ts';

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const bugId = argv.find((a) => /^B\d+$/.test(a)) ?? 'B001';
const thinking = flag('--thinking') ?? 'medium';
const withLogin = argv.includes('--login');
const c = loadConfig();
if (!c.CC_LLM_BASE_URL || !c.CC_LLM_MODEL || !c.CC_LLM_API_KEY)
  fail('~/.cloudcraft-dev/.env 里的模型接入还没填（填好后先跑 pnpm llm:check）');
const bug = loadBugs().find((b) => b.id === bugId) ?? fail(`题库里没有 ${bugId}`);

/** inside the drill: throws, so the executor and servers are still shut down */
const stop = (msg: string): never => {
  throw new Error(msg);
};

// its own namespace, rebuilt each run: a release drill may have merged the fix into demo/ already
const NAMESPACE = 'fix-drill';
await seedDemoRepos(c, { namespace: NAMESPACE, reset: true });
await withSim(c, async (simBase) => {
  // inside the same simulator: one started just for deploying would be gone, its address with it
  const env = await deployDemoEnv(c);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-runner-fix-'));
  const proxy = await startLlmProxy({
    upstream: {
      api: c.CC_LLM_API ?? 'openai-responses',
      baseUrl: c.CC_LLM_BASE_URL!,
      apiKey: c.CC_LLM_API_KEY!,
      model: c.CC_LLM_MODEL!,
    },
    port: 0,
    controlSocket: path.join(scratch, 'llm-proxy.sock'),
  });
  const h = await startHarness(c, { leaseSeconds: 30 });
  const gitToken = await botToken(simBase);
  const ok: string[] = [];
  const login = withLogin ? await envLogin(c, h, simBase, env.url, '普通员工') : null;
  try {
    console.log(`· ${bug.id} [${bug.level}] ${bug.title}`);
    console.log(`· 模型 ${proxy.info.model}（${proxy.info.api}，thinking=${thinking}）`);

    const sandbox = drillSandbox(c);
    const iso = await checkRoundIsolation(sandbox, proxy.info.port);
    for (const l of iso.passed) console.log(`✓ ${l}`);
    for (const l of iso.failed) console.log(`✗ ${l}`);
    if (iso.failed.length) stop('本轮网络隔离自检没过');
    ok.push('✓ 本轮网络隔离自检 4 项通过');
    h.startExecutor({
      CC_RUNNER_GIT_TOKEN: gitToken,
      CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('runner:fix'),
      CC_LLM_PROXY_SOCKET: path.join(scratch, 'llm-proxy.sock'),
    });

    const evidenceDir = path.join(c.CC_DATA_DIR, 'evidence', 'runner-fix');
    const r = await fixRound(
      {
        c,
        h,
        simBase,
        namespace: NAMESPACE,
        gitToken,
        sandbox,
        envUrl: env.url,
        thinking,
        scratch,
        evidenceDir,
        ...(login ? { accounts: login.accounts } : {}),
      },
      bug,
    );
    printRound(r, evidenceDir);
    if (r.stage === 'timeout' || !r.runs.some((x) => x.nodeKey === 'verify' && x.status === 'done'))
      stop(r.reason ?? '回放判定没有通过');
    ok.push(
      `✓ 三节点流程走完 ${sec(r.ms)}：准备 → AI 修题（${String(r.fixOut.stop_reason ?? '')}）→ 回放判定通过并推送`,
    );
    if (login) {
      const used = (r.fixOut.browser as { signed_in_as?: string[] } | undefined)?.signed_in_as;
      if (!used?.includes('普通员工')) stop('测试环境要登录，Bot 没有用环境账号登录');
      ok.push('✓ 测试环境要登录：Bot 碰到登录页自己按角色登录，回放修前修后也先登录');
    }
    if (r.stage !== 'done') stop(r.reason ?? '隐藏测试复核没过');
    ok.push(`✓ 隐藏测试（Bot 看不到）复核：修前失败、修后通过`);
    console.log(`\n${ok.join('\n')}`);
  } catch (e) {
    console.error(`\n✗ ${(e as Error).message}`);
    process.exitCode = 1;
  } finally {
    await login?.restore();
    await h.close();
    await proxy.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
