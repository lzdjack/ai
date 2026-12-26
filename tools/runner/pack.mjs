// The executor packages the one-line enrollment installs (07 RC1-b; 06 §16.14): pnpm runner:pack.
//
//   [<system>-<arch> …]   which packages (default linux-x64 linux-arm64 darwin-arm64)
//   --image               also the Docker image of each Linux package (docker buildx; infra/runner)
//
// A package is the executors with their production dependencies and the tools their steps call
// (Node.js, pnpm, Git, ripgrep: apps/desktop/pack-local-runner.mjs, the desktop client's), and `run`,
// which starts one of them: `run bot` or `run release`; `run logs …` is which folders of the computer the
// AI may read logs from (docs/06 §16.23.1 第 8 条). Packages go into the server's
// CC_RUNNER_BUNDLE_DIR (default <data dir>/runner-bundles), served under /runner/bundle/:
// <system>-<arch>.tar.gz, and image-linux-<arch>.tar.gz (`docker save`, gzip) for --image. A copy of
// the server only needs that directory; nothing else of the repository.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { packedVersion, stageExecutor, stageTools } from '@cloudcraft/desktop/pack-local-runner';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const dataDir = process.env.CC_DATA_DIR || path.join(os.homedir(), '.cloudcraft-dev');
const envFile = path.join(dataDir, '.env');
const fileEnv = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {};
const bundleDir =
  process.env.CC_RUNNER_BUNDLE_DIR ||
  fileEnv.CC_RUNNER_BUNDLE_DIR ||
  path.join(dataDir, 'runner-bundles');

const { values: a, positionals } = parseArgs({
  args: process.argv.slice(2).filter((x) => x !== '--'),
  options: { image: { type: 'boolean', default: false } },
  allowPositionals: true,
});
const TARGETS = ['linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64'];
const targets = positionals.length ? positionals : ['linux-x64', 'linux-arm64', 'darwin-arm64'];
for (const t of targets)
  if (!TARGETS.includes(t)) throw new Error(`not a package: ${t} (one of ${TARGETS.join(', ')})`);

const version = packedVersion(root);
const ENTRY = {
  bot: 'apps/bot-executor/src/main.ts',
  release: 'apps/bot-executor/src/release/main.ts',
  logs: 'apps/bot-executor/src/logs-cli.ts',
};

fs.mkdirSync(bundleDir, { recursive: true });
for (const target of targets) {
  const [platform, arch] = target.split('-');
  console.log(`${target}:`);
  const tools = await stageTools(dataDir, platform, arch);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `cc-runner-${target}-`));
  const app = path.join(work, 'app');
  stageExecutor(root, path.join(app, 'executor'), 'pnpm', platform, arch);
  fs.cpSync(tools, path.join(app, 'tools'), { recursive: true, verbatimSymlinks: true });
  const onPath = JSON.parse(fs.readFileSync(path.join(tools, 'tools.json'), 'utf8')).path;
  fs.writeFileSync(path.join(app, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(app, 'run'), run(onPath), { mode: 0o755 });

  const file = path.join(bundleDir, `${target}.tar.gz`);
  // owner 0 and no macOS metadata: Linux tar warns on every file about Apple's extended headers
  const plain =
    process.platform === 'darwin'
      ? ['--uid', '0', '--gid', '0', '--no-mac-metadata', '--no-xattrs']
      : ['--owner=0', '--group=0', '--numeric-owner', '--no-xattrs'];
  execFileSync('tar', ['-czf', `${file}.part`, ...plain, '-C', app, '.'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  fs.renameSync(`${file}.part`, file);
  console.log(`  → ${file} (${mb(file)})`);

  if (a.image && platform === 'linux') {
    const tag = `cloudcraft-runner:${version}`;
    fs.cpSync(path.join(root, 'infra/runner/Dockerfile'), path.join(work, 'Dockerfile'));
    const platformOf = `linux/${arch === 'x64' ? 'amd64' : 'arm64'}`;
    execFileSync(
      'docker',
      ['buildx', 'build', '--platform', platformOf, '-t', tag, '--load', '.'],
      {
        stdio: 'inherit',
        cwd: work,
      },
    );
    const img = path.join(bundleDir, `image-${target}.tar.gz`);
    execFileSync('sh', [
      '-c',
      `docker save "$0" | gzip > "$1.part" && mv "$1.part" "$1"`,
      tag,
      img,
    ]);
    console.log(`  → ${img} (${mb(img)})`);
  }
  fs.rmSync(work, { recursive: true, force: true });
}

/** `run bot|release|logs`: the executor with the package's tools first on PATH, from its own directory */
function run(onPath) {
  const PATH = onPath.map((d) => `$dir/tools/${d}`).join(':');
  return `#!/bin/sh
# starts one of the executors of this package: run bot | run release (tools/runner/pack.mjs);
# which folders the AI may read logs from: run logs allow <folder> | run logs list | run logs remove <folder>
set -eu
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
case "\${1:-}" in
  bot) entry=${ENTRY.bot} ;;
  release) entry=${ENTRY.release} ;;
  logs) entry=${ENTRY.logs} ;;
  *) echo "usage: $0 bot|release|logs" >&2; exit 2 ;;
esac
PATH="${PATH}:$PATH"
export PATH
cd "$dir/executor"
exec "$dir/tools/node/bin/node" --import tsx "$dir/executor/$entry" "$@"
`;
}

function mb(f) {
  return `${(fs.statSync(f).size / 1e6).toFixed(0)} MB`;
}
