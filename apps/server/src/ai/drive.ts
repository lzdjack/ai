// 带着租约推进一个 AI 会话（docs/06 §16.4）：打开记录 → 处理收件箱 → 让 pi-durable 往下跑，直到没活、只剩等人
// 确认、要发版，或者会话被别人接手。停在确认卡上的会话直接还回去，不占进程，到点或有人答复时再认领。
import {
  BACKGROUND_CONTEXT as ctx,
  createRegistry,
  defineExtension,
  Harness,
  GenerationTask,
  hook,
  LiveDoc,
  PgStorage,
  ProviderDoc,
  section,
  sessionModels,
  ToolResultEntry,
  type Conversation,
  type ConversationId,
  type EntryId,
  type LiveState,
  type SubmissionId,
  type TaskId,
} from '@cloudcraft/durable-session';
import {
  AI_FORK_ENTRY,
  AI_REPORT_ENTRY,
  AI_START_ENTRY,
  AI_WORKFLOW_MATERIAL_ENTRY,
  type AiCallOutcome,
  type AiFork,
  type AiRef,
  type AiReport,
  type AiTaskBrief,
  type AiSessionKind,
  type AiTurnEndReason,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Orm } from '../db/client.ts';
import { aiOutletClaims, aiSessions, userChanges } from '../db/schema/index.ts';
import { APPROVAL_KEY, ApprovalSettled, conversationsOf } from './approvals.ts';
import { blockBreaker, sameCallBreaker, turnClock } from './breaker.ts';
import type { AiReviewer } from './guard.ts';
import { backgroundHook } from './context.ts';
import { offers } from './key-rules.ts';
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
import type { ModelStreams, TurnOf } from './models.ts';
import { outcomeOf } from './outlet.ts';
import type { ToolCards } from './read.ts';
import type { AiWorkerSettings } from './settings.ts';
import { coreTools } from './core-tools.ts';
import {
  colleagueInstructions,
  findCodeInstructions,
  sameInstructions,
  triageInstructions,
} from './role-rules.ts';
import { inWorkspace } from '../service/iam-service.ts';
import { resolveStageSkill } from '../service/skill-stages.ts';
import { askInput, type Ask } from './refs.ts';
import { reportText } from './report.ts';
import { briefInput } from './task-brief.ts';
import { stepDoor } from './step-door.ts';
import {
  forTask,
  forTriage,
  haltCall,
  toolGate,
  toolRegistration,
  type AiTool,
  type AiToolSession,
} from './tools.ts';
import { afterTaskTurn, tellTicket } from '../service/ai-task-resume.ts';
import { endReason, entriesSince, submissionOf, USED_UP, writeTurnEnd } from './turn-end.ts';
import { countAnswer } from './usage.ts';
import { usedUp } from '../service/ai-usage-service.ts';
import { SessionView, type Generating } from './view.ts';
import { AI_DELTA_CHANNEL, aiChanged } from './wake.ts';

export interface DriveDeps {
  db: Db;
  settings: AiWorkerSettings;
  tools: readonly AiTool[];
  /** 自动审查；没配模型时为空，该审查的都转给人 */
  reviewer: AiReviewer | null;
  /** 这次持有期间的模型请求怎么发；正式环境经模型代理（models.ts） */
  streams(lease: AiSessionLease, turnOf: TurnOf): ModelStreams;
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
/** 回合停下时让电脑上还在跑的命令也停，最多等电脑这么久 */
const HALT_MS = 5_000;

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
  // 记录和业务表提交以后，看着这个会话的客户端去补新内容
  const notify = aiChanged(d.db);
  const changed = () => notify(id);
  const text = textRelay(d.db, lease);
  const inTx = <T>(fn: (tx: Orm) => Promise<T>): Promise<T> =>
    withAiSessionTx(d.db, lease, fn, s, 'business', changed).catch((e: unknown) => {
      if (e instanceof AiLeaseLostError) lose();
      throw e;
    });
  const lose = () => {
    lost = true;
    poke();
  };

  const sessions = new Map<ConversationId, AiToolSession>();
  const loadSessions = async () => {
    for (const x of await inTx((tx) => conversationsOf(tx, id)))
      sessions.set(x.conversationId as ConversationId, {
        ...x,
        kind: x.kind as AiSessionKind,
        key: x.key as AiToolSession['key'],
      });
  };
  async function sessionOf(conversationId: ConversationId): Promise<AiToolSession> {
    if (!sessions.has(conversationId)) await loadSessions();
    const found = sessions.get(conversationId);
    if (!found) throw new Error(`no session for conversation ${conversationId}`);
    return found;
  }
  /** 重答、换版本、分叉以后会话和对话的对应变了，重新读 */
  const forget = () => sessions.clear();

  /** 熔断要停的回合；停止流程只在循环里走，钩子里只登记 */
  const trips = new Map<ConversationId, AiTurnEndReason>();
  const trip = (conversationId: ConversationId, reason: AiTurnEndReason) => {
    trips.set(conversationId, reason);
    poke();
  };

  const colleagueSkill = () =>
    inWorkspace(d.db, [...sessions.values()][0]!.ownerUserId!, lease.workspaceId, (tx, ctx) =>
      resolveStageSkill(tx, ctx, 'colleague'),
    );

  async function run(): Promise<void> {
    await loadSessions();
    // 一个会话里的几条对话是同一个人、同一把钥匙、同一种活，用量记在一处
    const using = [...sessions.values()][0]!;
    const triage = [...sessions.values()].find((x) => x.kind === 'triage');
    // 会话打开时定下来，跑着的时候不变，提示缓存才一直有效；团队改了「怎么做」，下次打开会话起照新的
    const role = triage
      ? triage.aboutKind !== 'request'
        ? triageInstructions()
        : triage.comparing
          ? sameInstructions()
          : findCodeInstructions()
      : colleagueInstructions(await colleagueSkill());
    const { background, layoutSkill } = backgroundHook(s, inTx, sessionOf, {
      db: d.db,
      ws: lease.workspaceId,
      layout: d.tools.some((t) => t.name === 'draft_layout'),
      ahead: d.tools.filter((t) => t.ahead),
    });
    const turns = turnsUnderWay();
    const toolDeps = {
      layoutSkill,
      db: d.db,
      lease,
      settings: s,
      door,
      reviewer: d.reviewer,
      session: sessionOf,
      trip,
    };
    const tools = triage
      ? d.tools.filter((t) => forTriage(t, triage))
      : [...coreTools(inTx), ...d.tools.filter((t) => !t.triageOnly)];
    const registrations = tools.map((t) => toolRegistration(t, toolDeps));
    const notInTasks = registrations.filter((_, i) => !forTask(tools[i]!));
    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: 'cloudcraft',
        sections: [section('role', () => role, { tag: false })],
        tools: registrations,
        hooks: [
          toolGate(tools, toolDeps),
          background,
          turns.hook,
          sameCallBreaker(s.sameCallFailures, trip),
          blockBreaker(inTx, trip),
        ],
      }),
    );
    const streams = d.streams(lease, turns.of);
    const { models, ref } = sessionModels(streams, {
      contextWindow: s.contextWindow,
      maxTokens: s.maxOutputTokens,
      timeoutMs: s.modelCallMs,
      enter: async (signal) => {
        const full = await inTx((tx) => usedUp(tx, lease.workspaceId, using.ownerUserId));
        if (full) throw new Error(`${USED_UP}:${full}`);
        return door.enter(signal);
      },
      // 会话已经是别人的了也不能让这次请求算错：记不下就报出来，回答照常交
      answered: (answer) =>
        inTx((tx) => countAnswer(tx, lease.workspaceId, using, answer)).catch((e: unknown) => {
          if (!lost) d.onError(e, id);
        }),
    });
    let failure: unknown;
    const storage = await PgStorage.open(lease, sessionTransaction(d.db, lease, s, changed));
    const harness = await Harness.open(
      storage,
      {
        models,
        registry,
        settings: {
          // 重试只在这一层做，协议层不再自己重试，否则次数会相乘
          stream: { maxRetries: 0 },
          // 换成备用模型以后它也能试这么多次，等的时间不因为换过就更长
          retry: {
            maxRetries: streams.retries ?? s.modelRetries,
            baseDelayMs: s.modelRetryMs,
            maxAgentDelayMs: s.modelRetryMs * 2 ** Math.max(0, s.modelRetries - 1),
          },
          restartLimit: s.restartLimit,
          // 只查看的一起做，别的照顺序：每个工具自己说（tools.ts atOnce）
          toolExecution: 'parallel',
          // 留够一次回答的位置；整理出的摘要是一条 pi.compaction，原文不删
          compaction: {
            enabled: true,
            reserveTokens: s.maxOutputTokens,
            keepRecentTokens: s.keepRecentTokens,
            backgroundTokens: s.compactAheadTokens,
          },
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
    // 停下的回合留在电脑上的命令：发停止不挡着回合结束，会话还回去之前等它发完（网关只认还持有会话的）
    const halting = new Set<Promise<void>>();
    try {
      const root = await harness.root(ctx, {
        agent: { model: ref },
        init: async (tx, conversationId) => {
          await tx.appendEntry(conversationId, { kind: AI_START_ENTRY });
        },
      });
      const open = async (conversationId: ConversationId): Promise<Open> => {
        const known = opened.get(conversationId);
        if (known) return known;
        const conversation =
          conversationId === root.id ? root : await harness.conversation(conversationId, ctx);
        if (!conversation) throw new Error(`conversation ${conversationId} is missing`);
        const session = await sessionOf(conversationId);
        const maxTurns =
          session.kind !== 'triage'
            ? s.maxTurns
            : session.aboutKind === 'request'
              ? session.comparing
                ? s.sameMaxModelCalls
                : s.findMaxModelCalls
              : s.triageMaxModelCalls;
        const agent = await conversation.agent(ctx);
        // 同一个进程里各种会话共用一套工具，看得到哪些按会话定；和存着的一样就不写，工具列表不变才吃得到提示缓存
        const { key } = session;
        const remove =
          session.kind === 'task'
            ? notInTasks
            : key
              ? registrations.filter((_, i) => !offers(key, tools[i]!))
              : [];
        const offered = new Set(agent.tools.map((t) => t.name));
        const sameTools = registrations.every((t) => offered.has(t.name) !== remove.includes(t));
        if (agent.maxTurns !== maxTurns || !sameTools)
          await conversation.configure({ maxTurns, modelTools: { remove } }, ctx);
        const view = new SessionView({
          harness,
          lease,
          sessionId: session.id,
          conversationId,
          inTx,
          onChange: poke,
          onText: (g) => text(session.id, g),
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
      const noteEnd = async ({ conversation, session }: Open, why?: AiTurnEndReason) => {
        const f = (await liveOf(conversation.id))?.runFailure;
        if (f)
          await writeTurnEnd(conversation, f, why ?? endReason(f), inTx, id, ctx, (x) => {
            const p = haltCall(tools, { db: d.db, lease }, session.ownerUserId, x, HALT_MS)
              .catch((e: unknown) => d.onError(e, id))
              .finally(() => {
                halting.delete(p);
                poke();
              });
            halting.add(p);
          });
      };
      const stopTurn = async (x: Open, why: AiTurnEndReason) => {
        await x.conversation.abort(ctx);
        await noteEnd(x, why);
      };
      /** 这个话题改看另一条对话：旧的那条不再替它写投影 */
      const rebind = async (sessionId: string, from: ConversationId, to: ConversationId) => {
        await inTx((tx) =>
          tx
            .update(aiSessions)
            .set({ conversationId: Number(to), updatedAt: sql`now()` })
            .where(eq(aiSessions.id, sessionId)),
        );
        opened.get(from)?.view.stop();
        opened.delete(from);
        forget();
        await open(to);
      };
      const handle = (m: QueuedInput, takenBack: boolean) =>
        handleInput(m, takenBack, {
          harness,
          inTx,
          open,
          liveOf,
          noteEnd,
          stopTurn,
          rebind,
          forget,
          durableSessionId: id,
        });

      // 根对话不一定还有会话看着它（重答以后主对话改看分出来的那条），只打开各会话现在绑定的
      await loadSessions();
      for (const conversationId of [...sessions.keys()]) await open(conversationId);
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
          const r = await handle(m, takenBack(inbox, m));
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
        const busy = wake.active || halting.size > 0;
        quiet = busy || inbox.length > 0 || poked ? 0 : quiet + 1;
        if (quiet < 2) {
          await nap(busy ? s.pollMs : SETTLE_MS);
          continue;
        }
        // 任务会话停在这里了：断了的、没交改动的自己接着做（§16.20.1 U11）。还有到点要醒的（等确认卡）不算停
        if (wake.at === undefined)
          for (const x of opened.values())
            if (x.session.kind === 'task') {
              const f = (await liveOf(x.conversation.id))?.runFailure;
              await inTx(async (tx) => {
                await afterTaskTurn(
                  tx,
                  {
                    workspaceId: lease.workspaceId,
                    durableSessionId: id,
                    sessionId: x.session.id,
                    detail: f?.detail ?? null,
                  },
                  s,
                );
                await tellTicket(tx, lease.workspaceId, x.session.id);
              });
            }
        await harness.close(ctx);
        await releaseAiSession(d.db, lease, wake.at === undefined ? null : new Date(wake.at), s);
        return;
      }
      await Promise.all(halting);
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

/**
 * 哪条对话正在答哪一句：每次问模型之前记一下。模型那边只认得对话的 `ProviderDoc` 编号，新对话第一次问的时候还没有，
 * 就算在刚记的那一句上。
 */
function turnsUnderWay() {
  const known = new Map<string, number | undefined>();
  let unnamed: number | undefined;
  return {
    of: (conversation: string | undefined) =>
      conversation !== undefined && known.has(conversation) ? known.get(conversation) : unnamed,
    hook: hook(GenerationTask, {
      async beforeRequest(_request, api, context) {
        const [live, provider] = await Promise.all([
          api.snapshot(LiveDoc, api.conversationId, context),
          api.snapshot(ProviderDoc, api.conversationId, context),
        ]);
        const turn = live?.run?.first;
        if (provider) known.set(provider.sessionId, turn);
        else unnamed = turn;
        return undefined;
      },
    }),
  };
}

/** pi-durable 可能把存储的报错包一层 */
function isLeaseLost(e: unknown): boolean {
  for (let x = e; x instanceof Error; x = x.cause) if (x instanceof AiLeaseLostError) return true;
  return false;
}

interface InputDeps {
  harness: Harness;
  durableSessionId: string;
  rebind(sessionId: string, from: ConversationId, to: ConversationId): Promise<void>;
  forget(): void;
  inTx<T>(fn: (tx: Orm) => Promise<T>): Promise<T>;
  open(id: ConversationId): Promise<Open>;
  liveOf(id: ConversationId): Promise<LiveState | undefined>;
  noteEnd(x: Open): Promise<void>;
  stopTurn(x: Open, why: AiTurnEndReason): Promise<void>;
}
type Settled = {
  status: 'consumed' | 'converted' | 'withdrawn' | 'rejected';
  reason?: Parameters<typeof settleInbox>[3];
};
const CONSUMED: Settled = { status: 'consumed' };

/** 还没轮到就撤回了：两条一起取到，这句话不交给 AI */
const takenBack = (inbox: QueuedInput[], m: QueuedInput) =>
  inbox.some(
    (x) =>
      x.kind === 'withdraw' &&
      x.sessionId === m.sessionId &&
      (x.payload as { client_msg_id?: string }).client_msg_id === m.clientMsgId,
  );

/**
 * 一条输入落到会话里（§16.5 第 5 条）。崩溃后会再来一遍，所以每一种都得能重复做：消息和插话以这条的编号作
 * 请求编号，pi-durable 认得出来；停止再停一次没有效果；信号重复送达会被忽略。
 */
async function handleInput(m: QueuedInput, takenBack: boolean, d: InputDeps): Promise<Settled> {
  const x = await d.open(m.conversationId as ConversationId);
  const { harness } = d;
  const { conversation } = x;
  const payload = m.payload as {
    text?: string;
    refs?: AiRef[];
    brief?: AiTaskBrief;
    material_follows?: boolean;
    round_no?: number;
    /** 系统叫它接着做的话，界面不显示 */
    hidden?: boolean;
    /** 从这段对话开的事到哪了 */
    report?: AiReport;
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
    case 'material': {
      const known = await submissionOf(conversation, m.id, ctx);
      if (!known) {
        if (!run) await d.noteEnd(x);
        await conversation.submit(
          {
            type: 'input',
            ...materialInput(payload),
            requestId: m.id,
            whenBusy: 'followUp',
            onAbort: 'keep',
          },
          ctx,
        );
      }
      return CONSUMED;
    }
    case 'message':
    case 'steer': {
      const known = await submissionOf(conversation, m.id, ctx);
      const elsewhere = m.kind === 'steer' && !onTurn;
      // 卡在登记时已经作废了，停在上面的调用不管怎样都要叫醒
      const wakeVoided = async () => {
        for (const callKey of payload.voided ?? []) await settle(callKey);
      };
      if (!known && takenBack) {
        await wakeVoided();
        return { status: 'withdrawn' };
      }
      if (!known && elsewhere && run) {
        await wakeVoided();
        return { status: 'rejected', reason: 'turn_changed' };
      }
      if (!known) {
        if (!run) await d.noteEnd(x);
        // 后面还有工作流材料：任务单只写进会话，由材料那条起回合，AI 第一次就同时看到两样
        if (payload.brief && payload.material_follows) {
          const { content, entry } = briefInput(payload.brief);
          await conversation.submit(
            {
              type: 'write',
              requestId: m.id,
              entry: { ...entry, model: [{ role: 'user', content, timestamp: Date.now() }] },
            },
            ctx,
          );
          return CONSUMED;
        }
        await conversation.submit(
          {
            type: 'input',
            ...(payload.brief
              ? briefInput(payload.brief)
              : payload.hidden
                ? materialInput(payload)
                : askInput({ text: payload.text ?? '', refs: payload.refs })),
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
    case 'regenerate':
      return run ? { status: 'rejected', reason: 'busy' } : regenerate(m, x, d);
    case 'fork':
      return fork(m, x, d);
    case 'select': {
      if (run) return { status: 'rejected', reason: 'busy' };
      const to = (m.payload as { conversation_id: number }).conversation_id as ConversationId;
      if (to !== conversation.id) await d.rebind(m.sessionId, conversation.id, to);
      return CONSUMED;
    }
    default:
      throw new Error(`unknown inbox kind ${m.kind}`);
  }
}

/** 系统交给 AI 的材料，不是谁发的话；`hidden` 的界面不显示 */
function materialInput(p: {
  text?: string;
  round_no?: number;
  hidden?: boolean;
  merged?: boolean;
  report?: AiReport;
}) {
  if (p.report)
    return {
      content: reportText(p.report),
      entry: { kind: AI_REPORT_ENTRY, data: p.report as never },
    };
  const text = p.text ?? '';
  const round_no = typeof p.round_no === 'number' && p.round_no >= 1 ? p.round_no : 1;
  return {
    content: text,
    entry: {
      kind: AI_WORKFLOW_MATERIAL_ENTRY,
      data: {
        text,
        round_no,
        ...(p.hidden ? { hidden: true } : {}),
        ...(p.merged ? { merged: true } : {}),
      } as never,
    },
  };
}

async function withdraw(
  m: QueuedInput,
  clientMsgId: string,
  x: Open,
  d: InputDeps,
): Promise<Settled> {
  const target = await d.inTx((tx) => inboxByClientId(tx, m.sessionId, clientMsgId));
  if (target?.status === 'withdrawn') return CONSUMED;
  const sent = target && (await submissionOf(x.conversation, target.id, ctx));
  if (!sent) return { status: 'rejected', reason: 'not_found' };
  const withdrawn =
    (sent.status === 'unanswered' && sent.entry === undefined) ||
    (await d.harness.abortSubmission(sent.id, ctx, x.conversation.id)) === 'aborted';
  if (!withdrawn) return { status: 'rejected', reason: 'already_read' };
  await d.inTx((tx) => markWithdrawn(tx, target.id));
  return CONSUMED;
}

/**
 * 重答（§16.2 D7）：从那句话的前一条分出一个新版本，把这句话再问一遍，话题改看新版本，旧版本留着能换回去。
 * 接口已经核对过这一轮只读过东西，并给了前一条的编号和这句话的原文。崩溃后再来：已经绑到新版本、还没问的就直接问。
 */
async function regenerate(m: QueuedInput, x: Open, d: InputDeps): Promise<Settled> {
  const { prev, ...ask } = m.payload as unknown as { prev: number } & Ask;
  const at = prev as EntryId;
  let target = x.conversation;
  if (!(await submissionOf(target, m.id, ctx))) {
    const [record, latest] = await target.commit(
      (tx) => Promise.all([tx.conversation(target.id), tx.latestEntryId(target.id)]),
      ctx,
    );
    const fresh = record?.parent?.at === at && latest === at;
    if (!fresh) {
      target = await target.fork(at, { ownership: { kind: 'ownerless' } }, ctx);
      await d.rebind(m.sessionId, x.conversation.id, target.id);
    }
    await target.submit(
      {
        type: 'input',
        ...askInput(ask),
        requestId: m.id,
        whenBusy: 'followUp',
        onAbort: 'keep',
      },
      ctx,
    );
  }
  return CONSUMED;
}

/**
 * 从这里分叉（§16.2 D7）：到这一条为止的内容开成一个新话题，第一条写明它属于哪个话题、原话题里已经做过哪些会改东西
 * 的事。新话题的编号是客户端起的，建好以后发 session_created；崩溃后再来，已经写过分叉条目的就接着建话题那一行。
 */
async function fork(m: QueuedInput, x: Open, d: InputDeps): Promise<Settled> {
  const { entry_id, new_session_id } = m.payload as { entry_id: number; new_session_id: string };
  const exists = await d.inTx((tx) =>
    tx.select({ id: aiSessions.id }).from(aiSessions).where(eq(aiSessions.id, new_session_id)),
  );
  if (exists.length) return CONSUMED;
  const started = await d.inTx((tx) =>
    tx.execute<{ conversation_id: string }>(sql`
      select conversation_id from ai_record_entries
      where durable_session_id = ${d.durableSessionId}::uuid and record ->> 'kind' = ${AI_FORK_ENTRY}
        and record -> 'data' ->> 'session_id' = ${new_session_id} limit 1`),
  );
  let conversationId =
    started.rows[0] && (Number(started.rows[0].conversation_id) as ConversationId);
  if (!conversationId) {
    const done = await doneBefore(x.conversation, entry_id, d);
    const branch = await x.conversation.fork(
      entry_id as EntryId,
      { ownership: { kind: 'ownerless' } },
      ctx,
    );
    const data: AiFork = { session_id: new_session_id, from_session_id: m.sessionId, done };
    const lines = [
      'This topic was forked from an earlier conversation; nothing on the computer was copied.',
      ...(done.length ? ['Already carried out there, do not repeat without checking:'] : []),
      ...done.map((c) => `- ${c.tool}: ${c.outcome}`),
    ];
    await branch.submit(
      {
        type: 'write',
        requestId: `${AI_FORK_ENTRY}:${new_session_id}`,
        entry: {
          kind: AI_FORK_ENTRY,
          data: JSON.parse(JSON.stringify(data)) as never,
          model: [
            {
              role: 'user',
              content: `<system_note>\n${lines.join('\n')}\n</system_note>`,
              timestamp: Date.now(),
            },
          ],
        },
      },
      ctx,
    );
    conversationId = branch.id;
  }
  await d.inTx(async (tx) => {
    const [from] = await tx.select().from(aiSessions).where(eq(aiSessions.id, m.sessionId));
    if (!from) return;
    await tx.insert(aiSessions).values({
      id: new_session_id,
      workspaceId: from.workspaceId,
      durableSessionId: from.durableSessionId,
      conversationId: Number(conversationId),
      ownerUserId: from.ownerUserId,
      agentProfileId: from.agentProfileId,
      kind: 'topic',
      title: from.title,
      parentSessionId: from.id,
      forkedFromEntry: entry_id,
      workItemId: from.workItemId,
      aboutKind: from.aboutKind,
      aboutId: from.aboutId,
    });
    if (from.ownerUserId)
      await tx.insert(userChanges).values({
        workspaceId: from.workspaceId,
        userId: from.ownerUserId,
        kind: 'session_created',
        refId: new_session_id,
      });
  });
  d.forget();
  return CONSUMED;
}

/** 到这一条为止做过的、会改东西的调用 */
async function doneBefore(
  conversation: Conversation,
  upTo: number,
  d: InputDeps,
): Promise<{ tool: string; outcome: AiCallOutcome }[]> {
  const found = await entriesSince(
    (q, limit, cursor, c) =>
      conversation.entries({ ...q, maxEntryId: upTo as EntryId }, limit, cursor, c),
    undefined,
    ctx,
  );
  const results = found
    .filter((e) => ToolResultEntry.is(e) && e.byTaskId !== undefined)
    .reverse()
    .map((e) => ({
      callKey: String(e.byTaskId),
      tool: (e.model?.[0] as { toolName?: string }).toolName ?? '',
      said: (e.model?.[0] as { details?: ToolCards }).details,
    }));
  if (!results.length) return [];
  const claims = await d.inTx((tx) =>
    tx
      .select({
        callKey: aiOutletClaims.callKey,
        effect: aiOutletClaims.effectClass,
        status: aiOutletClaims.status,
        resultRef: aiOutletClaims.resultRef,
      })
      .from(aiOutletClaims)
      .where(
        and(
          eq(aiOutletClaims.durableSessionId, d.durableSessionId),
          inArray(
            aiOutletClaims.callKey,
            results.map((r) => r.callKey),
          ),
        ),
      ),
  );
  return results.flatMap(({ callKey, tool, said }) => {
    const c = claims.find((x) => x.callKey === callKey);
    if (!c || c.effect === 'read') return [];
    return [{ tool, outcome: outcomeOf(c, said) }];
  });
}

/** 一条通知最多 8000 字节；中文一个字 3 字节，再留出转义和别的字段 */
const DELTA_CHARS = 1500;
const DELTA_MS = 50;

/**
 * 逐字输出（§16.9）：不写库，攒 50 毫秒一批经 NOTIFY 交给各个接口进程，由它们转给看着这个会话的客户端。偏移按
 * UTF-16 码元；同一次生成里文字只会变长，换了尝试或回合就从 0 开始。纪元是这次持有的租约令牌。
 */
function textRelay(
  db: Db,
  lease: AiSessionLease,
): (sessionId: string, g: Generating | null) => void {
  const latest = new Map<string, Generating | null>();
  const sent = new Map<string, Generating>();
  let timer: NodeJS.Timeout | undefined;
  const flush = () => {
    timer = undefined;
    for (const [sessionId, g] of latest) {
      latest.delete(sessionId);
      if (!g) {
        sent.delete(sessionId);
        continue;
      }
      const before = sent.get(sessionId);
      const same =
        before &&
        before.turn === g.turn &&
        before.attempt === g.attempt &&
        g.text.startsWith(before.text);
      let offset = same ? before.text.length : 0;
      sent.set(sessionId, g);
      while (offset < g.text.length) {
        const piece = g.text.slice(offset, offset + DELTA_CHARS);
        const payload = JSON.stringify({
          s: sessionId,
          t: g.turn,
          a: g.attempt,
          e: lease.token,
          o: offset,
          x: piece,
        });
        db.pool.query('select pg_notify($1, $2)', [AI_DELTA_CHANNEL, payload]).catch(() => {});
        offset += piece.length;
      }
    }
  };
  return (sessionId, g) => {
    latest.set(sessionId, g);
    timer ??= setTimeout(flush, DELTA_MS);
  };
}
