// What a package needs to run this computer's executors (07 M3j-2; 06 §5.3a): the executors with
// their production dependencies, and the tools their steps call — Node.js, pnpm, Git and ripgrep, the
// versions of the code image (infra/sandbox/Dockerfile) — so a computer without them can fix tickets.
// package.mjs puts both in the package's resources (executor/, tools/); the main process starts the
// executors from there and puts the tools first on their PATH (local-runner.ts).
//
// The tools are downloaded once from where they are published and checked against the SHA-256 the
// publisher gives, then kept in <data dir>/desktop-tools/: Node.js from nodejs.org, pnpm from the npm
// registry (its wrapper and the native program for the system, @pnpm/exe.<system>), ripgrep from its
// GitHub releases, Git from GitHub Desktop's portable builds (dugite-native); on Windows Git for
// Windows' own MinGit, and busybox-w32, whose sh runs the scripts in an AppContainer (06 §5.3).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const NODE_VERSION = '24.15.0';
export const PNPM_VERSION = '12.23.0';
export const RG_VERSION = '16.0.0';
export const GIT_VERSION = '2.56.1';
const GIT_BUILD = '238326e';
/** Git for Windows' build of the same version, and the SHA-256 its release gives */
const MINGIT = {
  tag: 'v2.56.1.windows.2',
  file: 'MinGit-2.56.1.2-busybox-64-bit.zip',
  sha256: '5384d777e7254568dc79a137e7d04e2b6070076af399d574bff06c3f3ffa53f0',
};
/** Windows: the sh of the steps' scripts and of Git (06 §5.3), and the SHA-256 its author gives */
const BUSYBOX = {
  version: 'FRP-6354',
  url: 'https://frippery.org/files/busybox/busybox-w64u-FRP-6354-g5f09fb446.exe',
  sha256: '36b266923fc5765b42f5f981319f39568498fba60b53ccf26e8fc1e575e2a9a9',
};

/**
 * What of the dependencies nothing runs (06 §5.3a): type declarations, source maps and notes, the
 * type-only @types packages, and of TypeScript all but the compiler's own module (the repository
 * atlas only parses: apps/bot-executor/src/steps/atlas.ts). Pi's own packages stay whole: it reads
 * its README, docs, examples and changelog while it runs.
 */
const KEEP_WHOLE = ['@earendil-works'];
const NOT_RUN = /\.(d\.[cm]?ts|map|md)$/i;

function leaveOutOfDependencies(modules) {
  fs.rmSync(path.join(modules, '@types'), { recursive: true, force: true });
  const ts = path.join(modules, 'typescript', 'lib');
  for (const f of fs.readdirSync(ts))
    if (f !== 'typescript.js') fs.rmSync(path.join(ts, f), { recursive: true, force: true });
  // links are not followed: the executors' own projects are links into the sources beside
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!(dir === modules && KEEP_WHOLE.includes(e.name))) walk(f);
      } else if (e.isFile() && NOT_RUN.test(e.name)) fs.rmSync(f);
    }
  };
  walk(modules);
  // commands whose programs went with them (TypeScript's tsc, tsserver)
  const bin = path.join(modules, '.bin');
  for (const f of fs.readdirSync(bin))
    if (!fs.existsSync(path.join(bin, f))) fs.rmSync(path.join(bin, f));
}

/** the executors' package and what they read beside their sources */
const EXECUTOR = '@cloudcraft/bot-executor';
// the words are for what is run by hand on that computer (fingerprint.ts, logs-cli.ts)
const BESIDE = ['infra/sandbox', 'i18n/zh-CN.json', 'i18n/en-US.json'];

/** per system: where each tool is published, how its archive is laid out, its directories on PATH */
function toolsFor(platform, arch) {
  const key = `${platform}-${arch}`;
  const node = {
    'darwin-arm64': 'darwin-arm64',
    'darwin-x64': 'darwin-x64',
    'linux-x64': 'linux-x64',
    'linux-arm64': 'linux-arm64',
    'win32-x64': 'win-x64',
  }[key];
  const rg = {
    'darwin-arm64': 'aarch64-apple-darwin',
    'darwin-x64': 'x86_64-apple-darwin',
    'linux-x64': 'x86_64-unknown-linux-musl',
    'linux-arm64': 'aarch64-unknown-linux-musl',
    'win32-x64': 'x86_64-pc-windows-msvc',
  }[key];
  const git = {
    'darwin-arm64': 'macOS-arm64',
    'darwin-x64': 'macOS-x64',
    'linux-x64': 'ubuntu-x64',
    'linux-arm64': 'ubuntu-arm64',
    'win32-x64': 'MinGit',
  }[key];
  if (!node || !rg || !git) throw new Error(`no tools for ${key}`);
  const exe = key;
  const win = platform === 'win32';
  const nodeFile = `node-v${NODE_VERSION}-${node}.${win ? 'zip' : 'tar.xz'}`;
  const rgFile = `ripgrep-${RG_VERSION}-${rg}.${win ? 'zip' : 'tar.gz'}`;
  const gitFile = `dugite-native-v${GIT_VERSION}-${GIT_BUILD}-${git}.lzma`;
  const gh = (repo, tag, file) => `https://github.com/${repo}/releases/download/${tag}/${file}`;
  return {
    win,
    items: [
      {
        dir: 'node',
        url: `https://nodejs.org/dist/v${NODE_VERSION}/${nodeFile}`,
        sha256: async () => {
          const sums = await text(`https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`);
          return /^([0-9a-f]{64})\s/m.exec(
            sums.split('\n').find((l) => l.endsWith(`  ${nodeFile}`)) ?? '',
          )?.[1];
        },
        strip: 1,
      },
      {
        dir: 'rg',
        url: gh('BurntSushi/ripgrep', RG_VERSION, rgFile),
        sha256: async () =>
          // a line of sha256sum, or for Windows what certutil prints around the hash
          /\b[0-9a-f]{64}\b/.exec(
            await text(gh('BurntSushi/ripgrep', RG_VERSION, `${rgFile}.sha256`)),
          )?.[0],
        strip: 1,
      },
      win
        ? {
            dir: 'git',
            url: gh('git-for-windows/git', MINGIT.tag, MINGIT.file),
            sha256: async () => MINGIT.sha256,
            strip: 0,
          }
        : {
            dir: 'git',
            url: gh('desktop/dugite-native', `v${GIT_VERSION}`, gitFile),
            sha256: async () =>
              (
                await text(gh('desktop/dugite-native', `v${GIT_VERSION}`, `${gitFile}.sha256`))
              ).split(/\s/)[0],
            strip: 0,
          },
      // pnpm's wrapper (dist/ carries node-gyp for the program), then its native program over the
      // placeholder, as pnpm's own install script does
      npm('pnpm', 'pnpm'),
      { ...npm(`@pnpm/exe.${exe}`, 'pnpm-exe'), into: 'pnpm' },
      // one program, which goes by the name it is started under; Git looks for `sh`
      ...(win
        ? [
            {
              dir: 'busybox',
              url: BUSYBOX.url,
              sha256: async () => BUSYBOX.sha256,
              copies: ['busybox.exe', 'sh.exe'],
            },
          ]
        : []),
    ],
    // what local-runner.ts puts first on the executors' PATH, in this order
    // (Git elsewhere goes through bin/git, which tells it where its own files are)
    path: win ? ['bin', 'node', 'git/cmd', 'rg', 'busybox'] : ['bin', 'node/bin', 'rg'],
  };
}

/** a package of the npm registry, checked with the sha512 (subresource integrity) it gives */
function npm(name, dir) {
  const base = name.split('/').at(-1);
  return {
    dir,
    url: `https://registry.npmjs.org/${name}/-/${base}-${PNPM_VERSION}.tgz`,
    sri: async () =>
      JSON.parse(await text(`https://registry.npmjs.org/${name}/${PNPM_VERSION}`)).dist.integrity,
    strip: 1,
  };
}

/** what the steps never use, kept out of the package (06 §5.3a) */
const LEFT_OUT = [
  'Node.js headers (node/include: native addons build against downloaded ones)',
  "Git's credential manager and Git LFS (dugite's git-core: the server hands out credentials)",
];

function leaveOut(out, win) {
  fs.rmSync(path.join(out, 'node', 'include'), { recursive: true, force: true });
  // macOS, Linux: git-core holds Git's own programs (git*, mergetools/) beside the credential
  // manager's .NET runtime; Windows keeps them apart (MinGit), and its mingw64/bin also has the
  // libraries Git needs, so it is left as it is
  if (win) return;
  const core = path.join(out, 'git', 'libexec', 'git-core');
  for (const f of fs.readdirSync(core))
    if (
      !(f.startsWith('git') || f === 'mergetools') ||
      f.startsWith('git-credential-manager') ||
      f === 'git-lfs'
    )
      fs.rmSync(path.join(core, f), { recursive: true, force: true });
}

async function text(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.text();
}

async function download(url, file) {
  if (fs.existsSync(file)) return;
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error(`${url}: ${r.status}`);
  const part = `${file}.part`;
  await fs.promises.writeFile(part, r.body);
  fs.renameSync(part, file);
}

function digest(file, algo) {
  return crypto.createHash(algo).update(fs.readFileSync(file));
}

/**
 * The tools for this system, in <dataDir>/desktop-tools/<system>/ (downloaded and checked once).
 * Returns that directory: node/, pnpm/, git/, rg/, bin/ (a pnpm that runs with this Node) and
 * tools.json (the directories to put on PATH, the versions).
 */
export async function stageTools(dataDir, platform = process.platform, arch = process.arch) {
  const t = toolsFor(platform, arch);
  const base = path.join(dataDir, 'desktop-tools');
  const out = path.join(base, `${platform}-${arch}`);
  const versions = {
    node: NODE_VERSION,
    pnpm: PNPM_VERSION,
    git: GIT_VERSION,
    rg: RG_VERSION,
    ...(t.win ? { busybox: BUSYBOX.version } : {}),
  };
  const manifest = { path: t.path, versions, left_out: LEFT_OUT };
  const stamp = path.join(out, 'tools.json');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === JSON.stringify(manifest, null, 2))
    return out;

  const downloads = path.join(base, 'downloads');
  fs.mkdirSync(downloads, { recursive: true });
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const item of t.items) {
    const file = path.join(downloads, path.basename(new URL(item.url).pathname));
    console.log(`  ${item.dir}: ${item.url}`);
    await download(item.url, file);
    // checked every time it is unpacked, not only after downloading
    const ok = item.sri
      ? (await item.sri()) === `sha512-${digest(file, 'sha512').digest('base64')}`
      : (await item.sha256()) === digest(file, 'sha256').digest('hex');
    if (!ok) {
      fs.rmSync(file);
      throw new Error(`${path.basename(file)} does not match its published checksum`);
    }
    const dir = path.join(out, item.into ? `${item.dir}.tmp` : item.dir);
    fs.mkdirSync(dir, { recursive: true });
    if (item.copies) {
      for (const name of item.copies) fs.copyFileSync(file, path.join(dir, name));
      continue;
    }
    // bsdtar (macOS, Windows 10+) and GNU tar both read these formats
    execFileSync('tar', [
      '-xf',
      file,
      '-C',
      dir,
      ...(item.strip ? ['--strip-components', String(item.strip)] : []),
    ]);
    if (item.into) {
      const program = t.win ? 'pnpm.exe' : 'pnpm';
      fs.renameSync(path.join(dir, program), path.join(out, item.into, program));
      fs.rmSync(dir, { recursive: true });
    }
  }

  leaveOut(out, t.win);

  // commands of their own: pnpm without its other placeholders (pnpx would download), and on macOS
  // and Linux a Git told where its own files are (dugite's environment), whatever the caller's is
  const bin = path.join(out, 'bin');
  fs.mkdirSync(bin);
  if (t.win) fs.writeFileSync(path.join(bin, 'pnpm.cmd'), '@"%~dp0..\\pnpm\\pnpm.exe" %*\r\n');
  else {
    const sh = (name, body) =>
      fs.writeFileSync(
        path.join(bin, name),
        `#!/bin/sh\ndir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\n${body}\n`,
        { mode: 0o755 },
      );
    sh('pnpm', 'exec "$dir/pnpm/pnpm" "$@"');
    sh(
      'git',
      [
        'GIT_EXEC_PATH="$dir/git/libexec/git-core"',
        'GIT_TEMPLATE_DIR="$dir/git/share/git-core/templates"',
        'PREFIX="$dir/git"',
        ...(platform === 'linux' ? ['GIT_SSL_CAINFO="$dir/git/ssl/cacert.pem"'] : []),
        'export GIT_EXEC_PATH GIT_TEMPLATE_DIR PREFIX' +
          (platform === 'linux' ? ' GIT_SSL_CAINFO' : ''),
        'exec "$dir/git/bin/git" "$@"',
      ].join('\n'),
    );
  }
  fs.writeFileSync(stamp, JSON.stringify(manifest, null, 2));
  return out;
}

/** What a package's VERSION says: the commit it is packed from (read by the executor, runner/host.ts). */
export const packedVersion = (root) =>
  execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: root }).toString().trim();

/**
 * The executors as they run from the repository, with production dependencies only: the workspace
 * projects they use (sources, no tests) and what they read beside them, in `dest`. Installed from the
 * lockfile, offline: every package is already in the store of the checkout it is packed from. For
 * another system (the executor packages, RC1-b) the packages built for it (esbuild's program) are not
 * in that store: they are fetched from the registry, still as the lockfile pins them.
 */
export function stageExecutor(
  root,
  dest,
  pnpm = 'pnpm',
  platform = process.platform,
  arch = process.arch,
) {
  const here = platform === process.platform && arch === process.arch;
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const projects = workspaceProjects(root);
  const used = closure(projects, EXECUTOR);

  // the whole workspace's manifests, for the lockfile to match; only the executors' are installed
  for (const f of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'])
    fs.copyFileSync(path.join(root, f), path.join(dest, f));
  for (const p of projects.values()) {
    fs.mkdirSync(path.join(dest, p.dir), { recursive: true });
    fs.copyFileSync(path.join(root, p.dir, 'package.json'), path.join(dest, p.dir, 'package.json'));
  }
  execFileSync(
    pnpm,
    [
      'install',
      '--frozen-lockfile',
      '--prod',
      ...(here ? ['--offline'] : ['--os', platform, '--cpu', arch]),
      ...(here || platform !== 'linux' ? [] : ['--libc', 'glibc']),
      '--ignore-scripts',
      '--config.node-linker=hoisted',
      '--filter',
      `${EXECUTOR}...`,
    ],
    // on Windows pnpm is a .cmd, which only a shell starts
    { cwd: dest, stdio: 'inherit', shell: process.platform === 'win32' },
  );

  // the sources of the projects used; the others go again, with their links
  for (const p of projects.values()) {
    if (used.has(p.name)) {
      for (const e of fs.readdirSync(path.join(root, p.dir)))
        if (e !== 'node_modules' && e !== 'test' && e !== 'package.json')
          fs.cpSync(path.join(root, p.dir, e), path.join(dest, p.dir, e), {
            recursive: true,
            filter: (f) => !/\.test\.tsx?$/.test(f),
          });
    } else {
      fs.rmSync(path.join(dest, p.dir), { recursive: true, force: true });
      fs.rmSync(path.join(dest, 'node_modules', p.name), { recursive: true, force: true });
    }
  }
  if (platform === 'win32') withoutLinks(dest, projects, used);
  for (const d of fs.readdirSync(dest, { withFileTypes: true }))
    if (d.isDirectory() && fs.readdirSync(path.join(dest, d.name)).length === 0)
      fs.rmdirSync(path.join(dest, d.name));
  for (const d of BESIDE) fs.cpSync(path.join(root, d), path.join(dest, d), { recursive: true });
  leaveOutOfDependencies(path.join(dest, 'node_modules'));
  fs.rmSync(path.join(dest, 'pnpm-lock.yaml'));
  fs.rmSync(path.join(dest, 'pnpm-workspace.yaml'));
  return dest;
}

/**
 * On Windows pnpm links the projects by junctions, which hold the absolute path they were made with,
 * and the installer keeps no links: each project moves to where its links pointed from, the one
 * node_modules above them all. The executors start with tsx, which reads TypeScript there too; Node by
 * itself does not, so the other systems' packages (mounted into server computers) keep their links.
 */
function withoutLinks(dest, projects, used) {
  for (const name of used)
    for (const dep of projects.get(name).deps)
      fs.rmSync(path.join(dest, projects.get(name).dir, 'node_modules', dep), {
        recursive: true,
        force: true,
      });
  for (const name of used) {
    const at = path.join(dest, 'node_modules', name);
    fs.rmSync(at, { recursive: true, force: true });
    if (name !== EXECUTOR) fs.renameSync(path.join(dest, projects.get(name).dir), at);
  }
}

/** name → {name, dir, deps} for every project of the workspace */
function workspaceProjects(root) {
  const projects = new Map();
  for (const group of ['apps', 'packages', 'plugins']) {
    const dir = path.join(root, group);
    if (!fs.existsSync(dir)) continue;
    for (const d of fs.readdirSync(dir)) {
      const file = path.join(dir, d, 'package.json');
      if (fs.existsSync(file)) add(path.join(group, d));
    }
  }
  for (const d of ['sim', 'tools']) if (fs.existsSync(path.join(root, d, 'package.json'))) add(d);
  return projects;

  function add(dir) {
    const j = JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8'));
    const deps = Object.entries(j.dependencies ?? {})
      .filter(([, v]) => String(v).startsWith('workspace:'))
      .map(([k]) => k);
    projects.set(j.name, { name: j.name, dir, deps });
  }
}

function closure(projects, name, seen = new Set()) {
  if (seen.has(name)) return seen;
  const p = projects.get(name);
  if (!p) throw new Error(`no workspace project ${name}`);
  seen.add(name);
  for (const d of p.deps) closure(projects, d, seen);
  return seen;
}
