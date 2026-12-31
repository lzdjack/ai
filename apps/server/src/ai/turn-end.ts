// 回合没答完就结束时留一条说明（docs/06 §16.5 第 6 条、§16.10 第 5 条）：为什么停、有副作用的调用各怎么样了。
// 界面按 data 显示，模型读到的是同一份事实，免得它把没做的当成做了、或者重做一遍。
import {
  AI_TURN_END_ENTRY,
  type AiCallOutcome,
  type AiEffectClass,
  type AiTurnEnd,
  type AiTurnEndReason,
} from '@cloudcraft/core-protocol';
import {
  ToolResultEntry,
  type Context,
  type Conversation,
  type EntryRecord,
  type LiveState,
} from '@cloudcraft/durable-session';
import { and, eq, inArray } from 'drizzle-orm';
import type { Orm } from '../db/client.ts';
import { aiOutletClaims } from '../db/schema/index.ts';
import { adminNames } from '../service/ai-usage-service.ts';
import { outcomeOf, type OutletClaim } from './outlet.ts';
import type { ToolCards } from './read.ts';

type RunFailure = NonNullable<LiveState['runFailure']>;

const REASONS: Partial<Record<RunFailure['reason'], AiTurnEndReason>> = {
  aborted: 'stopped',
  turn_limit: 'step_limit',
  model_error: 'model_error',
  no_model: 'no_model',
};
export const endReason = (f: RunFailure): AiTurnEndReason =>
  f.detail?.includes(`${USED_UP}:month`)
    ? 'month_used_up'
    : f.detail?.includes(`${USED_UP}:day`)
      ? 'day_used_up'
      : f.detail?.includes(NO_MODEL)
        ? 'no_model'
        : f.detail?.includes(STEP_REQUESTS)
          ? 'step_limit'
          : (REASONS[f.reason] ?? 'interrupted');

/** models.ts 在没有可用模型时给出的错误 */
export const NO_MODEL = 'cc.no_model';
/** models.ts 在工作流 AI 步请求模型的次数到了上限时给出的错误 */
export const STEP_REQUESTS = 'cc.step_requests';

/** 用量到了上限，下一次请求不发（drive.ts），后面跟着是哪一个上限 */
export const USED_UP = 'cc.used_up';

/** 一次回答里改满了，没做的那一步读到的话（tools.ts） */
export const TOO_MANY =
  'Not executed: this answer has already changed as many things as one answer may. Stop here.';

/**
 * 供应商说账户没钱、额度用完时的几种说法：等多久都不会自己好，要人去充值。频率到顶（429、限流）过一会儿自己好，不算；
 * 权限不够、没开通也不算。
 */
const NO_CREDIT =
  /\b402\b|insufficient[ _-]?(\w+[ _-])?(balance|credit|fund|quota)|credit balance|billing.{0,20}limit|余额不足|欠费|额度(不足|已?(用完|用尽|耗尽))/i;
export const outOfCredit = (detail: string | null | undefined): boolean =>
  !!detail && NO_CREDIT.test(detail);

const WHY: Record<AiTurnEndReason, string> = {
  stopped: 'The user stopped this turn.',
  time_limit: 'This turn was stopped: it ran for too long.',
  step_limit: 'This turn was stopped: it took too many steps or model requests.',
  same_call_failed: 'This turn was stopped: the same call kept failing.',
  too_many_blocks: 'This turn was stopped: too many actions were blocked by policy.',
  too_many_changes:
    'This turn was stopped: it had changed as many things as one answer may. What was done stays done; go on with the rest only when the person says so.',
  read_only:
    'This turn was stopped: an admin has set the AI to look only, so it may change nothing. It is taken up again by itself once that is switched off.',
  month_used_up:
    'This turn was stopped: the workspace has used all it may use this month. Only an admin can allow more.',
  day_used_up:
    'This turn was stopped: this person has used all they may use today. An admin can allow more; otherwise it goes on tomorrow.',
  model_error: 'This turn ended early: the model did not answer.',
  no_model: 'This turn ended early: no model is set up.',
  interrupted: 'This turn ended early: it was interrupted.',
};
const OUTCOME: Record<AiCallOutcome, string> = {
  done: 'done',
  failed: 'failed',
  not_run: 'not executed',
  working: 'still running in the background, you will be told when it ends',
  in_doubt: 'may have been carried out, check before you do it again',
};

/** 会话记录里从某一条往后的全部条目，最新的在前；`enough` 说够了就不再往前翻 */
export async function entriesSince(
  entries: Conversation['entries'],
  first: RunFailure['first'],
  context: Context,
  o: { page: number; enough(found: readonly EntryRecord[]): boolean } = {
    page: 200,
    enough: () => false,
  },
): Promise<EntryRecord[]> {
  const out: EntryRecord[] = [];
  let cursor: Parameters<Conversation['entries']>[2];
  do {
    const page = await entries(
      first === undefined ? {} : { minEntryId: first },
      o.page,
      cursor,
      context,
    );
    out.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined && !o.enough(out));
  return out;
}

/** 这个请求编号已经交给 pi-durable 了没有 */
export const submissionOf = (conversation: Conversation, requestId: string, context: Context) =>
  conversation.commit((tx) => tx.submissionByRequest(conversation.id, requestId), context);

/** 回合停下时认领了、还没有结果的一次调用 */
export interface Unfinished {
  claim: OutletClaim;
  args: object;
}

/** 写这条说明；同一次结束只写一条，崩溃后再来也一样。写之前把还没有结果的调用交给 `halt` */
export async function writeTurnEnd(
  conversation: Conversation,
  failure: RunFailure,
  reason: AiTurnEndReason,
  inTx: <T>(fn: (tx: Orm) => Promise<T>) => Promise<T>,
  durableSessionId: string,
  context: Context,
  halt: (x: Unfinished) => void,
): Promise<void> {
  const requestId = `${AI_TURN_END_ENTRY}:${failure.taskId}`;
  const known = await submissionOf(conversation, requestId, context);
  if (known) return;
  const found =
    failure.first === undefined
      ? []
      : await entriesSince((...a) => conversation.entries(...a), failure.first, context);
  const results = found
    .filter((e) => ToolResultEntry.is(e) && e.byTaskId !== undefined)
    .reverse()
    .map((e) => ({ callKey: String(e.byTaskId), message: e.model?.[0] }));
  const claims = results.length
    ? await inTx((tx) =>
        tx
          .select({
            callKey: aiOutletClaims.callKey,
            effect: aiOutletClaims.effectClass,
            status: aiOutletClaims.status,
            resultRef: aiOutletClaims.resultRef,
            sessionId: aiOutletClaims.sessionId,
            tool: aiOutletClaims.toolName,
            version: aiOutletClaims.toolVersion,
            argsDigest: aiOutletClaims.argsDigest,
            envId: aiOutletClaims.envId,
          })
          .from(aiOutletClaims)
          .where(
            and(
              eq(aiOutletClaims.durableSessionId, durableSessionId),
              inArray(
                aiOutletClaims.callKey,
                results.map((x) => x.callKey),
              ),
            ),
          ),
      )
    : [];
  const asked = new Map(
    found
      .flatMap((e) => (e.model?.[0]?.role === 'assistant' ? e.model[0].content : []))
      .flatMap((b) => (b.type === 'toolCall' ? [[b.id, b.arguments as object] as const] : [])),
  );
  for (const { callKey, message } of results) {
    const c = claims.find((x) => x.callKey === callKey);
    const args = message?.role === 'toolResult' && asked.get(message.toolCallId);
    if (!c || !args || c.status === 'succeeded' || c.status === 'failed') continue;
    const { sessionId, argsDigest, envId } = c;
    const tool = { name: c.tool, version: c.version, effect: c.effect as AiEffectClass };
    halt({ claim: { callKey, sessionId, tool, argsDigest, envId }, args });
  }
  const calls = results.flatMap(({ callKey, message }) => {
    const c = claims.find((x) => x.callKey === callKey);
    if (c?.effect === 'read' || message?.role !== 'toolResult') return [];
    const outcome = outcomeOf(c, message.details as ToolCards | undefined);
    return [{ call_key: callKey, tool: message.toolName, outcome }];
  });
  const admins =
    reason === 'month_used_up' || reason === 'day_used_up' ? await inTx(adminNames) : undefined;
  const data: AiTurnEnd = { reason, calls, ...(admins ? { admins } : {}) };
  const lines = [WHY[reason], ...calls.map((c) => `- ${c.tool}: ${OUTCOME[c.outcome]}`)];
  await conversation.submit(
    {
      type: 'write',
      requestId,
      entry: {
        kind: AI_TURN_END_ENTRY,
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
    context,
  );
}
