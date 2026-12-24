// Packages the desktop client for this machine's system (docs/07 M2m): pnpm desktop:pack.
//
//   --server <url>   the server it opens; cc-app serves the workbench page at its root
//                    (default http://127.0.0.1:<CC_APP_PORT>/)
//   --version <x>    the package's version (default this package.json's)
//   --publish        copy what updates need into the server's update feed
//                    (CC_DESKTOP_UPDATES_DIR, default <data dir>/desktop-updates)
//   --unsigned       leave the package unsigned (macOS ad hoc) even with a certificate configured: for
//                    trying it on this computer (signing asks Apple's time-stamp service once per file
//                    signed, minutes in all, and fails when the service cannot be reached)
//
// The package holds the main process and the preload, and in its resources this computer's executors
// with the tools their steps call (pack-local-runner.mjs, 06 §5.3a); the page always comes from the
// server.
// Its update feed is <server>/desktop/updates/. Signing: macOS signs with the certificate given by
// CSC_LINK (+ CSC_KEY_PASSWORD) or CSC_NAME, Windows with CSC_LINK / WIN_CSC_LINK, as electron-builder
// reads them; without one the package is unsigned (macOS ad hoc), and the keychain is never searched
// for one. macOS installs updates only between packages signed with the same certificate.
// Output: <data dir>/desktop-dist/<version>/.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { packedVersion, stageExecutor, stageTools } from './pack-local-runner.mjs';

const here = import.meta.dirname;
const require = createRequire(import.meta.url);
const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
const dataDir = process.env.CC_DATA_DIR || path.join(os.homedir(), '.cloudcraft-dev');
const envFile = path.join(dataDir, '.env');
const fileEnv = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {};
const env = (k) => process.env[k] || fileEnv[k];
const zh = JSON.parse(fs.readFileSync(path.join(here, '../../i18n/zh-CN.json'), 'utf8'));

const { values: a } = parseArgs({
  // `pnpm desktop:pack -- --server …` passes the `--` on
  args: process.argv.slice(2).filter((x) => x !== '--'),
  options: {
    server: { type: 'string' },
    version: { type: 'string' },
    publish: { type: 'boolean', default: false },
    unsigned: { type: 'boolean', default: false },
  },
});
const appPort = Number(env('CC_APP_PORT') || 4100);
const server = new URL(a.server ?? `http://127.0.0.1:${appPort}/`).href;
const version = a.version ?? pkg.version;
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) throw new Error(`not a version: ${version}`);
const out = path.join(dataDir, 'desktop-dist', version);
const updatesDir = env('CC_DESKTOP_UPDATES_DIR') || path.join(dataDir, 'desktop-updates');
// electron-builder reads its signing settings from the environment only: hand it those in .env
const SIGNING = [
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'CSC_NAME',
  'WIN_CSC_LINK',
  'WIN_CSC_KEY_PASSWORD',
];
if (a.unsigned) for (const k of SIGNING) delete process.env[k];
else for (const k of SIGNING) if (!process.env[k] && fileEnv[k]) process.env[k] = fileEnv[k];
const signed = !a.unsigned && Boolean(env('CSC_LINK') || env('CSC_NAME') || env('WIN_CSC_LINK'));

// the main process and the preload, bundled with everything they import but Electron
execFileSync(process.execPath, [path.join(here, 'build-electron.mjs')], {
  cwd: here,
  stdio: 'inherit',
});

// a project of its own, so electron-builder finds no dependencies to install
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-desktop-pack-'));
fs.cpSync(path.join(here, 'dist-electron'), path.join(stage, 'dist-electron'), {
  recursive: true,
});
fs.writeFileSync(
  path.join(stage, 'package.json'),
  JSON.stringify(
    {
      name: 'cloudcraft-desktop',
      productName: zh['app.name'],
      version,
      description: pkg.description,
      author: 'CloudCraft',
      main: 'dist-electron/main.cjs',
      // read by the main process (main.ts packageSetup)
      cloudcraft: {
        server_url: server,
        update_hours: Number(env('CC_DESKTOP_UPDATE_HOURS')) || 4,
        // macOS installs an update only when it is signed like the app it replaces
        updates: signed || process.platform !== 'darwin',
      },
    },
    null,
    2,
  ),
);

// this computer's executors and the tools their steps call, as the package's resources
const tools = await stageTools(dataDir);
const repo = path.join(here, '../..');
const executor = stageExecutor(
  repo,
  fs.mkdtempSync(path.join(os.tmpdir(), 'cc-desktop-executor-')),
);

// Electron itself from electron-builder's download cache, the same one `electron`'s install uses
const electronDir = path.dirname(require.resolve('electron/package.json'));
const { build } = require('electron-builder');
if (!signed) process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
const files = await build({
  projectDir: stage,
  publish: 'never',
  config: {
    appId: 'com.cloudcraft.desktop',
    artifactName: 'cloudcraft-${version}-${arch}.${ext}',
    electronVersion: JSON.parse(fs.readFileSync(path.join(electronDir, 'package.json'), 'utf8'))
      .version,
    directories: { output: out },
    files: ['dist-electron/**', 'package.json'],
    // into the resources before signing (read by main.ts runnerSource()); not as extraResources,
    // which leave out node_modules and do not keep the links between the executors' projects
    afterPack: async (ctx) => {
      const resources =
        ctx.electronPlatformName === 'darwin'
          ? path.join(
              ctx.appOutDir,
              `${ctx.packager.appInfo.productFilename}.app`,
              'Contents',
              'Resources',
            )
          : path.join(ctx.appOutDir, 'resources');
      for (const [from, to] of [
        [executor, 'executor'],
        [tools, 'tools'],
      ])
        fs.cpSync(from, path.join(resources, to), { recursive: true, verbatimSymlinks: true });
      fs.writeFileSync(path.join(resources, 'VERSION'), `${packedVersion(repo)}\n`);
    },
    npmRebuild: false,
    icon: path.join(here, '../../reference/images/logo/AppIcon-1024.png'),
    // the languages the client has (i18n/); Electron's other 200-odd would each be signed too
    electronLanguages: ['zh_CN', 'en'],
    protocols: [{ name: zh['app.name'], schemes: ['cloudcraft'] }],
    publish: [{ provider: 'generic', url: new URL('desktop/updates/', server).href }],
    mac: {
      category: 'public.app-category.developer-tools',
      target: ['dmg', 'zip'],
      // ad hoc: without a certificate the hardened runtime would refuse Electron's own frameworks
      ...(signed ? {} : { identity: '-', hardenedRuntime: false }),
      // the executors' sources and dependencies and the tools' own files are sealed with the app;
      // only programs and native libraries are signed one by one
      signIgnore: [
        '/Contents/Resources/(executor|tools)/.+\\.(?!(node|dylib|so)$)[^/.]+$',
        '/Contents/Resources/(executor|tools)/(.+/)?(LICEN[CS]E|licen[cs]e|README|CHANGELOG|NOTICE|AUTHORS)[^/]*$',
      ],
    },
    win: { target: ['nsis'] },
    nsis: { oneClick: true, perMachine: false },
    linux: { target: ['AppImage'], category: 'Development' },
  },
});
fs.rmSync(stage, { recursive: true, force: true });
fs.rmSync(executor, { recursive: true, force: true });

console.log(`\n${signed ? 'signed' : 'unsigned'} ${version} → ${out}`);
for (const f of files) console.log(`  ${path.relative(out, f)}`);

if (a.publish) {
  // the feed (latest*.yml) last, so a client never reads it before the files it names are there
  // (build() leaves latest*.yml out of what it returns)
  const made = fs.readdirSync(out).map((f) => path.join(out, f));
  const feed = made.filter((f) => /^latest.*\.yml$/.test(path.basename(f)));
  const blobs = made.filter((f) => /\.(zip|exe|AppImage)(\.blockmap)?$/.test(f));
  fs.mkdirSync(updatesDir, { recursive: true });
  for (const f of [...blobs, ...feed]) fs.copyFileSync(f, path.join(updatesDir, path.basename(f)));
  console.log(`published to ${updatesDir}`);
  if (!signed && process.platform === 'darwin')
    console.warn('unsigned: macOS clients will not install it (they need packages signed alike)');
}
