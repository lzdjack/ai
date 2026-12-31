// AI 用量和上限（docs/10 §12.5）：每次请求模型记一行，上限照这些行现算。算进上限的是新读的加写出来的，读过再用的只显示、
// 不算。每天、每月从几点开始照空间的时区。
import { AI_LIMIT_DEFAULTS, type AiUsageSource } from '@cloudcraft/core-protocol';
import { eq, inArray } from 'drizzle-orm';
import type { ActorCtx, Orm, Tx } from '../db/client.ts';
import { aiSettings, aiUsage, users } from '../db/schema/index.ts';
import { tokensSoFar } from '../repo/ai-usage-repo.ts';
import { membersWith } from './iam-service.ts';
import { tr } from './i18n.ts';
import type { ModelUsage } from './model-proxy.ts';
import { notify } from './notify-service.ts';

type AnyTx = Tx | Orm;

/** 用到几成提醒管理员 */
const NEAR = 0.8;

export interface Used {
  userId: string | null;
  accessKeyId?: string | null;
  source: AiUsageSource;
  actions?: string[];
  model: string;
}

export interface Tokens {
  /** 新读的，不含读过再用的 */
  input: number;
  cacheRead: number;
  output: number;
}

async function limitsOf(tx: AnyTx, workspaceId: string) {
  const [r] = await tx
    .select({ limits: aiSettings.limits })
    .from(aiSettings)
    .where(eq(aiSettings.workspaceId, workspaceId));
  const { month_tokens, person_day_tokens } = { ...AI_LIMIT_DEFAULTS, ...r?.limits };
  return { month: month_tokens!, day: person_day_tokens! };
}

/** 哪个上限到了；没设、没到都是空 */
export async function usedUp(
  tx: AnyTx,
  workspaceId: string,
  userId: string | null,
): Promise<'month' | 'day' | null> {
  const max = await limitsOf(tx, workspaceId);
  if (!max.month && !(max.day && userId)) return null;
  const now = await tokensSoFar(tx, workspaceId, userId);
  if (max.month && now.month >= max.month) return 'month';
  return max.day && userId && now.day >= max.day ? 'day' : null;
}

/** 记一次请求用了多少；到八成、用完的时候各告诉管理员一次 */
export async function countUsage(tx: AnyTx, workspaceId: string, u: Used & Tokens): Promise<void> {
  if (!(u.input || u.cacheRead || u.output)) return;
  await tx.insert(aiUsage).values({
    workspaceId,
    userId: u.userId,
    accessKeyId: u.accessKeyId ?? null,
    source: u.source,
    actions: u.actions ?? [],
    model: u.model,
    input: u.input,
    cacheRead: u.cacheRead,
    output: u.output,
  });
  const max = await limitsOf(tx, workspaceId);
  if (!max.month && !(max.day && u.userId)) return;
  const now = await tokensSoFar(tx, workspaceId, u.userId);
  if (max.month)
    await tellAdmins(
      tx,
      workspaceId,
      'month',
      now.month / max.month,
      `${now.monthOf}:${max.month}`,
    );
  if (max.day && u.userId)
    await tellAdmins(
      tx,
      workspaceId,
      'day',
      now.day / max.day,
      `${now.dayOf}:${u.userId}:${max.day}`,
      u.userId,
    );
}

/** 模型代理数的用量：OpenAI 的两种协议把读过再用的也算在读的里面，减掉 */
export const usedOf = (api: string, u: ModelUsage): Tokens => ({
  input: api === 'anthropic-messages' ? u.input : Math.max(0, u.input - u.cacheRead),
  cacheRead: u.cacheRead,
  output: u.output,
});

/** 谁能加上限：名字，写给用完了的人看 */
export async function adminNames(tx: AnyTx): Promise<string[]> {
  const ids = await membersWith(tx as Tx, 'core:workspace:manage');
  const rows = await tx
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(inArray(users.id, ids));
  return rows.map((x) => x.name);
}

async function tellAdmins(
  tx: AnyTx,
  workspaceId: string,
  which: 'month' | 'day',
  part: number,
  period: string,
  userId?: string,
) {
  if (part < NEAR) return;
  const how = part >= 1 ? 'full' : 'near';
  const ctx: ActorCtx = { workspaceId, actorUserId: null, clientSource: 'system_sync' };
  const [who] = userId
    ? await tx.select({ name: users.displayName }).from(users).where(eq(users.id, userId))
    : [];
  const word = { who: who?.name ?? '' };
  for (const admin of await membersWith(tx as Tx, 'core:workspace:manage'))
    await notify(tx as Tx, ctx, admin, {
      eventType: 'ai_usage',
      dedupeKey: `ai_usage:${which}:${how}:${period}`,
      refType: 'model',
      refId: workspaceId,
      title: tr(`notify.ai_usage.${which}.${how}.title`, word),
      body: tr(`notify.ai_usage.${which}.${how}.body`, word),
    });
}
