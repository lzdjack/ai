// AI 的工具怎么接进 pi-durable（docs/06 §16.7）：每次调用先过 beforeTool（有没有插话、规则放不放行、要不要人
// 确认），执行一律从出口走（outlet.ts），停止和超时时立刻返回。给模型看的文字用英文，和仓库里其他提示词一致。
import {
  AI_REPORT_ENTRY,
  type AiActionTier,
  type AiCardField,
  type AiEffectClass,
  type AiSessionKind,
  type AiTaintSource,
} from '@cloudcraft/core-protocol';
import {
  defineTool,
  hook,
  InboxDoc,
  LiveDoc,
  ToolTask,
  type Context,
  type ConversationId,
  type EntryRecord,
  type FittedImage,
  type HookApi,
  type ToolArgs,
  type ToolRegistration,
} from '@cloudcraft/durable-session';
import { Value } from 'typebox/value';
import { and, desc, eq, gte, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { Db, Orm } from '../db/client.ts';
import type { ActionVia } from '../actions/run.ts';
import type { SpokenVia } from '../db/events.ts';
import { aiApprovals, aiInbox, aiRecordEntries, aiRecordSubmissions } from '../db/schema/index.ts';
import {
  ApprovalSettled,
  APPROVAL_KEY,
  insertCard,
  insertCards,
  passGate,
  voidCard,
  type CardDraft,
  type Gate,
} from './approvals.ts';
import {
  blockText,
  closedNow,
  guardOf,
  LATER,
  laterOf,
  markTaint,
  plan,
  READ_ONLY,
  recordBlock,
  setAside,
  type ActionClass,
  type AiReviewer,
  type BlockDraft,
  type GuardInput,
  type Plan,
} from './guard.ts';
import { routineScope } from '../service/ai-routine-service.ts';
import type { ModelGateway } from '../service/model-proxy.ts';
import { backupUnexamined, fastReviewer, gatewayOf } from '../service/ai-settings-service.ts';
import { countUsage } from '../service/ai-usage-service.ts';
import { tellLater } from './card-notice.ts';
import { mayHere, ONLY_LOOKS } from './global-rules.ts';
import { KEY_BLOCK, opens, underKey, type SessionKey } from './key-rules.ts';
import { OutletRefusedError, resumeClaim, throughOutlet, type LeftOpen } from './outlet.ts';
import type { ToolCards } from './read.ts';
import type { SpokenLine } from '../service/handoff-service.ts';
import { ASKED_KINDS, askOf, saidIn } from './refs.ts';
import { withAiSessionTx, type AiSessionLease } from './sessions.ts';
import type { AiWorkerSettings } from './settings.ts';
import type { FixedRule } from './role-rules.ts';
import { planLockedIn } from '../repo/plan-repo.ts';
import {
  AGREE_PLAN_TOOL,
  ASK_PERSON_TOOL,
  NOT_HERE_TOOL,
  PLAN_FIRST,
  TASK_STEPS_TOOL,
  WRITE_PLAN_TOOL,
} from './task-brief.ts';
import type { Trip } from './breaker.ts';
import type { StepDoor } from './step-door.ts';
import {
  aheadKey,
  brokeBefore,
  claimAhead,
  stepOf,
  turnSaid,
  type Said,
  type Step,
  type StepCall,
} from './same-step.ts';
import { TOO_MANY, type Unfinished } from './turn-end.ts';

export interface AiToolWho {
  sessionId: string;
  /** 以谁的身份办：会话主人（团队同事的会话为空），在哪个空间 */
  userId: string | null;
  workspaceId: string;
  /** 拿登录钥匙说的话：是哪把（key-rules.ts） */
  key?: SessionKey | null;
}

export interface AiToolCall extends AiToolWho {
  layoutSkill?: { skillId: string; skillVersionNo: number };
  /** 同一个调用每次都一样，目标系统靠它认出重来 */
  idempotencyKey: string;
  /** 这次调用在出口认领时记下的：哪个写入单位、以哪个令牌、第几个调用；执行器网关拿它核对（§16.8） */
  outlet: { durableSessionId: string; token: number; callKey: string };
  /** 用的哪台电脑（`env` 说的） */
  envId?: string;
  /** 这一回合的编号：按它查这一回合读没读过外部内容（§16.11） */
  turn?: number;
  /** 停止或超时；真正在干活的一方应当跟着停 */
  signal: AbortSignal;
  /** 这一回合在它之前的工具调用（`needsCalls` 的工具才有）：交卡时按它核对来源 */
  calls?: ReadonlyMap<string, TurnCall>;
  /** 这一回合人说的话（`needsSaid` 的工具才有） */
  said?: string;
  /** 同上，一句一条，带着附件和它在会话记录里的编号 */
  lines?: SpokenLine[];
  /** 这次调用是怎么来的（`needsSource` 的工具才有），记进操作记录 */
  source?: CallSource;
  /** 这次调用过了审查、规则或人的确认；直接做的和没认定的（`asked: 'submit'`）没有 */
  approved?: boolean;
}

/** 照哪句话做的、在哪种客户端上说的，出了确认卡的是谁点的（docs/10 §6.5）；都按会话记录查，不听模型说 */
export interface CallSource {
  /** 定时自己跑的没有人说话 */
  said?: { entryId: number; via: SpokenVia | null; at: Date | null };
  confirmed?: ActionVia['confirmed'];
}

/** 本回合的一次工具调用：模型看到的调用编号 → 哪个工具、成没成、返回给模型的文字 */
export interface TurnCall {
  tool: string;
  ok: boolean;
  text: string;
}

export interface AiTool {
  name: string;
  version: string;
  description: string;
  parameters: ToolRegistration['parameters'];
  effect: AiEffectClass;
  /** 这次不用往下走的（没有这件事、参数不对）：把原因告诉模型，不拿做不成的事去问人 */
  refuse?(args: object, who: AiToolWho): Promise<string | null>;
  /** 这次调用落在哪一档、用到哪项能力（§16.2 D10）；不写按 effect 推 */
  classify?(args: object, who: AiToolWho): ActionClass | Promise<ActionClass>;
  /**
   * 一个工具管很多件事的（做操作）：这一次算哪种副作用、读回来的是不是外部内容，按参数和过没过确认定。`effect` 写
   * 里面最重的；断了以后做没做过由出口认领按这一次的算（sys_claim_ai_outlet）
   */
  effectOf?(args: object, approved: boolean): { effect: AiEffectClass; taints?: AiTaintSource };
  /** 它返回的是外部内容：调用成功后这一回合算读过（§16.11） */
  taints?: AiTaintSource;
  /** 要知道这一回合读没读过外部内容（`AiToolCall.turn`）；只有要的工具才去读回合编号 */
  needsTurn?: boolean;
  /** 要读这一回合在它之前的工具调用（`AiToolCall.calls`） */
  needsCalls?: boolean;
  /** 要核对这一回合人的原话（`AiToolCall.said`） */
  needsSaid?: boolean;
  /** 要记下是照哪句话做的（`AiToolCall.source`） */
  needsSource?: boolean;
  /** 只在定时的回合里用（交卡）：不受冻结的工具限制，别的会话里拦下 */
  routineOnly?: boolean;
  /** 任务会话用不到：不给模型看，省掉每次请求都带的说明（§16.24）。只管看不看得到，权限照旧由各工具自己查 */
  notInTasks?: true;
  /**
   * 只在团队同事的回合里用，别的会话里拦下：true 是给单子分诊（06 §16.18.5），'request' 是给还没有单子的
   * 一句话找代码（§16.20.1 第 33 条）
   */
  triageOnly?: true | 'request';
  /** 地方已经知道、只看有没有人提过的回合里（§16.22 第 11 条）：也能用，或者只在那里用 */
  comparing?: true | 'only';
  /**
   * 人一说话就先查好，和话一起给模型（docs/10 §4.2、§12.3）：`words` 是那句话，`topicOf` 是话题挂着的单子；没有要查的
   * 是空。看不看得到和调它自己一样；不给别人写的字，所以不算读过外部内容。`rule` 说明这是什么，写在前面
   */
  ahead?: {
    rule: FixedRule;
    look(
      who: AiToolWho,
      asked: { words: string; topicOf: string | null; tickets: number; actions: number },
    ): Promise<string[]>;
  };
  /** 只看不改，但先后有意义（换话题、停下来问）：不和别的一起做 */
  inOrder?: true;
  /** 用哪台电脑；出口认领记下它，网关只给认领在那台电脑上的调用下发命令（§16.8） */
  env?(who: AiToolWho): Promise<string | null>;
  /** 一个工具管很多件事的：这次做的是哪件；登录钥匙按件勾（key-rules.ts）。不写就是工具自己 */
  does?(args: object): string;
  /** 做的是操作清单里的哪一个；做插件功能时没有 */
  op?(args: object): { id: string; looks?: boolean } | undefined;
  /** 确认卡上的「要做什么」，按参数生成 */
  describe(args: object, who: AiToolWho): string | Promise<string>;
  /** 确认卡上分行写的：发到、内容、第几轮……；label 已经是给人看的话 */
  fields?(args: object, who: AiToolWho): AiCardField[] | Promise<AiCardField[]>;
  /** text 和 images 给模型，cards 给人看、模型看不到 */
  run(
    args: object,
    call: AiToolCall,
  ): Promise<{
    text: string;
    images?: FittedImage[];
    resultRef?: string;
    cards?: ToolCards;
    /** 没做成：按业务规则退回来了 */
    refused?: true;
    /** 还没有结果（throughOutlet） */
    open?: LeftOpen;
  }>;
  /** 回合停下时这次调用还没有结果：让正替它跑着的东西也停下。不写就是没有东西在别处跑着 */
  halt?(args: object, call: AiToolCall): Promise<void>;
}

/** 写工具用：参数类型跟着 `parameters` 走（pi-durable 调用前按它校验） */
export const defineAiTool = <P extends object>(
  t: Omit<
    AiTool,
    | 'parameters'
    | 'describe'
    | 'does'
    | 'op'
    | 'run'
    | 'halt'
    | 'refuse'
    | 'classify'
    | 'effectOf'
    | 'fields'
  > & {
    parameters: ToolRegistration<P>['parameters'];
    describe(args: ToolArgs<P>, who: AiToolWho): string | Promise<string>;
    does?(args: ToolArgs<P>): string;
    op?(args: ToolArgs<P>): ReturnType<NonNullable<AiTool['op']>>;
    fields?(args: ToolArgs<P>, who: AiToolWho): AiCardField[] | Promise<AiCardField[]>;
    refuse?(args: ToolArgs<P>, who: AiToolWho): Promise<string | null>;
    classify?(args: ToolArgs<P>, who: AiToolWho): ActionClass | Promise<ActionClass>;
    effectOf?(args: ToolArgs<P>, approved: boolean): ReturnType<NonNullable<AiTool['effectOf']>>;
    run(args: ToolArgs<P>, call: AiToolCall): ReturnType<AiTool['run']>;
    halt?(args: ToolArgs<P>, call: AiToolCall): Promise<void>;
  },
): AiTool => t as unknown as AiTool;

export interface AiToolSession {
  id: string;
  ownerUserId: string | null;
  kind: AiSessionKind;
  taskId: string | null;
  /** 项目对话：哪个项目 */
  projectId: string | null;
  /** 工作项话题：关于哪张单 */
  workItemId: string | null;
  /** 关于一份 Skill 或开工向导的话题 */
  aboutKind: string | null;
  aboutId: string | null;
  /** 找代码的会话，但地方已经知道，只看有没有人提过 */
  comparing: boolean;
  /** 拿哪把登录钥匙开的对话 */
  key: SessionKey | null;
  /** 说话的那边能显示什么 */
  show: string | null;
}

/** 团队同事的这个会话能用它：给单子分诊的和找代码的各有各的一组 */
export const forTriage = (
  t: Pick<AiTool, 'triageOnly' | 'comparing'>,
  s: Pick<AiToolSession, 'aboutKind' | 'comparing'>,
) =>
  s.aboutKind !== 'request'
    ? t.triageOnly === true
    : t.triageOnly === 'request' && (s.comparing ? !!t.comparing : t.comparing !== 'only');

/** 任务会话里给模型看的（§16.24）：交定时结果的也不给 */
export const forTask = (t: Pick<AiTool, 'notInTasks' | 'routineOnly'>) =>
  !t.notInTasks && !t.routineOnly;

/** 参数超过这么长的卡只在电脑上答：手机上看不全（§16.10 第 1 条，07 G6 有靠超长参数绕过规则的事故） */
export const MOBILE_ARGS_MAX = 16_000;
/** 卡上记的规则版本：五层规则（AC4） */
const POLICY_VERSION = 'guard-1';

/** 工具没说自己落在哪一档时按 effect 推 */
const TIER_OF: Record<AiEffectClass, AiActionTier> = {
  read: 'read',
  idempotent: 'workspace',
  irreversible: 'external_write',
  formal_request: 'external_write',
};

/** 卡上标高风险的档：对外写和不能撤回的 */
const HIGH_RISK: readonly AiActionTier[] = ['external_write', 'irreversible'];

/** 没人在看的会话，卡过期得快 */
const BACKGROUND: readonly AiSessionKind[] = ['routine_run', 'triage'];

const NOT_RUN = {
  interjected: 'Not executed: the user sent a new message first. Read it before you go on.',
  stopped: 'Not executed: the user stopped this turn.',
  denied: 'Not executed: the user declined this action. Do not try it again unless asked to.',
  expired: 'Not executed: nobody confirmed this action in time.',
  earlier_failed:
    'Not executed: an earlier change in this same step was not made, and this one may depend on it. Look at what went wrong. If this one does not need the earlier one, call it again; otherwise say what was done and what was not.',
};
const MAYBE_RUN =
  'Interrupted: this action may have been carried out. Check the current state before you decide whether to do it again.';
const OUT_OF_ROUTINE =
  'Not executed: this routine may use only the tools the person allowed when it was set up. Do the job with those, or say what is missing.';
const ROUTINE_ONLY =
  'Not executed: this tool is for scheduled runs only. Answer here in plain text.';
const TRIAGE_OUT_OF_SCOPE = 'Not executed: this session may only use the tools it was given.';
const TRIAGE_ONLY = 'Not executed: this tool is for team intake triage only.';
const REFUSED = {
  already_claimed: MAYBE_RUN,
  approval_invalid: 'Not executed: the confirmation does not cover this action.',
  call_changed: 'Not executed: this action changed since it was first sent.',
};

export interface ToolDeps {
  layoutSkill?(id: ConversationId, first?: number): AiToolCall['layoutSkill'];
  db: Db;
  lease: AiSessionLease;
  settings: AiWorkerSettings;
  door: StepDoor;
  /** 自动审查；没有就转给人 */
  reviewer: AiReviewer | null;
  session(conversationId: ConversationId): Promise<AiToolSession>;
  /** 停下这一回合 */
  trip: Trip;
}

const CARD = 'cc.approval_id';
/** 这次调用改了什么，做完写进结果给人看 */
const DID = 'cc.did';

/**
 * 能不能和同一步里别的查询一起做：只看不改、不用电脑、不看前面查过什么的。同一步里有一个不能，整步就一件一件照顺序做，
 * 所以改东西的永远不会和别的一起跑
 */
const atOnce = (t: AiTool) =>
  t.effect === 'read' && !t.effectOf && !t.env && !t.needsCalls && !t.triageOnly && !t.inOrder;

export function toolRegistration(t: AiTool, d: ToolDeps): ToolRegistration {
  return defineTool<object>({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    // 不可逆的中断后不重跑；其余用同一个幂等键再来一次（§16.6）
    executionMode: atOnce(t) ? 'parallel' : 'sequential',
    replay: t.effect === 'irreversible' && !t.effectOf ? 'unsafe' : 'safe',
    async execute(input, api, context) {
      const args = input as object;
      const say = (
        text: string,
        isError = false,
        cards?: ToolCards,
        images: FittedImage[] = [],
      ) => ({
        output: [
          { type: 'text' as const, text },
          ...images.map((x) => ({ type: 'image' as const, ...x })),
        ],
        isError,
        ...(cards
          ? {
              details: JSON.parse(
                JSON.stringify(
                  cards.layout_draft
                    ? {
                        ...cards,
                        layout_draft: {
                          ...cards.layout_draft,
                          can_save: false,
                          view: {
                            ...cards.layout_draft.view,
                            layout: null,
                            can_edit: false,
                            spec: null,
                          },
                        },
                      }
                    : cards,
                ),
              ) as never,
            }
          : {}),
      });
      const { id: sessionId, ownerUserId, kind, key } = await d.session(api.conversationId);
      const approvalId = await api.memo<string>(CARD, context);
      const did = await api.memo<string>(DID, context);
      const { effect, taints } = t.effectOf?.(args, approvalId !== undefined) ?? t;
      const late = AbortSignal.timeout(d.settings.toolCallMs);
      const signal = context.abortSignal ? AbortSignal.any([context.abortSignal, late]) : late;
      // 不在这里等：pi-durable 已经记下这次调用开始了，此时停住再换人，不可逆的会被当成结果不确定
      const leave = d.door.begin();
      try {
        const who = { sessionId, userId: ownerUserId, workspaceId: d.lease.workspaceId, key };
        const envId = (await t.env?.(who)) ?? undefined;
        const callKey = String(api.taskId);
        const live =
          taints || t.needsTurn || t.needsCalls || t.needsSaid || t.needsSource
            ? (await api.snapshot(LiveDoc, api.conversationId, context))?.run
            : undefined;
        const turn = taints || t.needsTurn ? live?.inputs[0] : undefined;
        const sofar =
          t.needsCalls || t.needsSaid
            ? await withAiSessionTx(
                d.db,
                d.lease,
                (tx) =>
                  turnSoFar(tx, d.lease.durableSessionId, Number(api.conversationId), live?.first),
                d.settings,
              )
            : undefined;
        const source = t.needsSource
          ? await withAiSessionTx(
              d.db,
              d.lease,
              (tx) =>
                sourceOf(
                  tx,
                  d.lease.durableSessionId,
                  Number(api.conversationId),
                  live,
                  approvalId,
                ),
              d.settings,
            )
          : undefined;
        const work = throughOutlet(
          d.db,
          {
            lease: d.lease,
            callKey,
            sessionId,
            tool: { name: t.name, version: t.version, effect },
            args,
            approvalId,
            envId,
            signal,
          },
          async (idempotencyKey) => {
            const r = await t.run(args, {
              ...who,
              layoutSkill:
                t.name === 'draft_layout'
                  ? d.layoutSkill?.(api.conversationId, live?.first)
                  : undefined,
              idempotencyKey,
              outlet: {
                durableSessionId: d.lease.durableSessionId,
                token: d.lease.token,
                callKey,
              },
              envId,
              turn,
              signal,
              ...(t.needsCalls ? { calls: sofar?.calls } : {}),
              ...(t.needsSaid ? { said: sofar?.said, lines: sofar?.lines } : {}),
              ...(source ? { source } : {}),
              ...(approvalId === undefined ? {} : { approved: true }),
            });
            return { value: r, resultRef: r.resultRef, refused: r.refused, open: r.open };
          },
        );
        // 停止和超时不等它：不理会信号的那次在后面自己做完，按认领时的令牌回报结果
        work.catch(() => {});
        const r = await Promise.race([work, aborted(signal)]);
        if (taints) {
          if (turn !== undefined)
            await withAiSessionTx(
              d.db,
              d.lease,
              (tx) => markTaint(tx, sessionId, turn, taints),
              d.settings,
            );
        }
        // 定时和分诊回合里结果带上调用编号：交卡和交分诊结果时每条建议写明出自哪一次（§16.19 校验第 2 条）
        return say(
          kind === 'routine_run' || kind === 'triage'
            ? `${r.text}\n[call id: ${api.callId}]`
            : r.text,
          false,
          did || r.open === 'working'
            ? {
                ...r.cards,
                ...(did ? { did } : {}),
                ...(did && r.refused ? { refused: true } : {}),
                ...(r.open === 'working' ? { working: true } : {}),
              }
            : r.cards,
          r.images,
        );
      } catch (e) {
        if (e instanceof OutletRefusedError && e.answer !== 'lease_lost')
          return say(REFUSED[e.answer], true);
        if (late.aborted && !context.abortSignal?.aborted)
          return say(effect === 'read' ? 'Timed out.' : `Timed out. ${MAYBE_RUN}`, true);
        throw e;
      } finally {
        leave();
      }
    },
  });
}

/** 让一次停下时还没有结果的调用在别处也停下（`AiTool.halt`）；`ms` 内没办成就算了，它自己的时限照旧管着 */
export async function haltCall(
  tools: readonly AiTool[],
  d: { db: Db; lease: AiSessionLease },
  ownerUserId: string | null,
  { claim, args }: Unfinished,
  ms: number,
): Promise<void> {
  const tool = tools.find((t) => t.name === claim.tool.name);
  if (!tool?.halt) return;
  const idempotencyKey = await resumeClaim(d.db, d.lease, claim);
  if (!idempotencyKey) return;
  const { workspaceId, durableSessionId, token } = d.lease;
  await tool.halt(args, {
    sessionId: claim.sessionId,
    userId: ownerUserId,
    workspaceId,
    idempotencyKey,
    outlet: { durableSessionId, token, callKey: claim.callKey },
    ...(claim.envId ? { envId: claim.envId } : {}),
    signal: AbortSignal.timeout(ms),
  });
}

function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

export const toolGate = (tools: readonly AiTool[], d: ToolDeps) =>
  hook(ToolTask, {
    async beforeTool(call, api, context) {
      const tool = tools.find((t) => t.name === call.name);
      if (!tool) return undefined;
      const leave = await d.door.enter(context.abortSignal);
      try {
        return await decide(tools, tool, call, d, api, context);
      } finally {
        leave();
      }
    },
  });

async function decide(
  tools: readonly AiTool[],
  tool: AiTool,
  call: { id: string; arguments: object },
  d: ToolDeps,
  api: HookApi,
  context: Context,
) {
  const args = call.arguments;
  // 已经交给 pi-durable、等这一批工具结束再读的插话
  const inbox = await api.snapshot(InboxDoc, api.conversationId, context);
  if (inbox?.items.some((i) => i.mode === 'steer')) return { block: NOT_RUN.interjected };
  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const session = await d.session(api.conversationId);
  const at = { sessionId: session.id, callKey: String(api.taskId) };
  const inTx = <T>(fn: (tx: Orm) => Promise<T>) => withAiSessionTx(d.db, d.lease, fn, d.settings);
  // 只查和分派的对话动不了手，点过的卡也放不过去（docs/10 §17.16 第 8 条）
  const reads = async () => (await classOf(tool, args, whoOf(session, d))).tier === 'read';
  if (!(await mayHere(session, tool, args, reads))) return { block: ONLY_LOOKS };
  // 说了先看计划、还没点头：会改东西的全拦，点了确认卡也不放（docs/10 §17.15 第 12 条）
  if (
    session.kind === 'task' &&
    !BEFORE_PLAN.includes(tool.name) &&
    (await classOf(tool, args, whoOf(session, d))).tier !== 'read' &&
    (await inTx((tx) => planLockedIn(tx, session.id)))
  )
    return { block: `Not done: ${PLAN_FIRST}` };
  // 同一步里还有别的调用：前面没做成的后面停下，先一起出好的卡认过来，后面的能和这件合成一张
  const slots = live?.tools ?? [];
  const nth = slots.findIndex((s) => s.callId === call.id);
  const step =
    slots.length > 1 && inStep(tool) ? await stepOf(api, live?.run?.first, call.id, context) : null;
  if (step && nth > 0) {
    await inTx((tx) =>
      claimAhead(tx, d.lease.durableSessionId, aheadKey(step, call.id), at.callKey),
    );
    const tierOf = async (t: AiTool | undefined, a: object | undefined) =>
      t && a && inStep(t) ? (await classOf(t, a, whoOf(session, d))).tier : 'read';
    const broke =
      (await tierOf(tool, args)) !== 'read' &&
      (await brokeBefore(slots.slice(0, nth), {
        api,
        context,
        inTx,
        durableSessionId: d.lease.durableSessionId,
        sessionId: session.id,
        tierOf: (s) =>
          tierOf(
            tools.find((t) => t.name === s.name),
            step.calls.find((c) => c.id === s.callId)?.arguments,
          ),
      }));
    if (broke) {
      await inTx((tx) => voidCard(tx, d.lease, session.id, at.callKey, 'earlier_failed'));
      return { block: NOT_RUN.earlier_failed };
    }
  }
  const answer = await api.readSignal(ApprovalSettled, APPROVAL_KEY, context);
  const gateNow = () =>
    inTx((tx) =>
      passGate(tx, d.lease, {
        call: at,
        turn: live?.run?.inputs ?? [],
        expired: answer?.kind === 'expired',
      }),
    );
  let gate: Gate = await gateNow();
  // 头一回到这里：按五层规则定（卡已经出过就按卡，不再重判一次）
  if (gate.kind === 'none') {
    let said: Promise<Said> | undefined;
    const ruled = await rule(
      tool,
      args,
      d,
      session,
      at,
      { conversationId: api.conversationId, ...live?.run },
      (did) => api.memo(DID, did, context),
      () => (said ??= turnSaid(api, live?.run?.first, call.id, context)),
      step && { step, rest: restOf(step, call.id, slots, tools) },
    );
    if (ruled) return ruled;
    gate = await gateNow();
  }
  if (gate.kind === 'interjected') return { block: NOT_RUN.interjected };
  if (gate.kind === 'none') return undefined;
  switch (gate.status) {
    case 'pending':
      return {
        sleep: { signals: [ApprovalSettled.key(APPROVAL_KEY)], until: gate.expiresAt },
      };
    case 'approved':
      {
        const { tier } = await classOf(tool, args, whoOf(session, d));
        const closed = await inTx((tx) => closedNow(tx, tool.does?.(args), tier));
        if (closed) return { block: blockText(closed) };
      }
      // 先一起出好的那件没有走 rule，改了什么在这里记
      if (gate.tier !== 'read' && inStep(tool) && session.kind !== 'task')
        await api.memo(DID, gate.description, context);
      await api.memo(CARD, gate.id, context);
      return undefined;
    case 'voided':
      return { block: NOT_RUN[gate.voidReason ?? 'interjected'] };
    case 'denied':
    case 'expired':
      return { block: NOT_RUN[gate.status] };
  }
}

/** 点头以前也能用的：报步骤、问人、写计划、点头、打开网页看、说代码不在这里；只读的不用列 */
const BEFORE_PLAN = [
  TASK_STEPS_TOOL,
  ASK_PERSON_TOOL,
  WRITE_PLAN_TOOL,
  AGREE_PLAN_TOOL,
  NOT_HERE_TOOL,
  'computer_browser_open',
  'computer_browser_look',
];

/** 和同一步里别的事一起算的：在电脑上跑的命令各归各，只看不改的可以一起做、没有先后 */
const inStep = (t: AiTool) => !t.env && !atOnce(t);

const whoOf = (session: AiToolSession, d: ToolDeps): AiToolWho => ({
  sessionId: session.id,
  userId: session.ownerUserId,
  workspaceId: d.lease.workspaceId,
  key: session.key,
});

const classOf = async (tool: AiTool, args: object, who: AiToolWho): Promise<ActionClass> =>
  (await tool.classify?.(args, who)) ?? { tier: TIER_OF[tool.effect] };

/** 同一步里排在它后面、参数也对得上的 */
function restOf(
  step: Step,
  callId: string,
  slots: readonly { callId: string; unoffered?: true }[],
  tools: readonly AiTool[],
): { tool: AiTool; call: StepCall }[] {
  return step.calls.slice(step.calls.findIndex((c) => c.id === callId) + 1).flatMap((call) => {
    const tool = tools.find((t) => t.name === call.name);
    const offered = slots.some((s) => s.callId === call.id && !s.unoffered);
    return tool && offered && inStep(tool) && Value.Check(tool.parameters, call.arguments)
      ? [{ tool, call }]
      : [];
  });
}

/** 一次调用要做什么、落在哪一档；做不成的、钥匙不让的是一句给模型的说明 */
async function weigh(
  tool: AiTool,
  args: object,
  d: ToolDeps,
  session: AiToolSession,
  callKey: string,
  turn: number | undefined,
): Promise<{ block: string } | GuardInput> {
  const who = whoOf(session, d);
  const { key } = session;
  if (key && !opens(key, tool, args)) return { block: KEY_BLOCK };
  const refused = await tool.refuse?.(args, who);
  if (refused) return { block: refused };
  const own = await classOf(tool, args, who);
  const cls = key ? underKey(key, tool, args, own) : own;
  if (!cls) return { block: KEY_BLOCK };
  return {
    sessionId: session.id,
    callKey,
    ownerUserId: session.ownerUserId,
    turn,
    tool: tool.name,
    args,
    does: tool.does?.(args),
    action: await tool.describe(args, who),
    cls,
    fields: (await tool.fields?.(args, who)) ?? [],
    task: session.kind === 'task',
    outside: key?.use === 'others',
  };
}

/** 自动审查问谁 */
interface ReviewModels {
  gateway: ModelGateway | null;
  fast: string | null;
}
const NO_MODELS: ReviewModels = { gateway: null, fast: null };
const reviewModels = async (tx: Orm): Promise<ReviewModels> => ({
  gateway: await gatewayOf(tx),
  fast: await fastReviewer(tx),
});

/**
 * 能力开关、档位、规则、污染、自动审查（guard.ts）。拦下时返回给模型的说明；放行或出了卡返回 null，
 * 由调用方再读卡。`with` 是同一步里排在后面的：这一件要人点时，后面也要点的一起出卡（docs/10 §4.7）。
 */
async function rule(
  tool: AiTool,
  args: object,
  d: ToolDeps,
  session: AiToolSession,
  at: { sessionId: string; callKey: string },
  run: { conversationId: ConversationId; inputs?: readonly number[]; first?: number },
  keep: (did: string) => Promise<unknown>,
  said: () => Promise<Said>,
  after: { step: Step; rest: { tool: AiTool; call: StepCall }[] } | null,
): Promise<{ block: string } | null> {
  const inTx = <T>(fn: (tx: Orm) => Promise<T>) => withAiSessionTx(d.db, d.lease, fn, d.settings);
  // 团队同事的回合只用给它的那几个工具，都只读或只交结果，不走确认卡（06 §16.18.5、§16.18.13、§16.20.1 第 33 条）
  if (session.kind === 'triage') {
    if (!forTriage(tool, session)) return { block: TRIAGE_OUT_OF_SCOPE };
    return null;
  }
  if (tool.triageOnly) return { block: TRIAGE_ONLY };
  // 定时的会话只用建的时候冻结的那几样（D13）；交卡的工具只在定时里有
  if (session.kind === 'routine_run') {
    const scope = await inTx((tx) => routineScope(tx, session.id));
    if (!tool.routineOnly && !scope.includes(tool.name)) return { block: OUT_OF_ROUTINE };
  } else if (tool.routineOnly) return { block: ROUTINE_ONLY };
  const { key } = session;
  const g = await weigh(tool, args, d, session, at.callKey, run.inputs?.[0]);
  if ('block' in g) return g;
  const { cls } = g;
  let rest: GuardInput[] | undefined;
  // 对话里的才管；修单的任务有自己的检查（docs/10 §11.6）
  const unexamined =
    cls.tier !== 'read' &&
    session.kind !== 'task' &&
    (await inTx((tx) => backupUnexamined(tx))) &&
    (await said()).backup;
  if (unexamined) g.unexamined = true;
  /** 同一步里排在后面、做得成又会改东西的 */
  const others = async () => {
    if (rest) return rest;
    const all: GuardInput[] = [];
    for (const { tool, call } of after?.rest ?? []) {
      const x = await weigh(
        tool,
        call.arguments,
        d,
        session,
        aheadKey(after!.step, call.id),
        run.inputs?.[0],
      );
      if (!('block' in x) && x.cls.tier !== 'read') all.push(unexamined ? { ...x, unexamined } : x);
    }
    return (rest = all);
  };
  // 一次回答里改满了就停下来问人（docs/10 §6.4），要改很多处时先问；修单的任务在自己的电脑和分支上改，有它自己的上限
  if (cls.tier !== 'read' && inStep(tool) && session.kind !== 'task') {
    const { done, guard, asked } = await inTx(async (tx) => ({
      ...(await changedIn(tx, d.lease.durableSessionId, run)),
      guard: await guardOf(tx),
    }));
    if (done >= guard.max_changes) {
      d.trip(run.conversationId, 'too_many_changes');
      return { block: TOO_MANY };
    }
    if (!asked && done + 1 + (after?.rest.length ?? 0) >= guard.ask_from) {
      const total = done + 1 + (await others()).length;
      if (total >= guard.ask_from) for (const x of [g, ...rest!]) x.total = total;
    }
    await keep(g.action);
  }
  /** 记下被拦的；外面的人要做的、得主人点头的，告诉主人 */
  const block = async (tx: Orm, tier: AiActionTier, b: BlockDraft) => {
    const fresh = await recordBlock(tx, d.lease.workspaceId, g, tier, b);
    if (fresh && g.outside && b.kind === LATER.kind)
      await tellLater(tx, {
        workspaceId: d.lease.workspaceId,
        ownerUserId: session.ownerUserId!,
        ...at,
        key: key!.name,
      });
  };
  const origin = BACKGROUND.includes(session.kind) ? 'background' : 'foreground';
  const card = (g: GuardInput, more: Partial<CardDraft>): CardDraft => ({
    sessionId: g.sessionId,
    callKey: g.callKey,
    toolName: g.tool,
    args: g.args,
    description: g.action,
    fields: g.fields,
    rationale: null,
    tier: g.cls.tier,
    riskLevel: HIGH_RISK.includes(g.cls.tier) ? 'high' : 'normal',
    policyVersion: POLICY_VERSION,
    origin,
    mobileAllowed: JSON.stringify(g.args).length <= MOBILE_ARGS_MAX,
    strongAuth: false,
    taintSources: [],
    canRemember: false,
    reviewFailed: false,
    eligible: session.ownerUserId ? [session.ownerUserId] : [],
    ttlMs: d.settings.approvalMs[origin],
    total: g.total ?? null,
    unexamined: !!g.unexamined,
    ...more,
  });
  const asking = (g: GuardInput, p: Extract<Plan, { kind: 'ask' }>, rationale: string | null) =>
    card(g, {
      strongAuth: p.strongAuth,
      taintSources: p.taint,
      canRemember: p.canRemember,
      rationale,
    });
  /** 自动审查没认定、要人点的 */
  const unsure = (
    g: GuardInput,
    p: Extract<Plan, { kind: 'review' }>,
    failed: boolean,
    rationale: string | null,
  ) =>
    card(g, {
      reviewFailed: failed,
      taintSources: p.taint,
      canRemember: !p.taint.length && !g.cls.asked,
      rationale,
    });
  // 自动审查只看用户原话和要做的动作（D10 第 4 层），不给工具输出和 AI 的说明；在事务外调模型
  const review = async (g: GuardInput, chosen: string, by: ReviewModels) => {
    // 这一回合没有人说话（系统说事情到哪了）：没有原话可对，不用审，问人
    if (!(await said()).words) return g.cls.asked ? { allow: false, reason: '' } : null;
    // 没另外选审查模型的用快的，快的要考过（docs/10 §12.3）；它没答上来再问一次主力模型
    const fast = !chosen && by.fast;
    return (fast && (await reviewBy(g, fast, by.gateway))) || reviewBy(g, chosen, by.gateway);
  };
  const reviewBy = async (g: GuardInput, model: string, gateway: ModelGateway | null) =>
    d.reviewer
      ? d
          .reviewer({
            words: (await said()).words,
            action: `${g.action}\n${g.tool} ${JSON.stringify(g.args)}`,
            model,
            gateway,
            signal: AbortSignal.timeout(d.settings.reviewMs),
            onUsed: (u) =>
              inTx((tx) =>
                countUsage(tx, d.lease.workspaceId, {
                  ...u,
                  userId: session.ownerUserId,
                  accessKeyId: session.key?.id,
                  source: 'review',
                }),
              ),
          })
          .catch(() => null)
      : null;
  // 人说过就直接做的那几样，审查说没提过时改成问人，不拦死（§16.20.1 U4）
  const asks = (g: GuardInput, v: Awaited<ReturnType<typeof review>>) =>
    !v || (!v.allow && !!g.cls.asked);
  /** 出这一件的卡，后面也要人点的合在一起；审查认定了的后面几件记成已批，轮到时不用再审 */
  const ask = async (first: CardDraft) => {
    const plans: { g: GuardInput; p: Plan }[] = [];
    const more = await others();
    const by = await inTx(async (tx) => {
      for (const g of more) plans.push({ g, p: await plan(tx, g, true) });
      return plans.some((x) => x.p.kind === 'review') ? reviewModels(tx) : NO_MODELS;
    });
    const drafts = await Promise.all(
      plans.map(async ({ g, p }) => {
        if (p.kind === 'ask') return asking(g, p, null);
        if (p.kind !== 'review') return null;
        const v = await review(g, p.model, by);
        if (!asks(g, v)) return v!.allow ? card(g, { decided: { via: 'auto_review' } }) : null;
        return g.cls.asked === 'submit' || setAside(g) ? null : unsure(g, p, !v, null);
      }),
    );
    await inTx((tx) => insertCards(tx, d.lease, [first, ...drafts.filter((x) => x !== null)]));
  };
  const p = await inTx(async (tx) => {
    const p = await plan(tx, g);
    const by = p.kind === 'review' ? await reviewModels(tx) : NO_MODELS;
    if (p.kind === 'block') await block(tx, p.tier, p.block);
    if (p.kind === 'pass') await insertCard(tx, d.lease, card(g, { decided: p.decided }));
    return { ...p, by };
  });
  if (p.kind === 'block') {
    if (p.block.reason === READ_ONLY.reason && g.task) d.trip(run.conversationId, 'read_only');
    return { block: blockText(p.block, g.outside) };
  }
  // 要人看的卡带上 AI 自己说的话；直接做的不读会话记录
  if (p.kind === 'ask') await ask(asking(g, p, (await said()).rationale));
  if (p.kind !== 'review') return null;
  const verdict = await review(g, p.model, p.by);
  if (asks(g, verdict)) {
    // 教一次：认不定是人说的也不出卡，由工具只算提交
    if (cls.asked === 'submit') return null;
    if (!setAside(g)) {
      await ask(unsure(g, p, !verdict, (await said()).rationale));
      return null;
    }
  }
  const no = asks(g, verdict)
    ? laterOf(g)
    : verdict!.allow
      ? null
      : { kind: 'auto_review' as const, reason: verdict!.reason };
  await inTx(async (tx) => {
    if (no) await block(tx, p.tier, no);
    else await insertCard(tx, d.lease, card(g, { decided: { via: 'auto_review' } }));
  });
  return no ? { block: blockText(no, g.outside) } : null;
}

const textOf = (c: string | readonly { type: string; text?: string }[]) =>
  typeof c === 'string'
    ? c
    : c.flatMap((x) => (x.type === 'text' && x.text ? [x.text] : [])).join('\n');

/** 这一回合（从 `first` 起）人说的话、工具调用和结果，按会话记录读 */
async function turnSoFar(
  tx: Orm,
  durableSessionId: string,
  conversationId: number,
  first: number | undefined,
): Promise<{ calls: Map<string, TurnCall>; said: string; lines: SpokenLine[] }> {
  const calls = new Map<string, TurnCall>();
  const said: string[] = [];
  const lines: SpokenLine[] = [];
  if (first === undefined) return { calls, said: '', lines };
  const rows = await tx
    .select({ id: aiRecordEntries.id, record: aiRecordEntries.record })
    .from(aiRecordEntries)
    .where(
      and(
        eq(aiRecordEntries.durableSessionId, durableSessionId),
        eq(aiRecordEntries.conversationId, conversationId),
        gte(aiRecordEntries.id, first),
      ),
    )
    .orderBy(aiRecordEntries.id);
  for (const x of rows) {
    const record = x.record as EntryRecord;
    const m = record.model?.[0];
    if (m?.role === 'user' && record.kind !== AI_REPORT_ENTRY) said.push(saidIn(record));
    const ask = askOf(record);
    if (ask && !ask.handoff?.recorded) lines.push({ entryId: x.id, ask });
    if (m?.role === 'toolResult')
      calls.set(m.toolCallId, { tool: m.toolName, ok: !m.isError, text: textOf(m.content) });
  }
  return { calls, said: said.join('\n\n'), lines };
}

/** 这一回合已经改了几处：结果里写着改了什么、又真做成了的；要改很多处的那一问人点过没有 */
async function changedIn(
  tx: Orm,
  durableSessionId: string,
  run: { conversationId: ConversationId; first?: number },
): Promise<{ done: number; asked: boolean }> {
  if (run.first === undefined) return { done: 0, asked: false };
  const details = sql`${aiRecordEntries.record} -> 'model' -> 0 -> 'details'`;
  const here = and(
    eq(aiRecordEntries.durableSessionId, durableSessionId),
    eq(aiRecordEntries.conversationId, Number(run.conversationId)),
    gte(aiRecordEntries.id, run.first),
  );
  const [agreed] = await tx
    .select({ id: aiApprovals.id })
    .from(aiApprovals)
    .innerJoin(
      aiRecordEntries,
      sql`${aiRecordEntries.record} ->> 'byTaskId' = ${aiApprovals.callKey}`,
    )
    .where(
      and(
        eq(aiApprovals.durableSessionId, durableSessionId),
        eq(aiApprovals.status, 'approved'),
        isNotNull(aiApprovals.total),
        here,
      ),
    )
    .limit(1);
  return {
    done: await tx.$count(
      aiRecordEntries,
      and(here, sql`${details} ->> 'did' is not null and ${details} ->> 'refused' is null`),
    ),
    asked: !!agreed,
  };
}

/** 这次调用照的是这一回合里人说的最后一句；那句话从哪种客户端来，收件时按登录身份记着 */
async function sourceOf(
  tx: Orm,
  durableSessionId: string,
  conversationId: number,
  run: { inputs: readonly number[]; first?: number } | undefined,
  approvalId: string | undefined,
): Promise<CallSource> {
  const [entry] = run
    ? await tx
        .select({
          id: aiRecordEntries.id,
          at: sql<string | null>`${aiRecordEntries.record} -> 'model' -> 0 ->> 'timestamp'`,
        })
        .from(aiRecordEntries)
        .where(
          and(
            eq(aiRecordEntries.durableSessionId, durableSessionId),
            eq(aiRecordEntries.conversationId, conversationId),
            gte(aiRecordEntries.id, run.first ?? 0),
            inArray(sql`${aiRecordEntries.record} ->> 'kind'`, ASKED_KINDS),
          ),
        )
        .orderBy(desc(aiRecordEntries.id))
        .limit(1)
    : [];
  const [from] =
    entry && run!.inputs.length
      ? await tx
          .select({ channel: aiInbox.channel })
          .from(aiRecordSubmissions)
          // 请求编号按 JSON 文字存（pg-storage.ts 的 enc）
          .innerJoin(
            aiInbox,
            eq(sql`to_json(${aiInbox.id}::text)::text`, aiRecordSubmissions.requestId),
          )
          .where(
            and(
              eq(aiRecordSubmissions.durableSessionId, durableSessionId),
              eq(aiRecordSubmissions.conversationId, conversationId),
              inArray(aiRecordSubmissions.id, [...run!.inputs]),
              ne(aiInbox.channel, 'app'),
            ),
          )
          .orderBy(desc(aiRecordSubmissions.id))
          .limit(1)
      : [];
  const [card] = approvalId
    ? await tx
        .select({
          by: aiApprovals.decidedBy,
          via: aiApprovals.decidedVia,
          text: aiApprovals.systemDescription,
          fields: aiApprovals.fields,
        })
        .from(aiApprovals)
        .where(and(eq(aiApprovals.id, approvalId), isNotNull(aiApprovals.decidedBy)))
    : [];
  return {
    ...(entry
      ? {
          said: {
            entryId: entry.id,
            via: (from?.channel as SpokenVia) ?? null,
            at: entry.at ? new Date(Number(entry.at)) : null,
          },
        }
      : {}),
    ...(card
      ? {
          confirmed: {
            by: card.by!,
            via: card.via as SpokenVia,
            card: { text: card.text, fields: card.fields as AiCardField[] },
          },
        }
      : {}),
  };
}
