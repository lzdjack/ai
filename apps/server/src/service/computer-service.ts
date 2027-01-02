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
  type ComputerSummary,
} from '@cloudcraft/core-protocol';
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import {
  computerById,
  computerByKey,
  deviceKey,
  enrollDevice,
  enrollServerComputer,
  lastSessionComputer,
  myComputers,
  removeComputer,
  runnerCanHostComputers,
  serverComputer,
  sessionTask,
  setComputerState,
  setTaskComputer,
  taskFolders,
  teamComputerRunner,
  wantComputer,
  workspaceSlug,
  type ComputerRow,
} from '../repo/computer-repo.ts';
import { aiSettings } from '../db/schema/index.ts';
import { egressPlaceholders, egressRelayToken } from './egress-proxy.ts';
import { ApiFailure } from './errors.ts';
import { needHands } from '../ai/global-rules.ts';
import { inWorkspace } from './iam-service.ts';
import { readClaims, signClaims } from './signed-claims.ts';

const CODE_LABEL = 'cloudcraft computer enroll';
const CODE_MS = 10 * 60_000;
/** 设备证明前后差多少还认 */
const PROOF_SKEW_MS = 60_000;
/** NOTIFY：电脑被移除或重新登记了，网关马上重新认一遍连着的执行器，认不出的断开 */
export const COMPUTER_CHANGED = 'cc_computer_changed';
/** NOTIFY：有服务端电脑排上队了，叫醒环境控制器（AC5-2） */
export const COMPUTER_WANTED = 'cc_computer_wanted';

/**
 * 到一台电脑的连接上，命令转过来时带的：调什么、参数，和据以核对的身份——AI 的调用带出口认领，人看画面、接手
 * 时的操作带这个人（AC5-4），合并前保存代码带那份活（docs/10 §17.13 第 30 条）
 */
export type ComputerFrameHead = {
  method: ComputerMethod;
  params: Record<string, unknown>;
} & (
  | { claim: { workspaceId: string; durableSessionId: string; token: number; callKey: string } }
  | { viewer: { workspaceId: string; userId: string } }
  | { merge: MergeClaim }
);
/** 系统自己来把没推的代码推上去的那份活（merge-save.ts），领着它的才算 */
export interface MergeClaim {
  workspaceId: string;
  workItemId: string;
  leaseToken: string;
}
/** 那份活只能调这几样：跑一段保存代码的脚本、等它结束、把代码目录的推回目录 */
const MERGE_METHODS: readonly ComputerMethod[] = ['process.start', 'process.read', 'git.push'];

/** 网关里到这台电脑的连接叫这个名字（runner-relay） */
export const computerTarget = (envId: string) => `computer:${envId}`;

interface CodeClaims {
  ws: string;
  u: string;
  /** 服务端电脑这一次开机的码：登记的就是这台 */
  env?: string;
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

/** 是不是这个空间的人由调用的地方先看 */
export function deviceCode(
  masterKey: Buffer,
  who: { userId: string; ws: string },
): ComputerDeviceCode {
  const iat = Date.now();
  const code = signClaims<CodeClaims>(masterKey, CODE_LABEL, {
    ws: who.ws,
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
  const env = c.env;
  if (env)
    // 电脑主人离开了空间就进不去；钥匙只在环境控制器起它以后、第一次登记时记得上
    return inWorkspace(db, c.u, c.ws, async (tx) => {
      if (!(await enrollServerComputer(tx, env, keyFingerprint(body.public_key))))
        throw new ApiFailure(409, 'computer.code_used');
      return { env_id: env, workspace_id: c.ws };
    });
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

/** 环境控制器起一台服务端电脑时给它的执行器的码：只认这台、只在这次开机用一次 */
export function serverComputerCode(
  masterKey: Buffer,
  o: { workspaceId: string; ownerUserId: string; envId: string },
): string {
  const iat = Date.now();
  return signClaims<CodeClaims>(masterKey, CODE_LABEL, {
    ws: o.workspaceId,
    u: o.ownerUserId,
    env: o.envId,
    iat,
    exp: iat + CODE_MS,
  });
}

export async function listComputers(db: Db, who: Who): Promise<ComputerList> {
  const rows = await inWorkspace(db, who.userId, who.workspaceId, (tx) =>
    myComputers(tx, who.userId),
  );
  return { items: rows.map(computerSummary) };
}

/** 一台电脑给页面看的样子：我的电脑列表、任务详情右栏「这个任务的电脑」 */
export const computerSummary = (r: ComputerRow): ComputerSummary => ({
  id: r.id,
  kind: r.kind as ComputerSummary['kind'],
  provider: r.provider as ComputerProvider,
  state: r.state as ComputerState,
  isolation: r.isolationLevel as ComputerIsolation,
  executor_version: r.executorVersion,
  last_active_at: r.lastActiveAt?.toISOString() ?? null,
});

/** 移除本人的一台；已经不在的返回 false */
export async function removeMyComputer(tx: Tx, userId: string, envId: string): Promise<boolean> {
  if (!(await removeComputer(tx, envId, userId))) return false;
  // 提交时网关断开它的执行器（computer-routes.ts）
  await tx.execute(sql`select pg_notify(${COMPUTER_CHANGED}, ${envId})`);
  return true;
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

/** 合并前保存代码的一条命令：正领着那份活，活里有这台电脑上正要并走的任务 */
export async function computerMergeAllowed(
  db: Db,
  envId: string,
  m: MergeClaim,
  method: ComputerMethod,
): Promise<boolean> {
  if (!MERGE_METHODS.includes(method)) return false;
  const r = await db.pool.query<{ ok: boolean }>(
    'select sys_computer_merge_ok($1, $2, $3, $4) as ok',
    [m.workspaceId, envId, m.workItemId, m.leaseToken],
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

/** 服务端电脑由谁提供、隔离到什么程度（环境控制器那边的配置）；没有服务端电脑时为 null */
export interface ServerComputers {
  provider: ComputerProvider;
  /** 新电脑记的隔离程度（Docker 的运行时是 auto 时要查这台机器，查不成就抛出原因） */
  isolation: () => Promise<ComputerIsolation>;
  /** 托管时的内部试点空间（短名）：电脑不是 microVM 时只给它们用；自部署是 null（settings.ts serversOf） */
  pilots: ReadonlySet<string> | null;
}

export interface ComputerTarget {
  id: string;
  kind: string;
  provider: ComputerProvider;
  state: ComputerState;
  isolation: ComputerIsolation;
  /** 受管电脑（团队执行器或服务端电脑）：要用时排队、叫醒，用一次占一次 */
  server: boolean;
  /** 团队执行器上的电脑，且它绑定的（或空间里的）团队执行器现在离线（AC8c） */
  runnerOffline?: boolean;
  /**
   * 本机代码目录的任务在成员自己的电脑上（AC6-7f）：只在这个任务的文件夹里干活，代码目录只读；每次调用都带上
   * （`ComputerScope`）
   */
  task?: { scope: string; sources: string[] };
}

/**
 * AI 在这个会话里用哪台电脑（06 §16.2 D4，AC5-2、AC8c）；只查和分派的对话一台都不给（docs/10 §17.16 第 8 条）：
 * - 任务会话：本机代码目录的任务只在本人电脑；别的任务优先用团队执行器上的任务工作区，没有团队执行器时才用服务端电脑。
 * - 个人会话：本人登记的电脑在线就用它；不在线或没登记，用团队执行器上本人的个人电脑（已有绑定的固定留在这台执行器上，
 *   离线也不换机重建）；空间没有团队执行器时才用服务端电脑（开了的话）；再没有、但登记过离线本机就等本机。
 * 受管电脑没有就建一行（休眠着，不叫醒）。以会话主人的身份读写：别的空间、别人的碰不到。
 */
export async function computerFor(
  db: Db,
  who: Who & { sessionId: string },
  servers: ServerComputers | null,
): Promise<ComputerTarget | null> {
  // 先看会话、本人电脑和团队执行器：命中了就不用去问服务端 Docker 运行时（auto 时可能本机没装）
  const first = await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const target = (
      r: Awaited<ReturnType<typeof computerById>>,
      runnerOffline = false,
    ): ComputerTarget | null =>
      r && {
        id: r.id,
        kind: r.kind,
        provider: r.provider as ComputerProvider,
        state: r.state as ComputerState,
        isolation: r.isolationLevel as ComputerIsolation,
        server: r.provider !== 'local-host',
        ...(runnerOffline ? { runnerOffline: true } : {}),
      };

    const runnerOfflineOf = async (r: ComputerRow, fallbackOnline: boolean) => {
      if (r.provider !== 'runner') return false;
      return r.runnerId ? !(await runnerCanHostComputers(tx, r.runnerId)) : !fallbackOnline;
    };

    await needHands(tx, who.sessionId);
    const s = await sessionTask(tx, who.sessionId);
    if (s.kind === 'task' && s.taskId) {
      // 本机代码目录的任务（AC6-7f）：放在本人登记的那台电脑上；没有、移除了不改投执行器或服务端电脑（够不着目录）
      const sources = await taskFolders(tx, s.taskId);
      if (sources.length) {
        const device = await computerByKey(tx, deviceKey(who.userId));
        if (!device || device.state === 'removed') return { done: true as const, target: null };
        if (s.taskEnvId !== device.id) await setTaskComputer(tx, s.taskId, device.id);
        const t = target(device)!;
        return {
          done: true as const,
          target: { ...t, task: { scope: `tasks/${s.taskId}`, sources } },
        };
      }
    }

    const teamRunner = await teamComputerRunner(tx);

    if (s.kind === 'task') {
      if (!s.taskId) return { done: true as const, target: null };
      if (s.taskEnvId) {
        const existing = await computerById(tx, s.taskEnvId);
        if (!existing) return { done: true as const, target: null };
        return {
          done: true as const,
          target: target(existing, await runnerOfflineOf(existing, teamRunner?.online ?? false)),
        };
      }
      if (teamRunner) {
        // 团队执行器只跑本空间的活，不受托管试点限制（06 §16.8 AC8c）
        const row = await serverComputer(tx, {
          workspaceId: who.workspaceId,
          envKey: `task:${s.taskId}`,
          ownerUserId: who.userId,
          kind: 'task',
          provider: 'runner',
          isolation: teamRunner.isolation,
        });
        await setTaskComputer(tx, s.taskId, row.id);
        return {
          done: true as const,
          target: target(row, await runnerOfflineOf(row, teamRunner.online)),
        };
      }
      return { done: false as const, kind: 'task' as const, taskId: s.taskId };
    }

    // 个人会话：本人登记的电脑在线就优先用它
    const device = await computerByKey(tx, deviceKey(who.userId));
    if (device && device.state === 'online') return { done: true as const, target: target(device) };

    // 已有团队执行器上的个人电脑（绑定的磁盘在那台执行器上，离线也不换机重建）
    const existingPersonal = await computerByKey(tx, `personal:${who.userId}`);
    if (
      existingPersonal &&
      existingPersonal.provider === 'runner' &&
      existingPersonal.state !== 'removed'
    ) {
      return {
        done: true as const,
        target: target(
          existingPersonal,
          await runnerOfflineOf(existingPersonal, teamRunner?.online ?? false),
        ),
      };
    }

    // 空间有能开电脑的团队执行器：用它开本人的个人电脑
    if (teamRunner) {
      const row = await serverComputer(tx, {
        workspaceId: who.workspaceId,
        envKey: `personal:${who.userId}`,
        ownerUserId: who.userId,
        kind: 'personal',
        provider: 'runner',
        isolation: teamRunner.isolation,
      });
      return {
        done: true as const,
        target: target(row, await runnerOfflineOf(row, teamRunner.online)),
      };
    }

    // 没有团队执行器：看服务端电脑（开了的话），再不行回退到离线的本人电脑
    return {
      done: false as const,
      kind: 'personal' as const,
      offlineDevice: device && device.state !== 'removed' ? target(device) : null,
    };
  });

  if (first.done) return first.target;
  if (!servers) return first.kind === 'personal' ? first.offlineDevice : null;

  // 在事务外查：auto 时要问 Docker
  const isolation = await servers.isolation();
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    // 托管时电脑不是 microVM、这个空间不在试点里：和没开服务端电脑一样，只能用成员自己的电脑
    const outside =
      !!servers.pilots &&
      isolation !== 'microvm' &&
      !servers.pilots.has(await workspaceSlug(tx, who.workspaceId));
    if (outside) return first.kind === 'personal' ? first.offlineDevice : null;
    const target = (r: ComputerRow): ComputerTarget => ({
      id: r.id,
      kind: r.kind,
      provider: r.provider as ComputerProvider,
      state: r.state as ComputerState,
      isolation: r.isolationLevel as ComputerIsolation,
      server: r.provider !== 'local-host',
    });
    if (first.kind === 'task') {
      const row = await serverComputer(tx, {
        workspaceId: who.workspaceId,
        envKey: `task:${first.taskId}`,
        ownerUserId: who.userId,
        kind: 'task',
        provider: servers.provider,
        isolation,
      });
      await setTaskComputer(tx, first.taskId, row.id);
      return target(row);
    }
    return target(
      await serverComputer(tx, {
        workspaceId: who.workspaceId,
        envKey: `personal:${who.userId}`,
        ownerUserId: who.userId,
        kind: 'personal',
        provider: servers.provider,
        isolation,
      }),
    );
  });
}

/** 查询这个会话上一次真正用过的电脑是不是别的（AC8c：中途切换电脑时给 AI 提示） */
export async function switchedFromOtherComputer(
  db: Db,
  who: Who & { sessionId: string },
  currentEnvId: string,
  currentCallKey: string,
): Promise<boolean> {
  const prev = await inWorkspace(db, who.userId, who.workspaceId, (tx) =>
    lastSessionComputer(tx, who.sessionId, currentCallKey),
  );
  return prev !== null && prev !== currentEnvId;
}

/** 会话要用这台服务端电脑：占到 `until`，休眠着的排上队并叫醒环境控制器；返回现在的状态 */
export async function useComputer(
  db: Db,
  who: Who & { sessionId: string },
  envId: string,
  until: Date,
): Promise<ComputerState> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const state = await wantComputer(tx, {
      workspaceId: who.workspaceId,
      envId,
      sessionId: who.sessionId,
      until,
    });
    if (state === 'queued') await tx.execute(sql`select pg_notify(${COMPUTER_WANTED}, ${envId})`);
    return state;
  });
}

/**
 * 成员登记的本机出网的身份（AC5-4c）：出口代理认的令牌（按个人电脑的规则判、记在电脑主人名下）和带密钥规则的
 * 占位符。不是成员登记的本机（服务端电脑经中继出网）、认不出、没有主人都是 null
 */
export async function deviceEgress(
  db: Db,
  masterKey: Buffer,
  envId: string,
  fpr: string,
): Promise<{ token: string; placeholders: Record<string, string> } | null> {
  try {
    return await withComputerTx(db, envId, fpr, async (tx, at) => {
      const env = await computerById(tx, envId);
      if (env?.kind !== 'device' || !at.ownerUserId) return null;
      const [row] = await tx.select({ egress: aiSettings.egress }).from(aiSettings);
      return {
        token: egressRelayToken(masterKey, {
          ws: at.workspaceId,
          u: at.ownerUserId,
          env: envId,
          kind: 'device',
        }),
        placeholders: egressPlaceholders(masterKey, envId, 'device', row?.egress ?? null),
      };
    });
  } catch (e) {
    if (e instanceof ApiFailure) return null;
    throw e;
  }
}
