// The executor's main loop (docs/06 §2.12, §5.3a, §5.8): heartbeat → renew held leases, take new
// steps for free slots → run each step → write back with lease token and fence. A write-back may hand
// over the flow's next sandbox step, which runs in the same slot (a segment stays on one runner and
// its workspace); when the segment ends, onSegmentEnd lets the executor drop the workspace. When the
// server says its keys are past their age it replaces them between steps (rotateKeys). A lease
// reported lost aborts its step (its containers are killed); a refused write-back is dropped —
// another runner owns that step now.
import type {
  RunnerHost,
  StepAssignment,
  StepLogSection,
  SupplementAck,
  RunnerPluginSpec,
} from '@cloudcraft/core-protocol';
import { RunnerApiError, type RunnerCredentials, type RunnerTransport } from './transport.ts';
import { PushRefused } from '../steps/git.ts';

export interface StepResult {
  /** asked: an AI step stopped with a question for people (output.question) */
  outcome: 'done' | 'failed' | 'asked';
  output: Record<string, unknown>;
  error?: string;
  /** failed because it could not be run, not because of what it found (06 §5.8) */
  retryable?: boolean;
  /** what the step printed, for people to read (06 §6.2); sent as a file, not with the result */
  log?: StepLogSection[];
}

/** What a running step exchanges with people through the heartbeat (06 §5.5). */
export interface StepIo {
  /** told of each note to the step, again and again until it is reported read */
  onSupplement(fn: (s: { id: string; text: string }) => void): void;
  ackSupplement(a: SupplementAck): void;
  /** the milestone the AI is at now, for the ticket's progress bar (06 §5.1) */
  reachMilestone(milestone: string): void;
}

export type StepHandler = (
  step: StepAssignment,
  signal: AbortSignal,
  io?: StepIo,
) => Promise<StepResult>;

/** One running step: what the heartbeat and the write-back need of it. */
class Running {
  readonly step: StepAssignment;
  readonly abort: AbortController;
  /** the latest about each note; all of it goes with the write-back */
  readonly acks = new Map<string, SupplementAck>();
  /** not yet told with a heartbeat */
  readonly fresh = new Set<string>();
  milestone: string | null = null;
  milestoneTold: string | null = null;
  #listener: ((s: { id: string; text: string }) => void) | null = null;
  readonly io: StepIo = {
    onSupplement: (fn) => {
      this.#listener = fn;
    },
    ackSupplement: (a) => {
      // an answer is not taken back by "read"
      const had = this.acks.get(a.id)?.status;
      if (a.status === 'read' && had && had !== 'read') return;
      this.acks.set(a.id, a);
      this.fresh.add(a.id);
    },
    reachMilestone: (m) => {
      this.milestone = m;
    },
  };

  constructor(step: StepAssignment, abort: AbortController) {
    this.step = step;
    this.abort = abort;
  }

  /** nobody listens yet (it is preparing) or takes notes: it comes again until it is read */
  receive(s: { id: string; text: string }) {
    this.#listener?.(s);
  }
}

export interface RunnerLoop {
  /** resolves when the loop stopped and running steps settled */
  stop(): Promise<void>;
}

export function startRunnerLoop(o: {
  transport: RunnerTransport;
  creds: RunnerCredentials;
  slots: number;
  /** picks the handler for a step (by node kind and config); null fails the step */
  handlerFor: (step: StepAssignment) => StepHandler | null;
  /** sends a step's log under its lease; losing it never fails the step */
  uploadLog?: (step: StepAssignment, log: StepLogSection[]) => Promise<void>;
  /** the flow's segment left this runner (finished, failed over, or the lease was lost) */
  onSegmentEnd?: (step: StepAssignment) => void;
  /** true while no new round should be taken (memory above the pause line, 06 §5.3a) */
  paused?: () => boolean;
  /** how the machine is doing, sent with each heartbeat (设置 → 执行器) */
  host?: () => RunnerHost;
  /** replaces the runner's secret and keys; called when the server asks and nothing is running */
  rotateKeys?: () => Promise<void>;
  /** the plugin services the server wants running here, with each heartbeat's answer (M3t) */
  onPlugins?: (plugins: RunnerPluginSpec[]) => void;
  log?: (msg: string) => void;
}): RunnerLoop {
  const log = o.log ?? (() => {});
  const active = new Map<string, Running>();
  /** running segments by their abort controller; a segment's entry in `active` moves step to step */
  const segments = new Map<AbortController, Promise<void>>();
  let stopped = false;
  /** last drain_mode the server reported, to log only the changes */
  let draining = false;
  let idleLogged = false;
  let pausedLogged = false;
  let timer: NodeJS.Timeout | undefined;
  let ticking: Promise<void> = Promise.resolve();

  /** Runs one step and writes it back; returns the next step of the segment, if one was handed over. */
  async function runOne(running: Running) {
    const { step, abort } = running;
    const handler = o.handlerFor(step);
    let result: StepResult;
    try {
      result = handler
        ? await handler(step, abort.signal, running.io)
        : { outcome: 'failed', output: {}, error: `no handler for ${step.node_kind}` };
    } catch (e) {
      result = {
        outcome: 'failed',
        output: {},
        error: (e as Error).message.slice(0, 4000),
        retryable: !(e instanceof PushRefused),
      };
    }
    if (abort.signal.aborted) return null;
    const { log: stepLog, ...written } = result;
    if (stepLog?.length)
      await o
        .uploadLog?.(step, stepLog)
        .catch((e: Error) => log(`step ${step.node_key} log not sent: ${e.message}`));
    try {
      const r = await o.transport.completeRoundStep(o.creds, {
        work_item_id: step.work_item_id,
        lease_token: step.lease_token,
        fence: step.fence,
        ...written,
        take_next: !stopped,
        ...(running.acks.size ? { supplements: [...running.acks.values()] } : {}),
        ...(running.milestone ? { milestone: running.milestone } : {}),
      });
      log(`step ${step.node_key}#${step.attempt_no} ${result.outcome}`);
      return r.next ?? null;
    } catch (e) {
      if (e instanceof RunnerApiError && e.code === 'runner.lease_lost')
        log(`step ${step.node_key}#${step.attempt_no} result refused: lease lost`);
      else
        log(`step ${step.node_key}#${step.attempt_no} write-back failed: ${(e as Error).message}`);
      return null;
    }
  }

  /** A slot works through a segment: the first step, then each step the write-back hands over. */
  async function run(first: Running) {
    let running: Running | null = first;
    let last = first;
    while (running) {
      last = running;
      const step: StepAssignment | null = await runOne(running);
      const next: Running | null = step && new Running(step, first.abort);
      // the slot passes to the next step before the finished one leaves (no free slot in between)
      if (next) {
        const s = next.step;
        log(`continuing with ${s.node_key}#${s.attempt_no} (fence ${s.fence})`);
        active.set(s.work_item_id, next);
      }
      active.delete(running.step.work_item_id);
      running = next;
    }
    o.onSegmentEnd?.(last.step);
  }

  async function tick(): Promise<number> {
    const paused = o.paused?.() === true;
    if (paused !== pausedLogged)
      log(paused ? 'memory above the pause line: taking no new steps' : 'memory fine again');
    pausedLogged = paused;
    const told = [...active.values()].flatMap((a) =>
      [...a.fresh].map((id) => ({ running: a, ack: a.acks.get(id)! })),
    );
    const reached = [...active.values()].flatMap((a) =>
      a.milestone && a.milestone !== a.milestoneTold
        ? [{ running: a, milestone: a.milestone }]
        : [],
    );
    const r = await o.transport.heartbeatAndPoll(o.creds, {
      free_slots: stopped || paused ? 0 : Math.max(0, o.slots - active.size),
      leases: [...active.values()].map((a) => ({
        work_item_id: a.step.work_item_id,
        lease_token: a.step.lease_token,
      })),
      ...(o.host ? { host: o.host() } : {}),
      ...(told.length
        ? {
            supplements: told.map((t) => ({
              work_item_id: t.running.step.work_item_id,
              ...t.ack,
            })),
          }
        : {}),
      ...(reached.length
        ? {
            progress: reached.map((x) => ({
              work_item_id: x.running.step.work_item_id,
              milestone: x.milestone,
            })),
          }
        : {}),
    });
    for (const x of reached) x.running.milestoneTold = x.milestone;
    if (r.plugins) o.onPlugins?.(r.plugins);
    for (const t of told)
      if (t.running.acks.get(t.ack.id) === t.ack) t.running.fresh.delete(t.ack.id);
    for (const s of r.supplements ?? [])
      active.get(s.work_item_id)?.receive({ id: s.id, text: s.text });
    for (const id of r.lost) {
      const a = active.get(id);
      if (!a) continue;
      log(`lease lost for ${a.step.node_key}#${a.step.attempt_no}, stopping it`);
      a.abort.abort();
      active.delete(id);
      segments.delete(a.abort); // stopping does not wait for work that is no longer ours
    }
    for (const step of r.assigned) {
      log(`took ${step.node_key}#${step.attempt_no} (fence ${step.fence})`);
      const abort = new AbortController();
      const running = new Running(step, abort);
      active.set(step.work_item_id, running);
      segments.set(
        abort,
        run(running).finally(() => segments.delete(abort)),
      );
    }
    // an admin drained this runner (06 §13.5): the server hands out nothing; say when it is safe to restart
    const nowDraining = r.drain_mode === true;
    if (nowDraining !== draining)
      log(
        nowDraining ? 'drain mode on: taking no new steps' : 'drain mode off: taking steps again',
      );
    // keys past their age: the server hands out nothing until they are replaced (06 §2.10)
    if (r.rotate_keys && segments.size === 0 && !stopped && o.rotateKeys)
      await o.rotateKeys().then(
        () => log('keys replaced'),
        (e: Error) => log(`keys not replaced: ${e.message}`),
      );
    const idle = nowDraining && segments.size === 0;
    if (idle && !idleLogged) log('drained: nothing running, safe to restart');
    idleLogged = idle;
    draining = nowDraining;
    return r.poll_ms;
  }

  // after stop() keep heartbeating (with no free slots) until running steps finish: drain mode
  const schedule = (ms: number) => {
    if (!stopped || segments.size > 0) timer = setTimeout(loop, ms);
  };
  function loop() {
    ticking = tick().then(schedule, (e: unknown) => {
      log(`heartbeat failed: ${(e as Error).message}`);
      schedule(5000);
    });
  }
  loop();

  return {
    async stop() {
      stopped = true;
      await Promise.all([...segments.values()]);
      clearTimeout(timer);
      await ticking;
    },
  };
}
