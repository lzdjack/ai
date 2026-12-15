// AI 同事用电脑（docs/06 §16.2 D4、D10，§16.8，AC5-1、AC5-2）：在电脑的工作目录里跑命令、读写文件。任务会话用
// 任务的工作区；其余先用成员自己登记的电脑，没有就用个人电脑（服务端电脑，要用时排队、叫醒，用一次占一次）。命令经执行器网关下发，网关只给认领在这台电脑上、令牌还有效的调用转；会改东西的都带调用
// 编号（幂等键），断线重连、换 worker 重来都不会做第二次。
// 档位按电脑的隔离程度定：成员电脑的隔离工作区里跑和写是「工作区内」、要「本机隔离运行」开着；直接在本机是
// 「超出工作区」、要「本机直接改」开着；服务端电脑是「工作区内」、要「用电脑」开着。读也要开关开着：关了 AI 就碰
// 不到这台电脑。
import {
  COMPUTER_PART_CHARS,
  type ComputerMethod,
  type FsReadResult,
  type FsSearchHit,
  type FsEntry,
  type FsWriteResult,
  type ProcessReadResult,
} from '@cloudcraft/core-protocol';
import { bool, int, obj, opt, str } from '@cloudcraft/durable-session';
import type { Db } from '../db/client.ts';
import {
  computerFor,
  computerTarget,
  useComputer,
  type ComputerFrameHead,
  type ServerComputers,
} from '../service/computer-service.ts';
import { tr } from '../service/i18n.ts';
import { relayFrame } from '../service/runner-relay.ts';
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

/** 一次命令的回答最多等多久（读输出时再加上它要等的时长） */
const ATTEMPT_MS = 30_000;
/** 离线时隔多久看一眼回来没有 */
const POLL_MS = 2_000;
/** 给模型看的输出：开头留多少、结尾留多少 */
const HEAD_CHARS = 8_000;
const TAIL_CHARS = 24_000;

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

export function computerTools(db: Db, s: ComputerToolSettings = COMPUTER_TOOL_DEFAULTS): AiTool[] {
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
      return {
        tier: !changes ? 'read' : direct ? 'beyond' : 'workspace',
        capability: direct ? 'local_direct' : 'local_run',
      };
    };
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
    const head: ComputerFrameHead = {
      method,
      params,
      claim: { workspaceId: call.workspaceId, ...call.outlet },
    };
    const giveUp = Date.now() + s.offlineWaitMs;
    for (;;) {
      const now = await mine(call);
      // 认领记的是哪台就只用哪台（中途换了电脑，这次调用不改投）
      if (!now || now.id !== call.envId || (!now.server && now.state === 'removed'))
        throw new ComputerRefused('computer.none');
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
        throw new ComputerRefused(state === 'queued' ? 'computer.busy' : 'computer.offline');
      await sleep(POLL_MS, call.signal);
    }
  }

  const refusing = async (fn: () => Promise<{ text: string }>) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ComputerRefused) return Refused(e.code);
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
      refusing(async () => {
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
        return { text: `${status}\n${r.out}` };
      }),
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
      refusing(async () => {
        const r = await follow(
          call,
          a.run_id,
          a.offset ?? 0,
          Date.now() + (a.wait_seconds ?? 30) * 1000,
        );
        const status = r.exited ? exitLine(r.exited) : `Still running; next offset ${r.offset}.`;
        return { text: `${status}\n${r.out}` };
      }),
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
      refusing(async () => {
        const r = await on<{ sent: boolean }>(call, 'process.signal', {
          call_id: a.run_id,
          signal: a.force ? 'KILL' : 'TERM',
        });
        return { text: r.sent ? 'Stopped.' : 'It was not running.' };
      }),
  });

  const readFile = defineAiTool({
    name: 'computer_read_file',
    version: '1',
    description:
      "Read a file in the working folder of the person's own computer. Returns its sha256 too, for computer_write_file.",
    parameters: obj({ path: str({ minLength: 1, maxLength: 1000 }) }),
    effect: 'read',
    taints: 'executor_output',
    classify: classify(false),
    env,
    describe: (a) => tr('ai.card.computer_read', { path: a.path }),
    run: (a, call) =>
      refusing(async () => {
        const r = await on<FsReadResult>(call, 'fs.read', { path: a.path });
        const note = r.truncated ? ` (only the first part of ${r.size} bytes)` : '';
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
      refusing(async () => {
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
      "Search the files in the working folder of the person's own computer for a text (regex: as a regular expression). Skips .git and node_modules.",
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
      refusing(async () => {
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
      refusing(async () => {
        const r = await on<FsWriteResult>(call, 'fs.write', {
          call_id: call.idempotencyKey,
          path: a.path,
          content: a.content,
          ...(a.expected_sha256 !== undefined ? { expected_sha256: a.expected_sha256 } : {}),
        });
        return { text: `Written, ${r.size} bytes, sha256 ${r.sha256}.` };
      }),
  });

  const editFile = defineAiTool({
    name: 'computer_edit_file',
    version: '1',
    description:
      "Replace a piece of text in a file in the working folder of the person's own computer. old must occur exactly once in the file.",
    parameters: obj({
      path: str({ minLength: 1, maxLength: 1000 }),
      old: str({ minLength: 1, maxLength: 100_000 }),
      new: str({ maxLength: 100_000 }),
    }),
    effect: 'idempotent',
    classify: classify(true),
    env,
    describe: (a) => tr('ai.card.computer_edit', { path: a.path }),
    run: (a, call) =>
      refusing(async () => {
        const r = await on<FsWriteResult>(call, 'fs.edit', {
          call_id: call.idempotencyKey,
          path: a.path,
          old: a.old,
          new: a.new,
        });
        return { text: `Edited, sha256 ${r.sha256}.` };
      }),
  });

  return [run, output, stop, readFile, listFiles, search, writeFile, editFile];
}
