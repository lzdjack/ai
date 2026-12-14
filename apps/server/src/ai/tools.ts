// AI 的工具怎么接进 pi-durable（docs/06 §16.7）：每次调用先过 beforeTool（有没有插话、规则放不放行、要不要人
// 确认），执行一律从出口走（outlet.ts），停止和超时时立刻返回。给模型看的文字用英文，和仓库里其他提示词一致。
import type { AiEffectClass, AiSessionKind } from '@cloudcraft/core-protocol';
import {
  defineTool,
  hook,
  InboxDoc,
  LiveDoc,
  ToolTask,
  type Context,
  type ConversationId,
  type HookApi,
  type ToolArgs,
  type ToolRegistration,
} from '@cloudcraft/durable-session';
import type { Db } from '../db/client.ts';
import { ApprovalSettled, APPROVAL_KEY, passGate, type CardDraft, type Gate } from './approvals.ts';
import { OutletRefusedError, throughOutlet } from './outlet.ts';
import type { ToolCards } from './read.ts';
import { withAiSessionTx, type AiSessionLease } from './sessions.ts';
import type { AiWorkerSettings } from './settings.ts';
import type { StepDoor } from './step-door.ts';

export interface AiToolCall {
  sessionId: string;
  /** 以谁的身份办：会话主人（团队同事的会话为空），在哪个空间 */
  userId: string | null;
  workspaceId: string;
  /** 同一个调用每次都一样，目标系统靠它认出重来 */
  idempotencyKey: string;
  /** 停止或超时；真正在干活的一方应当跟着停 */
  signal: AbortSignal;
}

export interface AiTool {
  name: string;
  version: string;
  description: string;
  parameters: ToolRegistration['parameters'];
  effect: AiEffectClass;
  /** 确认卡上的「要做什么」，按参数生成 */
  describe(args: object): string;
  /** text 给模型，cards 给人看、模型看不到 */
  run(
    args: object,
    call: AiToolCall,
  ): Promise<{ text: string; resultRef?: string; cards?: ToolCards }>;
}

/** 写工具用：参数类型跟着 `parameters` 走（pi-durable 调用前按它校验） */
export const defineAiTool = <P extends object>(
  t: Omit<AiTool, 'parameters' | 'describe' | 'run'> & {
    parameters: ToolRegistration<P>['parameters'];
    describe(args: ToolArgs<P>): string;
    run(args: ToolArgs<P>, call: AiToolCall): ReturnType<AiTool['run']>;
  },
): AiTool => t as unknown as AiTool;

export interface AiToolSession {
  id: string;
  ownerUserId: string | null;
  kind: AiSessionKind;
  taskId: string | null;
  /** 工作项话题：关于哪张单 */
  workItemId: string | null;
  /** 关于一份 Skill 或开工向导的话题 */
  aboutKind: string | null;
  aboutId: string | null;
}

export type AiVerdict =
  | { kind: 'allow' }
  /** `reason` 给模型看 */
  | { kind: 'block'; reason: string }
  | { kind: 'ask'; riskLevel: string; policyVersion: string; mobileAllowed: boolean };

/** 这次调用放行、拦下还是问人（§16.2 D10） */
export type AiPolicy = (call: {
  tool: AiTool;
  args: object;
  session: AiToolSession;
}) => AiVerdict | Promise<AiVerdict>;

/** 参数超过这么长的卡只在电脑上答：手机上看不全（§16.10 第 1 条，07 G6 有靠超长参数绕过规则的事故） */
const MOBILE_ARGS_MAX = 16_000;

/** 五层规则（AC4）接上之前：不可逆的都问人，其余放行；L2 和规则变更只在电脑上答随 AC4 */
export const effectPolicy: AiPolicy = ({ tool, args }) =>
  tool.effect === 'irreversible'
    ? {
        kind: 'ask',
        riskLevel: 'high',
        policyVersion: 'effect-1',
        mobileAllowed: JSON.stringify(args).length <= MOBILE_ARGS_MAX,
      }
    : { kind: 'allow' };

/** 没人在看的会话，卡过期得快 */
const BACKGROUND: readonly AiSessionKind[] = ['routine_run', 'triage'];

const NOT_RUN = {
  interjected: 'Not executed: the user sent a new message first. Read it before you go on.',
  stopped: 'Not executed: the user stopped this turn.',
  denied: 'Not executed: the user declined this action. Do not try it again unless asked to.',
  expired: 'Not executed: nobody confirmed this action in time.',
};
const MAYBE_RUN =
  'Interrupted: this action may have been carried out. Check the current state before you decide whether to do it again.';
const REFUSED = {
  already_claimed: MAYBE_RUN,
  approval_invalid: 'Not executed: the confirmation does not cover this action.',
  call_changed: 'Not executed: this action changed since it was first sent.',
};

export interface ToolDeps {
  db: Db;
  lease: AiSessionLease;
  settings: AiWorkerSettings;
  door: StepDoor;
  policy: AiPolicy;
  session(conversationId: ConversationId): Promise<AiToolSession>;
}

const CARD = 'cc.approval_id';

export function toolRegistration(t: AiTool, d: ToolDeps): ToolRegistration {
  return defineTool<object>({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    // 不可逆的中断后不重跑；其余用同一个幂等键再来一次（§16.6）
    replay: t.effect === 'irreversible' ? 'unsafe' : 'safe',
    async execute(input, api, context) {
      const args = input as object;
      const say = (text: string, isError = false, cards?: ToolCards) => ({
        output: [{ type: 'text' as const, text }],
        isError,
        ...(cards ? { details: JSON.parse(JSON.stringify(cards)) as never } : {}),
      });
      const { id: sessionId, ownerUserId } = await d.session(api.conversationId);
      const approvalId = await api.memo<string>(CARD, context);
      const late = AbortSignal.timeout(d.settings.toolCallMs);
      const signal = context.abortSignal ? AbortSignal.any([context.abortSignal, late]) : late;
      // 不在这里等：pi-durable 已经记下这次调用开始了，此时停住再换人，不可逆的会被当成结果不确定
      const leave = d.door.begin();
      try {
        const work = throughOutlet(
          d.db,
          {
            lease: d.lease,
            callKey: String(api.taskId),
            sessionId,
            tool: { name: t.name, version: t.version, effect: t.effect },
            args,
            approvalId,
            signal,
          },
          async (idempotencyKey) => {
            const r = await t.run(args, {
              sessionId,
              userId: ownerUserId,
              workspaceId: d.lease.workspaceId,
              idempotencyKey,
              signal,
            });
            return { value: r, resultRef: r.resultRef };
          },
        );
        // 停止和超时不等它：不理会信号的那次在后面自己做完，按认领时的令牌回报结果
        work.catch(() => {});
        const r = await Promise.race([work, aborted(signal)]);
        return say(r.text, false, r.cards);
      } catch (e) {
        if (e instanceof OutletRefusedError && e.answer !== 'lease_lost')
          return say(REFUSED[e.answer], true);
        if (late.aborted && !context.abortSignal?.aborted)
          return say(t.effect === 'read' ? 'Timed out.' : `Timed out. ${MAYBE_RUN}`, true);
        throw e;
      } finally {
        leave();
      }
    },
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
        return await decide(tool, call.arguments, d, api, context);
      } finally {
        leave();
      }
    },
  });

async function decide(tool: AiTool, args: object, d: ToolDeps, api: HookApi, context: Context) {
  // 已经交给 pi-durable、等这一批工具结束再读的插话
  const inbox = await api.snapshot(InboxDoc, api.conversationId, context);
  if (inbox?.items.some((i) => i.mode === 'steer')) return { block: NOT_RUN.interjected };
  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const session = await d.session(api.conversationId);
  const verdict = await d.policy({ tool, args, session });
  if (verdict.kind === 'block') return { block: verdict.reason };
  const at = { sessionId: session.id, callKey: String(api.taskId) };
  const origin = BACKGROUND.includes(session.kind) ? 'background' : 'foreground';
  const call: CardDraft | typeof at =
    verdict.kind === 'allow'
      ? at
      : {
          ...at,
          args,
          description: tool.describe(args),
          riskLevel: verdict.riskLevel,
          policyVersion: verdict.policyVersion,
          mobileAllowed: verdict.mobileAllowed,
          origin,
          eligible: session.ownerUserId ? [session.ownerUserId] : [],
          ttlMs: d.settings.approvalMs[origin],
        };
  const answer = await api.readSignal(ApprovalSettled, APPROVAL_KEY, context);
  const gate: Gate = await withAiSessionTx(
    d.db,
    d.lease,
    (tx) =>
      passGate(tx, d.lease, {
        call,
        turn: live?.run?.inputs ?? [],
        expired: answer?.kind === 'expired',
      }),
    d.settings,
  );
  if (gate.kind === 'interjected') return { block: NOT_RUN.interjected };
  if (gate.kind === 'none') return undefined;
  switch (gate.status) {
    case 'pending':
      return {
        sleep: { signals: [ApprovalSettled.key(APPROVAL_KEY)], until: gate.expiresAt },
      };
    case 'approved':
      await api.memo(CARD, gate.id, context);
      return undefined;
    case 'voided':
      return { block: NOT_RUN[gate.voidReason ?? 'interjected'] };
    case 'denied':
    case 'expired':
      return { block: NOT_RUN[gate.status] };
  }
}
