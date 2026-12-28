// pnpm verify：唯一检查入口，本地即 CI（docs/07 §3.3）。
// 全绿时每步只打一行；失败时打印该步输出的末尾并退出 1，省 token。
// 只改了文档和设计文件时不跑代码检查，只改了界面时只跑受影响的测试；内容和上次全部通过时一样就不再跑。`pnpm verify --all` 两条都不管，全跑。
import './node-version.mjs';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { CHECKS, DESIGN, DOCS_ONLY, MOBILE, onlyUi, UI_ONLY } from './ci/scope.mjs';
import { shard } from './ci/shard.mjs';
import { GENERATORS } from './gen.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const TAIL = 60;
const ALL = process.argv.includes('--all');
const option = (name) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
/** 只跑其中一部分：static（除测试、手机端和设计对照表以外的）、tests、mobile。GitHub 上几台机器各跑一部分 */
const ONLY = option('only');
/** 分成几份时跑第几份：`--shard=2/8`。手机端的第 1 份是静态分析，其余几份分着跑测试 */
const SHARD = option('shard')?.split('/').map(Number);
if (ONLY && !['static', 'tests', 'mobile'].includes(ONLY)) throw new Error(`--only=${ONLY}`);
if (SHARD && !(SHARD[0] >= 1 && SHARD[0] <= SHARD[1])) throw new Error(`--shard=${SHARD}`);
const does = (part) => !ONLY || ONLY === part;
/** 本项目用的 Flutter SDK，位置和 tools/mobile/bin/flutter 找的一样 */
const FLUTTER_SDK =
  process.env.CC_FLUTTER_SDK ||
  path.join(
    os.homedir(),
    `development/flutter-${fs.readFileSync(path.join(ROOT, 'apps/mobile/.flutter-version'), 'utf8').trim()}`,
  );
const hasFlutter = fs.existsSync(path.join(FLUTTER_SDK, 'bin/flutter'));
/** 全部通过过的内容，一行一个，只留最近几份 */
const PASSED = path.join(ROOT, 'node_modules/.cache/verify/passed');
const KEEP = 20;

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0' },
    ...opts,
  });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

/** 和 `run` 一样，不等它跑完：互不影响的几步可以同时跑 */
function start(cmd, args, cwd = ROOT) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, FORCE_COLOR: '0' } });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('error', (e) => resolve({ ok: false, out: String(e) }));
    p.on('close', (status) => resolve({ ok: status === 0, out: out.trim() }));
  });
}

async function step(name, fn) {
  const t = Date.now();
  const r = await fn();
  const sec = ((Date.now() - t) / 1000).toFixed(1);
  if (r.skip) {
    console.log(`- ${name}：${r.skip}`);
    return;
  }
  if (r.ok) {
    console.log(`✓ ${name}（${sec}s）${r.note ? `  ${r.note}` : ''}`);
    return;
  }
  const lines = r.out.split('\n');
  console.log(`✗ ${name}（${sec}s）`);
  console.log(lines.slice(-TAIL).join('\n'));
  if (lines.length > TAIL) console.log(`…（共 ${lines.length} 行，只显示最后 ${TAIL} 行）`);
  process.exit(1);
}

/** 相对 origin/main 改动过的文件（含未提交的）；改名的两个名字都算 */
function changedFiles() {
  const files = new Set();
  if (base.ok)
    git(['diff', '--name-only', '--no-renames', base.out])
      .out.split('\n')
      .forEach((f) => f && files.add(f));
  git(['ls-files', '--others', '--exclude-standard'])
    .out.split('\n')
    .forEach((f) => f && files.add(f));
  return [...files];
}

/** git 命令统一关掉路径转义，中文文件名才能按原样匹配 */
const git = (args, opts) => run('git', ['-c', 'core.quotepath=off', ...args], opts);

const bin = (name) => path.join(ROOT, 'node_modules', '.bin', name);

/**
 * 当前内容的指纹：全部文件（含未提交的）、和 origin/main 的分叉点、Node 版本、装好的依赖、有没有 Flutter
 * （没装时手机端是跳过的，装上以后要重新跑）。
 * 用临时索引算，不动真的索引，所以提交前跑过、提交后推送也认得。算不出来返回 null，照常全跑。
 */
function contentKey() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-verify-'));
  try {
    const index = path.join(dir, 'index');
    const real = git(['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    if (!real.ok || !base.ok) return null;
    fs.copyFileSync(real.out, index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    if (!git(['add', '-A'], { env }).ok) return null;
    const tree = git(['write-tree'], { env });
    if (!tree.ok) return null;
    const deps = fs.readFileSync(path.join(ROOT, 'node_modules/.pnpm/lock.yaml'));
    return crypto
      .createHash('sha256')
      .update([tree.out, base.out, process.version, hasFlutter].join('\n'))
      .update(deps)
      .digest('hex');
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const passed = () =>
  fs.existsSync(PASSED) ? fs.readFileSync(PASSED, 'utf8').split('\n').filter(Boolean) : [];

// GitHub 上只拉最近两层提交，没有 origin/main：PR 的合并提交，第一个父提交就是 main（CC_VERIFY_BASE）
const base = process.env.CC_VERIFY_BASE
  ? git(['rev-parse', '--verify', process.env.CC_VERIFY_BASE])
  : git(['merge-base', 'HEAD', 'origin/main']);
if (process.env.CC_VERIFY_BASE && !base.ok) throw new Error(base.out);
const key = ONLY ? null : contentKey();
if (!ALL && key && passed().includes(key)) {
  console.log('✓ 内容和上次全部通过时一样，不再跑（要重跑用 pnpm verify --all）');
  process.exit(0);
}

const changed = changedFiles();
const docsOnly = !ALL && base.ok && changed.length > 0 && changed.every((f) => DOCS_ONLY.test(f));

/** 只改了界面（和文档）：只跑 import 到改动文件的测试 */
const uiOnly =
  !ALL && base.ok && !docsOnly && onlyUi(changed, (f) => fs.existsSync(path.join(ROOT, f)));

/** 只和代码有关的步骤 */
const codeStep = (name, fn) => step(name, docsOnly ? () => ({ skip: '只改了文档和设计文件' }) : fn);

const typecheck = () => start(bin('tsc'), ['-p', 'tsconfig.json', '--pretty', 'false']);

const lint = () =>
  start(bin('eslint'), [
    '.',
    '--max-warnings',
    '0',
    '--cache',
    '--cache-location',
    'node_modules/.cache/eslint/',
  ]);

/** 生成物当前内容的指纹：路径 → 内容哈希（目录递归展开） */
function fingerprint(outputs) {
  const out = new Map();
  const walk = (rel) => {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) return;
    if (fs.statSync(abs).isDirectory())
      for (const f of fs.readdirSync(abs)) walk(path.join(rel, f));
    else out.set(rel, crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'));
  };
  outputs.forEach(walk);
  return out;
}

const generated = async () => {
  if (GENERATORS.length === 0) return { skip: '暂无生成器' };
  const outputs = GENERATORS.flatMap((g) => g.outputs);
  const before = fingerprint(outputs);
  const r = await start('node', ['tools/gen.mjs']);
  if (!r.ok) return r;
  const after = fingerprint(outputs);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (f) => before.get(f) !== after.get(f),
  );
  return changed.length
    ? { ok: false, out: `生成物和源不一致，已重新生成，检查后提交：\n${changed.join('\n')}` }
    : { ok: true };
};

/** 手机端：重新生成（生成物不进仓库），再同时跑静态分析和测试 */
const mobile = async () => {
  if (!ALL && base.ok && !changed.some((f) => MOBILE.test(f) || (ONLY && CHECKS.test(f))))
    return { skip: '没有改到手机端' };
  if (!hasFlutter)
    return {
      skip: `没有检查！改到了手机端，但这台机器没装 Flutter SDK（${FLUTTER_SDK}），装法见 apps/mobile/AGENTS.md §1`,
    };
  const t = Date.now();
  // GitHub 上源头一字没变时，生成的代码从缓存拿（.github/workflows/verify.yml）
  if (process.env.CC_MOBILE_GENERATED !== 'true') {
    const gen = await start(bin('tsx'), ['tools/mobile/gen.ts']);
    if (!gen.ok) return gen;
  }
  const note = `其中生成 ${((Date.now() - t) / 1000).toFixed(1)}s`;
  const flutter = (...args) =>
    start(path.join(ROOT, 'tools/mobile/bin/flutter'), args, path.join(ROOT, 'apps/mobile'));
  const [part, count] = SHARD ?? [];
  const some = SHARD ? [`--total-shards=${count - 1}`, `--shard-index=${part - 2}`] : [];
  const failed = (
    await Promise.all([
      ...(!SHARD || part === 1 ? [flutter('analyze')] : []),
      ...(!SHARD || part > 1
        ? [flutter('test', '--reporter=failures-only', '--timeout', '60s', ...some)]
        : []),
    ])
  ).filter((r) => !r.ok);
  return { ok: failed.length === 0, note, out: failed.map((r) => r.out).join('\n\n') };
};

// 互不影响，同时跑；测试要读生成物，等它们都过了再开始。手机端的生成要读 openapi.json，排在它重新生成之后
if (does('static'))
  await Promise.all([
    codeStep('类型检查', typecheck),
    codeStep('代码检查与依赖边界', lint),
    codeStep('生成物是否最新', generated).then(() => (ONLY ? null : step('手机端', mobile))),
  ]);
else if (does('mobile')) await step('手机端', mobile);

/**
 * 本机同一时间只跑一套全量测试（几个工作目录可能同时推送）：两套一起跑都会慢很多，还会把 PostgreSQL 的
 * 连接用满、让看时间的用例偶发失败。占住一个本机端口当锁：系统保证只有一个占得到，进程没了自动放开。
 * 连上去会得到占着的工作目录；答的不是这句，说明端口被别的程序用了，不等它。
 */
const LOCK_PORT = 47913;
const LOCK_HELLO = 'cloudcraft-verify ';
const listen = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer((s) => {
      s.on('error', () => {});
      s.end(`${LOCK_HELLO}${ROOT}`);
    });
    server.once('error', (e) => (e.code === 'EADDRINUSE' ? resolve(null) : reject(e)));
    server.listen(LOCK_PORT, '127.0.0.1', () => resolve(server));
  });
/** 占着锁的工作目录；`''` 是正好放开了，null 是别的程序 */
const lockHolder = () =>
  new Promise((resolve) => {
    let said = '';
    const s = net.connect(LOCK_PORT, '127.0.0.1');
    s.setTimeout(3000, () => s.destroy());
    s.on('data', (d) => (said += d));
    s.on('error', (e) => resolve(e.code === 'ECONNREFUSED' ? '' : null));
    s.on('close', () =>
      resolve(said.startsWith(LOCK_HELLO) ? said.slice(LOCK_HELLO.length) : null),
    );
  });
async function withTestLock(fn) {
  let server;
  for (let told = false; !(server = await listen());) {
    const dir = await lockHolder();
    if (dir === null) {
      console.log(`- 端口 ${LOCK_PORT} 被别的程序占着，这次不排队`);
      return fn();
    }
    if (dir && !told) console.log(`… 等另一套测试跑完：${dir}`);
    told ||= !!dir;
    await new Promise((r) => setTimeout(r, 1000));
  }
  try {
    return await fn();
  } finally {
    server.close();
  }
}

const vitest = (...args) => start(bin('vitest'), [...args, '--reporter=dot']);
async function tests() {
  if (uiOnly) {
    if (SHARD && SHARD[0] > 1) return { skip: '只改了界面，第 1 份跑完受影响的' };
    return vitest(
      'related',
      '--run',
      '--passWithNoTests',
      ...changed.filter((f) => UI_ONLY.test(f)),
    );
  }
  if (!SHARD) return vitest('run');
  const { default: config } = await import('../vitest.config.ts');
  const files = fs
    .globSync(config.test.include, { cwd: ROOT, exclude: (f) => f.endsWith('node_modules') })
    .sort();
  const report = path.join(os.tmpdir(), `cc-verify-${process.pid}.json`);
  const r = await vitest(
    'run',
    ...shard(files, ...SHARD, (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')),
    '--reporter=json',
    `--outputFile.json=${report}`,
  );
  return { ...r, note: slowest(report) };
}

/** 这一份里最慢的几个文件：几份长短不齐时照着改 tools/ci/test-seconds.json */
function slowest(report) {
  if (!fs.existsSync(report)) return '';
  const { testResults, numPassedTests } = JSON.parse(fs.readFileSync(report, 'utf8'));
  fs.rmSync(report);
  const top = testResults
    .map((t) => [Math.round((t.endTime - t.startTime) / 1000), path.relative(ROOT, t.name)])
    .sort((a, b) => b[0] - a[0])
    .filter(([s]) => s >= 4);
  return `通过 ${numPassedTests} 条\n${top.map(([s, f]) => `  ${s}s ${f}`).join('\n')}`;
}

if (does('tests')) {
  if (docsOnly) await codeStep('测试');
  else await withTestLock(() => step('测试', tests));
}
if (!does('static')) process.exit(0);

await codeStep('英文词典', () => run(bin('tsx'), ['tools/i18n/check.ts']));

await codeStep('AI 同事的成绩单', async () => {
  const r = await run(bin('tsx'), ['apps/server/test/ai/exam-check.ts']);
  return { ...r, note: r.ok ? r.out.trim() : undefined };
});

await step('设计对照表', () => {
  if (ONLY) return { skip: '单独一个任务跑，它要拉设计图' };
  const design = ALL || changed.some((f) => DESIGN.test(f));
  if (!design) return { skip: '没有改设计文件' };
  return run('python3', ['scripts/build-all.py', '--check']);
});

await step('新增依赖', () => {
  const pjs = changed.filter(
    (f) => f.endsWith('package.json') && fs.existsSync(path.join(ROOT, f)),
  );
  const added = [];
  for (const f of pjs) {
    const now = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    const old = git(['show', `${base.out}:${f}`]);
    const before = old.ok ? JSON.parse(old.out) : {};
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      for (const dep of Object.keys(now[field] ?? {})) {
        if (!(before[field] ?? {})[dep] && !dep.startsWith('@cloudcraft/'))
          added.push(`${f}: ${dep}`);
      }
    }
  }
  if (added.length === 0) return { ok: true };
  return {
    ok: true,
    note: `${added.length} 个新增依赖，PR 里要写明理由：\n  ${added.join('\n  ')}`,
  };
});

// 跑的过程中内容变了，就说不清通过的是哪一份，不记
if (key && contentKey() === key) {
  fs.mkdirSync(path.dirname(PASSED), { recursive: true });
  const keys = [key, ...passed().filter((k) => k !== key)].slice(0, KEEP);
  fs.writeFileSync(PASSED, `${keys.join('\n')}\n`);
}
