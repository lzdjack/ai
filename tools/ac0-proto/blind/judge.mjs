// AC0 第 4 项：系统判定（测量用，docs/06 §16.12 第 3、5、7 步）。在容器里跑：
//   1. 原代码（Bug：全部植入后的代码；需求：干净代码）上跑验收检查 → 必须失败，且原因对得上
//   2. 打上已知正确的修复 → 必须通过
//   3. 反向验证：回退修复里的非测试改动 → 必须重新失败
// 任一步不满足就是 needs_human（这里修复都是已知正确的，所以不会出现 fail）。
//   node judge.mjs <written.json> <结果.json>     （/repo 挂仓库根目录，/work 下已装好两仓依赖）
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';

const [inFile, outFile] = process.argv.slice(2);
const items = JSON.parse(fs.readFileSync(inFile, 'utf8'));
const W = '/work';
const git = (repo, cmd) =>
  execSync(`git -C ${W}/${repo} -c user.email=a@b -c user.name=a ${cmd}`, {
    stdio: 'pipe',
  }).toString();

// 两个基线：clean = 干净代码（需求题）；injected = 按题号顺序叠加全部植入补丁（Bug 题，同 demo 仓主分支）
const order = JSON.parse(
  fs.readFileSync(inFile.replace(/written\.json$/, 'inject-order.json'), 'utf8'),
);
for (const repo of ['demo-lib', 'demo-web']) git(repo, 'tag -f clean');
for (const [repo, p] of order) git(repo, `apply /repo/${p}`);
for (const repo of ['demo-lib', 'demo-web']) {
  git(repo, 'add -A');
  git(repo, 'commit -qm injected --allow-empty');
  git(repo, 'tag -f injected');
}

function vitest(repo, file) {
  const r = spawnSync('pnpm', ['exec', 'vitest', 'run', file], {
    cwd: `${W}/${repo}`,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return {
    ok: r.status === 0,
    out: (r.stdout + r.stderr).replace(
      new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g'),
      '',
    ),
  };
}

// 失败原因：断言失败 / 功能还不存在（导出缺失、不是函数）/ 检查本身报错
function reason(out) {
  if (
    /Transform failed|SyntaxError|Failed to (resolve|load)|Cannot find module|No test files found|ReferenceError/.test(
      out,
    )
  )
    return 'error';
  if (
    /is not a function|is not a constructor|does not provide an export|Cannot read properties of undefined/.test(
      out,
    )
  )
    return 'missing';
  if (/AssertionError|expected .* to |Expected|toBe|toEqual|toContain/i.test(out))
    return 'assertion';
  return 'error';
}

const results = [];
for (const it of items) {
  const r = { key: it.key, id: it.id, kind: it.kind, title: it.title };
  if (it.error || !it.test) {
    Object.assign(r, { verdict: 'needs_human', why: 'no_check', detail: it.error ?? '没写出检查' });
    results.push(r);
    continue;
  }
  for (const repo of ['demo-lib', 'demo-web']) {
    git(repo, `reset -q --hard ${it.base}`);
    git(repo, 'clean -fdq -e node_modules');
  }
  const file = `src/__acceptance__/${it.id}.test.ts`;
  fs.mkdirSync(`${W}/${it.runIn}/src/__acceptance__`, { recursive: true });
  fs.writeFileSync(`${W}/${it.runIn}/${file}`, it.test);

  const base = vitest(it.runIn, file);
  for (const [repo, p] of Object.entries(it.fix)) git(repo, `apply /repo/${p}`);
  const head = vitest(it.runIn, file);
  for (const [repo, p] of Object.entries(it.fix)) git(repo, `apply -R /repo/${p}`);
  const reverse = vitest(it.runIn, file);

  r.base = base.ok ? 'pass' : reason(base.out);
  r.head = head.ok ? 'pass' : reason(head.out);
  r.reverse = reverse.ok ? 'pass' : reason(reverse.out);
  r.expected_seen =
    !base.ok && !!it.expected_failure && base.out.includes(it.expected_failure.trim().slice(0, 80));
  const okReason =
    it.kind === 'bug' ? r.base === 'assertion' : r.base === 'assertion' || r.base === 'missing';
  if (base.ok)
    r.why = 'base_passes'; // 原代码上就通过：Bug 没复现出来 / 需求在原代码上已满足
  else if (!okReason)
    r.why = `base_${r.base}`; // 失败了但原因不对（检查本身报错，或 Bug 题不是断言失败）
  else if (!head.ok)
    r.why = `head_${r.head}`; // 正确修复下不通过：检查写错，或猜的接口和实现不一样
  else if (reverse.ok) r.why = 'reverse_passes'; // 回退修复仍通过：检查没测到改动
  r.verdict = r.why ? 'needs_human' : 'pass';
  r.verdict_strict = r.verdict === 'pass' && r.expected_seen ? 'pass' : 'needs_human';
  if (r.why)
    r.detail = (r.why.startsWith('head') ? head.out : base.out)
      .split('\n')
      .filter((l) => /Error|expected|FAIL|×|✗/.test(l))
      .slice(0, 6)
      .join('\n');
  results.push(r);
  console.error(`${r.key} ${r.verdict}${r.why ? ' ' + r.why : ''}`);
}
fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
const n = results.length;
const human = results.filter((x) => x.verdict === 'needs_human').length;
const strict = results.filter((x) => x.verdict_strict === 'needs_human').length;
console.log(JSON.stringify({ n, pass: n - human, needs_human: human, needs_human_strict: strict }));
