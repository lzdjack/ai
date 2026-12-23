// pnpm verify：唯一检查入口，本地即 CI（docs/07 §3.3）。
// 全绿时每步只打一行；失败时打印该步输出的末尾并退出 1，省 token。
// 只改了文档和设计文件时不跑代码检查；内容和上次全部通过时一样就不再跑。`pnpm verify --all` 两条都不管，全跑。
import './node-version.mjs';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GENERATORS } from './gen.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const TAIL = 60;
const ALL = process.argv.includes('--all');
/** 代码、测试和生成器都不读的文件；要加目录先确认没有测试读它（docs/07 §3.3） */
const DOCS_ONLY = /^(docs|reference|scripts|\.claude)\/|^(index\.html|CLAUDE\.md)$/;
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

function step(name, fn) {
  const t = Date.now();
  const r = fn();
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
 * 当前内容的指纹：全部文件（含未提交的）、和 origin/main 的分叉点、Node 版本、装好的依赖。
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
      .update([tree.out, base.out, process.version].join('\n'))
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

const base = git(['merge-base', 'HEAD', 'origin/main']);
const key = contentKey();
if (!ALL && key && passed().includes(key)) {
  console.log('✓ 内容和上次全部通过时一样，不再跑（要重跑用 pnpm verify --all）');
  process.exit(0);
}

const changed = changedFiles();
const docsOnly = !ALL && base.ok && changed.length > 0 && changed.every((f) => DOCS_ONLY.test(f));

/** 只和代码有关的步骤 */
const codeStep = (name, fn) => step(name, docsOnly ? () => ({ skip: '只改了文档和设计文件' }) : fn);

codeStep('类型检查', () => run(bin('tsc'), ['-p', 'tsconfig.json', '--pretty', 'false']));

codeStep('代码检查与依赖边界', () =>
  run(bin('eslint'), [
    '.',
    '--max-warnings',
    '0',
    '--cache',
    '--cache-location',
    'node_modules/.cache/eslint/',
  ]),
);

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

codeStep('生成物是否最新', () => {
  if (GENERATORS.length === 0) return { skip: '暂无生成器' };
  const outputs = GENERATORS.flatMap((g) => g.outputs);
  const before = fingerprint(outputs);
  const r = run('node', ['tools/gen.mjs']);
  if (!r.ok) return r;
  const after = fingerprint(outputs);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (f) => before.get(f) !== after.get(f),
  );
  return changed.length
    ? { ok: false, out: `生成物和源不一致，已重新生成，检查后提交：\n${changed.join('\n')}` }
    : { ok: true };
});

codeStep('测试', () => run(bin('vitest'), ['run', '--reporter=dot']));

codeStep('英文词典', () => run(bin('tsx'), ['tools/i18n/check.ts']));

step('设计对照表', () => {
  const design = changed.some((f) => /^(docs|reference|scripts|tokens)\//.test(f));
  if (!design) return { skip: '没有改设计文件' };
  return run('python3', ['scripts/build-all.py', '--check']);
});

step('新增依赖', () => {
  const pjs = changed.filter(
    (f) => f.endsWith('package.json') && fs.existsSync(path.join(ROOT, f)),
  );
  const added = [];
  for (const f of pjs) {
    const now = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    const old = git(['show', `origin/main:${f}`]);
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
