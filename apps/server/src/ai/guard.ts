// AI 同事每次调用工具前的五层判断（docs/06 §16.2 D10、§16.10、§16.11）：能力开关 → 动作分档和放行规则 → 回合污染
// 升档 → 自动审查 → 人工确认卡。档位由工具按参数定，规则只做确定性匹配，不让模型判断。被拦的都记进
// ai_blocked_actions；放行规则、自动审查放行的也出一张已批的卡，出口只认卡。
import crypto from 'node:crypto';
import {
  AI_GUARD_DEFAULTS,
  canonicalJson,
  type AiActionTier,
  type AiBlockKind,
  type AiCapability,
  type AiCardField,
  type AiGuard,
  type AiTaintSource,
  type AiTierMode,
} from '@cloudcraft/core-protocol';
import { and, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { Orm } from '../db/client.ts';
import type { LoginClient } from '../db/events.ts';
import type { Tokens } from '../service/ai-usage-service.ts';
import type { ModelGateway } from '../service/model-proxy.ts';
import {
  aiAgentProfiles,
  aiAllowRules,
  aiBlockedActions,
  aiSessions,
  aiSettings,
} from '../db/schema/index.ts';
import { DO_ACTION } from './action-names.ts';
import type { CardDraft } from './approvals.ts';
import { argsDigest } from './outlet.ts';

/** 给模型看的被拦说明里都有它；熔断按它数一回合里被拦了几次 */
export const BLOCKED = 'Blocked by policy:';

/** 一次调用落在哪一档、要用到哪项能力（工具按参数说，不由模型说） */
export interface ActionClass {
  tier: AiActionTier;
  capability?: AiCapability;
  /** 每次都要问人，「以后都允许」也不放：插件工具设成「要确认」的（§16.16） */
  ask?: boolean;
  /**
   * 对话里人说过就直接做的（§16.20.1 U4）：只在云匠里面起作用、能撤回。固定走自动审查，审查只看人这一回合的原话
   * 和动作，所以读过外部内容也一样；审查说没提过或没结论才问人。'submit'（教一次，第 21、24 条）：不出卡，照样
   * 交给工具，由它只算提交、等人在「AI 记住的」里点头（`AiToolCall.approved` 为空就是没认定）
   */
  asked?: boolean | 'submit';
}

/**
 * 先不做、记下来等人点头的动作：修单时（§16.20.1 U3，「直接用这台电脑」的任务照旧每次问），和外面的人拿钥匙说的
 * （docs/10 §6.7）——主人不在这个对话里，出了卡也没人答
 */
export const setAside = (g: { task: boolean; outside: boolean; cls: ActionClass }) =>
  g.outside || (g.task && g.cls.capability !== 'local_direct');

/** 自动审查：只给用户原话和要做的动作；null = 没结论（出错、超时、看不懂），转给人 */
export type AiReviewer = (o: {
  words: string;
  action: string;
  /** 审查用的模型；空 = 和对话一样 */
  model: string;
  /** 空间自己的模型网关 */
  gateway: ModelGateway | null;
  signal: AbortSignal;
  /** 这次审查用了多少 */
  onUsed(u: { model: string } & Tokens): Promise<void>;
}) => Promise<{ allow: boolean; reason: string } | null>;

export const guardOf = async (tx: Orm): Promise<AiGuard> => {
  const [r] = await tx.select({ g: aiSettings.guard }).from(aiSettings);
  return { ...AI_GUARD_DEFAULTS, ...r?.g };
};

/** 管理员不让 AI 做的操作（docs/10 §3.5） */
export async function offActionsOf(tx: Orm): Promise<readonly string[]> {
  const [r] = await tx.select({ off: aiSettings.offActions }).from(aiSettings);
  return r?.off ?? [];
}

/** 本人在「我的账号」给自己关掉的能力，记在个人同事身份的 settings 里 */
export async function capabilitiesOff(tx: Orm, userId: string): Promise<AiCapability[]> {
  const [p] = await tx
    .select({ s: aiAgentProfiles.settings })
    .from(aiAgentProfiles)
    .where(and(eq(aiAgentProfiles.kind, 'personal'), eq(aiAgentProfiles.userId, userId)));
  return ((p?.s as { capabilities_off?: AiCapability[] } | undefined)?.capabilities_off ??
    []) as AiCapability[];
}

/** 本人在「我的账号」打开了：AI 同事在他的个人电脑上能往代码仓库网站写（默认关） */
export async function codeHostWriteOn(tx: Orm, userId: string): Promise<boolean> {
  const [p] = await tx
    .select({ s: aiAgentProfiles.settings })
    .from(aiAgentProfiles)
    .where(and(eq(aiAgentProfiles.kind, 'personal'), eq(aiAgentProfiles.userId, userId)));
  return (p?.s as { code_host_write?: boolean } | undefined)?.code_host_write === true;
}

/** 这一回合读过哪些外部内容；别的回合记的不算 */
export async function taintOf(tx: Orm, sessionId: string, turn: number | undefined) {
  if (turn === undefined) return [];
  const [s] = await tx
    .select({ turn: aiSessions.taintTurn, sources: aiSessions.taintSources })
    .from(aiSessions)
    .where(eq(aiSessions.id, sessionId));
  return s?.turn === turn ? (s.sources as AiTaintSource[]) : [];
}

/** 这一回合读到了外部内容 */
export async function markTaint(
  tx: Orm,
  sessionId: string,
  turn: number,
  source: AiTaintSource,
): Promise<void> {
  await tx
    .update(aiSessions)
    .set({
      taintTurn: turn,
      taintSources: sql`case when ${aiSessions.taintTurn} = ${turn}
        then (select array_agg(distinct x) from unnest(${aiSessions.taintSources} || ${source}::text) x)
        else array[${source}::text] end`,
    })
    .where(eq(aiSessions.id, sessionId));
}

/**
 * 放行规则和被拦记录按它认「一模一样的动作」：工具名 + 规范化参数（卡上记的 action_digest 只是参数的，
 * 出口拿它比对）
 */
export const sameActionOf = (tool: string, digest: string) =>
  crypto.createHash('sha256').update(`${tool}:${digest}`).digest('hex');
export const actionDigestOf = (tool: string, args: unknown) => sameActionOf(tool, argsDigest(args));

const MODE_ORDER: readonly AiTierMode[] = ['direct', 'auto_review', 'ask', 'ask_strong'];
const atLeast = (a: AiTierMode, b: AiTierMode) =>
  MODE_ORDER.indexOf(a) >= MODE_ORDER.indexOf(b) ? a : b;

/** 读过外部内容的回合里，这几档一律问人（§16.11） */
const TAINT_ASKS: readonly AiActionTier[] = ['beyond', 'external_write', 'irreversible'];

export interface GuardInput {
  sessionId: string;
  callKey: string;
  ownerUserId: string | null;
  turn: number | undefined;
  tool: string;
  args: object;
  /** 操作清单里的哪一个；别的工具没有 */
  does?: string;
  action: string;
  cls: ActionClass;
  /** 确认卡上分行写的；先不做的记下来，人是看着它点的「做」 */
  fields: AiCardField[];
  /** 任务会话里的调用：要问人的先不做（`setAside`） */
  task: boolean;
  /** 拿「给别人用」的钥匙说的：要主人点头的先不做，记下来等他看 */
  outside: boolean;
  /** 这一次回答要改很多处（`AiGuard.ask_from`）：一共几处；不管哪一档都先问人 */
  total?: number;
  /** 没考过的备用模型要做的（docs/10 §13.5）：会改东西的都先问人 */
  unexamined?: boolean;
}

export interface BlockDraft {
  kind: AiBlockKind;
  reason: string;
}

export type Plan =
  | { kind: 'allow' }
  | { kind: 'block'; block: BlockDraft }
  /** 不用出卡问人：放行规则、放行一次 */
  | { kind: 'pass'; decided: NonNullable<CardDraft['decided']> }
  | { kind: 'review'; model: string; taint: AiTaintSource[] }
  | {
      kind: 'ask';
      strongAuth: boolean;
      taint: AiTaintSource[];
      canRemember: boolean;
    };

/** 先不做，记下来等人看结果时点头 */
export const LATER: BlockDraft = { kind: 'later', reason: 'later' };
/** 一样是先不做，话是外面的人拿钥匙说的 */
const LATER_KEY: BlockDraft = { kind: LATER.kind, reason: 'later_key' };
export const laterOf = (g: { outside: boolean }) => (g.outside ? LATER_KEY : LATER);

/** 管理员打开了「AI 只能看、不能改」：会改东西的都不做，没有例外，也不能放行一次 */
export const READ_ONLY: BlockDraft = { kind: 'capability', reason: 'read_only' };

/** 管理员不让 AI 做这一个操作；也不能放行一次 */
const OFF = 'action_off.';
const actionOff = (id: string): BlockDraft => ({ kind: 'capability', reason: `${OFF}${id}` });
export const offAction = (reason: string): string | null =>
  reason.startsWith(OFF) ? reason.slice(OFF.length) : null;

/** 人点了确认以后再看一眼：等的时候关掉了的不做 */
export async function closedNow(
  tx: Orm,
  does: string | undefined,
  tier: AiActionTier,
): Promise<BlockDraft | null> {
  if (does && (await offActionsOf(tx)).includes(does)) return actionOff(does);
  return tier !== 'read' && (await guardOf(tx)).read_only ? READ_ONLY : null;
}

/** 第 1～3 层和规则：在一个事务里定这次怎么办。自动审查要调模型，留给调用方在事务外做 */
export async function plan(
  tx: Orm,
  g: GuardInput,
  /** 替还没轮到的那件先看一眼：放行一次的不用掉 */
  ahead = false,
): Promise<Plan & { tier: AiActionTier }> {
  const { tier, capability } = g.cls;
  const out = <P extends Plan>(p: P) => ({ ...p, tier });
  // 钩子重跑（换进程、等完插话）时同一次调用已经被拦过：照旧拦，不再调一次自动审查
  const [before] = await tx
    .select({ kind: aiBlockedActions.kind, reason: aiBlockedActions.reason })
    .from(aiBlockedActions)
    .where(
      and(eq(aiBlockedActions.sessionId, g.sessionId), eq(aiBlockedActions.callKey, g.callKey)),
    );
  if (before) return out({ kind: 'block', block: before as BlockDraft });
  const closed = await closedNow(tx, g.does, tier);
  if (closed) return out({ kind: 'block', block: closed });
  const guard = await guardOf(tx);
  if (capability) {
    const off = !guard.capabilities[capability]
      ? 'workspace'
      : g.ownerUserId && (await capabilitiesOff(tx, g.ownerUserId)).includes(capability)
        ? 'person'
        : null;
    if (off)
      return out({
        kind: 'block',
        block: { kind: 'capability', reason: `capability_off.${off}.${capability}` },
      });
  }
  const taint = await taintOf(tx, g.sessionId, g.turn);
  let mode = guard.tiers[tier];
  if (taint.length && TAINT_ASKS.includes(tier)) mode = atLeast(mode, 'ask');
  if (g.cls.ask) mode = atLeast(mode, 'ask');
  if (g.cls.asked) mode = 'auto_review';
  if (g.total || (g.unexamined && tier !== 'read')) mode = atLeast(mode, 'ask');
  if (mode === 'direct') return out({ kind: 'allow' });
  const digest = actionDigestOf(g.tool, g.args);
  // 规则和被拦后的「放行一次」只在没读过外部内容的回合里用；规则不放不能撤回的。先不做的那件是人看着原文点的
  // 「做」，等同批了这一张卡：只在当时那个会话里放，读过外部内容也算数
  if (g.ownerUserId) {
    const owner = eq(aiAllowRules.ownerUserId, g.ownerUserId);
    const [rule] =
      !taint.length &&
      tier !== 'irreversible' &&
      mode !== 'ask_strong' &&
      !g.cls.ask &&
      !g.total &&
      !g.unexamined
        ? await tx
            .select({ id: aiAllowRules.id })
            .from(aiAllowRules)
            .where(
              and(
                owner,
                eq(aiAllowRules.actionDigest, digest),
                isNull(aiAllowRules.revokedAt),
                isNull(aiAllowRules.deletedAt),
              ),
            )
        : [];
    if (rule) return out({ kind: 'pass', decided: { via: 'rule' } });
    const [once] = await tx
      .select()
      .from(aiBlockedActions)
      .where(
        and(
          eq(aiBlockedActions.ownerUserId, g.ownerUserId),
          eq(aiBlockedActions.actionDigest, digest),
          isNotNull(aiBlockedActions.releasedAt),
          isNull(aiBlockedActions.usedAt),
          or(
            and(eq(aiBlockedActions.kind, 'later'), eq(aiBlockedActions.sessionId, g.sessionId)),
            taint.length ? sql`false` : ne(aiBlockedActions.kind, 'later'),
          ),
        ),
      )
      .orderBy(aiBlockedActions.releasedAt)
      .limit(1)
      .for('update');
    if (once) {
      if (ahead) return out({ kind: 'allow' });
      await tx
        .update(aiBlockedActions)
        .set({ usedAt: sql`now()`, updatedAt: sql`now()` })
        .where(eq(aiBlockedActions.id, once.id));
      if (once.kind !== LATER.kind) return out({ kind: 'pass', decided: { via: 'rule' } });
      // 点的是当时写的那些内容；现在变了（换了环境、换了复测人）就不算，重新记一条等人看
      if (
        once.action === g.action &&
        canonicalJson(once.fields) === canonicalJson(g.fields) &&
        once.releasedBy
      )
        return out({
          kind: 'pass',
          decided: { by: once.releasedBy, via: once.releasedVia as LoginClient },
        });
    }
  }
  if (mode === 'auto_review') return out({ kind: 'review', model: guard.auto_review.model, taint });
  if (setAside(g)) return out({ kind: 'block', block: laterOf(g) });
  return out({
    kind: 'ask',
    strongAuth: mode === 'ask_strong',
    taint,
    canRemember:
      !taint.length &&
      tier !== 'irreversible' &&
      mode !== 'ask_strong' &&
      !g.cls.ask &&
      !g.total &&
      !g.unexamined,
  });
}

/** 记一条被拦的；同一次调用钩子重跑只记一条，先不做的同一件事再碰到也只记一条。返回是不是新记的 */
export async function recordBlock(
  tx: Orm,
  workspaceId: string,
  g: GuardInput,
  tier: AiActionTier,
  b: BlockDraft,
): Promise<boolean> {
  const digest = actionDigestOf(g.tool, g.args);
  const later = b.kind === 'later';
  if (later) {
    const [open] = await tx
      .select({ id: aiBlockedActions.id })
      .from(aiBlockedActions)
      .where(
        and(
          eq(aiBlockedActions.sessionId, g.sessionId),
          eq(aiBlockedActions.kind, 'later'),
          eq(aiBlockedActions.actionDigest, digest),
          isNull(aiBlockedActions.usedAt),
        ),
      )
      .limit(1);
    if (open) return false;
  }
  const fresh = await tx
    .insert(aiBlockedActions)
    .values({
      workspaceId,
      sessionId: g.sessionId,
      callKey: g.callKey,
      ownerUserId: g.ownerUserId,
      turnId: g.turn ?? null,
      kind: b.kind,
      toolName: g.tool,
      tier,
      actionDigest: digest,
      action: g.action,
      // 先不做的要照原样再调一次，存完整的参数
      detail: later
        ? JSON.stringify(g.args).slice(0, LATER_DETAIL_CHARS)
        : detailOf(argsShown(g.tool, g.args) ?? {}).slice(0, DETAIL_CHARS),
      reason: b.reason,
      ...(later ? { fields: g.fields } : {}),
    })
    .onConflictDoNothing()
    .returning({ id: aiBlockedActions.id });
  return fresh.length > 0;
}
const DETAIL_CHARS = 2_000;
/** 先不做的参数最多存这么长 */
export const LATER_DETAIL_CHARS = 100_000;

/** 做操作的那个工具，只有它包着的参数是给人看的；操作的编号不给人看，要做什么已经写在标题里 */
const argsShown = (tool: string, args: unknown): unknown =>
  tool === DO_ACTION ? (args as { arguments?: unknown } | null)?.arguments : args;

/** 被拦记录里的原文：参数都是简单值时按顺序拼成一行（命令、地址照原样），有嵌套的才给 JSON */
function detailOf(args: unknown): string {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return JSON.stringify(args);
  const vals = Object.values(args);
  return vals.every((v) => ['string', 'number', 'boolean'].includes(typeof v))
    ? vals.map(String).join(' ')
    : JSON.stringify(args);
}

/** 先不做的存的是完整的参数；给人看只列里面的值，一行写完 */
export function laterWords(tool: string, detail: string): string {
  const values = (v: unknown): string[] =>
    v === null || v === undefined
      ? []
      : typeof v === 'object'
        ? Object.values(v).flatMap(values)
        : [String(v as string | number | boolean)];
  try {
    return values(argsShown(tool, JSON.parse(detail))).join(' ');
  } catch {
    return detail; // 太长，存的时候截断了
  }
}

/** 给模型看的被拦说明 */
export function blockText(b: BlockDraft, outside = false): string {
  if (b.kind === 'later' && outside)
    return 'Not done now: this needs the agreement of the person you work for, who is not the one talking to you. It is noted and they are asked; they may agree later or not at all. Say that it is passed on and not done yet. Do not try it again or look for another way.';
  if (b.kind === 'later')
    return 'Not done now: a person has to agree to this action, and this task does not wait for people. It is noted and the person is asked about it when they look at the result; if they agree, you are told to do it then. Do not try it again or look for another way to do it; go on with the rest of the task.';
  if (b.reason === READ_ONLY.reason)
    return `${BLOCKED} an admin has set the AI to look only, so you may change nothing for now. Do not try another way. Tell the person that, and that they can still do it themselves with the buttons on the page.`;
  if (offAction(b.reason))
    return `${BLOCKED} an admin has turned this one action off for the AI. Do not try another way to get the same thing done. Tell the person that, and that they can still do it themselves on the page.`;
  if (b.kind === 'capability')
    return `${BLOCKED} this kind of action is switched off for this person or workspace. Do not try it again; tell the person what you wanted to do.`;
  if (b.kind === 'auto_review')
    return `${BLOCKED} an independent review found the person did not ask for this (${b.reason}). Do not try it again unless the person asks for it.`;
  return `${BLOCKED} ${b.reason}. Do not try it again.`;
}

/**
 * 熔断（D10 第 4 层）：这一回合连续被拦 `stop_in_a_row` 次，或最近 `stop_window` 次调用里被拦 `stop_in_window`
 * 次。`results` 是这一回合的调用结果，最新的在前，被拦的那几条文字里有 BLOCKED。
 */
export function tooManyBlocks(results: readonly boolean[], g: AiGuard['auto_review']): boolean {
  let row = 0;
  while (row < results.length && results[row]) row++;
  if (row >= g.stop_in_a_row) return true;
  return results.slice(0, g.stop_window).filter(Boolean).length >= g.stop_in_window;
}
