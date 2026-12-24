// 缺测试账号停下的单，补上账号就自己接着做（docs/06 §16.20.1 U1、01 §10.22）：账号在开修时冻结进计划，
// 所以先把新的账号写进还在修的那几轮的计划，再叫醒正等着它的任务。
import type { BotEnvAccount, ReproEnv } from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { postAiInbox } from '../ai/inbox.ts';
import type { ActorCtx, Tx } from '../db/client.ts';
import {
  aiSessions,
  envAccounts,
  environments,
  flowInstances,
  rounds,
  tickets,
} from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import type { Plan, PlanNode } from '../orchestrator/advance.ts';
import { roundTasks } from './ai-task-service.ts';
import { botAccounts } from './env-account-service.ts';

/** 用得上环境账号的步骤：AI 自己开浏览器的，和回放 */
const signsIn = (n: PlanNode) =>
  n.node_kind === 'ai_agent' || (n.node_kind === 'deterministic_verify' && !!n.config?.env_url);

/** 这个环境的账号变了；返回要叫醒的写入单位（只有任务的主人自己补的才叫得醒） */
export async function accountAdded(
  tx: Tx,
  ctx: ActorCtx,
  environmentId: string,
): Promise<string[]> {
  const [env] = await tx.select().from(environments).where(eq(environments.id, environmentId));
  if (!env) return [];
  const open = (
    await tx
      .select({ flow: flowInstances, reproEnv: rounds.reproEnv })
      .from(rounds)
      .innerJoin(
        tickets,
        and(eq(tickets.id, rounds.ticketId), eq(tickets.currentRound, rounds.roundNo)),
      )
      .innerJoin(flowInstances, eq(flowInstances.id, rounds.flowInstanceId))
      .where(
        and(
          eq(rounds.projectId, env.projectId),
          inArray(rounds.status, ['fixing', 'needs_help']),
          eq(flowInstances.status, 'running'),
          isNull(tickets.deletedAt),
        ),
      )
      .for('update', { of: flowInstances })
  ).filter((r) => (r.reproEnv as ReproEnv | null)?.url === env.entryUrl);
  if (!open.length) return [];
  const accounts: BotEnvAccount[] = botAccounts(
    env.envTier,
    await tx
      .select()
      .from(envAccounts)
      .where(and(eq(envAccounts.environmentId, env.id), isNull(envAccounts.deletedAt)))
      .orderBy(asc(envAccounts.sortOrder)),
  );
  for (const { flow } of open) {
    const plan = flow.plan as Plan;
    await updateRow(tx, ctx, flowInstances, flow.id, {
      plan: {
        ...plan,
        nodes: plan.nodes.map((n) =>
          signsIn(n) ? { ...n, config: { ...n.config, env_accounts: accounts } } : n,
        ),
      },
    } as never);
  }
  const waiting = [
    ...(
      await roundTasks(
        tx,
        open.map((r) => r.flow.id),
      )
    ).values(),
  ].filter((x) => x.asked?.blocked === 'access');
  for (const x of waiting)
    await postAiInbox(tx, {
      sessionId: x.session_id,
      clientMsgId: `account:${crypto.randomUUID()}`,
      kind: 'material',
      payload: {
        text: `The accounts of the environment ${env.name} (${env.entryUrl}) changed. The Bot may now sign in there as: ${JSON.stringify(accounts)}. If this is what you were waiting for, go on with the task from where you stopped; do not ask again.`,
        hidden: true,
      },
    });
  if (!waiting.length) return [];
  const rows = await tx
    .select({ id: aiSessions.durableSessionId })
    .from(aiSessions)
    .where(
      inArray(
        aiSessions.id,
        waiting.map((x) => x.session_id),
      ),
    );
  return rows.map((r) => r.id);
}
