// AI 同事用电脑（docs/06 §16.2 D4、D10，§16.8，AC5-1、AC5-2）：在电脑的工作目录里跑命令、读写文件。任务会话用
// 任务的工作区；其余先用成员自己登记的电脑，没有就用个人电脑（服务端电脑，要用时排队、叫醒，用一次占一次）。命令经执行器网关下发，网关只给认领在这台电脑上、令牌还有效的调用转；会改东西的都带调用
// 编号（幂等键），断线重连、换 worker 重来都不会做第二次。
// 档位按电脑的隔离程度定：成员电脑的隔离工作区里跑和写是「工作区内」、要「本机隔离运行」开着；直接在本机是
// 「超出工作区」、要「本机直接改」开着；服务端电脑是「工作区内」、要「用电脑」开着。读也要开关开着：关了 AI 就碰
// 不到这台电脑。
// 浏览器（AC5-4）：电脑里一个浏览器，AI 打开网页、看无障碍快照、按编号操作。有人接手（human_takeover 租约）时
// 所有电脑工具都停在这一步等着，交还后接着跑；等过接手的浏览器操作不再照原样做，回去让 AI 先重新看一眼页面。
import {
  BROWSER_ACTIONS,
  COMPUTER_PART_CHARS,
  type BrowserActResult,
  type BrowserPage,
  type BrowserSnapshotResult,
  type ComputerMethod,
  type FsReadResult,
  type FsSearchHit,
  type FsEntry,
  type FsWriteResult,
  type GitPushResult,
  type ProcessReadResult,
} from '@cloudcraft/core-protocol';
import { arr, bool, int, obj, oneOf, opt, str } from '@cloudcraft/durable-session';
import { eq } from 'drizzle-orm';
import { withWorkspaceTx, type Db } from '../db/client.ts';
import { aiTasks } from '../db/schema/index.ts';
import {
  computerFor,
  computerTarget,
  switchedFromOtherComputer,
  useComputer,
  type ComputerFrameHead,
  type ServerComputers,
} from '../service/computer-service.ts';
import { takenOver } from '../service/computer-view.ts';
import { tr } from '../service/i18n.ts';
import { relayFrame } from '../service/runner-relay.ts';
import { COMPUTER_SERVER } from '@cloudcraft/docker-sandbox';
import type { Vault } from '../service/vault.ts';
import { folderPushPolicy, recordFolderPush } from '../service/git-proxy.ts';
import { checkoutNote, checkoutScript, depsNote, depsScript, holdingOf } from './task-workspace.ts';
import { ownerOf, Refused } from './as-owner.ts';
import type { ActionClass } from './guard.ts';
import { defineAiTool, type AiTool, type AiToolCall, type AiToolWho } from './tools.ts';

export interface ComputerToolSettings {
  /** 电脑离线（休眠、断网、执行器重启）或排队时等它最多等多久 */
  offlineWaitMs: number;
  /** 服务端电脑：谁提供、隔离程度；null = 没有服务端电脑，只能用成员自己的 */
  servers: ServerComputers | null;
  /** 用一次服务端电脑占它多久（后台还在跑的命令占到它最晚结束） */
  leaseMs: number;
}

export const COMPUTER_TOOL_DEFAULTS: ComputerToolSettings = {
  offlineWaitMs: 300_000,
  servers: null,
  leaseMs: 300_000,
};

/** 检出任务的仓库最多等多久（第一次要整个克隆下来） */
const CHECKOUT_MS = 10 * 60_000;
/** 检出后装依赖最多等多久；到点停下，AI 接着干 */
const DEPS_MS = 5 * 60_000;
/** 回合停下时先让命令自己结束，过了这么久还在就强行结束 */
const KILL_AFTER_MS = 3_000;

/** 一次命令的回答最多等多久（读输出时再加上它要等的时长） */
const ATTEMPT_MS = 30_000;
/** 离线时隔多久看一眼回来没有 */
const POLL_MS = 2_000;
/** 给模型看的输出：开头留多少、结尾留多少 */
const HEAD_CHARS = 8_000;
const TAIL_CHARS = 24_000;

/** 等过一次接手的浏览器操作：不照原样做，先重新看页面 */
const HANDED_BACK =
  'Not done: the person took over this computer meanwhile and has handed it back, so the page may have changed. Look at it again (computer_browser_look) before going on.';
/** 等过一次接手的其他调用：照常做了，告诉模型一声 */
const TAKEN_NOTE =
  'Note: the person took over this computer for a while before this ran and has handed it back; what is on it, the browser page included, may have changed.';
/** 同一个会话中途换了电脑（本人电脑离线切到团队执行器，或反过来，06 §16.2 D4 AC8c）：告诉模型文件和登录不在这台 */
const SWITCHED_NOTE =
  'Note: switched to a different computer (files and browser sign-ins from the computer you used earlier in this session are not here).';

class ComputerRefused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
      },
      { once: true },
    );
  });

/** 电脑工具，和交出改动前把本机代码目录的任务推回目录（AC6-7f，给任务工具用） */
export interface ComputerLink {
  tools: AiTool[];
  /**
   * 任务交出改动前：任务在成员自己的电脑上、仓库是代码目录的，让那台电脑把暂存仓库里的任务分支推回目录并记账。
   * 拒了的回原因（给模型看），没什么可推的回空
   */
  handIn: {
    env(who: AiToolWho): Promise<string | null>;
    run(call: AiToolCall, taskId: string): Promise<string[]>;
  };
}

export const computerTools = (...a: Parameters<typeof computerLink>): AiTool[] =>
  computerLink(...a).tools;

export function computerLink(
  db: Db,
  s: ComputerToolSettings = COMPUTER_TOOL_DEFAULTS,
  /** 任务工作区检出仓库时要的令牌（凭据宿主签）；没有就不检出 */
  vault: Pick<Vault, 'taskGit'> | null = null,
): ComputerLink {
  const mine = (who: AiToolWho) => {
    const { userId, ws } = ownerOf(who);
    return computerFor(db, { userId, workspaceId: ws, sessionId: who.sessionId }, s.servers);
  };

  /** 读：什么隔离程度都只是读；写和跑：按隔离程度分档、用不同的开关 */
  const classify =
    (changes: boolean) =>
    async (_a: object, who: AiToolWho): Promise<ActionClass> => {
      const c = who.userId ? await mine(who) : null;
      if (c?.server) return { tier: changes ? 'workspace' : 'read', capability: 'computer' };
      const direct = c?.isolation === 'host';
      if (!changes) return { tier: 'read', capability: direct ? 'local_direct' : 'local_run' };
      // 直接用这台电脑（登记本机时选的，AC5-4b）：每次跑命令、改文件都先问本人，「以后都允许」也不放
      return direct
        ? { tier: 'beyond', capability: 'local_direct', ask: true }
        : { tier: 'workspace', capability: 'local_run' };
    };
  /** 浏览器有自己的资料目录，碰不到本机的文件：成员电脑上什么隔离程度都算「本机隔离运行」 */
  const browserClass = async (_a: object, who: AiToolWho): Promise<ActionClass> => {
    const c = who.userId ? await mine(who) : null;
    return c?.server
      ? { tier: 'workspace', capability: 'computer' }
      : { tier: 'workspace', capability: 'local_run' };
  };
  /** 这次调用里等过接手的 */
  const tookOver = new WeakSet<AiToolCall>();
  /** 这次调用前系统刚检出了任务的仓库：结果前面告诉模型 */
  const checkedOut = new WeakMap<AiToolCall, string>();
  /** 已经检出过的任务电脑和分支（这个进程里）；正在检出的等同一次 */
  const ready = new Map<string, Promise<void>>();

  /**
   * 任务的电脑第一次被用、或任务换了分支（试合并冲突时切到 port/ 分支，06 §6.5）：先经 Git 代理检出任务的仓库、切到
   * 任务分支（task-workspace.ts）。失败了不记下，下次再来。
   */
  async function readyFor(call: AiToolCall): Promise<void> {
    if (!vault) return;
    const { userId, ws } = ownerOf(call);
    const [task] = await withWorkspaceTx(db, { userId, workspaceId: ws }, (tx) =>
      tx
        .select({ id: aiTasks.id, branch: aiTasks.branch })
        .from(aiTasks)
        .where(eq(aiTasks.sessionId, call.sessionId)),
    );
    if (!task) return;
    // 成员自己的电脑上几个任务共用一台（AC6-7f）：按任务记
    const key = `${call.envId!}\0${task.id}\0${task.branch ?? ''}`;
    let p = ready.get(key);
    if (!p) {
      p = checkout(call, task.id).catch((e: unknown) => {
        ready.delete(key);
        throw e;
      });
      ready.set(key, p);
    }
    return p;
  }

  async function checkout(call: AiToolCall, taskId: string) {
    const { userId, ws } = ownerOf(call);
    const g = await vault!.taskGit(ws, userId, taskId);
    if (!g) return;
    const r = await finished(call, 'checkout', checkoutScript(g, COMPUTER_SERVER), CHECKOUT_MS);
    if (r.code !== 0)
      throw new ComputerRefused(`task.checkout_failed ${r.code === null ? 'timed out' : r.out}`);
    // 直接用成员这台电脑的（没有隔离）：每条命令都要问本人，系统也不替他装
    const direct = (await mine(call))?.isolation === 'host';
    const deps = direct ? null : await finished(call, 'deps', depsScript(g), DEPS_MS);
    checkedOut.set(
      call,
      [checkoutNote(g), deps ? depsNote(deps.out, deps.code !== null) : '']
        .filter(Boolean)
        .join('\n'),
    );
  }

  /** 系统自己在电脑里跑一段脚本，等它结束；到点没结束 code 是 null */
  async function finished(call: AiToolCall, what: string, command: string, timeoutMs: number) {
    const runId = `${what}:${call.idempotencyKey}`;
    await send(call, 'process.start', { call_id: runId, command, timeout_ms: timeoutMs });
    let offset = 0;
    let out = '';
    const until = Date.now() + timeoutMs;
    for (;;) {
      const r = await send<ProcessReadResult>(
        call,
        'process.read',
        { call_id: runId, after_offset: offset, wait_ms: ATTEMPT_MS },
        ATTEMPT_MS,
      );
      out = (out + r.data).slice(-4_000);
      offset = r.offset;
      if (r.exited) return { code: r.exited.timed_out ? null : r.exited.code, out: out.trim() };
      if (Date.now() >= until) return { code: null, out: out.trim() };
    }
  }
  const env = async (who: AiToolWho) => (who.userId ? ((await mine(who))?.id ?? null) : null);

  /**
   * 一条命令；电脑不在线时等它回来（服务端电脑排队、叫醒），断了就用同一个编号再发（会改东西的命令执行器按编号
   * 认得出重来）。`holdMs`：服务端电脑至少占这么久（命令最晚结束的时间）
   */
  async function on<T>(
    call: AiToolCall,
    method: ComputerMethod,
    params: Record<string, unknown>,
    waitMs = 0,
    holdMs = 0,
  ): Promise<T> {
    if (!call.envId) throw new ComputerRefused('computer.none');
    await readyFor(call);
    return send<T>(call, method, params, waitMs, holdMs);
  }

  async function send<T>(
    call: AiToolCall,
    method: ComputerMethod,
    params: Record<string, unknown>,
    waitMs = 0,
    holdMs = 0,
  ): Promise<T> {
    if (!call.envId) throw new ComputerRefused('computer.none');
    // 有人接手着：停在这一步等交还（接手要一直续，人走了到点自动交还）
    const owner = ownerOf(call);
    let waited = false;
    while (await takenOver(db, { userId: owner.userId, workspaceId: owner.ws }, call.envId)) {
      waited = true;
      await sleep(POLL_MS, call.signal);
    }
    if (waited) {
      tookOver.add(call);
      if (method === 'browser.act' || method === 'browser.open')
        throw new ComputerRefused(HANDED_BACK);
    }
    const giveUp = Date.now() + s.offlineWaitMs;
    for (;;) {
      const now = await mine(call);
      // 认领记的是哪台就只用哪台（中途换了电脑，这次调用不改投，让模型重试拿到新电脑）
      if (!now) throw new ComputerRefused('computer.none');
      if (now.id !== call.envId) throw new ComputerRefused('computer.changed');
      if (!now.server && now.state === 'removed') throw new ComputerRefused('computer.none');
      // 本机代码目录的任务（AC6-7f）：只在这个任务的文件夹里
      const head: ComputerFrameHead = {
        method,
        params: now.task ? { ...params, scope: now.task.scope, sources: now.task.sources } : params,
        claim: { workspaceId: call.workspaceId, ...call.outlet },
      };
      const { userId, ws } = ownerOf(call);
      const state = now.server
        ? await useComputer(
            db,
            { userId, workspaceId: ws, sessionId: call.sessionId },
            now.id,
            new Date(Date.now() + Math.max(s.leaseMs, holdMs + waitMs + ATTEMPT_MS)),
          )
        : now.state;
      if (state === 'online') {
        try {
          const r = await relayFrame(
            computerTarget(call.envId),
            { head: head as unknown as Record<string, unknown>, body: Buffer.alloc(0) },
            AbortSignal.any([call.signal, AbortSignal.timeout(ATTEMPT_MS + waitMs)]),
          );
          const e = r.head.error as { code: string; message: string } | undefined;
          if (e) throw new ComputerRefused(`computer.${e.code} ${e.message}`);
          return r.head.result as T;
        } catch (e) {
          if (e instanceof ComputerRefused || call.signal.aborted) throw e;
          // 断了、没回答：等它重新连上再发
        }
      }
      if (Date.now() >= giveUp)
        throw new ComputerRefused(
          now.runnerOffline
            ? 'computer.runner_offline'
            : state === 'queued'
              ? 'computer.busy'
              : 'computer.offline',
        );
      await sleep(POLL_MS, call.signal);
    }
  }

  const refusing = async (call: AiToolCall, fn: () => Promise<{ text: string }>) => {
    try {
      const r = await fn();
      const owner = ownerOf(call);
      const switched =
        call.envId &&
        (await switchedFromOtherComputer(
          db,
          { userId: owner.userId, workspaceId: owner.ws, sessionId: call.sessionId },
          call.envId,
          call.outlet.callKey,
        ));
      const first = checkedOut.get(call);
      const notes = [
        switched ? SWITCHED_NOTE : undefined,
        first,
        tookOver.has(call) ? TAKEN_NOTE : undefined,
      ].filter(Boolean);
      return notes.length ? { ...r, text: `${notes.join('\n')}\n${r.text}` } : r;
    } catch (e) {
      if (e instanceof ComputerRefused)
        return e.code === HANDED_BACK ? { text: HANDED_BACK } : Refused(e.code);
      throw e;
    }
  };

  /** 输出只留开头和结尾给模型看，中间说明略了多少 */
  const clipper = () => {
    let head = '';
    let tail = '';
    let total = 0;
    return {
      add(s: string) {
        total += s.length;
        if (head.length < HEAD_CHARS) {
          const take = s.slice(0, HEAD_CHARS - head.length);
          head += take;
          s = s.slice(take.length);
        }
        tail = (tail + s).slice(-TAIL_CHARS);
      },
      text() {
        const left = total - head.length - tail.length;
        return left > 0 ? `${head}\n… (${left} characters left out) …\n${tail}` : head + tail;
      },
    };
  };
  const exitLine = (x: NonNullable<ProcessReadResult['exited']>) =>
    x.timed_out
      ? 'Killed: it ran past its time limit.'
      : x.code === null
        ? `Ended by signal ${x.signal ?? 'unknown'}.`
        : `Exit code ${x.code}.`;

  /** 读一个运行的输出，直到结束或到点；一次读不完的接着读 */
  async function follow(call: AiToolCall, runId: string, from: number, untilMs: number) {
    let offset = from;
    const out = clipper();
    for (;;) {
      const left = Math.max(0, untilMs - Date.now());
      const r = await on<ProcessReadResult>(
        call,
        'process.read',
        { call_id: runId, after_offset: offset, wait_ms: Math.min(left, ATTEMPT_MS) },
        Math.min(left, ATTEMPT_MS),
      );
      out.add(r.data);
      offset = r.offset;
      if (r.exited) return { out: out.text(), offset, exited: r.exited };
      if (!r.more && Date.now() >= untilMs) return { out: out.text(), offset, exited: undefined };
    }
  }

  /** 回合停下了：给这一步正等着的命令发结束信号。电脑不在线就算了，命令自己的时限照旧管着 */
  async function end(call: AiToolCall, runId: string): Promise<void> {
    if (!call.envId) return;
    const head: ComputerFrameHead = {
      method: 'process.signal',
      params: { call_id: runId, signal: 'TERM', kill_after_ms: KILL_AFTER_MS },
      claim: { workspaceId: call.workspaceId, ...call.outlet },
    };
    await relayFrame(
      computerTarget(call.envId),
      { head: head as unknown as Record<string, unknown>, body: Buffer.alloc(0) },
      call.signal,
    ).catch(() => {});
  }

  const run = defineAiTool({
    name: 'computer_run',
    version: '1',
    description:
      "Run a shell command on the person's own computer, in its working folder (cwd is relative to it). Waits up to wait_seconds for it to finish and returns its output; if it is still running then, use computer_output with the run_id to read more, or computer_stop. The command is killed after timeout_seconds.",
    parameters: obj({
      command: str({ minLength: 1, maxLength: 8000 }),
      cwd: opt(str({ maxLength: 1000 })),
      wait_seconds: opt(int({ minimum: 0, maximum: 300 })),
      timeout_seconds: opt(int({ minimum: 1, maximum: 7200 })),
    }),
    effect: 'idempotent',
    taints: 'executor_output',
    classify: classify(true),
    env,
    describe: (a) => tr('ai.card.computer_run', { command: a.command.slice(0, 200) }),
    fields: (a) => [{ label: tr('ai.card.f.command'), value: a.command }],
    run: (a, call) =>
      refusing(call, async () => {
        const runId = call.idempotencyKey;
        const timeoutMs = (a.timeout_seconds ?? 600) * 1000;
        await on(
          call,
          'process.start',
          {
            call_id: runId,
            command: a.command,
            ...(a.cwd ? { cwd: a.cwd } : {}),
            timeout_ms: timeoutMs,
          },
          0,
          timeoutMs,
        );
        const r = await follow(call, runId, 0, Date.now() + (a.wait_seconds ?? 120) * 1000);
        const status = r.exited
          ? exitLine(r.exited)
          : `Still running. run_id: ${runId}, read more from offset ${r.offset}.`;
        // 给「做过的事」：跑了哪条、退出码（还在跑、被信号杀掉的为空）
        const exit = r.exited && !r.exited.timed_out ? r.exited.code : null;
        return {
          text: `${status}\n${r.out}`,
          cards: { command: { line: a.command.slice(0, 500), exit_code: exit } },
        };
      }),
    halt: (_a, call) => end(call, call.idempotencyKey),
  });

  const output = defineAiTool({
    name: 'computer_output',
    version: '1',
    description:
      'Read more output of a command started with computer_run, from offset (0: from the start). Waits up to wait_seconds for new output or for it to finish.',
    parameters: obj({
      run_id: str({ minLength: 1, maxLength: 100 }),
      offset: opt(int({ minimum: 0 })),
      wait_seconds: opt(int({ minimum: 0, maximum: 300 })),
    }),
    effect: 'read',
    taints: 'executor_output',
    classify: classify(false),
    env,
    describe: () => tr('ai.card.computer_output'),
    run: (a, call) =>
      refusing(call, async () => {
        const r = await follow(
          call,
          a.run_id,
          a.offset ?? 0,
          Date.now() + (a.wait_seconds ?? 30) * 1000,
        );
        const status = r.exited ? exitLine(r.exited) : `Still running; next offset ${r.offset}.`;
        return { text: `${status}\n${r.out}` };
      }),
    halt: (a, call) => end(call, a.run_id),
  });

  const stop = defineAiTool({
    name: 'computer_stop',
    version: '1',
    description:
      'Stop a command started with computer_run (force: kill at once instead of asking it to end).',
    parameters: obj({ run_id: str({ minLength: 1, maxLength: 100 }), force: opt(bool()) }),
    effect: 'idempotent',
    classify: classify(true),
    env,
    describe: () => tr('ai.card.computer_stop'),
    run: (a, call) =>
      refusing(call, async () => {
        const r = await on<{ sent: boolean }>(call, 'process.signal', {
          call_id: a.run_id,
          signal: a.force ? 'KILL' : 'TERM',
        });
        return { text: r.sent ? 'Stopped.' : 'It was not running.' };
      }),
  });

  const readFile = defineAiTool({
    name: 'computer_read_file',
    version: '2',
    description:
      "Read a file in the working folder of the person's own computer, whole or max_lines lines from line from_line (the first is 1). Returns the whole file's sha256 too, for computer_write_file.",
    parameters: obj({
      path: str({ minLength: 1, maxLength: 1000 }),
      from_line: opt(int({ minimum: 1 })),
      max_lines: opt(int({ minimum: 1 })),
    }),
    effect: 'read',
    taints: 'executor_output',
    classify: classify(false),
    env,
    describe: (a) => tr('ai.card.computer_read', { path: a.path }),
    run: (a, call) =>
      refusing(call, async () => {
        const from = a.from_line ?? 1;
        const r = await on<FsReadResult>(call, 'fs.read', {
          path: a.path,
          from_line: from,
          ...(a.max_lines === undefined ? {} : { max_lines: a.max_lines }),
        });
        const notes = [
          from > 1 || r.last_line < r.lines ? `lines ${from}-${r.last_line} of ${r.lines}` : '',
          r.cut ? `line ${r.last_line} is too long, only its start is given` : '',
          r.last_line < r.lines ? `go on with from_line ${r.last_line + 1}` : '',
        ].filter(Boolean);
        const note = notes.length ? ` (${notes.join('; ')})` : '';
        return { text: `sha256 ${r.sha256}${note}\n${r.content}` };
      }),
  });

  const listFiles = defineAiTool({
    name: 'computer_list_files',
    version: '1',
    description:
      "List a folder in the working folder of the person's own computer ('.' is the working folder).",
    parameters: obj({ path: opt(str({ maxLength: 1000 })) }),
    effect: 'read',
    taints: 'executor_output',
    classify: classify(false),
    env,
    describe: (a) => tr('ai.card.computer_list', { path: a.path ?? '.' }),
    run: (a, call) =>
      refusing(call, async () => {
        const r = await on<{ entries: FsEntry[] }>(call, 'fs.list', { path: a.path ?? '.' });
        const lines = r.entries.map((e) =>
          e.kind === 'dir' ? `${e.name}/` : `${e.name}  ${e.size}`,
        );
        return { text: lines.join('\n') || '(empty)' };
      }),
  });

  const search = defineAiTool({
    name: 'computer_search',
    version: '1',
    description:
      "Search the files in the working folder of the person's own computer for a text (regex: as a regular expression). Skips .git, node_modules and what git ignores (build output); to search an ignored folder, give it as path.",
    parameters: obj({
      pattern: str({ minLength: 1, maxLength: 500 }),
      path: opt(str({ maxLength: 1000 })),
      regex: opt(bool()),
    }),
    effect: 'read',
    taints: 'executor_output',
    classify: classify(false),
    env,
    describe: (a) => tr('ai.card.computer_search', { pattern: a.pattern.slice(0, 100) }),
    run: (a, call) =>
      refusing(call, async () => {
        const r = await on<{ hits: FsSearchHit[]; more: boolean }>(call, 'fs.search', {
          pattern: a.pattern,
          ...(a.path ? { path: a.path } : {}),
          regex: a.regex ?? false,
        });
        const lines = r.hits.map((h) => `${h.path}:${h.line}: ${h.text}`);
        if (r.more) lines.push('(more matches left out; narrow the search)');
        return { text: lines.join('\n') || 'No matches.' };
      }),
  });

  const writeFile = defineAiTool({
    name: 'computer_write_file',
    version: '1',
    description:
      "Write a whole file in the working folder of the person's own computer. Give expected_sha256 (from computer_read_file; empty for a new file) to write only if nobody changed it since.",
    parameters: obj({
      path: str({ minLength: 1, maxLength: 1000 }),
      content: str({ maxLength: COMPUTER_PART_CHARS * 64 }),
      expected_sha256: opt(str({ maxLength: 64 })),
    }),
    effect: 'idempotent',
    classify: classify(true),
    env,
    describe: (a) => tr('ai.card.computer_write', { path: a.path }),
    run: (a, call) =>
      refusing(call, async () => {
        const r = await on<FsWriteResult>(call, 'fs.write', {
          call_id: call.idempotencyKey,
          path: a.path,
          content: a.content,
          ...(a.expected_sha256 !== undefined ? { expected_sha256: a.expected_sha256 } : {}),
        });
        return {
          text: `Written, ${r.size} bytes, sha256 ${r.sha256}.`,
          cards: { change: { path: a.path, added: r.added, removed: r.removed } },
        };
      }),
  });

  const editFile = defineAiTool({
    name: 'computer_edit_file',
    version: '2',
    description:
      "Replace pieces of text in one file in the working folder of the person's own computer; put all changes to that file in one call. Each old must occur exactly once in the file as it is before the call, and they must not overlap. If one does not fit, nothing is changed.",
    parameters: obj({
      path: str({ minLength: 1, maxLength: 1000 }),
      edits: arr(
        obj({ old: str({ minLength: 1, maxLength: 100_000 }), new: str({ maxLength: 100_000 }) }),
        { minItems: 1, maxItems: 50 },
      ),
    }),
    effect: 'idempotent',
    classify: classify(true),
    env,
    describe: (a) => tr('ai.card.computer_edit', { path: a.path }),
    run: (a, call) =>
      refusing(call, async () => {
        const r = await on<FsWriteResult>(call, 'fs.edit', {
          call_id: call.idempotencyKey,
          path: a.path,
          edits: a.edits,
        });
        return {
          text: `Edited, sha256 ${r.sha256}.`,
          cards: { change: { path: a.path, added: r.added, removed: r.removed } },
        };
      }),
  });

  const pageLine = (p: { url: string; title: string }) => `${p.title || '(no title)'} — ${p.url}`;

  const browse = defineAiTool({
    name: 'computer_browser_open',
    version: '1',
    description:
      "Open a web page in the browser on the person's computer (the same browser they can watch and take over). Returns the page's title and status; then use computer_browser_look to read it.",
    parameters: obj({ url: str({ minLength: 1, maxLength: 4000 }) }),
    effect: 'idempotent',
    taints: 'web',
    classify: browserClass,
    env,
    describe: (a) => tr('ai.card.computer_browse', { url: a.url.slice(0, 200) }),
    run: (a, call) =>
      refusing(call, async () => {
        const r = await on<BrowserPage>(call, 'browser.open', {
          call_id: call.idempotencyKey,
          url: a.url,
        });
        return { text: `${pageLine(r)}\nStatus ${r.status || 'unknown'}.` };
      }),
  });

  const look = defineAiTool({
    name: 'computer_browser_look',
    version: '1',
    description:
      "Read the page open in the browser on the person's computer, as an accessibility snapshot. Elements carry refs like [ref=e12] for computer_browser_act.",
    parameters: obj({}),
    effect: 'read',
    taints: 'web',
    classify: browserClass,
    env,
    describe: () => tr('ai.card.computer_look'),
    run: (_a, call) =>
      refusing(call, async () => {
        const r = await on<BrowserSnapshotResult>(call, 'browser.snapshot', {});
        const more = r.truncated ? '\n(the rest of the page left out)' : '';
        return { text: `${pageLine(r)}\n${r.snapshot}${more}` };
      }),
  });

  const act = defineAiTool({
    name: 'computer_browser_act',
    version: '1',
    description:
      "Act on an element of the page open in the browser on the person's computer, by its ref from computer_browser_look: click it, fill it with value, select value in it, or press a key (value: Enter, Tab…) in it.",
    parameters: obj({
      ref: str({ minLength: 1, maxLength: 40 }),
      action: oneOf(BROWSER_ACTIONS),
      value: opt(str({ maxLength: 4000 })),
    }),
    effect: 'idempotent',
    taints: 'web',
    classify: browserClass,
    env,
    describe: (a) => tr('ai.card.computer_act', { ref: a.ref }),
    run: (a, call) =>
      refusing(call, async () => {
        const r = await on<BrowserActResult>(call, 'browser.act', {
          call_id: call.idempotencyKey,
          ref: a.ref,
          action: a.action,
          ...(a.value !== undefined ? { value: a.value } : {}),
        });
        if (r.missing)
          return { text: `No element ${a.ref} on the page any more. Look at it again.` };
        return { text: `Done. Now on ${pageLine(r)}.` };
      }),
  });

  const handInEnv = async (who: AiToolWho) => {
    const c = vault && who.userId ? await mine(who) : null;
    return c?.task ? c.id : null;
  };
  async function handIn(call: AiToolCall, taskId: string): Promise<string[]> {
    if (!vault) return [];
    const c = await mine(call);
    if (!c?.task || c.id !== call.envId) return [];
    const { userId, ws } = ownerOf(call);
    const g = await vault.taskGit(ws, userId, taskId);
    if (!g) return [];
    const refused: string[] = [];
    for (const r of g.repos) {
      if (!('local_path' in r)) continue;
      const policy = await withWorkspaceTx(db, { userId, workspaceId: ws }, (tx) =>
        folderPushPolicy(tx, taskId, r.repo_id),
      );
      if (!policy) continue;
      const out = await send<GitPushResult>(call, 'git.push', {
        call_id: `hand-in:${call.idempotencyKey}:${r.repo_id}`,
        from: holdingOf(g, r.repo_id),
        to: r.local_path,
        branch: g.branch,
        policy: { branches: policy.branches, ci_paths: policy.ci_paths },
      });
      if (!out.update) continue;
      const update = out.update;
      await withWorkspaceTx(db, { userId, workspaceId: ws }, (tx, ctx) =>
        recordFolderPush(tx, ctx, {
          taskId,
          repoId: r.repo_id,
          update,
          ...(out.refused ? { refused: out.refused } : {}),
        }),
      );
      if (out.refused)
        refused.push(
          `${r.path}: ${PUSH_REFUSED[out.refused.reason]}${out.refused.paths ? ` (${out.refused.paths.join(', ')})` : ''}`,
        );
    }
    return refused;
  }

  return {
    tools: [run, output, stop, readFile, listFiles, search, writeFile, editFile, browse, look, act],
    handIn: { env: handInEnv, run: handIn },
  };
}

/** 推回目录被拒时告诉模型的话（和 Git 代理回 git 的一样意思） */
const PUSH_REFUSED: Record<NonNullable<GitPushResult['refused']>['reason'], string> = {
  tag: 'tags are not pushed from here',
  not_task_branch: "only this task's own branch can be pushed",
  delete: 'branches are not deleted from here',
  force: 'the branch can only move forward (no force push)',
  ci_path: 'CI files are changed by a person, not by the AI',
};
