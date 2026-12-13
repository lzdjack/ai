// AC0 第 4 项：盲写验收检查（测量用，docs/06 §16.12 第 2 步、§16.17 第 2 条）。
// 盲写会话只拿到工作项内容（Bug 的报告和复现步骤 / 需求的验收标准）和基线代码，看不到修复，
// 写出一份 vitest 验收检查和「期望失败信息」。结果交给 judge.mjs 按「原代码失败 → 改完通过 →
// 反向验证重新失败」判定。
//   node write.mjs <输出目录> [--dry] [--only B001,R01] [--repeat N]
// --dry：不调模型（演练）：Bug 题直接用题库自带的复现测试当「盲写结果」，用来验判定脚本本身；需求题跳过。
// 调模型时从 ~/.cloudcraft-dev/.env 读 CC_LLM_BASE_URL / CC_LLM_MODEL / CC_LLM_API_KEY（只在本进程内用，
// 不打印），按 openai-responses 协议直接请求，不经模型代理：这是开发机上的一次性测量。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.resolve(HERE, '../../..');
const FIX = path.join(REPO, 'fixtures');
const BUGS = path.join(FIX, 'bugs');
const [outDir, ...rest] = process.argv.slice(2);
const dry = rest.includes('--dry');
const only = rest.includes('--only') ? rest[rest.indexOf('--only') + 1].split(',') : null;
const repeat = rest.includes('--repeat') ? Number(rest[rest.indexOf('--repeat') + 1]) : 1;
fs.mkdirSync(outDir, { recursive: true });

// ---- 工作项（补丁路径相对仓库根目录） ----
function bugItems() {
  return fs
    .readdirSync(BUGS)
    .filter((f) => /^B\d+\.yaml$/.test(f))
    .sort()
    .map((f) => {
      const y = fs.readFileSync(path.join(BUGS, f), 'utf8');
      const id = f.slice(0, -5);
      const repoLine = y.match(/^repo:\s*(.+)$/m)[1].trim();
      const repos = repoLine.startsWith('[')
        ? repoLine
            .slice(1, -1)
            .split(',')
            .map((s) => s.trim())
        : [repoLine];
      const runIn = y.match(/^\s+run_in:\s*(\S+)/m)?.[1] ?? repos[0];
      const patches = (kind) =>
        repos.length === 1
          ? { [repos[0]]: `fixtures/bugs/${id}.${kind}.patch` }
          : Object.fromEntries(repos.map((r) => [r, `fixtures/bugs/${id}.${r}.${kind}.patch`]));
      const block = (k) =>
        (y.match(new RegExp(`^${k}:\\s*\\|\\n((?:  .*\\n?)+)`, 'm'))?.[1] ?? '')
          .replace(/^ {2}/gm, '')
          .trim();
      const list = (k) =>
        (y.match(new RegExp(`^${k}:\\n((?:  - .*\\n?)+)`, 'm'))?.[1] ?? '')
          .replace(/^ {2}- /gm, '- ')
          .trim();
      return {
        id,
        kind: 'bug',
        base: 'injected',
        runIn,
        title: y.match(/^title:\s*(.+)$/m)[1].trim(),
        text: `【Bug】${y.match(/^title:\s*(.+)$/m)[1].trim()}\n\n报告：\n${block('report')}\n\n复现步骤：\n${list('repro')}`,
        inject: patches('inject'),
        fix: patches('fix'),
        reference_test: path.join(BUGS, `${id}.test.ts`),
      };
    });
}
function reqItems() {
  return JSON.parse(fs.readFileSync(path.join(HERE, 'requirements.json'), 'utf8')).map((r) => ({
    id: r.id,
    kind: 'requirement',
    base: 'clean',
    runIn: r.repo,
    title: r.title,
    text: `【需求】${r.title}\n\n验收标准：\n${r.criteria}`,
    inject: {},
    fix: { [r.repo]: `tools/ac0-proto/blind/reqs/${r.id}.fix.patch` },
  }));
}

// ---- 基线代码（Bug：按题号顺序叠加全部植入补丁后的代码，和 demo 仓主分支一致；需求：干净代码） ----
const ALL_INJECT = bugItems().flatMap((b) => Object.entries(b.inject));
function baseTree(item) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac0-blind-'));
  for (const repo of ['demo-lib', 'demo-web']) {
    fs.cpSync(path.join(FIX, repo), path.join(dir, repo), {
      recursive: true,
      filter: (s) => !/[\\/](node_modules|dist)([\\/]|$)/.test(path.relative(FIX, s)),
    });
  }
  if (item.base === 'injected')
    for (const [repo, p] of ALL_INJECT)
      execFileSync('git', ['apply', path.join(REPO, p)], { cwd: path.join(dir, repo) });
  const files = [];
  for (const repo of ['demo-lib', 'demo-web']) {
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx|json)$/.test(e.name) && !/lock/.test(e.name)) files.push(p);
      }
    };
    walk(path.join(dir, repo, 'src'));
    if (fs.existsSync(path.join(dir, repo, 'mock'))) walk(path.join(dir, repo, 'mock'));
    files.push(path.join(dir, repo, 'package.json'));
  }
  const text = files
    .map((f) => `=== ${path.relative(dir, f)}\n${fs.readFileSync(f, 'utf8')}`)
    .join('\n\n');
  fs.rmSync(dir, { recursive: true, force: true });
  return text;
}

const SYSTEM = `你是「验收检查编写员」。你只拿到一个工作项的描述和改动前的代码，看不到别人怎么改。
你的任务：写一份自动化验收检查（vitest 测试），判断这个工作项是否真正完成。
要求：
- 这份检查在改动前的代码上必须失败，而且失败原因要对得上工作项（Bug：出现报告里的错误症状；需求：功能还不存在或行为不符合验收标准）。
- 正确完成工作项后必须通过；不要依赖具体实现细节，只按工作项描述的行为来断言。
- 只用 vitest 和仓库里已有的代码；用相对路径从测试文件所在位置 import。不要渲染页面，测函数和模块的行为。
- 测试文件会放在 <仓库>/src/__acceptance__/<编号>.test.ts。
只输出一个 JSON 对象，不要别的文字：{"test": "<测试文件全文>", "expected_failure": "<改动前运行时，失败输出里应当出现的一段文字，例如断言里的期望值或错误信息>"}`;

function loadEnv() {
  const env = {};
  for (const line of fs
    .readFileSync(path.join(os.homedir(), '.cloudcraft-dev/.env'), 'utf8')
    .split('\n')) {
    const m = line.match(/^(CC_LLM_[A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return env;
}

async function ask(env, user) {
  const res = await fetch(`${env.CC_LLM_BASE_URL.replace(/\/+$/, '')}/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CC_LLM_API_KEY}` },
    body: JSON.stringify({
      model: env.CC_LLM_MODEL,
      instructions: SYSTEM,
      input: [{ role: 'user', content: user }],
      reasoning: { effort: 'medium' },
    }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new Error(`model ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  const text = body.output
    .filter((o) => o.type === 'message')
    .flatMap((o) => o.content)
    .filter((c) => c.type === 'output_text')
    .map((c) => c.text)
    .join('');
  return { text, usage: body.usage };
}

const items = [...bugItems(), ...reqItems()].filter((i) => !only || only.includes(i.id));
const env = dry ? null : loadEnv();
const manifest = [];
fs.writeFileSync(path.join(outDir, 'inject-order.json'), JSON.stringify(ALL_INJECT));
for (const item of items) {
  for (let k = 1; k <= repeat; k++) {
    const key = repeat > 1 ? `${item.id}-${k}` : item.id;
    const rec = {
      key,
      id: item.id,
      kind: item.kind,
      base: item.base,
      runIn: item.runIn,
      fix: item.fix,
      title: item.title,
    };
    if (dry) {
      if (!item.reference_test) continue;
      rec.test = fs.readFileSync(item.reference_test, 'utf8');
      rec.expected_failure = 'AssertionError';
      rec.source = 'reference';
    } else {
      const user = `工作项（编号 ${item.id}，测试放在 ${item.runIn}/src/__acceptance__/${item.id}.test.ts）：\n${item.text}\n\n改动前的代码：\n${baseTree(item)}`;
      const t = Date.now();
      try {
        const { text, usage } = await ask(env, user);
        const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
        Object.assign(rec, {
          test: json.test,
          expected_failure: json.expected_failure,
          usage,
          ms: Date.now() - t,
          source: 'model',
        });
      } catch (e) {
        Object.assign(rec, { error: String(e.message ?? e), ms: Date.now() - t, source: 'model' });
      }
      console.error(
        `${key} ${rec.error ? '✗ ' + rec.error.slice(0, 120) : '✓'} ${rec.ms}ms in=${rec.usage?.input_tokens ?? '-'} out=${rec.usage?.output_tokens ?? '-'}`,
      );
    }
    manifest.push(rec);
  }
}
fs.writeFileSync(path.join(outDir, 'written.json'), JSON.stringify(manifest, null, 2));
console.log(`写了 ${manifest.length} 份 → ${path.join(outDir, 'written.json')}`);
