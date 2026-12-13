// 出口认领（docs/06 §16.5 第 4 步、§16.6）：所有会产生副作用的出口（执行器网关、插件宿主、Git 代理、正式流程
// 服务）都从 throughOutlet 走。先认领再执行：令牌不是会话当前的就拒绝，不可逆的调用一辈子只放行一次，要确认卡的
// 得是那张卡批准过的同一份参数。挡不住的只有「认领之后、执行之前冻住」：那一次会照常执行，另记成结果不确定。
import crypto from 'node:crypto';
import { canonicalJson, type AiEffectClass, type AiOutletAnswer } from '@cloudcraft/core-protocol';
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

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** 确认卡的 action_digest 也用它算，两边才对得上 */
export const argsDigest = (args: unknown) => sha256(canonicalJson(args));

/** `run` 拿到的幂等键同一个调用每次都一样，目标系统靠它认出重来 */
export async function throughOutlet<T>(
  db: Db,
  call: OutletCall,
  run: (idempotencyKey: string) => Promise<{ value: T; resultRef?: string }>,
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
  const finish = (status: 'succeeded' | 'failed', resultRef?: string) =>
    db.pool.query('select sys_finish_ai_outlet($1, $2, $3, $4, $5, $6)', [
      ...key,
      status,
      resultRef ?? null,
    ]);
  let out: { value: T; resultRef?: string };
  try {
    out = await run(
      sha256(JSON.stringify([lease.workspaceId, lease.durableSessionId, call.callKey])),
    );
  } catch (e) {
    if (!call.signal?.aborted) await finish('failed');
    throw e;
  }
  faultPoint('outlet:executed');
  await finish('succeeded', out.resultRef);
  faultPoint('outlet:done');
  return out.value;
}
