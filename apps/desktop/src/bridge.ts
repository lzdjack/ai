// What the preload script hands the page as `window.ccHost` (docs/06 §1.3): plain calls into the
// main process. The renderer turns them into the HostPlatformAdapter (renderer/host.ts); the page
// never sees Electron or Node.
import type {
  LocalComputerCheck,
  LocalComputerMode,
  LocalComputerStatus,
  LocalRunnerRole,
  LocalFolder,
  LocalRunnerStatus,
  LocalRunnerTool,
} from '@cloudcraft/core-protocol';

export const CHANNEL = {
  clipboardRead: 'host:clipboard:read',
  clipboardWrite: 'host:clipboard:write',
  storageGet: 'host:storage:get',
  storageSet: 'host:storage:set',
  storageRemove: 'host:storage:remove',
  notify: 'host:notify',
  /** links that arrived before the page listened, handed over once */
  takeLinks: 'host:links:take',
  /** main → page: a link to open */
  openLink: 'host:links:open',
  saveFile: 'host:file:save',
  runnerStatus: 'host:runner:status',
  /** checks the tools; says which executors still have to be registered */
  runnerCheck: 'host:runner:check',
  /** registered (with the fresh one-time tokens): gets a browser and starts them */
  runnerStart: 'host:runner:start',
  /** registering failed in the page */
  runnerFail: 'host:runner:fail',
  runnerResume: 'host:runner:resume',
  runnerInstall: 'host:runner:install',
  /** main → page: a space's executors changed state */
  runnerChanged: 'host:runner:changed',
  /** 本机代码目录 (M3k) */
  runnerBot: 'host:runner:bot',
  /** 数据加密 (M3r): this computer's executors' fingerprints */
  runnerFingerprints: 'host:runner:fingerprints',
  /** 登记本机 (AC5-4b) */
  computerStatus: 'host:computer:status',
  computerCheck: 'host:computer:check',
  computerRegister: 'host:computer:register',
  computerSetMode: 'host:computer:set-mode',
  computerForget: 'host:computer:forget',
  computerResume: 'host:computer:resume',
  computerInstall: 'host:computer:install',
  /** main → page: this computer for a space changed state */
  computerChanged: 'host:computer:changed',
  folderPick: 'host:folder:pick',
  folderScan: 'host:folder:scan',
  folderAllow: 'host:folder:allow',
  /** 验证本人：系统的触控 ID 窗口 */
  verifyMe: 'host:verify-me',
} as const;

/** the window's argument that hands the preload this computer's name when executors run here */
export const RUNNER_ARG = '--cc-runner=';
/** and the user's home folder, to show paths as ~/… */
export const HOME_ARG = '--cc-home=';

/**
 * Who draws the title bar (07 M2m): on macOS and Windows the page's top bar is the title bar and
 * the window buttons sit inside it; Linux keeps the system's, its window managers vary too much.
 */
export const titleBarOf = (platform: string): 'system' | 'inset' =>
  platform === 'darwin' || platform === 'win32' ? 'inset' : 'system';

export interface HostBridge {
  platform: 'mac' | 'windows' | 'linux';
  titleBar: 'system' | 'inset';
  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): Promise<void>;
  storageGet(key: string): Promise<string | null>;
  storageSet(key: string, value: string, persist: boolean): Promise<void>;
  storageRemove(key: string): Promise<void>;
  notify(n: { title: string; body: string; link: string | null }): Promise<void>;
  /** calls fn with every link, the ones that came before first; returns the unsubscribe */
  onOpenLink(fn: (link: string) => void): () => void;
  saveFile(name: string, data: Uint8Array): Promise<'saved' | 'cancelled'>;
  /** 验证本人 (macOS 触控 ID); absent on systems the client has no way to ask on */
  verifyMe?(reason: string): Promise<'ok' | 'failed' | 'unavailable'>;
  /** the executors built in (M3j); absent where this build cannot run them */
  runner?: RunnerBridge;
}

export interface RunnerBridge {
  computerName: string;
  status(ws: string): Promise<LocalRunnerStatus>;
  check(ws: string): Promise<{ ok: boolean; register: LocalRunnerRole[] }>;
  start(ws: string, tokens: Partial<Record<LocalRunnerRole, string>>): Promise<void>;
  fail(ws: string, detail: string): Promise<void>;
  resume(ws: string): Promise<void>;
  install(tool: LocalRunnerTool): Promise<void>;
  onChanged(fn: (ws: string, s: LocalRunnerStatus) => void): () => void;
  home: string;
  botExecutor(ws: string): Promise<string | null>;
  fingerprints(ws: string): Promise<Record<string, string[]>>;
  pickFolder(): Promise<string | null>;
  scanFolders(roots: string[]): Promise<LocalFolder[]>;
  allowFolders(ws: string, roots: string[]): Promise<void>;
  /** 登记本机 (AC5-4b): this computer for the AI colleague */
  computer: ComputerBridge;
}

export interface ComputerBridge {
  status(ws: string): Promise<LocalComputerStatus>;
  check(): Promise<LocalComputerCheck>;
  register(ws: string, mode: LocalComputerMode, code: string): Promise<LocalComputerStatus>;
  setMode(ws: string, mode: LocalComputerMode): Promise<LocalComputerStatus>;
  forget(ws: string): Promise<void>;
  resume(ws: string): Promise<void>;
  install(tool: LocalRunnerTool): Promise<void>;
  onChanged(fn: (ws: string, s: LocalComputerStatus) => void): () => void;
}
