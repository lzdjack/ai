// 成员自己的电脑（docs/06 §16.2 D4「用户本机」、§16.8 local-host，AC5-1）：登记码、登记、我的电脑、移除，和执行器
// 连上来时认身份。登记码不落库：服务端签名、10 分钟有效，电脑登记过一次以后再拿同一串码来不认。
import crypto from 'node:crypto';
import {
  computerProofText,
  type ComputerDeviceCode,
  type ComputerEnrollAnswer,
  type ComputerEnrollRequest,
  type ComputerIsolation,
  type ComputerList,
  type ComputerMethod,
  type ComputerProvider,
  type ComputerState,
} from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import {
  computerByKey,
  deviceKey,
  enrollDevice,
  myComputers,
  removeComputer,
  setComputerState,
} from '../repo/computer-repo.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { readClaims, signClaims } from './signed-claims.ts';

const CODE_LABEL = 'cloudcraft computer enroll';
const CODE_MS = 10 * 60_000;
/** 设备证明前后差多少还认 */
const PROOF_SKEW_MS = 60_000;
/** NOTIFY：电脑被移除或重新登记了，网关马上重新认一遍连着的执行器，认不出的断开 */
export const COMPUTER_CHANGED = 'cc_computer_changed';

/** 到一台电脑的连接上，命令转过来时带的：调什么、参数，和据以核对的出口认领 */
export interface ComputerFrameHead {
  method: ComputerMethod;
  params: Record<string, unknown>;
  claim: { workspaceId: string; durableSessionId: string; token: number; callKey: string };
}

/** 网关里到这台电脑的连接叫这个名字（runner-relay） */
export const computerTarget = (envId: string) => `computer:${envId}`;

interface CodeClaims {
  ws: string;
  u: string;
  iat: number;
  exp: number;
}

type Who = { userId: string; workspaceId: string };

export const keyFingerprint = (publicKey: string) =>
  crypto.createHash('sha256').update(publicKey).digest('hex');

function ed25519Of(publicKey: string): crypto.KeyObject | null {
  try {
    const k = crypto.createPublicKey({
      key: Buffer.from(publicKey, 'base64'),
      format: 'der',
      type: 'spki',
    });
    return k.asymmetricKeyType === 'ed25519' ? k : null;
  } catch {
    return null;
  }
}

/** 执行器拿设备钥匙签的那句话对不对、是不是刚签的 */
export function proofHolds(
  envId: string,
  publicKey: string,
  proof: { ts: number; sig: string },
): boolean {
  const key = ed25519Of(publicKey);
  if (!key || Math.abs(Date.now() - proof.ts) > PROOF_SKEW_MS) return false;
  try {
    return crypto.verify(
      null,
      Buffer.from(computerProofText(envId, proof.ts)),
      key,
      Buffer.from(proof.sig, 'base64'),
    );
  } catch {
    return false;
  }
}

export async function deviceCode(db: Db, masterKey: Buffer, who: Who): Promise<ComputerDeviceCode> {
  // 进得了空间才发：不是成员的拿不到
  await inWorkspace(db, who.userId, who.workspaceId, async () => {});
  const iat = Date.now();
  const code = signClaims<CodeClaims>(masterKey, CODE_LABEL, {
    ws: who.workspaceId,
    u: who.userId,
    iat,
    exp: iat + CODE_MS,
  });
  return { code, expires_at: new Date(iat + CODE_MS).toISOString() };
}

export async function enrollComputer(
  db: Db,
  masterKey: Buffer,
  body: ComputerEnrollRequest,
): Promise<ComputerEnrollAnswer> {
  const c = readClaims<CodeClaims>(masterKey, CODE_LABEL, body.code);
  if (!c) throw new ApiFailure(401, 'computer.code_invalid');
  if (!ed25519Of(body.public_key)) throw new ApiFailure(400, 'computer.key_invalid');
  // 成员在码发出以后离开了空间，这里就进不去
  return inWorkspace(db, c.u, c.ws, async (tx) => {
    const now = await computerByKey(tx, deviceKey(c.u));
    // 这串码发出以后电脑已经登记过（就是用它，或者更新的一串）：一串码只用一次
    if (now && now.state !== 'removed' && now.updatedAt.getTime() >= c.iat)
      throw new ApiFailure(409, 'computer.code_used');
    const id = await enrollDevice(tx, {
      workspaceId: c.ws,
      userId: c.u,
      fpr: keyFingerprint(body.public_key),
      isolation: body.isolation,
    });
    // 换了钥匙：还连着的旧执行器提交时被断开
    if (now) await tx.execute(sql`select pg_notify(${COMPUTER_CHANGED}, ${id})`);
    return { env_id: id, workspace_id: c.ws };
  });
}

export async function listComputers(db: Db, who: Who): Promise<ComputerList> {
  const rows = await inWorkspace(db, who.userId, who.workspaceId, (tx) =>
    myComputers(tx, who.userId),
  );
  return {
    items: rows.map((r) => ({
      id: r.id,
      kind: r.kind as ComputerList['items'][number]['kind'],
      provider: r.provider as ComputerProvider,
      state: r.state as ComputerState,
      isolation: r.isolationLevel as ComputerIsolation,
      executor_version: r.executorVersion,
      last_active_at: r.lastActiveAt?.toISOString() ?? null,
    })),
  };
}

export async function removeMyComputer(db: Db, who: Who, envId: string): Promise<void> {
  await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    if (!(await removeComputer(tx, envId, who.userId)))
      throw new ApiFailure(404, 'computer.not_found');
    // 提交时网关断开它的执行器（computer-routes.ts）
    await tx.execute(sql`select pg_notify(${COMPUTER_CHANGED}, ${envId})`);
  });
}

/** 以这台电脑的身份进库：钥匙指纹认出电脑，进它的空间、以它主人的身份；认不出抛 401 */
export async function withComputerTx<T>(
  db: Db,
  envId: string,
  fpr: string,
  fn: (tx: Tx, at: { workspaceId: string; ownerUserId: string | null }) => Promise<T>,
): Promise<T> {
  try {
    return await db.orm.transaction(async (tx) => {
      const r = await tx.execute<{ workspace_id: string; owner_user_id: string | null }>(
        sql`select * from app_enter_computer(${envId}::uuid, ${fpr})`,
      );
      const row = r.rows[0]!;
      return fn(tx, { workspaceId: row.workspace_id, ownerUserId: row.owner_user_id });
    });
  } catch (e) {
    const code =
      (e as { code?: string; cause?: { code?: string } }).code ??
      (e as { cause?: { code?: string } }).cause?.code;
    if (code === '28000') throw new ApiFailure(401, 'computer.unrecognised');
    throw e;
  }
}

/** 执行器连上或断开：记在线状态和它报的版本、隔离程度 */
export function computerSeen(
  db: Db,
  envId: string,
  fpr: string,
  o: { state: ComputerState; executorVersion?: string; isolation?: ComputerIsolation },
): Promise<{ workspaceId: string; ownerUserId: string | null }> {
  return withComputerTx(db, envId, fpr, async (tx, at) => {
    await setComputerState(tx, envId, o);
    return at;
  });
}

/** 网关下发命令前核对：这个调用认领在这台电脑上、认领令牌仍是会话当前的、会话主人是电脑主人 */
export async function computerCallAllowed(
  db: Db,
  envId: string,
  c: { workspaceId: string; durableSessionId: string; token: number; callKey: string },
): Promise<boolean> {
  const r = await db.pool.query<{ ok: boolean }>(
    'select sys_computer_call_ok($1, $2, $3, $4, $5) as ok',
    [c.workspaceId, envId, c.durableSessionId, c.token, c.callKey],
  );
  return r.rows[0]?.ok === true;
}

/** 成员自己那台电脑（以本人身份读：别的空间、别人的看不到）；没登记或移除了是 null */
export async function ownComputer(
  db: Db,
  who: Who,
): Promise<{ id: string; state: ComputerState; isolation: ComputerIsolation } | null> {
  const row = await inWorkspace(db, who.userId, who.workspaceId, (tx) =>
    computerByKey(tx, deviceKey(who.userId)),
  );
  if (!row || row.state === 'removed') return null;
  return {
    id: row.id,
    state: row.state as ComputerState,
    isolation: row.isolationLevel as ComputerIsolation,
  };
}
