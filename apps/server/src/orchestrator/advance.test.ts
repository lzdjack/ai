import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ASKED,
  INTERRUPTED,
  type RepoSpec,
  PLAN_SCHEMA_VERSION,
  advance,
  isActive,
  type Command,
  type FlowView,
  type NodeRunView,
  type Plan,
  type Signal,
} from './advance.ts';

const repo = (id: string): RepoSpec => ({
  id,
  name: id,
  clone_url: `http://git.test/${id}.git`,
  ref: 'main',
  build_command: 'pnpm build',
});

/** Applies commands in memory exactly as flow.ts does in the database. */
function apply(flow: FlowView, commands: Command[], nextId: () => string): FlowView {
  const runs = flow.nodeRuns.map((r) => ({ ...r }));
  let status = flow.status;
  for (const c of commands) {
    if (c.type === 'open_node')
      runs.push({
        id: nextId(),
        nodeKey: c.nodeKey,
        attemptNo: c.attemptNo,
        repoId: c.repoId,
        status: c.status,
        autoRetryNo: c.autoRetryNo,
        autoReturnNo: c.autoReturnNo,
      });
    if (c.type === 'close_node') {
      const r = runs.find((x) => x.id === c.nodeRunId)!;
      r.status = c.status;
      r.error = c.error ?? null;
    }
    if (c.type === 'finish_flow') status = c.status;
  }
  return { ...flow, status, nodeRuns: runs };
}

const planArb = fc
  .record({
    nodes: fc.array(
      fc.record({
        kind: fc.constantFrom('auto' as const, 'human' as const),
        perRepo: fc.boolean(),
        partial: fc.boolean(),
        onFail: fc.option(fc.record({ back: fc.nat(5), max: fc.integer({ min: 1, max: 3 }) })),
        hold: fc.boolean(),
        skip: fc.constantFrom(null, null, 'skipped' as const, 'skipped_inherited' as const),
        step: fc.constantFrom(null, 'host_prepare', 'ai_agent', 'deterministic_verify'),
        retry: fc.option(fc.integer({ min: 0, max: 3 })),
      }),
      { minLength: 1, maxLength: 5 },
    ),
    repos: fc.integer({ min: 1, max: 3 }),
  })
  .map(({ nodes, repos }): Plan => ({
    plan_schema_version: PLAN_SCHEMA_VERSION,
    repos: Array.from({ length: repos }, (_, i) => repo(`repo${i}`)),
    nodes: nodes.map((n, i) => ({
      key: `n${i}`,
      kind: n.kind,
      ...(n.perRepo ? { per_repo: true } : {}),
      ...(n.partial ? { join: 'allow_partial_continue' as const } : {}),
      ...(n.hold ? { hold_on_fail: true } : {}),
      ...(n.step ? { node_kind: n.step } : {}),
      ...(n.retry !== null ? { auto_retry: n.retry } : {}),
      ...(n.skip ? { skip: { status: n.skip, reason: 'run_when' } } : {}),
      // on_fail may only point back (or to itself): only rework edges form cycles
      ...(n.onFail
        ? { on_fail: { rework_to: `n${n.onFail.back % (i + 1)}`, max_returns: n.onFail.max } }
        : {}),
    })),
  }));

/** Finish signals mostly hit an active run (progress), sometimes any run (late / duplicate). */
const stepArb = fc.oneof(
  { weight: 1, arbitrary: fc.constant({ type: 'start' as const }) },
  { weight: 1, arbitrary: fc.constant({ type: 'cancel' as const }) },
  { weight: 1, arbitrary: fc.constant({ type: 'hold' as const }) },
  {
    weight: 2,
    arbitrary: fc.record({ type: fc.constant('rework' as const), node: fc.nat(6) }),
  },
  {
    weight: 10,
    arbitrary: fc.record({
      type: fc.constant('finish' as const),
      pick: fc.nat(20),
      anyRun: fc.boolean(),
      outcome: fc.constantFrom(
        'done' as const,
        'done' as const,
        'failed' as const,
        'interrupted' as const,
        'asked' as const,
      ),
      retryable: fc.boolean(),
      workspaceLost: fc.boolean(),
      rejected: fc.boolean(),
    }),
  },
);

type Step = typeof stepArb extends fc.Arbitrary<infer S> ? S : never;

function toSignal(step: Step, flow: FlowView): Signal {
  if (step.type === 'start' || step.type === 'cancel' || step.type === 'hold') return step;
  if (step.type === 'rework') return { type: 'rework', toNodeKey: `n${step.node}` };
  const pool = step.anyRun ? flow.nodeRuns : flow.nodeRuns.filter(isActive);
  const run = pool[step.pick % Math.max(pool.length, 1)];
  return {
    type: 'node_finished',
    nodeRunId: run?.id ?? 'bogus',
    outcome: step.outcome,
    retryable: step.retryable,
    workspaceLost: step.workspaceLost,
  };
}

/** What a write-back puts on its run before it signals: that it turned the work down. */
const written = (flow: FlowView, nodeRunId: string, rejected: boolean): FlowView => ({
  ...flow,
  nodeRuns: flow.nodeRuns.map((r) => (r.id === nodeRunId && isActive(r) ? { ...r, rejected } : r)),
});

const group = (r: NodeRunView) => `${r.nodeKey}#${r.attemptNo}`;

describe('advance() 推进函数', () => {
  it('任意计划（扇出、自动打回）、任意信号序列（含打回、执行中断、迟到信号）下不变式都成立', () => {
    fc.assert(
      fc.property(planArb, fc.array(stepArb, { maxLength: 40 }), (plan, steps) => {
        let n = 0;
        const nextId = () => `r${++n}`;
        let flow: FlowView = { status: 'running', plan, nodeRuns: [] };
        let onHold = false;
        /** automatic retries per node since a person or on_fail last sent the flow on */
        const retries = new Map<string, number>();
        /** times on_fail sent the flow back since a person last sent it on */
        let returns = 0;
        for (const step of steps) {
          const signal = toSignal(step, flow);
          if (signal.type === 'node_finished' && step.type === 'finish')
            flow = written(flow, signal.nodeRunId, step.rejected && step.outcome === 'failed');
          const commands = advance(flow, signal);
          // an automatic retry: a failed run opens a step again with one more on its count
          const failing =
            signal.type === 'node_finished' && signal.outcome === 'failed'
              ? flow.nodeRuns.find((r) => r.id === signal.nodeRunId)
              : undefined;
          const failingNode = plan.nodes.find((x) => x.key === failing?.nodeKey);
          const next = commands.find((c) => c.type === 'open_node');
          const autoRetry =
            failing && next && next.autoRetryNo > failing.autoRetryNo ? failingNode! : undefined;
          // …or the step goes on without the repo that failed, as its join allows
          const order = (key?: string) => plan.nodes.findIndex((x) => x.key === key);
          const wentOn =
            !!failing &&
            !!next &&
            failingNode!.join === 'allow_partial_continue' &&
            flow.nodeRuns.some((r) => group(r) === group(failing) && r.status === 'done') &&
            order(next.nodeKey) > order(failing.nodeKey);
          const sentBack = !!failing && !!next && !autoRetry && !wentOn;
          const terminalBefore = flow.status !== 'running';
          flow = apply(flow, commands, nextId);

          // finished flows ignore every signal
          if (terminalBefore) expect(commands).toEqual([]);
          // hold stops what runs and opens nothing; only a rework goes on from there
          if (signal.type === 'hold' && !terminalBefore) {
            expect(flow.status).toBe('running');
            expect(flow.nodeRuns.filter(isActive)).toEqual([]);
            expect(commands.every((c) => c.type === 'close_node')).toBe(true);
            onHold = flow.nodeRuns.length > 0;
          }
          if (commands.some((c) => c.type === 'open_node')) {
            if (onHold) expect(signal.type).toBe('rework');
            onHold = false;
          }
          // only one node attempt is active at a time, with one run per repo at most
          const active = flow.nodeRuns.filter(isActive);
          expect(new Set(active.map(group)).size).toBeLessThanOrEqual(1);
          expect(active.length).toBeLessThanOrEqual(plan.repos!.length);
          if (flow.status !== 'running') expect(active).toEqual([]);
          // attempts per node and repo are 1..n without gaps or duplicates
          const attempts = new Map<string, number[]>();
          for (const r of flow.nodeRuns) {
            const k = `${r.nodeKey}@${r.repoId}`;
            attempts.set(k, [...(attempts.get(k) ?? []), r.attemptNo]);
          }
          for (const a of attempts.values()) expect(a).toEqual(a.map((_, i) => i + 1));
          // every opened auto run got exactly one work item; a skipped one is closed, with none
          for (const c of commands.filter((c) => c.type === 'open_node'))
            expect(
              commands.filter(
                (w) =>
                  w.type === 'enqueue_work' &&
                  w.nodeKey === c.nodeKey &&
                  w.attemptNo === c.attemptNo &&
                  w.repoId === c.repoId,
              ),
            ).toHaveLength(c.nodeKind === 'auto' && !c.skip ? 1 : 0);
          // a step is never run again by itself more often than it may be, however the flow got there
          if (autoRetry) {
            expect(signal).toMatchObject({ retryable: true });
            const used = (retries.get(autoRetry.key) ?? 0) + 1;
            retries.set(autoRetry.key, used);
            expect(used).toBeLessThanOrEqual(autoRetry.auto_retry ?? 0);
          } else if (signal.type === 'rework' || sentBack) retries.clear();
          // only a step that turned the work down sends it back by itself, at most max_returns times
          if (signal.type === 'rework' && commands.length) returns = 0;
          else if (sentBack) {
            const joined = flow.nodeRuns.filter((r) => group(r) === group(failing));
            expect(joined.every((r) => r.status !== 'failed' || r.rejected)).toBe(true);
            expect(++returns).toBeLessThanOrEqual(failingNode!.on_fail!.max_returns);
          }
          // a skipped node is passed over unless the flow is sent back to it, by a person or by
          // the failing node's on_fail (an inherited AI step runs again when the check fails)
          const routedTo =
            signal.type === 'rework'
              ? signal.toNodeKey
              : signal.type === 'node_finished'
                ? plan.nodes.find(
                    (x) => x.key === flow.nodeRuns.find((r) => r.id === signal.nodeRunId)?.nodeKey,
                  )?.on_fail?.rework_to
                : undefined;
          // …or by an automatic retry, to a step that can run
          for (const c of commands)
            if (c.type === 'open_node' && plan.nodes.find((x) => x.key === c.nodeKey)?.skip)
              expect(!!c.skip || routedTo === c.nodeKey || !!autoRetry).toBe(true);
          // an interruption or a question never routes on by itself: a person decides
          if (
            signal.type === 'node_finished' &&
            (signal.outcome === 'interrupted' || signal.outcome === 'asked')
          )
            expect(commands.filter((c) => c.type !== 'close_node')).toEqual([]);
          // never stuck: a running, started flow has an active run, or waits for a person after a
          // takeover, an interruption or a failed hold_on_fail node
          const held = (r: NodeRunView) =>
            r.status === 'failed' && !!plan.nodes.find((x) => x.key === r.nodeKey)?.hold_on_fail;
          if (
            flow.status === 'running' &&
            flow.nodeRuns.length > 0 &&
            active.length === 0 &&
            !onHold
          )
            expect(
              flow.nodeRuns.some((r) => r.error === INTERRUPTED || r.error === ASKED || held(r)),
            ).toBe(true);
          // a failed hold_on_fail node never ends the flow
          if (
            signal.type === 'node_finished' &&
            signal.outcome === 'failed' &&
            commands.some((c) => c.type === 'finish_flow' && c.status === 'failed')
          ) {
            const run = flow.nodeRuns.find((r) => r.id === signal.nodeRunId)!;
            expect(plan.nodes.find((x) => x.key === run.nodeKey)?.hold_on_fail).toBeFalsy();
          }
          // done means the last node's latest attempt joined successfully (or was passed over)
          if (flow.status === 'done') {
            const last = plan.nodes.at(-1)!;
            const runs = flow.nodeRuns.filter((r) => r.nodeKey === last.key);
            const latest = runs.filter(
              (r) => r.attemptNo === Math.max(...runs.map((x) => x.attemptNo)),
            );
            const ok = latest.filter(
              (r) => r.status === 'done' || r.status.startsWith('skipped'),
            ).length;
            expect(ok === latest.length || (last.join === 'allow_partial_continue' && ok > 0)).toBe(
              true,
            );
          }
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('重复或过期的完成信号不产生任何命令', () => {
    const plan: Plan = {
      plan_schema_version: PLAN_SCHEMA_VERSION,
      nodes: [
        { key: 'fix', kind: 'auto' },
        { key: 'review', kind: 'human' },
      ],
    };
    let flow: FlowView = { status: 'running', plan, nodeRuns: [] };
    flow = apply(flow, advance(flow, { type: 'start' }), () => 'r1');
    const done: Signal = { type: 'node_finished', nodeRunId: 'r1', outcome: 'done' };
    flow = apply(flow, advance(flow, done), () => 'r2');
    expect(advance(flow, done)).toEqual([]);
    expect(advance(flow, { type: 'start' })).toEqual([]);
    expect(flow.nodeRuns.map((r) => [r.nodeKey, r.status])).toEqual([
      ['fix', 'done'],
      ['review', 'waiting_human'],
    ]);
  });

  it('三仓扇出一仓失败：等齐再判定，按 on_fail 回到中间节点重开，上一轮的迟到信号无效', () => {
    const plan: Plan = {
      plan_schema_version: PLAN_SCHEMA_VERSION,
      repos: ['a', 'b', 'c'].map(repo),
      nodes: [
        { key: 'prepare', kind: 'auto' },
        { key: 'fix', kind: 'auto' },
        {
          key: 'build',
          kind: 'auto',
          per_repo: true,
          on_fail: { rework_to: 'fix', max_returns: 1 },
        },
        { key: 'review', kind: 'human' },
      ],
    };
    let n = 0;
    const nextId = () => `r${++n}`;
    const step = (s: Signal) => (flow = apply(flow, advance(flow, s), nextId));
    const finish = (
      key: string,
      attempt: number,
      repo: string | null,
      outcome: 'done' | 'failed',
    ) => {
      const r = flow.nodeRuns.find(
        (x) => x.nodeKey === key && x.attemptNo === attempt && x.repoId === repo,
      )!;
      flow = written(flow, r.id, outcome === 'failed');
      step({ type: 'node_finished', nodeRunId: r.id, outcome });
      return r.id;
    };
    let flow: FlowView = { status: 'running', plan, nodeRuns: [] };
    step({ type: 'start' });
    finish('prepare', 1, null, 'done');
    finish('fix', 1, null, 'done');
    finish('build', 1, 'b', 'failed');
    finish('build', 1, 'a', 'done');
    // c still running: nothing decided yet
    expect(flow.nodeRuns.filter(isActive).map((r) => r.repoId)).toEqual(['c']);
    const lateC = finish('build', 1, 'c', 'done');
    // all joined, one failed: back to fix, attempt 2
    expect(flow.nodeRuns.filter(isActive).map((r) => [r.nodeKey, r.attemptNo])).toEqual([
      ['fix', 2],
    ]);
    expect(advance(flow, { type: 'node_finished', nodeRunId: lateC, outcome: 'failed' })).toEqual(
      [],
    );
    finish('fix', 2, null, 'done');
    for (const repo of ['a', 'b', 'c']) finish('build', 2, repo, 'done');
    expect(flow.nodeRuns.filter(isActive).map((r) => r.nodeKey)).toEqual(['review']);
  });

  it('跳过的步骤：沿用上一轮的直接记成已跳过、往下走；打回到它时照常重跑', () => {
    const plan: Plan = {
      plan_schema_version: PLAN_SCHEMA_VERSION,
      nodes: [
        { key: 'prepare', kind: 'auto' },
        {
          key: 'fix',
          kind: 'auto',
          skip: { status: 'skipped_inherited', reason: 'round:1', from_node_run_id: 'old' },
        },
        { key: 'lint', kind: 'auto', skip: { status: 'skipped', reason: 'run_when' } },
        { key: 'verify', kind: 'auto', on_fail: { rework_to: 'fix', max_returns: 1 } },
        { key: 'review', kind: 'human' },
      ],
    };
    let n = 0;
    let flow: FlowView = { status: 'running', plan, nodeRuns: [] };
    const step = (s: Signal) => {
      const c = advance(flow, s);
      flow = apply(flow, c, () => `r${++n}`);
      return c;
    };
    const latest = () => flow.nodeRuns.map((r) => [r.nodeKey, r.attemptNo, r.status]);
    step({ type: 'start' });
    const finish = (key: string, outcome: 'done' | 'failed') => {
      const nodeRunId = flow.nodeRuns.filter((r) => r.nodeKey === key && isActive(r)).at(-1)!.id;
      flow = written(flow, nodeRunId, outcome === 'failed');
      return step({ type: 'node_finished', nodeRunId, outcome });
    };
    const c = finish('prepare', 'done');
    // both skipped rows open closed, with the run they inherit from; only verify gets work
    expect(c.filter((x) => x.type === 'open_node').map((x) => x.skip?.from_node_run_id)).toEqual([
      'old',
      undefined,
      undefined,
    ]);
    expect(c.filter((x) => x.type === 'enqueue_work').map((x) => x.nodeKey)).toEqual(['verify']);
    // the check fails: on_fail goes back to the inherited fix, which now runs; lint stays skipped
    finish('verify', 'failed');
    finish('fix', 'done');
    expect(latest()).toEqual([
      ['prepare', 1, 'done'],
      ['fix', 1, 'skipped_inherited'],
      ['lint', 1, 'skipped'],
      ['verify', 1, 'failed'],
      ['fix', 2, 'done'],
      ['lint', 2, 'skipped'],
      ['verify', 2, 'running'],
    ]);
    // a person sends it back to the skipped lint: it runs this time
    step({ type: 'rework', toNodeKey: 'lint' });
    expect(flow.nodeRuns.filter(isActive).map((r) => [r.nodeKey, r.attemptNo])).toEqual([
      ['lint', 3],
    ]);
  });

  it('Bot 提问：这一步关掉、流程停住不按 on_fail 走，回答后回到这一步开第 2 次', () => {
    const plan: Plan = {
      plan_schema_version: PLAN_SCHEMA_VERSION,
      nodes: [
        { key: 'prepare', kind: 'auto' },
        { key: 'fix', kind: 'auto', on_fail: { rework_to: 'prepare', max_returns: 2 } },
        { key: 'replay', kind: 'auto' },
      ],
    };
    let n = 0;
    const nextId = () => `r${++n}`;
    let flow: FlowView = { status: 'running', plan, nodeRuns: [] };
    flow = apply(flow, advance(flow, { type: 'start' }), nextId);
    flow = apply(
      flow,
      advance(flow, { type: 'node_finished', nodeRunId: 'r1', outcome: 'done' }),
      nextId,
    );
    const asked = advance(flow, { type: 'node_finished', nodeRunId: 'r2', outcome: 'asked' });
    expect(asked).toEqual([
      { type: 'close_node', nodeRunId: 'r2', status: 'failed', error: ASKED },
    ]);
    flow = apply(flow, asked, nextId);
    expect(flow.status).toBe('running');
    expect(flow.nodeRuns.filter(isActive)).toEqual([]);
    // the answer sends the flow back to the asking step
    flow = apply(flow, advance(flow, { type: 'rework', toNodeKey: 'fix' }), nextId);
    expect(flow.nodeRuns.filter(isActive).map((r) => [r.nodeKey, r.attemptNo])).toEqual([
      ['fix', 2],
    ]);
  });

  describe('没能执行的步骤自动重跑（06 §5.8）', () => {
    const roundPlan = (autoRetry: number | undefined, kinds = DEFAULT_KINDS): Plan => ({
      plan_schema_version: PLAN_SCHEMA_VERSION,
      nodes: [
        ...kinds.map((kind, i) => ({
          key: `${kind === 'ai_agent' ? 'ai' : kind === 'host_prepare' ? 'prepare' : 'verify'}${i}`,
          kind: 'auto' as const,
          node_kind: kind,
          hold_on_fail: true,
          ...(autoRetry === undefined ? {} : { auto_retry: autoRetry }),
        })),
        { key: 'review', kind: 'human' as const, node_kind: 'human_gate' },
      ],
    });
    const DEFAULT_KINDS = ['host_prepare', 'ai_agent', 'deterministic_verify'];

    function walk(plan: Plan) {
      let n = 0;
      let flow: FlowView = { status: 'running', plan, nodeRuns: [] };
      const send = (s: Signal) => {
        const c = advance(flow, s);
        flow = apply(flow, c, () => `r${++n}`);
        return c;
      };
      const active = () => flow.nodeRuns.find(isActive);
      const at = () => {
        const r = active();
        return r ? [r.nodeKey, r.attemptNo, r.autoRetryNo] : null;
      };
      const finish = (
        outcome: 'done' | 'failed' | 'asked' | 'interrupted',
        {
          rejected = false,
          ...o
        }: { retryable?: boolean; workspaceLost?: boolean; rejected?: boolean } = {},
      ) => {
        flow = written(flow, active()!.id, rejected);
        send({ type: 'node_finished', nodeRunId: active()!.id, outcome, ...o });
        return at();
      };
      send({ type: 'start' });
      return { finish, at, send, flow: () => flow };
    }

    it('第一次自动重跑，再失败停住等人；人点重试后又有一次；每一步各算各的', () => {
      const w = walk(roundPlan(1));
      expect(w.finish('failed', { retryable: true })).toEqual(['prepare0', 2, 1]);
      // the AI step is reached for the first time: preparing used up none of its retries
      expect(w.finish('done')).toEqual(['ai1', 1, 0]);
      expect(w.finish('failed', { retryable: true })).toEqual(['ai1', 2, 1]);
      expect(w.finish('failed', { retryable: true })).toBeNull();
      expect(w.flow().status).toBe('running');
      w.send({ type: 'rework', toNodeKey: 'ai1' });
      expect(w.at()).toEqual(['ai1', 3, 0]);
      expect(w.finish('failed', { retryable: true })).toEqual(['ai1', 4, 1]);
      expect(w.finish('done')).toEqual(['verify2', 1, 0]);
    });

    it('次数 0、没有这一项的旧计划、结论不通过、提问、中断都直接停', () => {
      for (const n of [0, undefined])
        expect(walk(roundPlan(n)).finish('failed', { retryable: true })).toBeNull();
      expect(walk(roundPlan(3)).finish('failed')).toBeNull();
      for (const outcome of ['asked', 'interrupted'] as const)
        expect(walk(roundPlan(3)).finish(outcome, { retryable: true })).toBeNull();
    });

    it('验证发现代码目录没了：回到第一个会跑的 AI 步，验证那一步沿用已用掉的次数', () => {
      const w = walk(
        roundPlan(1, ['host_prepare', 'ai_agent', 'ai_agent', 'deterministic_verify']),
      );
      for (let i = 0; i < 3; i++) w.finish('done');
      expect(w.finish('failed', { retryable: true, workspaceLost: true })).toEqual(['ai1', 2, 1]);
      expect(w.finish('done')).toEqual(['ai2', 2, 1]);
      expect(w.finish('done')).toEqual(['verify3', 2, 1]);
      expect(w.finish('failed', { retryable: true, workspaceLost: true })).toBeNull();
      // run again where it is when its workspace is still there
      const v = walk(roundPlan(1));
      v.finish('done');
      v.finish('done');
      expect(v.finish('failed', { retryable: true })).toEqual(['verify2', 2, 1]);
    });

    it('人工接手的一轮没有 AI 步：代码目录没了就重新准备', () => {
      const plan = roundPlan(1);
      plan.nodes[1]!.skip = { status: 'skipped', reason: 'human_takeover' };
      const w = walk(plan);
      w.finish('done');
      expect(w.finish('failed', { retryable: true, workspaceLost: true })).toEqual([
        'prepare0',
        2,
        1,
      ]);
    });

    it('机审没过退回 AI 最多 2 次，没跑成的重跑不占次数；别的失败不退；人点重试后重新算', () => {
      const plan = roundPlan(1);
      plan.nodes[2]!.on_fail = { rework_to: 'ai1', max_returns: 2 };
      const w = walk(plan);
      w.finish('done');
      w.finish('done');
      const no = { rejected: true };
      expect(w.finish('failed', no)).toEqual(['ai1', 2, 0]);
      expect(w.finish('done')).toEqual(['verify2', 2, 0]);
      // it could not be run: again where it is, still after one return
      expect(w.finish('failed', { retryable: true })).toEqual(['verify2', 3, 1]);
      expect(w.finish('failed', no)).toEqual(['ai1', 3, 0]);
      w.finish('done');
      expect(w.finish('failed', no)).toBeNull();
      expect(w.flow().nodeRuns.at(-1)).toMatchObject({ nodeKey: 'verify2', autoReturnNo: 2 });
      expect(w.flow().status).toBe('running');
      w.send({ type: 'rework', toNodeKey: 'ai1' });
      w.finish('done');
      expect(w.finish('failed', no)).toEqual(['ai1', 5, 0]);
      w.finish('done');
      // not a verdict on the work: a person decides
      expect(w.finish('failed')).toBeNull();
    });

    it('交付段的步骤不编这一项：标了可重跑也照旧停下', () => {
      const plan: Plan = {
        plan_schema_version: PLAN_SCHEMA_VERSION,
        nodes: [{ key: 'publish', kind: 'auto', node_kind: 'release_deploy', hold_on_fail: true }],
      };
      expect(walk(plan).finish('failed', { retryable: true })).toBeNull();
    });
  });
});
