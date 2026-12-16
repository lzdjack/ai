// pnpm install 的 prepare：在 git 仓库里装 lefthook 钩子；部署用的代码拷贝不是 git 仓库，直接跳过。
import { spawnSync } from 'node:child_process';

const inRepo = spawnSync('git', ['rev-parse', '--git-dir'], { stdio: 'ignore' }).status === 0;
if (!inRepo) process.exit(0);
const r = spawnSync('lefthook', ['install'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
process.exit(r.status ?? 1);
