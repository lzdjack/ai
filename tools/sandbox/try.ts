// pnpm sandbox:try [--cold] [--keep] [--process]：沙箱演练（E0-5 验收，docs/06 §5.3）。
//   --process：不用 Docker，按本机执行器的进程沙箱跑（M3i，macOS 上带 sandbox-exec；
//   等同 CC_EXECUTOR_ISOLATION=process，CC_EXECUTOR_OS_SANDBOX 等照执行器的配置）
//   1. 宿主机用 Bot 令牌从模拟 GitLab 克隆 demo 两仓（令牌只在宿主机，不进沙箱）
//   2. 阶段 1 联网准备依赖缓存（按 lockfile 哈希，已有就跳过；--cold 先删掉重来）
//   3. 阶段 2 在断网的沙箱里离线安装、构建 demo-web
//   4. 隔离自检：断网、非 root、根文件系统只读、沙箱里没有令牌和密钥
// 输出各步耗时；--keep 保留本轮工作目录便于查看。
import fs from 'node:fs';
import path from 'node:path';
import {
  depsKey,
  installRoundDeps,
  workspaceCaches,
  type DockerSandbox,
  type RunResult,
} from '@cloudcraft/bot-executor';
import { loadConfig } from '@cloudcraft/config';
import { cloneDemoAsBot } from '../fixtures/seed.ts';
import { DEMO_REPOS } from '../fixtures/lib.ts';
import { drillSandbox } from '../runner/harness.ts';

const cold = process.argv.includes('--cold');
const keep = process.argv.includes('--keep');
if (process.argv.includes('--process')) process.env.CC_EXECUTOR_ISOLATION = 'process';
const c = loadConfig();
// a workspace of its own: this drill runs no executor and belongs to no team
const cacheRoot = workspaceCaches(c.CC_DATA_DIR, 'sandbox-try').deps;
const roundDir = path.join(c.CC_DATA_DIR, 'sandboxes', `try-${Date.now()}`);
const workDir = path.join(roundDir, 'work');
const timings: Array<[string, number]> = [];
const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const STEP_LABEL: Record<string, string> = {
  'clone caches for this round': '本轮克隆依赖缓存（写时复制）',
  'offline install': '阶段 2 离线安装（断网）',
};

function must(label: string, r: RunResult): void {
  if (r.ok) return;
  console.error(`✗ ${label}${r.timedOut ? '（超时）' : ''}`);
  console.error(r.output.split('\n').slice(-30).join('\n'));
  process.exit(1);
}

process.env.CC_EXECUTOR_DENY_READ = [
  process.env.CC_EXECUTOR_DENY_READ,
  path.join(c.CC_DATA_DIR, 'runner'),
]
  .filter(Boolean)
  .join(',');
const sandbox = await drillSandbox(c);
const proc = sandbox.isolation !== 'container';
const built = proc ? 0 : (sandbox as DockerSandbox).builtMs;
if (built) timings.push(['构建沙箱镜像（只在 Dockerfile 变了时）', built]);
console.log(
  proc
    ? `· 进程沙箱（不用 Docker${sandbox.isolation === 'process_sandboxed' ? '，带 sandbox-exec' : ''}）`
    : `· 沙箱镜像 ${sandbox.cacheTag}${built ? '（新构建）' : ''}`,
);

// 1. 克隆：和真实执行器一样在宿主机做，令牌走请求头，不写进 .git/config
const cloneStart = Date.now();
const botToken = await cloneDemoAsBot(c, workDir);
timings.push(['宿主机克隆两仓', Date.now() - cloneStart]);

// 2～3. 两阶段依赖：联网准备缓存（--cold 先删掉重来）→ 本轮克隆缓存 → 断网离线安装
if (cold)
  for (const repo of DEMO_REPOS)
    fs.rmSync(path.join(cacheRoot, depsKey(path.join(workDir, repo), sandbox.cacheTag)), {
      recursive: true,
      force: true,
    });
const deps = await installRoundDeps({
  sandbox,
  workDir,
  repos: DEMO_REPOS,
  cacheRoot,
  roundDir,
});
for (const s of deps.steps) {
  const m = /^prepare (\S+)( \(cached\))?$/.exec(s.label);
  timings.push([
    m
      ? `阶段 1 准备依赖 ${m[1]}${m[2] ? '（命中缓存，跳过）' : '（联网）'}`
      : (STEP_LABEL[s.label] ?? s.label),
    s.ms,
  ]);
}
if (!deps.ok) must(deps.label, deps.result);
const mounts = deps.ok ? deps.mounts : [];
const offline = (script: string) => sandbox.run({ image: 'code', network: 'none', mounts, script });

const build = await offline('cd "$CC_WORK/demo-web" && pnpm build');
must('阶段 2 构建 demo-web', build);
timings.push(['阶段 2 构建 demo-web（断网）', build.ms]);
if (!fs.existsSync(path.join(workDir, 'demo-web', 'dist', 'index.html'))) {
  console.error('✗ 构建后没有 dist/index.html');
  process.exit(1);
}

// 4. 隔离自检：每项打印 PASS / FAIL
const probe = await offline(
  [
    `node -e "fetch('https://registry.npmjs.org/',{signal:AbortSignal.timeout(5000)}).then(()=>console.log('FAIL 能连外网'),()=>console.log('PASS 连不上外网'))"`,
    `node -e "fetch('http://${proc ? '127.0.0.1' : 'host.docker.internal'}:${c.CC_SIM_PORT}/',{signal:AbortSignal.timeout(3000)}).then(()=>console.log('FAIL 能连宿主机'),()=>console.log('PASS 连不上宿主机'))"`,
    `[ "$(id -u)" != 0 ] && echo 'PASS 非 root 运行' || echo 'FAIL 以 root 运行'`,
    `touch /usr/probe 2>/dev/null && echo 'FAIL 根文件系统可写' || echo 'PASS 根文件系统只读'`,
    ...(proc
      ? [
          `cat ~/.ssh/known_hosts "${path.join(c.CC_DATA_DIR, '.env')}" >/dev/null 2>&1 && echo 'FAIL 读得到本机密钥' || echo 'PASS 读不到本机密钥'`,
          `[ "$HOME" != "${process.env.HOME}" ] && echo 'PASS 有自己的 HOME' || echo 'FAIL 用的是本人的 HOME'`,
        ]
      : []),
    `env | grep -qiE 'token|openai|password|secret' && echo 'FAIL 环境变量里有密钥' || echo 'PASS 环境变量里没有密钥'`,
    `grep -rqs "${botToken}" "$CC_WORK"/*/.git/config && echo 'FAIL 工作区里有令牌' || echo 'PASS 工作区里没有令牌'`,
  ].join('\n'),
);
const lines = probe.output.split('\n').filter((l) => /^(PASS|FAIL) /.test(l));
for (const l of lines) console.log(`${l.startsWith('PASS') ? '✓' : '✗'} ${l.slice(5)}`);

console.log('\n耗时');
for (const [label, ms] of timings) console.log(`  ${sec(ms).padStart(6)}  ${label}`);
console.log(`  ${sec(timings.reduce((s, [, ms]) => s + ms, 0)).padStart(6)}  合计`);

if (keep) console.log(`\n本轮目录保留在 ${roundDir}`);
else fs.rmSync(roundDir, { recursive: true, force: true });
if (lines.length !== (proc ? 8 : 6) || lines.some((l) => l.startsWith('FAIL'))) process.exit(1);
