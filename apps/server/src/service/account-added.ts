// 缺测试账号停下的单，补上账号就自己接着做（docs/06 §16.20.1 U1、01 §10.22）：账号在开修时冻结进计划，
// 所以先把新的账号写进还在修的那几轮的计划，再叫醒正等着它的任务。
// 补账号的常常是管理员，任务只有负责人看得见：叫醒排进 AI 节点那条队列，由系统以负责人的身份去做。
import type { BotEnvAccount, ReproEnv } from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { postAiInbox } from '../ai/inbox.ts';
import { enqueueWork } from '../orchestrator/queue.ts';
import { AI_TASK_STEP } from '../orchestrator/flow.ts';
import type { ActorCtx, Tx } from '../db/client.ts';
import { envAccounts, environments, flowInstances, rounds, tickets } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import type { Plan, PlanNode } from '../orchestrator/advance.ts';
import { roundTasks } from './ai-task-service.ts';
import { botAccounts } from './env-account-service.ts';

/** 用得上环境账号的步骤：AI 自己开浏览器的，和回放 */
const signsIn = (n: PlanNode) =>
  n.node_kind === 'ai_agent' || (n.node_kind === 'deterministic_verify' && !!n.config?.env_url);

const accountsOf = async (
  tx: Tx,
  env: typeof environments.$inferSelect,
): Promise<BotEnvAccount[]> =>
  botAccounts(
    env.envTier,
    await tx
      .select()
      .from(envAccounts)
      .where(and(eq(envAccounts.environmentId, env.id), isNull(envAccounts.deletedAt)))
      .orderBy(asc(envAccounts.sortOrder)),
  );

/** 这个环境的账号变了 */
export async function accountAdded(tx: Tx, ctx: ActorCtx, environmentId: string): Promise<void> {
  const [env] = await tx.select().from(environments).where(eq(environments.id, environmentId));
  if (!env) return;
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
  if (!open.length) return;
  const accounts = await accountsOf(tx, env);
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
    await enqueueWork(tx, ctx, {
      kind: AI_TASK_STEP,
      singletonKey: `account:${crypto.randomUUID()}`,
      payload: { flow_instance_id: flow.id, account_env_id: env.id },
    });
  }
}

/** 告诉任务的话：这个环境现在能用哪些账号；环境已经删了的没有 */
export async function accountText(tx: Tx, environmentId: string): Promise<string | null> {
  const [env] = await tx.select().from(environments).where(eq(environments.id, environmentId));
  if (!env) return null;
  return `The accounts of the environment ${env.name} (${env.entryUrl}) changed. The Bot may now sign in there as: ${JSON.stringify(await accountsOf(tx, env))}. If this is what you were waiting for, go on with the task from where you stopped; do not ask again.`;
}

/** 以负责人的身份：任务正停下等账号的才告诉它，别的不打断 */
export async function tellAccount(tx: Tx, o: { flowId: string; id: string; text: string }) {
  const task = (await roundTasks(tx, [o.flowId])).get(o.flowId);
  if (task?.asked?.blocked !== 'access') return;
  await postAiInbox(tx, {
    sessionId: task.session_id,
    clientMsgId: `account:${o.id}`,
    kind: 'material',
    payload: { text: o.text, hidden: true },
  });
}
