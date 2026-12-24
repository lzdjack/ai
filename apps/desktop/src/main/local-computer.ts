// 登记本机 (AC5-4b; docs/06 §16.8 local-host, 01 §4): this computer as the signed-in member's computer
// for the AI colleague. The page gets the one-time code (it holds the session); this runs the computer
// executor (apps/bot-executor/src/computer/main.ts) as a child process with Electron as Node, and keeps
// it running: started again when it stops, its identity deleted when the server no longer accepts it.
//
// Two ways to use it, picked in the 登记本机 window and changed later without registering again:
// - sandbox (隔离的工作区; macOS, Windows): runs in the system's sandbox, in a folder of its own, unable to read the
//   member's keys, the app's profile (the page's session is in it) or any identity of this client;
// - host (直接用这台电脑): runs as the member, in their home folder. The server asks the member before
//   every command and file change (computer-tools.ts), and only where the space allows it at all.
//
// Identities are kept per space (<base>/computer/<space>), apart from the folders the AI works in
// (<base>/computer-work/<space>), so a sandboxed run can be denied the identities and still work.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import type {
  LocalComputerCheck,
  LocalComputerMode,
  LocalComputerStatus,
  LocalRunnerTool,
} from '@cloudcraft/core-protocol';
import {
  carried,
  childEnv,
  installTool,
  installedBrowser,
  keep,
  loginPath,
  TOOLS,
  usable,
} from './local-runner.ts';

const ENTRY = 'apps/bot-executor/src/computer/main.ts';
/** the computer executor's exit code when the server no longer accepts its identity */
const REFUSED = 2;
/** how long registering may take until the executor is online */
const UP_MS = 60_000;
/** one that stopped is started again after this, at most RESTARTS times in RESTART_WINDOW */
const RESTART_MS = 5_000;
const RESTARTS = 3;
const RESTART_WINDOW = 10 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface LocalComputerOptions {
  /** the repository the executor runs from (a package: the copy it carries) */
  root: string;
  /** the tools a package carries */
  tools?: string;
  /** where identities, work folders and logs go */
  base: string;
  /** cc-app, where the page comes from */
  server: string;
  /** more paths a sandboxed run never reads (the app's profile, the dev secrets) */
  denyRead: string[];
  changed(ws: string, s: LocalComputerStatus): void;
  openExternal(url: string): void;
}

interface Space {
  status: LocalComputerStatus;
  child: ChildProcess | null;
  /** bumped by every start and stop: an older child's exit changes nothing */
  run: number;
  restarts: number[];
}

const none = (): LocalComputerStatus => ({ state: 'none', mode: null, detail: null });

export function localComputers(o: LocalComputerOptions) {
  const spaces = new Map<string, Space>();
  let searchPath: Promise<string> | null = null;
  const envPath = () =>
    (searchPath ??= loginPath().then((p) =>
      [...carried(o.tools), p].filter(Boolean).join(path.delimiter),
    ));

  const dirOf = (ws: string) => path.join(o.base, 'computer', ws);
  const workOf = (ws: string) => path.join(o.base, 'computer-work', ws);
  const settingsOf = (ws: string) => path.join(dirOf(ws), 'desktop.json');
  const enrolled = (ws: string) => fs.existsSync(path.join(dirOf(ws), 'identity.json'));
  function modeOf(ws: string): LocalComputerMode | null {
    try {
      const m = (JSON.parse(fs.readFileSync(settingsOf(ws), 'utf8')) as { mode?: unknown }).mode;
      return m === 'sandbox' || m === 'host' ? m : null;
    } catch {
      return null;
    }
  }

  function space(ws: string): Space {
    if (!UUID.test(ws)) throw new Error('bad workspace');
    let s = spaces.get(ws);
    if (!s) {
      const mode = enrolled(ws) ? modeOf(ws) : null;
      s = {
        status: mode ? { state: 'offline', mode, detail: null } : none(),
        child: null,
        run: 0,
        restarts: [],
      };
      spaces.set(ws, s);
    }
    return s;
  }
  function set(ws: string, patch: Partial<LocalComputerStatus>) {
    const s = space(ws);
    s.status = { ...s.status, ...patch };
    o.changed(ws, s.status);
  }
  function stop(s: Space) {
    s.run++;
    s.child?.kill('SIGTERM');
    s.child = null;
  }

  const sandboxable = process.platform === 'darwin' || process.platform === 'win32';
  function checkMode(mode: LocalComputerMode) {
    if (mode !== 'sandbox' && mode !== 'host') throw new Error('bad mode');
    if (mode === 'sandbox' && !sandboxable) throw new Error('no sandbox on this system');
  }

  /**
   * Starts the executor; resolves when it is online, or rejects with what went wrong. Watched
   * afterwards: its online / offline goes to the page, and it is started again when it stops.
   */
  async function launch(ws: string, run: number, code?: string): Promise<void> {
    const s = space(ws);
    const mode = modeOf(ws)!;
    const dir = dirOf(ws);
    const work = mode === 'host' ? os.homedir() : workOf(ws);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(work, { recursive: true });
    const logs = path.join(o.base, 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const log = fs.createWriteStream(path.join(logs, `${ws}-computer.log`), { flags: 'a' });
    const PATH = await envPath();
    const browser = installedBrowser(PATH);
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(o.root, ENTRY)], {
      cwd: o.root,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        // 直接用这台电脑 runs as the member; the sandbox gets a clean environment of its own anyway
        ...(mode === 'host' ? (process.env as Record<string, string>) : {}),
        ...childEnv(PATH),
        ELECTRON_RUN_AS_NODE: '1',
        CC_COMPUTER_SERVER: o.server,
        CC_COMPUTER_DIR: dir,
        CC_COMPUTER_ROOT: work,
        CC_COMPUTER_ISOLATION: mode,
        // every identity of this client, and the app's profile
        CC_COMPUTER_DENY_READ: [
          path.join(o.base, 'computer'),
          path.join(o.base, 'runner'),
          ...o.denyRead,
        ].join(','),
        ...(code ? { CC_COMPUTER_CODE: code } : {}),
        ...(browser ? { CC_BROWSER_EXECUTABLE: browser } : {}),
      },
    });
    s.child = child;
    const tail: string[] = [];
    const out = (d: Buffer) => {
      log.write(d);
      keep(tail, d.toString());
    };
    child.stdout!.on('data', out);
    child.stderr!.on('data', out);

    let up = false;
    await new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`this computer did not connect\n${tail.join('\n')}`));
      }, UP_MS);
      child.on('message', (m) => {
        const state = (m as { cc_computer?: unknown })?.cc_computer;
        if (state !== 'online' && state !== 'offline') return;
        if (s.run === run) set(ws, { state, detail: null });
        if (state === 'online' && !up) {
          up = true;
          clearTimeout(late);
          resolve();
        }
      });
      child.on('error', (e) => {
        clearTimeout(late);
        reject(e);
      });
      child.on('exit', (code) => {
        clearTimeout(late);
        log.end();
        if (s.child === child) s.child = null;
        if (code === REFUSED) {
          // removed on the server (here, in another client, or by registering another computer)
          if (s.run === run) forgetHere(ws);
          return reject(new Error('the server no longer accepts this computer'));
        }
        if (!up) return reject(new Error(`this computer stopped (${code})\n${tail.join('\n')}`));
        if (s.run === run) restart(ws, run, tail);
      });
    });
  }

  function restart(ws: string, run: number, tail: string[]) {
    const s = space(ws);
    const now = Date.now();
    s.restarts = [...s.restarts.filter((t) => now - t < RESTART_WINDOW), now];
    if (s.restarts.length > RESTARTS) {
      stop(s);
      set(ws, { state: 'failed', detail: `this computer keeps stopping\n${tail.join('\n')}` });
      return;
    }
    set(ws, { state: 'starting' });
    setTimeout(() => {
      if (s.run !== run) return;
      launch(ws, run).catch((e: Error) => {
        if (s.run !== run) return;
        stop(s);
        set(ws, { state: 'failed', detail: e.message });
      });
    }, RESTART_MS);
  }

  /** starts (again) and waits for it: the status it ended in */
  async function startAndWait(ws: string, code?: string): Promise<LocalComputerStatus> {
    const s = space(ws);
    stop(s);
    s.restarts = [];
    const run = ++s.run;
    set(ws, { state: 'starting', mode: modeOf(ws), detail: null });
    try {
      await launch(ws, run, code);
    } catch (e) {
      if (s.run === run) {
        stop(s);
        if (s.status.state !== 'none') set(ws, { state: 'failed', detail: (e as Error).message });
      }
    }
    return s.status;
  }

  function forgetHere(ws: string) {
    const s = space(ws);
    stop(s);
    remove(dirOf(ws));
    s.status = none();
    o.changed(ws, s.status);
  }

  return {
    status: (ws: string) => space(ws).status,

    async check(): Promise<LocalComputerCheck> {
      // a tool may have just been installed
      searchPath = null;
      const PATH = await envPath();
      const missing: LocalRunnerTool[] = [];
      for (const t of TOOLS) if (!(await usable(t, PATH))) missing.push(t);
      const browser = installedBrowser(PATH);
      return {
        missing,
        browser: browser ? browserName(browser) : null,
        sandbox: sandboxable,
      };
    },

    register(ws: string, mode: LocalComputerMode, code: string) {
      checkMode(mode);
      if (typeof code !== 'string' || !code || code.length > 2000) throw new Error('bad code');
      space(ws);
      fs.mkdirSync(dirOf(ws), { recursive: true, mode: 0o700 });
      fs.writeFileSync(settingsOf(ws), JSON.stringify({ mode }), { mode: 0o600 });
      return startAndWait(ws, code);
    },

    setMode(ws: string, mode: LocalComputerMode) {
      checkMode(mode);
      space(ws);
      if (!enrolled(ws)) throw new Error('this computer is not registered here');
      fs.writeFileSync(settingsOf(ws), JSON.stringify({ mode }), { mode: 0o600 });
      return startAndWait(ws);
    },

    forget: (ws: string) => forgetHere(ws),

    async resume(ws: string) {
      const s = space(ws);
      if (s.child || !enrolled(ws) || !modeOf(ws)) return;
      await startAndWait(ws);
    },

    install: (tool: LocalRunnerTool) => installTool(tool, o.openExternal),

    stopAll() {
      for (const s of spaces.values()) stop(s);
    },
  };
}

/** what the 登记本机 window calls the browser it found */
function browserName(file: string): string {
  const app = /([^/\\]+)\.app[/\\]/.exec(file)?.[1];
  if (app) return app;
  const base = path.basename(file).replace(/\.exe$/i, '');
  return (
    ({ chrome: 'Google Chrome', msedge: 'Microsoft Edge' } as Record<string, string>)[
      base.toLowerCase()
    ] ?? base
  );
}
