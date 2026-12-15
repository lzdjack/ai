// The desktop client's main process (docs/06 §1.3; 07 U2): one window on the workbench, the
// `cloudcraft://` scheme, system notifications, the clipboard, file saving, and the session kept
// encrypted with the system keychain (safeStorage). The page gets these only through the preload
// bridge (bridge.ts); it is sandboxed, without Node, and stays on its own origin.
//
// The page comes from CC_DESKTOP_URL, else the server a package was built for (its package.json
// `cloudcraft.server_url`, pnpm desktop:pack; cc-app serves the page at its root), else the
// renderer's dev server (CC_WEB_PORT, default 4300, which also proxies /v1 to cc-app). A package
// updates itself (updater.ts). The window draws no system title bar on macOS and Windows: the page's
// top bar is the title bar, with the window buttons inside it (07 M2m).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import {
  BrowserWindow,
  Menu,
  Notification,
  app,
  clipboard,
  dialog,
  ipcMain,
  safeStorage,
  shell,
  systemPreferences,
  type IpcMainInvokeEvent,
} from 'electron';
import type { LocalRunnerRole, LocalRunnerTool } from '@cloudcraft/core-protocol';
import messages from '../../../../i18n/zh-CN.json';
import { CHANNEL, HOME_ARG, RUNNER_ARG, titleBarOf } from '../bridge.ts';
import { scanFolders } from '@cloudcraft/kernel-git/local';
import { localComputers } from './local-computer.ts';
import { localRunners } from './local-runner.ts';
import { guardPage } from './page-guard.ts';
import { startUpdater, type Updater } from './updater.ts';

const SCHEME = 'cloudcraft';

/** what pnpm desktop:pack writes into the package's package.json */
interface PackageSetup {
  server_url?: string;
  update_hours?: number;
  /** false for an unsigned macOS package: macOS installs no update into one */
  updates?: boolean;
}

function packageSetup(): PackageSetup {
  if (!app.isPackaged) return {};
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'));
    return (pkg as { cloudcraft?: PackageSetup }).cloudcraft ?? {};
  } catch {
    return {};
  }
}

const SETUP = packageSetup();

/** the local data directory of development (docs/07 §3) */
const devData = () => process.env.CC_DATA_DIR || path.join(os.homedir(), '.cloudcraft-dev');

function pageUrl(): string {
  if (process.env.CC_DESKTOP_URL) return process.env.CC_DESKTOP_URL;
  if (SETUP.server_url) return SETUP.server_url;
  // only CC_WEB_PORT is read from the local env file, like the renderer's vite.config.ts
  const envFile = path.join(devData(), '.env');
  const fileEnv = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {};
  return `http://127.0.0.1:${Number(process.env.CC_WEB_PORT || fileEnv.CC_WEB_PORT || 4300)}/`;
}

const PAGE = new URL(pageUrl());
let win: BrowserWindow | null = null;
/** links that came before the page asked for them (a cold start from a link) */
let pending: string[] = [];
let pageListens = false;

// ---------- one instance, the cloudcraft:// scheme ----------

if (!app.requestSingleInstanceLock()) app.quit();

// an unpackaged run registers the Electron binary with this script as its argument
if (process.defaultApp && process.argv[1])
  app.setAsDefaultProtocolClient(SCHEME, process.execPath, [path.resolve(process.argv[1])]);
else app.setAsDefaultProtocolClient(SCHEME);

function openLink(link: string) {
  if (!link.startsWith(`${SCHEME}://`)) return;
  if (win && pageListens) win.webContents.send(CHANNEL.openLink, link);
  else pending.push(link);
  show();
}

function show() {
  // macOS keeps running with no window: a link opens one
  if (!win) return void (app.isReady() && createWindow());
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// macOS hands links over as an event, also before the app is ready
app.on('open-url', (e, link) => {
  e.preventDefault();
  openLink(link);
});
// Windows / Linux start a second instance with the link among its arguments
app.on('second-instance', (_e, argv) => {
  const link = argv.find((a) => a.startsWith(`${SCHEME}://`));
  if (link) openLink(link);
  else show();
});
const startLink = process.argv.find((a) => a.startsWith(`${SCHEME}://`));
if (startLink) pending.push(startLink);

// ---------- the session, encrypted with the system keychain ----------

const storeFile = () => path.join(app.getPath('userData'), 'secure-store.json');
/** values kept until quit (not "remember me") */
const memory = new Map<string, string>();

function readStore(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(storeFile(), 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

function writeStore(s: Record<string, string>) {
  fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
  const tmp = `${storeFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  fs.renameSync(tmp, storeFile());
}

// ---------- the executors built in (M3j) ----------

/** set once the app is ready (its profile directory follows its name); none without executors to run */
let runners: ReturnType<typeof localRunners> | null = null;
/** 登记本机 (AC5-4b): this computer for the AI colleague; there wherever the executors are */
let computers: ReturnType<typeof localComputers> | null = null;

function computerName(): string {
  if (process.platform === 'darwin')
    try {
      const name = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).trim();
      if (name) return name.slice(0, 40);
    } catch {
      // the host name below
    }
  return os
    .hostname()
    .replace(/\.local$/, '')
    .slice(0, 40);
}
const COMPUTER = computerName();

/** the checkout the client runs from in development: where pnpm-workspace.yaml is, above the app */
function checkoutRoot(): string | null {
  for (let d = app.getAppPath(); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'pnpm-workspace.yaml'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

/**
 * Where the executors come from: the checkout in development; in a package the copy in its resources
 * with the tools their steps call (pack-local-runner.mjs). A package keeps their identities and data
 * beside the app's profile, not in it: steps never read the profile, and it holds the page's session.
 */
function runnerSource() {
  if (!app.isPackaged) {
    const root = checkoutRoot();
    return root
      ? {
          root,
          base: path.join(devData(), 'desktop-runner'),
          // the dev secrets beside the data
          denyRead: [path.join(devData(), '.env')],
        }
      : null;
  }
  const root = path.join(process.resourcesPath, 'executor');
  if (!fs.existsSync(root)) return null;
  return {
    root,
    tools: path.join(process.resourcesPath, 'tools'),
    base: path.join(path.dirname(app.getPath('userData')), 'CloudCraft Runner'),
    denyRead: [],
  };
}

function startRunners() {
  const from = runnerSource();
  if (!from) return;
  runners = localRunners({
    ...from,
    server: PAGE.origin,
    // the page's session lives in the app's profile
    denyRead: [app.getPath('userData'), ...from.denyRead],
    changed: (ws, s) => win?.webContents.send(CHANNEL.runnerChanged, ws, s),
    openExternal: (url) => void shell.openExternal(url),
  });
  computers = localComputers({
    ...from,
    server: PAGE.origin,
    denyRead: [app.getPath('userData'), ...from.denyRead],
    changed: (ws, s) => win?.webContents.send(CHANNEL.computerChanged, ws, s),
    openExternal: (url) => void shell.openExternal(url),
  });
}

// ---------- calls from the page ----------

/** only the workbench page may call the host */
function fromPage(e: IpcMainInvokeEvent) {
  const url = e.senderFrame?.url;
  if (!url || new URL(url).origin !== PAGE.origin) throw new Error('not the workbench page');
}

function handle(channel: string, fn: (...args: never[]) => unknown) {
  ipcMain.handle(channel, (e, ...args) => {
    fromPage(e);
    return (fn as (...a: unknown[]) => unknown)(...args);
  });
}

const text = (v: unknown, max = 1 << 20) => {
  if (typeof v !== 'string' || v.length > max) throw new Error('bad argument');
  return v;
};

// the page reads the clipboard only while its window is in front (06 §10.1: a copied invitation is
// looked at when the client comes to the front, never in the background)
handle(CHANNEL.clipboardRead, () => (win?.isFocused() ? clipboard.readText() : ''));
handle(CHANNEL.clipboardWrite, (t: string) => clipboard.writeText(text(t)));

// 验证本人 (06 D10): the system's Touch ID sheet; only where it can be asked
handle(CHANNEL.verifyMe, async (reason: string) => {
  if (process.platform !== 'darwin' || !systemPreferences.canPromptTouchID()) return 'unavailable';
  try {
    await systemPreferences.promptTouchID(text(reason, 300));
    return 'ok';
  } catch {
    return 'failed';
  }
});

handle(CHANNEL.storageGet, (k: string) => {
  const key = text(k, 200);
  if (memory.has(key)) return memory.get(key)!;
  const sealed = readStore()[key];
  if (!sealed || !safeStorage.isEncryptionAvailable()) return null;
  try {
    return safeStorage.decryptString(Buffer.from(sealed, 'base64'));
  } catch {
    return null;
  }
});
handle(CHANNEL.storageSet, (k: string, v: string, persist: boolean) => {
  const key = text(k, 200);
  const value = text(v);
  const store = readStore();
  delete store[key];
  memory.delete(key);
  if (!persist) {
    writeStore(store);
    memory.set(key, value);
    return;
  }
  // never written in the clear: without the keychain the page keeps it for this run itself
  if (!safeStorage.isEncryptionAvailable()) {
    writeStore(store);
    throw new Error('encryption unavailable');
  }
  store[key] = safeStorage.encryptString(value).toString('base64');
  writeStore(store);
});
handle(CHANNEL.storageRemove, (k: string) => {
  const key = text(k, 200);
  memory.delete(key);
  const store = readStore();
  if (key in store) {
    delete store[key];
    writeStore(store);
  }
});

handle(CHANNEL.notify, (n: { title: string; body: string; link: string | null }) => {
  if (!Notification.isSupported()) throw new Error('notifications unsupported');
  const note = new Notification({ title: text(n.title, 500), body: text(n.body ?? '', 2000) });
  note.on('click', () => {
    if (n.link?.startsWith(`${SCHEME}://`)) openLink(n.link);
    else if (n.link && /^https?:\/\//.test(n.link)) void shell.openExternal(n.link);
    else show();
  });
  note.show();
});
handle(CHANNEL.takeLinks, () => {
  pageListens = true;
  const out = pending;
  pending = [];
  return out;
});

handle(CHANNEL.saveFile, async (name: string, data: Uint8Array) => {
  if (!(data instanceof Uint8Array)) throw new Error('bad argument');
  const r = await dialog.showSaveDialog(win!, {
    defaultPath: path.join(app.getPath('downloads'), path.basename(text(name, 255))),
  });
  if (r.canceled || !r.filePath) return 'cancelled';
  fs.writeFileSync(r.filePath, data);
  return 'saved';
});

const runnerOf = () => {
  if (!runners) throw new Error('no executors in this build');
  return runners;
};
const wsArg = (v: unknown) => text(v, 64);
handle(CHANNEL.runnerStatus, (ws: string) => runnerOf().status(wsArg(ws)));
handle(CHANNEL.runnerCheck, (ws: string) => runnerOf().check(wsArg(ws)));
handle(CHANNEL.runnerStart, (ws: string, tokens: Record<string, unknown>) => {
  const t: Partial<Record<LocalRunnerRole, string>> = {};
  for (const role of ['bot', 'release'] as const)
    if (tokens?.[role] !== undefined) t[role] = text(tokens[role], 200);
  runnerOf().start(wsArg(ws), t);
});
handle(CHANNEL.runnerFail, (ws: string, detail: string) =>
  runnerOf().fail(wsArg(ws), text(detail, 4000)),
);
handle(CHANNEL.runnerResume, (ws: string) => runnerOf().resume(wsArg(ws)));
handle(CHANNEL.runnerInstall, (tool: string) =>
  runnerOf().install(text(tool, 10) as LocalRunnerTool),
);

// 登记本机 (AC5-4b)
const computerOf = () => {
  if (!computers) throw new Error('no executors in this build');
  return computers;
};
const modeArg = (v: unknown) => {
  if (v !== 'sandbox' && v !== 'host') throw new Error('bad argument');
  return v;
};
handle(CHANNEL.computerStatus, (ws: string) => computerOf().status(wsArg(ws)));
handle(CHANNEL.computerCheck, () => computerOf().check());
handle(CHANNEL.computerRegister, (ws: string, mode: string, code: string) =>
  computerOf().register(wsArg(ws), modeArg(mode), text(code, 2000)),
);
handle(CHANNEL.computerSetMode, (ws: string, mode: string) =>
  computerOf().setMode(wsArg(ws), modeArg(mode)),
);
handle(CHANNEL.computerForget, (ws: string) => computerOf().forget(wsArg(ws)));
handle(CHANNEL.computerResume, (ws: string) => computerOf().resume(wsArg(ws)));
handle(CHANNEL.computerInstall, (tool: string) =>
  computerOf().install(text(tool, 10) as LocalRunnerTool),
);

// 本机代码目录 (M3k): folders are picked in the system window; only those (and ones allowed before)
// can be handed to the Bot executor
const picked = new Set<string>();
const rootsArg = (v: unknown) => {
  if (!Array.isArray(v) || v.length > 50) throw new Error('bad argument');
  return v.map((r) => text(r, 1000));
};
handle(CHANNEL.runnerBot, (ws: string) => runnerOf().botExecutor(wsArg(ws)));
handle(CHANNEL.runnerFingerprints, (ws: string) => runnerOf().fingerprints(wsArg(ws)));
handle(CHANNEL.folderPick, async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] });
  const p = r.canceled ? null : (r.filePaths[0] ?? null);
  if (p) picked.add(p);
  return p;
});
handle(CHANNEL.folderScan, (roots: unknown) =>
  scanFolders(rootsArg(roots).filter((r) => path.isAbsolute(r))),
);
handle(CHANNEL.folderAllow, (ws: string, roots: unknown) =>
  runnerOf().allow(wsArg(ws), rootsArg(roots), picked),
);

// ---------- the window ----------

/** the top bar's height in the page (shell.css .cc-topbar) */
const TOP_BAR = 64;

/** a duration in seconds from the environment, else the default */
const seconds = (name: string, fallback: number) => Number(process.env[name]) || fallback;

/** macOS: the traffic lights inside the top bar; Windows: its buttons drawn over its right end */
function chrome(): Electron.BrowserWindowConstructorOptions {
  if (titleBarOf(process.platform) === 'system') return {};
  if (process.platform === 'darwin')
    return { titleBarStyle: 'hidden', trafficLightPosition: { x: 20, y: TOP_BAR / 2 - 6 } };
  // the buttons' colours follow the system's light / dark setting
  return { titleBarStyle: 'hidden', titleBarOverlay: { height: TOP_BAR } };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1200,
    minHeight: 760,
    title: messages['app.name'],
    show: false,
    ...chrome(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      ...(runners
        ? {
            additionalArguments: [
              RUNNER_ARG + encodeURIComponent(COMPUTER),
              HOME_ARG + encodeURIComponent(os.homedir()),
            ],
          }
        : {}),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => win?.show());
  // the page stays on its origin; other links open in the system browser
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin === PAGE.origin) return;
    e.preventDefault();
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // a reload starts a new page: it asks for links again
  win.webContents.on('did-start-navigation', (d) => {
    if (d.isMainFrame && !d.isSameDocument) pageListens = false;
  });
  win.on('closed', () => {
    win = null;
    pageListens = false;
  });
  // never a blank window: the error page when the workbench is not on screen (01「桌面客户端出错页」)
  guardPage(win, {
    page: PAGE,
    t: (key, values) =>
      Object.entries(values ?? {}).reduce(
        (s, [k, v]) => s.replaceAll(`{${k}}`, String(v)),
        (messages as Record<string, string>)[key] ?? key,
      ),
    // unpackaged, getVersion() is Electron's
    version: app.isPackaged ? app.getVersion() : undefined,
    loadSeconds: seconds('CC_DESKTOP_LOAD_SECONDS', 20),
    retrySeconds: seconds('CC_DESKTOP_RETRY_SECONDS', 10),
    blankSeconds: seconds('CC_DESKTOP_BLANK_SECONDS', 15),
    hungSeconds: seconds('CC_DESKTOP_HUNG_SECONDS', 30),
  });
  void win.loadURL(PAGE.href);
}

// ---------- updates and the app menu ----------

let updater: Updater | null = null;

function tell(message: string) {
  const o = { message, buttons: [messages['desktop.update.ok']] };
  void (win ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o));
}

/** macOS: the standard menus, with checking for updates in the app menu */
function setMenu() {
  if (process.platform !== 'darwin') return;
  const ready = updater?.ready();
  const updates: Electron.MenuItemConstructorOptions[] = ready
    ? [
        {
          label: messages['desktop.update.install'].replace('{version}', ready),
          click: () => updater?.installNow(),
        },
      ]
    : [
        {
          label: messages['desktop.update.check'],
          enabled: !!updater,
          click: () => updater?.checkNow(),
        },
      ];
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        role: 'appMenu',
        submenu: [
          { role: 'about' },
          ...updates,
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  );
}

app.setName(messages['app.name']);
void app.whenReady().then(() => {
  if (SETUP.updates !== false)
    updater = startUpdater({
      hours: Number(process.env.CC_DESKTOP_UPDATE_HOURS) || SETUP.update_hours || 4,
      text: {
        readyTitle: messages['desktop.update.ready.title'],
        readyBody: messages['desktop.update.ready.body'],
        latest: messages['desktop.update.latest'],
        failed: messages['desktop.update.failed'],
      },
      changed: setMenu,
      tell,
    });
  setMenu();
  startRunners();
  createWindow();
  // macOS: clicking the Dock icon with no window open
  app.on('activate', () => {
    if (!win) createWindow();
    else show();
  });
});
app.on('before-quit', () => {
  runners?.stopAll();
  computers?.stopAll();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
