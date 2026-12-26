// What a computer does for the AI (docs/06 §16.8 数据面, AC5-1): runs commands and reads and writes
// files, all inside one folder (the root). Every call that changes something has a call id, and what a
// call id did is kept on disk: the same call again, after a lost connection or a restart of this
// executor, gets the first answer back and starts nothing a second time.
//
// Isolation (§16.2 D4): `sandbox` wraps each run in the system's sandbox (macOS sandbox-exec, an
// AppContainer on Windows), with a HOME of its own, a clean environment, the user's keys and this
// computer's identity unreadable and writes only in the root and the run's own folder; `host` runs with the member's own environment, as they asked for. File calls
// stay inside the root either way, links included.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import ignore, { type Ignore } from 'ignore';
import type {
  BrowserActParams,
  BrowserOpenParams,
  ViewFrameParams,
  ViewInput,
  ComputerErrorCode,
  ComputerMethod,
  FsEditParams,
  FsEntry,
  FsReadParams,
  FsReadResult,
  FsSearchHit,
  FsWriteParams,
  FsWriteResult,
  GitPushParams,
  ProcessReadParams,
  ProcessReadResult,
  ProcessSignalParams,
  ProcessStartParams,
  ProcessStartResult,
} from '@cloudcraft/core-protocol/computer';
import { COMPUTER_TASK_SCOPE, type ComputerScope } from '@cloudcraft/core-protocol/computer';
import { PUSH_BRANCH, pushBack } from './push-back.ts';
import { computerBrowser, type BrowserLimits } from './browser.ts';
import {
  BASE_ENV,
  HOME_SECRETS,
  KEEP_ENV,
  seatbeltProfile,
  windowsRun,
} from '../sandbox/process.ts';
import { processMark } from '../sandbox/process-mark.ts';
import { deleteContainer, processStarted } from '../sandbox/windows-api.ts';
import { RELAY_PORT, forScript } from '../sandbox/windows.ts';
import type { ComputerEgress } from './egress.ts';

// no parameter properties here: in a server computer this runs from source with Node's type stripping
export class ComputerError extends Error {
  readonly code: ComputerErrorCode;
  constructor(code: ComputerErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface ComputerLimits {
  /** most of a file or of a run's output one call returns */
  readBytes: number;
  /** most a run may print: past it the run is ended, so it cannot fill the disk */
  outputBytes: number;
  /** most a process.read waits for new output */
  readWaitMs: number;
  /** what searching looks at, and how much it returns */
  searchFiles: number;
  searchFileBytes: number;
  searchHits: number;
  /** how long finished runs and call records are kept, and how many at least (§16.8) */
  keepMs: number;
  keepCount: number;
}

export const COMPUTER_LIMITS: ComputerLimits = {
  readBytes: 256 * 1024,
  outputBytes: 256 * 1024 * 1024,
  readWaitMs: 30_000,
  searchFiles: 20_000,
  searchFileBytes: 1024 * 1024,
  searchHits: 200,
  keepMs: 24 * 3_600_000,
  keepCount: 4_096,
};

/** folders searching never goes into, whatever git ignores */
const SKIP = new Set(['.git', 'node_modules']);
const WINDOWS = process.platform === 'win32';
const WRAPPER = path.join(import.meta.dirname, 'wrapper.ts');

const sha256 = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const keyOf = (callId: string) => sha256(callId).slice(0, 32);
const under = (p: string, root: string) => p === root || p.startsWith(root + path.sep);

/** how much of `b` is whole characters: less than all of it when it ends inside a UTF-8 one */
function wholeChars(b: Buffer): number {
  for (let back = 1; back <= Math.min(3, b.length); back++) {
    const c = b[b.length - back]!;
    if ((c & 0xc0) === 0x80) continue;
    const needs = c >= 0xf0 && c < 0xf8 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
    return c < 0xf8 && needs > back ? b.length - back : b.length;
  }
  return b.length;
}

function put(file: string, data: unknown) {
  const fd = fs.openSync(`${file}.tmp`, 'w', 0o600);
  fs.writeSync(fd, JSON.stringify(data));
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  fs.renameSync(`${file}.tmp`, file);
}
const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
};

interface CallRecord {
  /** what the file's sha256 is once the write is done */
  after: string;
  result?: FsWriteResult;
}

export interface Workspace {
  handle(method: ComputerMethod, params: Record<string, unknown>): Promise<unknown>;
  /** closes the browser, if one is open */
  close(): Promise<void>;
  /** forgets finished runs and call records past keepMs, all but the newest keepCount */
  prune(): void;
}

/** where the computer runs things: a member's computer (sandboxed or not) or a server computer */
export type WorkspaceIsolation = 'sandbox' | 'host' | 'container' | 'gvisor' | 'microvm';

export function computerWorkspace(o: {
  root: string;
  /** this computer's own folder: identity, runs, call records */
  dir: string;
  isolation: WorkspaceIsolation;
  /**
   * a server computer: the executor is root and runs and files are this user's, so a run can neither
   * read nor change the executor's key and records (§16.8); its HOME stays on the computer's disk
   */
  runAs?: { uid: number; gid: number; home: string };
  /** a server computer: on top of every run's environment (egress proxy, its CA, secret placeholders) */
  runEnv?: Record<string, string>;
  /** more paths a sandboxed run never reads (the desktop client: its profile, its other identities) */
  denyRead?: string[];
  /**
   * a member's computer in a sandbox: the one way out of its runs, and what they get on top to go
   * through it (AC5-4c); without it a sandboxed run reaches nothing
   */
  egress?: Pick<ComputerEgress, 'port' | 'caFile' | 'channel' | 'runEnv'>;
  limits?: ComputerLimits;
  browserLimits?: BrowserLimits;
}): Workspace {
  const limits = o.limits ?? COMPUTER_LIMITS;
  const browser = computerBrowser({
    dir: o.dir,
    ...(o.runAs ? { runAs: o.runAs, runEnv: o.runEnv ?? {} } : {}),
    ...(o.isolation === 'sandbox' && o.egress
      ? { proxy: `http://127.0.0.1:${o.egress.port}` }
      : {}),
    ...(o.browserLimits ? { limits: o.browserLimits } : {}),
  });
  const root = fs.realpathSync(o.root);
  const runs = path.join(o.dir, 'runs');
  const calls = path.join(o.dir, 'calls');
  /** Windows: what a run has of its own (HOME, temp files), apart from its record, which it never reaches */
  const boxes = path.join(o.dir, 'boxes');
  const contained = WINDOWS && o.isolation === 'sandbox';
  fs.mkdirSync(runs, { recursive: true, mode: 0o700 });
  fs.mkdirSync(calls, { recursive: true, mode: 0o700 });
  const denyRead = [
    ...HOME_SECRETS.map((s) => path.join(os.homedir(), s)),
    o.dir,
    ...(o.denyRead ?? []),
  ];
  /** runs started in an earlier life of this computer (a server computer made anew) are not alive */
  const life = process.env.CC_COMPUTER_LIFE ?? '';
  const owned = (p: string) => {
    if (o.runAs) fs.chownSync(p, o.runAs.uid, o.runAs.gid);
  };
  // a fresh disk belongs to root; the executor's own folder stays out of the runs' reach
  if (o.runAs) {
    fs.chmodSync(o.dir, 0o700);
    fs.mkdirSync(o.runAs.home, { recursive: true });
    owned(root);
    owned(o.runAs.home);
  }

  /** where a call works: the root, or a task's own folder in it (AC6-7f), and the folders it reads from */
  interface Base {
    dir: string;
    scoped: boolean;
    sources: string[];
  }
  const whole: Base = { dir: root, scoped: false, sources: [] };
  function baseOf(params: Record<string, unknown>): Base {
    const p = params as ComputerScope;
    if (p.scope === undefined) return whole;
    if (!COMPUTER_TASK_SCOPE.test(p.scope))
      throw new ComputerError('bad_request', `${p.scope} is not a task's folder`);
    const sources = p.sources ?? [];
    if (!sources.every((x) => typeof x === 'string' && path.isAbsolute(x)))
      throw new ComputerError('bad_request', 'sources are absolute paths');
    const dir = path.join(root, p.scope);
    fs.mkdirSync(dir, { recursive: true });
    owned(dir);
    return { dir: fs.realpathSync(dir), scoped: true, sources };
  }

  /** `rel` inside the base, by where it really is (links followed as far as they exist) */
  function resolve(rel: string | undefined, b: Base): string {
    const base = b.dir;
    // a run in an AppContainer has the base as its drive W:, and says so in its output
    const inBase = contained ? rel?.replace(/^w:[\\/]*/i, './') : rel;
    const abs = path.resolve(base, inBase ?? '.');
    let probe = abs;
    while (!fs.existsSync(probe) && probe !== path.dirname(probe)) probe = path.dirname(probe);
    const real = path.join(fs.realpathSync(probe), path.relative(probe, abs));
    if (!under(abs, base) || !under(real, base))
      throw new ComputerError('outside_workspace', `${rel} is outside the working folder`);
    return real;
  }
  const relOf = (abs: string, b: Base) => forScript(path.relative(b.dir, abs)) || '.';

  /** the run's environment, its HOME and temp dir in `runDir`, made in `making` (moved there after) */
  function envOf(runDir: string, making: string): Record<string, string> {
    if (o.isolation === 'host') return { ...(process.env as Record<string, string>) };
    if (o.runAs)
      return {
        // without it `sh` still finds commands, but does not pass its own default on: a script that
        // looks up its interpreter (`#!/usr/bin/env node`, as npm's is) fails
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        ...BASE_ENV,
        ...o.runEnv,
        HOME: o.runAs.home,
        TMPDIR: '/tmp',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
      };
    const home = path.join(runDir, 'home');
    const tmp = path.join(runDir, 'tmp');
    fs.mkdirSync(path.join(making, 'home'));
    fs.mkdirSync(path.join(making, 'tmp'));
    return {
      ...Object.fromEntries(KEEP_ENV.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
      ...BASE_ENV,
      HOME: home,
      TMPDIR: tmp,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_CACHE_HOME: path.join(home, '.cache'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      ...o.egress?.runEnv(`http://127.0.0.1:${o.egress.port}`, o.egress.caFile),
    };
  }

  /** AppContainers are known to the whole computer by name, call ids only to this one of its workspaces */
  const mine = sha256(path.resolve(o.dir)).slice(0, 8);
  const boxOf = (key: string) => ({
    container: `cc-comp-${mine}-${key}`,
    dir: path.join(boxes, key),
    launch: path.join(boxes, `${key}.launch`),
  });

  /** what starts a run on Windows: in an AppContainer, or for `host` only in a job, as the member */
  function windowsArgv(key: string, command: string, cwd: string, b: Base) {
    const box = boxOf(key);
    if (contained) {
      // there is no refusing a part of what a run is given
      const secret = denyRead.find((d) => [b.dir, ...b.sources].some((x) => under(d, x)));
      if (secret)
        throw new ComputerError(
          'bad_request',
          `the working folder holds ${secret}, which no run may read; use another folder`,
        );
    }
    fs.mkdirSync(box.dir, { recursive: true, mode: 0o700 });
    const { egress } = o;
    const ca = path.join(box.dir, 'egress-ca.pem');
    if (contained && egress && fs.existsSync(egress.caFile)) fs.copyFileSync(egress.caFile, ca);
    return windowsRun({
      name: box.container,
      runDir: box.dir,
      launchFile: box.launch,
      mounts: contained
        ? [
            { host: b.dir, container: '/work' },
            ...b.sources.map((host, i) => ({
              host,
              container: i ? `/src/${i}` : '/src',
              readonly: true,
            })),
          ]
        : [],
      contained,
      script: command,
      cwd,
      env: ({ inScript }) => ({
        ...(contained && egress?.channel
          ? egress.runEnv(`http://127.0.0.1:${RELAY_PORT}`, inScript(ca))
          : {}),
        // git finds a code folder by the path the member knows it under
        ...(contained && b.sources.length
          ? {
              GIT_CONFIG_COUNT: String(b.sources.length),
              ...Object.fromEntries(
                b.sources.flatMap((x, i) => [
                  [`GIT_CONFIG_KEY_${i}`, `url.file://${inScript(x)}.insteadOf`],
                  [`GIT_CONFIG_VALUE_${i}`, `file://${x}`],
                ]),
              ),
            }
          : {}),
      }),
      inherit: !contained,
      limits: null,
      ...(contained && egress?.channel ? { channel: { out: egress.channel } } : {}),
    });
  }

  /** what a finished run had of its own on Windows */
  function dropBox(key: string) {
    const box = boxOf(key);
    if (!fs.existsSync(box.launch)) return;
    if (contained) deleteContainer(box.container);
    remove(box.dir);
    remove(box.launch);
  }

  function start(p: ProcessStartParams, b: Base): ProcessStartResult {
    const key = keyOf(p.call_id);
    const runDir = path.join(runs, key);
    if (fs.existsSync(runDir)) return { started: false };
    const cwd = resolve(p.cwd, b);
    // made aside and moved into place in one step: the folder is the record, so the same call id never
    // starts a second run, and a folder that is there always has its spec
    const tmp = fs.mkdtempSync(path.join(runs, '.new-'));
    let argv = ['sh', '-c', p.command];
    if (o.isolation === 'sandbox' && !WINDOWS) {
      const profile = seatbeltProfile({
        denyRead,
        within: runDir,
        // a task's own folder: the rest of the working folder unread, the code folders read only
        shared: b.scoped ? [root] : [],
        own: b.scoped ? [b.dir, ...b.sources] : [],
        writable: [b.dir, runDir],
        readonly: b.sources,
        // out only through the egress outlet, under the AI network rules (AC5-4c)
        network: o.egress ? `localhost:${o.egress.port}` : 'none',
      });
      argv = ['sandbox-exec', '-p', profile, ...argv];
    }
    put(path.join(tmp, 'spec.json'), {
      ...(WINDOWS
        ? { ...windowsArgv(key, p.command, cwd, b), cwd: o.dir }
        : { argv, cwd, env: envOf(runDir, tmp) }),
      timeout_ms: p.timeout_ms,
      output_bytes: limits.outputBytes,
      ...(o.runAs ? { uid: o.runAs.uid, gid: o.runAs.gid } : {}),
    });
    try {
      fs.renameSync(tmp, runDir);
    } catch (e) {
      remove(tmp);
      // Windows says EPERM for a folder that is there
      if (fs.existsSync(runDir)) return { started: false };
      throw e;
    }
    const wrapper = spawn(process.execPath, [WRAPPER, runDir], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    wrapper.unref();
    return { started: true };
  }

  /**
   * how a run ended; also when whatever watched it is gone (killed, or never got to start it).
   * `whose`: also make sure the watcher's pid is still the watcher's (asking the system takes a moment)
   */
  function exitOf(runDir: string, whose = true): ProcessReadResult['exited'] {
    const exited = readJson<ProcessReadResult['exited']>(path.join(runDir, 'exit.json'));
    if (exited) return exited;
    const started = readJson<{
      pid: number;
      watcher: number;
      mark?: string | null;
      life?: string;
    }>(path.join(runDir, 'pid.json'));
    const pid = (started?.life ?? '') === life ? started?.watcher : undefined;
    const lost = { code: null, signal: null, timed_out: false };
    if (started && !pid) return lost;
    if (!pid) {
      const age = Date.now() - fs.statSync(path.join(runDir, 'spec.json')).mtimeMs;
      return age > 30_000 ? lost : undefined;
    }
    // the watcher writes exit.json before it ends: the run itself may be gone a moment earlier
    if (alive(pid) && (!whose || same(pid, started?.mark, path.join(runDir, 'pid.json'))))
      return undefined;
    // the watcher is gone; one last look, it may have written it just now
    return readJson<ProcessReadResult['exited']>(path.join(runDir, 'exit.json')) ?? lost;
  }

  function alive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  /** whether `pid` still is the process that wrote `record`, as far as that can be told */
  function same(pid: number, mark: string | null | undefined, record: string): boolean {
    if (WINDOWS) {
      const started = processStarted(pid);
      return started === null || started <= fs.statSync(record).mtimeMs + 2_000;
    }
    const now = mark ? processMark(pid) : null;
    return now === null || now === mark;
  }

  async function read(p: ProcessReadParams): Promise<ProcessReadResult> {
    const runDir = path.join(runs, keyOf(p.call_id));
    if (!fs.existsSync(runDir)) throw new ComputerError('not_found', 'no such run');
    const log = path.join(runDir, 'out.log');
    const from = p.after_offset ?? 0;
    const until = Date.now() + Math.min(p.wait_ms ?? 0, limits.readWaitMs);
    for (let first = true; ; first = false) {
      const exited = exitOf(runDir, first);
      const size = fs.existsSync(log) ? fs.statSync(log).size : 0;
      const n = Math.max(0, Math.min(size - from, limits.readBytes));
      const buf = Buffer.alloc(n);
      if (n) {
        const fd = fs.openSync(log, 'r');
        fs.readSync(fd, buf, 0, n, from);
        fs.closeSync(fd);
      }
      const more = from + n < size;
      // a character cut in two waits for its other half, unless none is coming
      const take = exited && !more ? n : wholeChars(buf);
      if (take || exited || Date.now() >= until)
        return {
          offset: from + take,
          data: buf.toString('utf8', 0, take),
          more,
          ...(exited && !more ? { exited } : {}),
        };
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** to the run's whole process group; false: nothing there to signal */
  function kill(runDir: string, name: 'SIGTERM' | 'SIGKILL'): boolean {
    const pid = readJson<{ pid: number }>(path.join(runDir, 'pid.json'))?.pid;
    if (!pid || exitOf(runDir)) return false;
    try {
      // Windows has no signals: the run ends at once, and its watcher says by which it was meant
      if (WINDOWS) fs.writeFileSync(path.join(runDir, 'signal'), name);
      process.kill(WINDOWS ? pid : -pid, name);
      return true;
    } catch {
      return false;
    }
  }

  async function signal(p: ProcessSignalParams): Promise<{ sent: boolean }> {
    const runDir = path.join(runs, keyOf(p.call_id));
    // started a moment ago: its watcher has not written down the pid yet
    for (let i = 0; i < 40 && fs.existsSync(runDir); i++) {
      if (fs.existsSync(path.join(runDir, 'pid.json')) || exitOf(runDir)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const sent = kill(runDir, p.signal === 'KILL' ? 'SIGKILL' : 'SIGTERM');
    if (sent && p.kill_after_ms !== undefined)
      setTimeout(() => kill(runDir, 'SIGKILL'), p.kill_after_ms).unref();
    return { sent };
  }

  function readFile(p: FsReadParams, b: Base): FsReadResult {
    const file = resolve(p.path, b);
    if (!fs.existsSync(file)) throw new ComputerError('not_found', `${p.path} does not exist`);
    if (!fs.statSync(file).isFile())
      throw new ComputerError('bad_request', `${p.path} is not a file`);
    const all = fs.readFileSync(file);
    // where each line starts, and the end; a line feed at the end starts no line
    const starts = [0];
    for (let i = all.indexOf(10); i >= 0; i = all.indexOf(10, i + 1)) starts.push(i + 1);
    if (starts.at(-1) !== all.length) starts.push(all.length);
    const lines = starts.length - 1;
    const first = p.from_line ?? 1;
    if (first > Math.max(lines, 1))
      throw new ComputerError('bad_request', `${p.path} has only ${lines} lines`);
    const from = starts[first - 1]!;
    let last = Math.min(lines, first - 1 + (p.max_lines ?? lines));
    // whole lines that fit; of a first one that does not, its start
    while (last > first && starts[last]! - from > limits.readBytes) last--;
    const part = all.subarray(from, Math.min(starts[last]!, from + limits.readBytes));
    const cut = from + part.length < starts[last]!;
    return {
      content: part.toString('utf8', 0, cut ? wholeChars(part) : part.length),
      sha256: sha256(all),
      size: all.length,
      lines,
      last_line: last,
      cut,
    };
  }

  function list(p: { path?: string }, b: Base): { entries: FsEntry[] } {
    const dir = resolve(p.path, b);
    if (!fs.existsSync(dir))
      throw new ComputerError('not_found', `${p.path ?? '.'} does not exist`);
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .slice(0, 1_000)
      .map((d): FsEntry => {
        const kind = d.isFile()
          ? 'file'
          : d.isDirectory()
            ? 'dir'
            : d.isSymbolicLink()
              ? 'link'
              : 'other';
        return {
          name: d.name,
          kind,
          size: kind === 'file' ? fs.statSync(path.join(dir, d.name)).size : 0,
        };
      });
    return { entries };
  }

  /** the .gitignore files above a place, the outermost first */
  type Rules = { dir: string; rules: Ignore }[];

  /**
   * the rules inside `dir`, given those above it. Read here and not asked of git: a repository's own
   * settings can make git run a program, and searching is not in the sandbox
   */
  function rulesIn(dir: string, above: Rules): Rules {
    // a repository inside another one has only its own
    const from = fs.existsSync(path.join(dir, '.git')) ? [] : above;
    const file = path.join(dir, '.gitignore');
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    // like git, not through a link: that could lead out of the working folder
    if (!st?.isFile() || st.size > limits.searchFileBytes) return from;
    const rules = ignore({ ignorecase: false }).add(fs.readFileSync(file, 'utf8'));
    return [...from, { dir, rules }];
  }
  /** the innermost file that says something about it decides */
  function ignored(full: string, isDir: boolean, rules: Rules): boolean {
    for (const r of rules.toReversed()) {
      const rel = path.relative(r.dir, full).split(path.sep).join('/');
      const said = r.rules.test(isDir ? `${rel}/` : rel);
      if (said.ignored || said.unignored) return said.ignored;
    }
    return false;
  }

  function search(
    p: { pattern: string; path?: string; regex?: boolean },
    b: Base,
  ): {
    hits: FsSearchHit[];
    more: boolean;
  } {
    let re: RegExp;
    try {
      re = p.regex
        ? new RegExp(p.pattern)
        : new RegExp(p.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    } catch {
      throw new ComputerError('bad_request', 'not a valid regular expression');
    }
    const hits: FsSearchHit[] = [];
    let files = 0;
    const walk = (dir: string, above: Rules): boolean => {
      const rules = rulesIn(dir, above);
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP.has(d.name)) continue;
        const full = path.join(dir, d.name);
        if (ignored(full, d.isDirectory(), rules)) continue;
        if (d.isDirectory()) {
          if (!walk(full, rules)) return false;
          continue;
        }
        if (!d.isFile()) continue;
        if (++files > limits.searchFiles) return false;
        if (fs.statSync(full).size > limits.searchFileBytes) continue;
        const text = fs.readFileSync(full, 'utf8');
        if (text.includes('\0')) continue;
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++)
          if (re.test(lines[i]!)) {
            hits.push({ path: relOf(full, b), line: i + 1, text: lines[i]!.slice(0, 300) });
            if (hits.length >= limits.searchHits) return false;
          }
      }
      return true;
    };
    const from = resolve(p.path, b);
    // a folder asked for by name is searched even when ignored: then the rules that say so do not count
    let above: Rules = [];
    let dir = b.dir;
    for (const name of path.relative(b.dir, from).split(path.sep).filter(Boolean)) {
      above = rulesIn(dir, above);
      dir = path.join(dir, name);
      if (ignored(dir, true, above)) above = [];
    }
    const complete = walk(from, above);
    return { hits, more: !complete };
  }

  /**
   * how many lines a write adds and removes, counted like a diff of the two line lists without their
   * order (cheap, and the same as git for edits that do not move lines around)
   */
  function lineDelta(before: Buffer | undefined, after: Buffer) {
    const lines = (b: Buffer) => {
      const t = b.toString('utf8');
      return t ? t.replace(/\n$/, '').split('\n') : [];
    };
    const left = new Map<string, number>();
    for (const l of before ? lines(before) : []) left.set(l, (left.get(l) ?? 0) + 1);
    let added = 0;
    for (const l of lines(after)) {
      const n = left.get(l) ?? 0;
      if (n) left.set(l, n - 1);
      else added++;
    }
    let removed = 0;
    for (const n of left.values()) removed += n;
    return { added, removed };
  }

  /** a write under a call id: the intent first, then the write, then the result */
  function recorded(callId: string, file: string, next: Buffer, check: () => void): FsWriteResult {
    const rec = path.join(calls, `${keyOf(callId)}.json`);
    const before = readJson<CallRecord>(rec);
    if (before?.result) return before.result;
    const old = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
    const now = old ? sha256(old) : '';
    const result = { sha256: sha256(next), size: next.length, ...lineDelta(old, next) };
    // started before and the file is already what it was going to be: it was done
    if (before && now === before.after) {
      put(rec, { after: before.after, result });
      return result;
    }
    check();
    put(rec, { after: result.sha256 });
    const made = fs.mkdirSync(path.dirname(file), { recursive: true });
    for (let d = path.dirname(file); made && under(d, made); d = path.dirname(d)) owned(d);
    const tmp = `${file}.cc-tmp`;
    // one left by a write cut short may be read only
    fs.rmSync(tmp, { force: true });
    // the new file takes the old one's place, and with it its permissions (a script stays executable)
    const mode = old && !WINDOWS ? fs.statSync(file).mode & 0o777 : undefined;
    fs.writeFileSync(tmp, next, { mode });
    owned(tmp);
    // the mode a file is made with goes through the umask
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
    put(rec, { after: result.sha256, result });
    return result;
  }

  function write(p: FsWriteParams, b: Base): FsWriteResult {
    const file = resolve(p.path, b);
    return recorded(p.call_id, file, Buffer.from(p.content), () => {
      if (p.expected_sha256 === undefined) return;
      const now = fs.existsSync(file) ? sha256(fs.readFileSync(file)) : '';
      if (now !== p.expected_sha256)
        throw new ComputerError('changed', `${p.path} changed since it was read`);
    });
  }

  function edit(p: FsEditParams, b: Base): FsWriteResult {
    const file = resolve(p.path, b);
    const rec = readJson<CallRecord>(path.join(calls, `${keyOf(p.call_id)}.json`));
    if (rec?.result) return rec.result;
    if (!fs.existsSync(file)) throw new ComputerError('not_found', `${p.path} does not exist`);
    // bytes, not text: what is not UTF-8 elsewhere in the file stays as it is
    const all = fs.readFileSync(file);
    // already done by this call before a restart: the file is what the edit made of it
    if (rec && sha256(all) === rec.after) return recorded(p.call_id, file, all, () => {});
    // every one is looked for in the file as it was, so their order does not matter
    const found = p.edits.map((e, i) => {
      const which = p.edits.length > 1 ? `edit ${i + 1}: ` : '';
      const old = Buffer.from(e.old);
      const at = all.indexOf(old);
      if (at < 0)
        throw new ComputerError('not_found', `${which}the text to replace is not in the file`);
      if (all.indexOf(old, at + 1) >= 0)
        throw new ComputerError(
          'not_unique',
          `${which}the text to replace is in the file more than once`,
        );
      return { at, end: at + old.length, next: Buffer.from(e.new) };
    });
    found.sort((x, y) => x.at - y.at);
    const parts: Buffer[] = [];
    let done = 0;
    for (const f of found) {
      if (f.at < done)
        throw new ComputerError('bad_request', 'two edits overlap; make them one edit');
      parts.push(all.subarray(done, f.at), f.next);
      done = f.end;
    }
    return recorded(p.call_id, file, Buffer.concat([...parts, all.subarray(done)]), () => {});
  }

  /**
   * A browser command that changes something, once per call id: done again with the same id (the
   * server sends it again after the connection broke) it answers what it answered the first time
   */
  async function once<T>(callId: string, fn: () => Promise<T>): Promise<T> {
    const rec = path.join(calls, `${keyOf(callId)}.browser.json`);
    const known = readJson<{ result: T }>(rec);
    if (known) return known.result;
    const result = await fn();
    put(rec, { result });
    return result;
  }

  return {
    close: () => browser.close(),
    async handle(method, params) {
      const b = baseOf(params);
      switch (method) {
        case 'browser.open': {
          const p = params as unknown as BrowserOpenParams;
          return once(p.call_id, () => browser.open(p));
        }
        case 'browser.snapshot':
          return browser.snapshot();
        case 'browser.act': {
          const p = params as unknown as BrowserActParams;
          return once(p.call_id, () => browser.act(p));
        }
        case 'view.frame':
          return browser.frame(params as ViewFrameParams);
        case 'view.input':
          return browser.input(params as unknown as ViewInput);
        case 'process.start':
          return start(params as unknown as ProcessStartParams, b);
        case 'process.read':
          return read(params as unknown as ProcessReadParams);
        case 'process.signal':
          return signal(params as unknown as ProcessSignalParams);
        case 'fs.read':
          return readFile(params as unknown as FsReadParams, b);
        case 'fs.list':
          return list(params as { path?: string }, b);
        case 'fs.search':
          return search(params as { pattern: string; path?: string; regex?: boolean }, b);
        case 'fs.write':
          return write(params as unknown as FsWriteParams, b);
        case 'fs.edit':
          return edit(params as unknown as FsEditParams, b);
        case 'git.push': {
          const p = params as unknown as GitPushParams;
          if (!b.scoped) throw new ComputerError('bad_request', "git.push is for a task's folder");
          if (!PUSH_BRANCH.test(p.branch) || p.branch.includes('..'))
            throw new ComputerError('bad_request', `${p.branch} is not a branch name`);
          if (!b.sources.includes(p.to))
            throw new ComputerError('bad_request', `${p.to} is not a folder this task reads from`);
          return once(p.call_id, () => pushBack(resolve(p.from, b), p, o.dir));
        }
      }
    },
    prune() {
      const old = Date.now() - limits.keepMs;
      const done: { at: number; drop: () => void }[] = [];
      for (const name of fs.readdirSync(runs)) {
        const dir = path.join(runs, name);
        if (name.startsWith('.new-')) {
          // a start that never got to move it into place
          if (fs.statSync(dir).mtimeMs < Date.now() - 60_000) remove(dir);
          continue;
        }
        const exit = path.join(dir, 'exit.json');
        if (WINDOWS && exitOf(dir)) dropBox(name);
        // still running: kept whatever its age
        if (fs.existsSync(exit))
          done.push({
            at: fs.statSync(exit).mtimeMs,
            drop: () => remove(dir),
          });
      }
      for (const name of fs.readdirSync(calls)) {
        const file = path.join(calls, name);
        done.push({ at: fs.statSync(file).mtimeMs, drop: () => fs.rmSync(file, { force: true }) });
      }
      done.sort((x, y) => y.at - x.at);
      for (const d of done.slice(limits.keepCount)) if (d.at < old) d.drop();
    },
  };
}
