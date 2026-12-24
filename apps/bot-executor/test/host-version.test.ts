// What the executor says it runs (runner/host.ts): the package's VERSION, or dev-<commit> from a checkout.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const HOST = path.resolve(import.meta.dirname, '../src/runner/host.ts');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-host-version-'));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

/** the version reported by the executor laid out in `root` as a package or a checkout lays it out */
function reported(root: string): string {
  const file = path.join(root, 'apps/bot-executor/src/runner/host.ts');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(HOST, file);
  const run = `import { hostInfo } from ${JSON.stringify(file)};
    process.stdout.write(hostInfo({ slots: 1, isolation: null })().version);`;
  return execFileSync(process.execPath, ['--input-type=module', '-e', run], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

describe('执行器上报的版本', () => {
  it('安装包报 VERSION，源码报 dev-提交号，都没有时报 dev', () => {
    const pkg = path.join(base, 'pkg');
    fs.mkdirSync(pkg);
    fs.writeFileSync(path.join(pkg, 'VERSION'), '4f9f5b62abcd\n');
    expect(reported(path.join(pkg, 'executor'))).toBe('4f9f5b62abcd');

    // a VERSION that happens to lie beside a checkout is not its version
    const repo = path.join(pkg, 'checkout');
    fs.mkdirSync(repo);
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], {
        cwd: repo,
        encoding: 'utf8',
      }).trim();
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'x');
    expect(reported(repo)).toBe(`dev-${git('rev-parse', '--short=12', 'HEAD')}`);

    expect(reported(path.join(base, 'plain', 'app'))).toBe('dev');
  });
});
