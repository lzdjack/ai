// 带着租约推进一个 AI 会话（docs/06 §16.4）：打开记录 → 处理收件箱 → 让 pi-durable 往下跑，直到没活、只剩等人
// 确认、要发版，或者会话被别人接手。停在确认卡上的会话直接还回去，不占进程，到点或有人答复时再认领。
import {
  BACKGROUND_CONTEXT as ctx,
  createRegistry,
  defineExtension,
  Harness,
  LiveDoc,
  PgStorage,
  section,
  sessionModels,
  type Conversation,
  type ConversationId,
  type LiveState,
  type ProviderStreams,
  type SubmissionId,
  type TaskId,
} from '@cloudcraft/durable-session';
import type { AiSessionKind, AiTurnEndReason } from '@cloudcraft/core-protocol';
import type { Db, Orm } from '../db/client.ts';
import { APPROVAL_KEY, ApprovalSettled, conversationsOf } from './approvals.ts';
import { sameCallBreaker, turnClock } from './breaker.ts';
import { backgroundHook, INSTRUCTIONS } from './context.ts';
import {
  inboxByClientId,
  markWithdrawn,
  settleInbox,
  takeInbox,
  type QueuedInput,
} from './inbox.ts';
import {
  AiLeaseLostError,
  releaseAiSession,
  renewAiSession,
  sessionTransaction,
  withAiSessionTx,
  type AiSessionLease,
} from './sessions.ts';
import type { AiWorkerSettings } from './settings.ts';
import { stepDoor } from './step-door.ts';
import {
  toolGate,
  toolRegistration,
  type AiPolicy,
  type AiTool,
  type AiToolSession,
} from './tools.ts';
import { endReason, submissionOf, writeTurnEnd } from './turn-end.ts';
import { SessionView } from './view.ts';

export interface DriveDeps {
  db: Db;
  settings: AiWorkerSettings;
  tools: readonly AiTool[];
  policy: AiPolicy;
  /** 这次持有期间的模型请求怎么发；正式环境经模型代理（models.ts） */
  streams(lease: AiSessionLease): ProviderStreams;
  onError(e: unknown, durableSessionId: string): void;
}

export interface Drive {
  /** 收件箱可能有新东西 */
  poke(): void;
  /** 发版：不开始新的一步，正在跑的一步做完就把会话还回去 */
  drain(): void;
  /** 不等了：马上停手并还回去 */
  cut(): void;
  done: Promise<void>;
}

interface Open {
  conversation: Conversation;
  session: AiToolSession;
  view: SessionView;
}

/** 空闲要连着看到两次才算数：刚提交的输入到开始跑之间有一小段 */
const SETTLE_MS = 20;

export function driveAiSession(lease: AiSessionLease, d: DriveDeps): Drive {
  const s = d.settings;
  const id = lease.durableSessionId;
  let lost = false;
  let mode: 'run' | 'drain' | 'cut' = 'run';

  // 叫醒循环：poke 过就不再睡
  let poked = false;
  let wakeUp: (() => void) | undefined;
  const poke = () => {
    poked = true;
    wakeUp?.();
  };
  const nap = (ms: number) =>
    new Promise<void>((resolve) => {
      if (poked) return resolve();
      const timer = setTimeout(() => wakeUp?.(), ms);
      wakeUp = () => {
        clearTimeout(timer);
        wakeUp = undefined;
        resolve();
      };
    });

  const door = stepDoor(poke);
  const inTx = <T>(fn: (tx: Orm) => Promise<T>): Promise<T> =>
    withAiSessionTx(d.db, lease, fn, s).catch((e: unknown) => {
      if (e instanceof AiLeaseLostError) lose();
      throw e;
    });
  const lose = () => {
    lost = true;
    poke();
  };

  const sessions = new Map<ConversationId, AiToolSession>();
  async function sessionOf(conversationId: ConversationId): Promise<AiToolSession> {
    if (!sessions.has(conversationId))
      for (const x of await inTx((tx) => conversationsOf(tx, id)))
        sessions.set(x.conversationId as ConversationId, { ...x, kind: x.kind as AiSessionKind });
    const found = sessions.get(conversationId);
    if (!found) throw new Error(`no session for conversation ${conversationId}`);
    return found;
  }

  /** 熔断要停的回合；停止流程只在循环里走，钩子里只登记 */
  const trips = new Map<ConversationId, AiTurnEndReason>();
  const trip = (conversationId: ConversationId, reason: AiTurnEndReason) => {
    trips.set(conversationId, reason);
    poke();
  };

  async function run(): Promise<void> {
    const toolDeps = { db: d.db, lease, settings: s, door, policy: d.policy, session: sessionOf };
    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: 'cloudcraft',
        sections: [section('role', () => INSTRUCTIONS, { tag: false })],
        tools: d.tools.map((t) => toolRegistration(t, toolDeps)),
        hooks: [
          toolGate(d.tools, toolDeps),
          backgroundHook(s, inTx, sessionOf),
          sameCallBreaker(s.sameCallFailures, trip),
        ],
      }),
    );
    const { models, ref } = sessionModels(d.streams(lease), {
      contextWindow: s.contextWindow,
      maxTokens: s.maxOutputTokens,
      timeoutMs: s.modelCallMs,
      enter: (signal) => door.enter(signal),
    });
    let failure: unknown;
    const storage = await PgStorage.open(lease, sessionTransaction(d.db, lease, s));
    const harness = await Harness.open(
      storage,
      {
        models,
        registry,
        settings: {
          // 重试只在这一层做，协议层不再自己重试，否则次数会相乘
          stream: { maxRetries: 0 },
          retry: { maxRetries: s.modelRetries, baseDelayMs: s.modelRetryMs },
          restartLimit: s.restartLimit,
          toolExecution: 'sequential',
        },
        onWake: poke,
        onReport: (r) => {
          if (r.kind === 'storage_failed') {
            failure = r.error;
            poke();
          } else d.onError(r.error, id);
        },
      },
      ctx,
    );
    const renewal = setInterval(() => {
      renewAiSession(d.db, lease, s.leaseMs).then(
        (ok) => ok || lose(),
        (e: unknown) => d.onError(e, id),
      );
    }, s.leaseMs / 3);
    const opened = new Map<ConversationId, Open>();
    try {
      const root = await harness.root(ctx, { agent: { model: ref } });
      const open = async (conversationId: ConversationId): Promise<Open> => {
        const known = opened.get(conversationId);
        if (known) return known;
        const conversation =
          conversationId === root.id ? root : await harness.conversation(conversationId, ctx);
        if (!conversation) throw new Error(`conversation ${conversationId} is missing`);
        const agent = await conversation.agent(ctx);
        if (agent.maxTurns !== s.maxTurns)
          await conversation.configure({ maxTurns: s.maxTurns }, ctx);
        const session = await sessionOf(conversationId);
        const view = new SessionView({
          harness,
          lease,
          sessionId: session.id,
          conversationId,
          inTx,
          onChange: poke,
        });
        await view.start(ctx);
        const x = { conversation, session, view };
        opened.set(conversationId, x);
        return x;
      };
      const liveOf = (conversationId: ConversationId): Promise<LiveState | undefined> =>
        harness.snapshot(LiveDoc, conversationId, ctx);
      const overTime = turnClock(s, inTx);

      /** 上一个回合没答完就结束了：留一条说明 */
      const noteEnd = async ({ conversation }: Open, why?: AiTurnEndReason) => {
        const f = (await liveOf(conversation.id))?.runFailure;
        if (f) await writeTurnEnd(conversation, f, why ?? endReason(f), inTx, id, ctx);
      };
      const stopTurn = async (x: Open, why: AiTurnEndReason) => {
        await x.conversation.abort(ctx);
        await noteEnd(x, why);
      };
      const handle = (m: QueuedInput) =>
        handleInput(m, { harness, inTx, open, liveOf, noteEnd, stopTurn });

      await open(root.id);
      for (const conversationId of sessions.keys()) await open(conversationId);
      for (let quiet = 0; ;) {
        poked = false;
        if (lost) return;
        if (failure !== undefined) throw failure;
        if (mode === 'cut') break;
        if (mode === 'drain') {
          door.close();
          // 放行之后到真正开始之间有一小段不在门里，隔一会儿再数一次
          if (door.inside === 0) {
            if (quiet++) break;
          } else quiet = 0;
          await nap(door.inside === 0 ? SETTLE_MS : s.pollMs);
          continue;
        }
        const inbox = await inTx((tx) => takeInbox(tx, id));
        for (const m of inbox) {
          const r = await handle(m);
          await inTx((tx) => settleInbox(tx, m.id, r.status, r.reason));
        }
        // 打开时的停止、插话先生效，再接着跑
        harness.resume();
        for (const [conversationId, x] of opened) {
          const live = await liveOf(conversationId);
          const tripped = trips.get(conversationId);
          trips.delete(conversationId);
          if (live?.run && tripped) await stopTurn(x, tripped);
          else if (live?.run) {
            if (await overTime(x.conversation, x.session, live.run, ctx))
              await stopTurn(x, 'time_limit');
          } else await noteEnd(x);
          await x.view.write(ctx);
        }
        const wake = harness.wake();
        quiet = wake.active || inbox.length > 0 || poked ? 0 : quiet + 1;
        if (quiet < 2) {
          await nap(wake.active ? s.pollMs : SETTLE_MS);
          continue;
        }
        await harness.close(ctx);
        await releaseAiSession(d.db, lease, wake.at === undefined ? null : new Date(wake.at), s);
        return;
      }
      await harness.close(ctx);
      await releaseAiSession(d.db, lease, new Date(0), s);
    } catch (e) {
      // 记录写不进去时，会话先坏，报给循环的是后面的报错；真正的原因是前一个
      throw failure ?? e;
    } finally {
      clearInterval(renewal);
      for (const x of opened.values()) x.view.stop();
      await harness.close(ctx).catch(() => {});
    }
  }

  const done = run().catch(async (e: unknown) => {
    if (lost || isLeaseLost(e)) return;
    d.onError(e, id);
    // 隔一会儿再还回去，免得同一个错误原地打转；数据库连不上就等租约自己过期
    if (mode === 'run') await new Promise((r) => setTimeout(r, s.failureBackoffMs));
    await releaseAiSession(d.db, lease, new Date(0), s).catch(() => {});
  });
  return {
    poke,
    drain: () => {
      if (mode === 'run') mode = 'drain';
      poke();
    },
    cut: () => {
      mode = 'cut';
      poke();
    },
    done,
  };
}

/** pi-durable 可能把存储的报错包一层 */
function isLeaseLost(e: unknown): boolean {
  for (let x = e; x instanceof Error; x = x.cause) if (x instanceof AiLeaseLostError) return true;
  return false;
}

interface InputDeps {
  harness: Harness;
  inTx<T>(fn: (tx: Orm) => Promise<T>): Promise<T>;
  open(id: ConversationId): Promise<Open>;
  liveOf(id: ConversationId): Promise<LiveState | undefined>;
  noteEnd(x: Open): Promise<void>;
  stopTurn(x: Open, why: AiTurnEndReason): Promise<void>;
}
type Settled = {
  status: 'consumed' | 'converted' | 'rejected';
  reason?: Parameters<typeof settleInbox>[3];
};
const CONSUMED: Settled = { status: 'consumed' };

/**
 * 一条输入落到会话里（§16.5 第 5 条）。崩溃后会再来一遍，所以每一种都得能重复做：消息和插话以这条的编号作
 * 请求编号，pi-durable 认得出来；停止再停一次没有效果；信号重复送达会被忽略。
 */
async function handleInput(m: QueuedInput, d: InputDeps): Promise<Settled> {
  const x = await d.open(m.conversationId as ConversationId);
  const { harness } = d;
  const { conversation } = x;
  const payload = m.payload as {
    text?: string;
    voided?: string[];
    call_key?: string;
    client_msg_id?: string;
  };
  const run = (await d.liveOf(conversation.id))?.run;
  const onTurn =
    m.expectedTurnId === null || run?.inputs.includes(m.expectedTurnId as SubmissionId) === true;
  const settle = (callKey: string) =>
    harness.signal(
      Number(callKey) as TaskId,
      ApprovalSettled,
      APPROVAL_KEY,
      { settled: true },
      ctx,
    );
  switch (m.kind) {
    case 'message':
    case 'steer': {
      const known = await submissionOf(conversation, m.id, ctx);
      const elsewhere = m.kind === 'steer' && !onTurn;
      // 卡在登记时已经作废了，停在上面的调用不管怎样都要叫醒
      const wakeVoided = async () => {
        for (const callKey of payload.voided ?? []) await settle(callKey);
      };
      if (!known && elsewhere && run) {
        await wakeVoided();
        return { status: 'rejected', reason: 'turn_changed' };
      }
      if (!known) {
        if (!run) await d.noteEnd(x);
        await conversation.submit(
          {
            type: 'input',
            content: payload.text ?? '',
            requestId: m.id,
            whenBusy: m.kind === 'steer' ? 'steer' : 'followUp',
            // 停止只停正在做的；排队的留着，等下一条消息一起处理，或者由用户撤回
            onAbort: 'keep',
          },
          ctx,
        );
      }
      await wakeVoided();
      return elsewhere ? { status: 'converted' } : CONSUMED;
    }
    case 'answer':
      await settle(payload.call_key!);
      return CONSUMED;
    case 'stop':
      if (!onTurn) return { status: 'rejected', reason: 'turn_changed' };
      if (run) await d.stopTurn(x, 'stopped');
      return CONSUMED;
    case 'withdraw':
      return withdraw(m, payload.client_msg_id ?? '', x, d);
    default:
      throw new Error(`unknown inbox kind ${m.kind}`);
  }
}

async function withdraw(
  m: QueuedInput,
  clientMsgId: string,
  x: Open,
  d: InputDeps,
): Promise<Settled> {
  const target = await d.inTx((tx) => inboxByClientId(tx, m.sessionId, clientMsgId));
  const sent = target && (await submissionOf(x.conversation, target.id, ctx));
  if (!sent) return { status: 'rejected', reason: 'not_found' };
  const withdrawn =
    (sent.status === 'unanswered' && sent.entry === undefined) ||
    (await d.harness.abortSubmission(sent.id, ctx, x.conversation.id)) === 'aborted';
  if (!withdrawn) return { status: 'rejected', reason: 'already_read' };
  await d.inTx((tx) => markWithdrawn(tx, target.id));
  return CONSUMED;
}
