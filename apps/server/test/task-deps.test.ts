// 任务电脑检出后装依赖（docs/06 §16.13）：真跑这段脚本，包管理器用假的。按锁文件挑、不跑依赖自带的脚本、每个仓库只试
// 一次；装不上不留半截，把原因交给 AI；node_modules 不会被 AI 提交上去。
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, expect, it } from 'vitest';
import { depsNote, depsScript } from '../src/ai/task-workspace.ts';
import type { TaskGit } from '../src/service/vault.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-task-deps-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

it('按锁文件装一次；装不上清掉半截并说明原因，不拦着干活', async () => {
  const work = path.join(tmp, 'work');
  const bin = path.join(tmp, 'bin');
  const calls = path.join(tmp, 'calls');
  fs.mkdirSync(bin);
  fs.writeFileSync(calls, '');
  for (const pm of ['pnpm', 'npm', 'yarn'])
    fs.writeFileSync(
      path.join(bin, pm),
      `#!/bin/sh
echo "$(basename "$PWD") ${pm} $*" >> '${calls}'
mkdir -p node_modules/x
if [ -f broken ]; then echo 'ERR_PNPM_FETCH_403 forbidden'; exit 1; fi
`,
      { mode: 0o755 },
    );
  const repo = (dir: string, files: string[]) => {
    const d = path.join(work, dir);
    fs.mkdirSync(d, { recursive: true });
    execFileSync('git', ['init', '-q', d]);
    for (const f of files) fs.writeFileSync(path.join(d, f), '{}');
    return { repo_id: dir, path: dir, dir, default_branch: 'main', url_path: '', header: '' };
  };
  const g: TaskGit = {
    branch: 'ai/task',
    author: { name: 'AI', email: 'ai@example.com' },
    repos: [
      repo('web', ['package.json', 'pnpm-lock.yaml']),
      repo("it's npm", ['package.json', 'package-lock.json']),
      repo('old', ['package.json', 'yarn.lock']),
      repo('no-lock', ['package.json']),
      repo('java', ['pom.xml']),
      repo('bad', ['package.json', 'pnpm-lock.yaml', 'broken']),
    ],
  };
  const run = async () =>
    (
      await promisify(execFile)('sh', ['-c', `set -e\n${depsScript(g)}`], {
        cwd: work,
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: tmp },
      })
    ).stdout;

  const out = await run();
  expect(fs.readFileSync(calls, 'utf8').trim().split('\n')).toEqual([
    'web pnpm install --frozen-lockfile --ignore-scripts --reporter=append-only',
    "it's npm npm ci --ignore-scripts --no-audit --no-fund",
    'old yarn install --frozen-lockfile --ignore-scripts --non-interactive',
    'bad pnpm install --frozen-lockfile --ignore-scripts --reporter=append-only',
  ]);
  expect(fs.existsSync(path.join(work, 'bad/node_modules'))).toBe(false);
  expect(
    execFileSync('git', ['-C', path.join(work, 'web'), 'status', '--porcelain']).toString(),
  ).not.toContain('node_modules');

  const note = depsNote(out, true);
  expect(note).toContain("in: web/, it's npm/, old/.");
  expect(note).toContain('could not be installed in: bad/.');
  expect(note).toContain('Do not spend time on installing them yourself');
  expect(note).toContain('ERR_PNPM_FETCH_403');

  // 服务重启后会再跑一遍：装好的、没装上的都不再试
  expect(await run()).toBe('');
  expect(fs.readFileSync(calls, 'utf8').trim().split('\n')).toHaveLength(4);
  expect(depsNote('', true)).toBe('');
  // 到点停下的
  expect(depsNote('deps ok web', false)).toMatch(
    /in: web\/\.[^]*took too long[^]*Do not spend time/,
  );
});
