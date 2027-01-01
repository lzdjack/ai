// AI 的业务工具都以会话主人的身份跑（docs/06 §16.16）：看见的、能做的和他在页面上一样多。
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { aiSessions } from '../db/schema/index.ts';
import { inRead, ticketNamed, type LookupCtx } from '../service/assistant-tools.ts';
import type { Joining } from '../service/account-service.ts';
import { ApiFailure } from '../service/errors.ts';
import { inWorkspace } from '../service/iam-service.ts';
import type { ModelProxy } from '../service/model-proxy.ts';
import type { OplogSettings } from '../service/oplog-service.ts';
import type { PluginSettings } from '../service/plugin-event-service.ts';
import type { ModuleSettings } from '../service/module-service.ts';
import type { AttentionSettings } from '../service/attention-settings.ts';
import type { FindCodeSettings } from '../service/find-code-service.ts';
import type { ConnectorRegistry } from '../service/plugins.ts';
import type { Vault } from '../service/vault.ts';
import type { ChangedField } from '../db/same-spot.ts';
import { RevConflictError } from '../db/write.ts';
import type { AiTool, AiToolCall, AiToolWho } from './tools.ts';
import type { WaitSettings } from '../service/wait-service.ts';
import { UNSURE } from '../service/plugin-chat.ts';
import { NEXT, whyNot, type RetrySettings, type WhyNot } from './why-not.ts';

export interface WorkToolDeps {
  db: Db;
  /** the keys stay there; this process never holds the master key (06 §16.2 D9) */
  vault: Vault;
  /** 代码平台和收单平台的连接方式；不传用内置的 */
  connectors?: ConnectorRegistry;
  plugins: PluginSettings | undefined;
  evidenceDir: string;
  /** 问用的是哪个模型、能不能看图；没有就当看不了 */
  proxy?: ModelProxy;
  /** 一张单一轮里最多停下来问人几次（CC_AI_TASK_ASK_MAX）；不传用推荐默认值 */
  askMax?: number;
  /** 过一会儿会好的再试几次、等多久（CC_AI_ACTION_RETRIES、CC_AI_ACTION_RETRY_MS）；不传用推荐默认值 */
  retry?: RetrySettings;
  /** 找代码的上限，修单的 AI 自己最多换几次地方（CC_AI_FIND_*）；不传用推荐默认值 */
  find?: FindCodeSettings;
  /** 换空间要用的限流和邮件设置；没有就做不了 */
  joining?: Joining;
  /** 操作记录留多久（CC_OPLOG_KEEP_DAYS、CC_RECYCLE_KEEP_DAYS）；不传用推荐默认值 */
  oplog?: OplogSettings;
  /** 什么算要本人关注（CC_AI_ATTENTION_*）；不传用推荐默认值 */
  attention?: AttentionSettings;
  /** 登记等待的上限（CC_AI_WAIT_*）；不传用推荐默认值 */
  waits?: WaitSettings;
  /** 插件卸载后留多久、一次调用最多多久（CC_MODULE_SNAPSHOT_DAYS 等）；不传用推荐默认值 */
  modules?: ModuleSettings;
  /**
   * 任务交出改动前把本机代码目录的任务推回目录（AC6-7f，`computerLink`）；回被拒的原因。没有就不推（没有成员
   * 电脑的部署）
   */
  handIn?: {
    /** 交出改动的工具用哪台电脑：只有本机代码目录的任务有（出口认领记下它，网关才下发） */
    env(who: AiToolWho): Promise<string | null>;
    run(call: AiToolCall, taskId: string): Promise<string[]>;
  };
}

/** 团队同事的会话没有主人：这些工具只替人办 */
export const ownerOf = (call: AiToolWho) => {
  if (!call.userId) throw new ApiFailure(403, 'ai.no_owner');
  return { userId: call.userId, ws: call.workspaceId };
};

export const ctxOf = (d: WorkToolDeps, call: AiToolWho): LookupCtx => {
  const { userId, ws } = ownerOf(call);
  return {
    db: d.db,
    vault: d.vault,
    plugins: d.plugins,
    userId,
    ws,
    evidenceDir: d.evidenceDir,
    ...(d.attention ? { attention: d.attention } : {}),
    ...(d.modules ? { modules: d.modules } : {}),
  };
};

/** 以本人身份改东西；操作记录里写明是 AI 同事办的、哪一次调用 */
export const acting = <T>(
  d: WorkToolDeps,
  call: AiToolCall,
  fn: Parameters<typeof inWorkspace<T>>[3],
): Promise<T> => {
  const { userId, ws } = ownerOf(call);
  return inWorkspace(d.db, userId, ws, fn, undefined, {
    clientSource: 'ai',
    requestId: call.idempotencyKey,
  });
};

/** 发起调用的会话是哪种、属于哪个任务 */
export async function sessionOf(d: WorkToolDeps, who: AiToolWho) {
  const [s] = await inRead(ctxOf(d, who), (tx) =>
    tx
      .select({ kind: aiSessions.kind, taskId: aiSessions.taskId })
      .from(aiSessions)
      .where(eq(aiSessions.id, who.sessionId)),
  );
  return s ?? null;
}

/** 名字对上的、本人看得见的那张单 */
export async function oneTicket(d: WorkToolDeps, call: AiToolCall, name: string) {
  return inRead(ctxOf(d, call), (tx) => ticketNamed(tx, name));
}

export const Refused = (
  code: string,
  problems: string[] = [],
  why?: Exclude<WhyNot, 'unsure'> | null,
) => ({
  text: `Not done: ${code}.${problems.map((p) => `\n- ${p}`).join('')}${why ? `\n${NEXT[why]}` : ''}`,
  refused: true as const,
  ...(why === 'seen'
    ? {
        cards: {
          not_run: true as const,
          ...(code === 'action.card_changed' ? { changed: true as const } : {}),
        },
      }
    : {}),
});

/** 报错里带着的具体几条：哪里不对，或者谁把哪一处改成了什么 */
const problemsOf = (data: unknown): string[] | undefined => {
  const d = data as
    { problems?: string[]; by?: string | null; fields?: ChangedField[] } | undefined;
  return (
    d?.problems ??
    d?.fields?.map(
      (f) => `${f.field} is now ${JSON.stringify(f.now)}${d.by ? `, set by ${d.by}` : ''}`,
    )
  );
};

/** 业务上的拒绝告诉模型为什么、接下来怎么办，不算工具出错 */
export const refusing = async (fn: () => ReturnType<AiTool['run']>): ReturnType<AiTool['run']> => {
  try {
    return await fn();
  } catch (e) {
    const why = whyNot(e);
    if (!why) throw e;
    if (why === 'unsure') return { text: UNSURE, open: 'unsure' };
    const { code = 'common.unavailable', data } = e as { code?: string; data?: unknown };
    const said = e instanceof RevConflictError ? e.who : data;
    return Refused(
      e instanceof ApiFailure || why !== 'later' ? code : 'common.unavailable',
      problemsOf(said),
      why,
    );
  }
};
