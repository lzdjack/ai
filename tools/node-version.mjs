// 按 .nvmrc 的 Node 大版本运行：git 钩子和脚本里的 PATH 常常还是别的版本，版本不对会跑出一堆和改动无关的失败。
// 入口脚本第一行 import 本文件：版本不对就用本机 nvm 里的那个版本重新启动同一条命令，没装就立刻报错。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const want = fs.readFileSync(path.join(root, '.nvmrc'), 'utf8').trim().replace(/^v/, '');
const major = want.split('.')[0];

if (process.versions.node.split('.')[0] !== major) {
  const dir = path.join(process.env.NVM_DIR || path.join(os.homedir(), '.nvm'), 'versions', 'node');
  const found = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((v) => v.startsWith(`v${major}.`))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map((v) => path.join(dir, v, 'bin'))
    .find((bin) => fs.existsSync(path.join(bin, 'node')));
  if (!found) {
    console.error(
      `需要 Node ${major}，现在是 ${process.version}；本机没找到，先运行：nvm install ${major}`,
    );
    process.exit(1);
  }
  console.log(`- Node：现在是 ${process.version}，改用 ${path.basename(path.dirname(found))}`);
  const r = spawnSync(path.join(found, 'node'), process.argv.slice(1), {
    stdio: 'inherit',
    // 子命令（tsc、vitest、turbo）也要找到这个版本
    env: { ...process.env, PATH: `${found}${path.delimiter}${process.env.PATH ?? ''}` },
  });
  process.exit(r.status ?? 1);
}
