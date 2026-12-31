// 出口认领（docs/06 §16.5 第 4 步、§16.6）：所有会产生副作用的出口（执行器网关、插件宿主、Git 代理、正式流程
// 服务）都从 throughOutlet 走。先认领再执行：令牌不是会话当前的就拒绝，不可逆的调用一辈子只放行一次，要确认卡的
// 得是那张卡批准过的同一份参数。挡不住的只有「认领之后、执行之前冻住」：那一次会照常执行，另记成结果不确定。
import crypto from 'node:crypto';
import {
  canonicalJson,
  type AiCallOutcome,
  type AiEffectClass,
  type AiOutletAnswer,
} from '@cloudcraft/core-protocol';
import type { Db } from '../db/client.ts';
import { faultPoint } from './faults.ts';
import type { AiSessionLease } from './sessions.ts';

export interface OutletCall {
  lease: AiSessionLease;
  /** pi-durable 的任务编号，崩溃重跑不变 */
  callKey: string;
  sessionId: string;
  tool: { name: string; version: string; effect: AiEffectClass };
  args: unknown;
  approvalId?: string;
  envId?: string;
  credentialOwnerId?: string;
  /** 停止或超时。在这之后的报错说明不了做没做成，所以不记「失败」，认领留着，按结果不确定处理 */
  signal?: AbortSignal;
}

/** 出口没放行；`answer` 说明原因 */
export class OutletRefusedError extends Error {
  constructor(readonly answer: Exclude<AiOutletAnswer, 'claimed'>) {
    super(`outlet refused: ${answer}`);
    this.name = 'OutletRefusedError';
  }
}

/** 已经认领过的一次调用，照认领记录写的 */
export interface OutletClaim {
  callKey: string;
  sessionId: string;
  tool: { name: string; version: string; effect: AiEffectClass };
  argsDigest: string;
  envId: string | null;
}

/** Noted on a claim left in doubt because the other side never said what became of the call. */
export const UNANSWERED = 'unanswered';

/** working: it goes on and settles its claim itself; unsure: nobody will find out */
export type LeftOpen = 'working' | 'unsure';

/**
 * 一次调用最后是哪一种（docs/10 §13.2），凡是要列结果的地方都问这里。没认领过的就是没去做；对方一直没说结果的不确定；
 * 放到后台、还没有结果的是还在做；别的认领了又没有结果的，只看不改的算没做成，会改的不确定。`said` 是工具自己说的：
 * 按规则退回来了，发现别人刚改过、先没动，或者放到后台接着做了
 */
export function outcomeOf(
  c: { effect: string; status: string; resultRef: string | null } | undefined,
  said: { refused?: boolean; not_run?: boolean; working?: boolean } = {},
): AiCallOutcome {
  if (!c || said.not_run) return 'not_run';
  if (c.status === 'failed' || said.refused) return 'failed';
  if (c.status === 'succeeded') return 'done';
  if (c.resultRef === UNANSWERED) return 'in_doubt';
  // 会话换过手的，认领会先记成不确定；后台那次还是会自己来说结果
  if (said.working) return 'working';
  return c.effect === 'read' ? 'failed' : 'in_doubt';
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** 确认卡的 action_digest 也用它算，两边才对得上 */
export const argsDigest = (args: unknown) => sha256(canonicalJson(args));

/** 同一个调用每次都一样，目标系统靠它认出重来 */
const idempotencyKeyOf = (lease: AiSessionLease, callKey: string) =>
  sha256(JSON.stringify([lease.workspaceId, lease.durableSessionId, callKey]));

/**
 * 接着管一次没有结果的调用：把它的认领换到现在的令牌下（换过 worker 的，网关只认现在的），返回它的幂等键。不回报
 * 结果，那次调用做没做成照旧不确定。没放行就返回 null。
 */
export async function resumeClaim(
  db: Db,
  lease: AiSessionLease,
  c: OutletClaim,
): Promise<string | null> {
  const r = await db.pool.query<{ answer: AiOutletAnswer }>(
    'select sys_claim_ai_outlet($1, $2, $3, $4, $5, $6, $7, $8, $9, null, $10, null) as answer',
    [
      lease.workspaceId,
      lease.durableSessionId,
      lease.token,
      c.callKey,
      c.sessionId,
      c.tool.name,
      c.tool.version,
      c.tool.effect,
      c.argsDigest,
      c.envId,
    ],
  );
  return r.rows[0]!.answer === 'claimed' ? idempotencyKeyOf(lease, c.callKey) : null;
}

export async function throughOutlet<T>(
  db: Db,
  call: OutletCall,
  run: (
    idempotencyKey: string,
  ) => Promise<{ value: T; resultRef?: string; refused?: boolean; open?: LeftOpen }>,
): Promise<T> {
  const { lease, tool } = call;
  const key = [lease.workspaceId, lease.durableSessionId, lease.token, call.callKey];
  faultPoint('outlet:before');
  const r = await db.pool.query<{ answer: AiOutletAnswer }>(
    'select sys_claim_ai_outlet($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) as answer',
    [
      ...key,
      call.sessionId,
      tool.name,
      tool.version,
      tool.effect,
      argsDigest(call.args),
      call.approvalId ?? null,
      call.envId ?? null,
      call.credentialOwnerId ?? null,
    ],
  );
  const answer = r.rows[0]!.answer;
  if (answer !== 'claimed') throw new OutletRefusedError(answer);
  faultPoint('outlet:claimed');
  const finish = (status: 'succeeded' | 'failed' | 'in_doubt', resultRef?: string) =>
    db.pool.query('select sys_finish_ai_outlet($1, $2, $3, $4, $5, $6)', [
      ...key,
      status,
      resultRef ?? null,
    ]);
  let out: Awaited<ReturnType<typeof run>>;
  try {
    out = await run(idempotencyKeyOf(lease, call.callKey));
  } catch (e) {
    if (!call.signal?.aborted) await finish('failed');
    throw e;
  }
  faultPoint('outlet:executed');
  if (out.open === 'unsure') await finish('in_doubt', UNANSWERED);
  else if (!out.open) await finish(out.refused ? 'failed' : 'succeeded', out.resultRef);
  faultPoint('outlet:done');
  return out.value;
}
