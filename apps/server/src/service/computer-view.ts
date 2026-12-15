// 看画面和接手（docs/06 §16.8，AC5-4）：电脑的主人看它浏览器的画面；接手时加一条 `human_takeover` 租约，AI 的电脑
// 工具一律停下等着（computer-tools.ts），键盘鼠标只转接手的人的；交还后 AI 先重新看一眼页面再接着做。租约要定期续，
// 不续了到点自动交还。画面按帧取：拿上次那帧的序号来问，有新的才回，最多等一会儿。
import {
  COMPUTER_TAKEOVER_MS,
  type ComputerMethod,
  type ComputerState,
  type ComputerView,
  type ViewFrameResult,
  type ViewInput,
} from '@cloudcraft/core-protocol';
import type { Db, Tx } from '../db/client.ts';
import { computerById, handBack, takeOver, takeoverOf } from '../repo/computer-repo.ts';
import { computerTarget, type ComputerFrameHead } from './computer-service.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { relayFrame } from './runner-relay.ts';

type Who = { userId: string; workspaceId: string };

/** 一次取画面最多等多久有新的一帧 */
const FRAME_WAIT_MS = 10_000;
const RELAY_MS = 20_000;

/** 本人的这台电脑；别人的、移除了的、别的空间的都当不存在 */
async function owned(tx: Tx, userId: string, envId: string) {
  const row = await computerById(tx, envId);
  if (!row || row.ownerUserId !== userId || row.state === 'removed') return null;
  return row;
}

/** 网关下发人发来的命令前核对：是电脑主人；操作只认正接手着的那个人 */
export async function computerViewAllowed(
  db: Db,
  envId: string,
  viewer: Who,
  method: ComputerMethod,
): Promise<boolean> {
  if (method !== 'view.frame' && method !== 'view.input') return false;
  return inWorkspace(db, viewer.userId, viewer.workspaceId, async (tx) => {
    if (!(await owned(tx, viewer.userId, envId))) return false;
    if (method === 'view.frame') return true;
    return (await takeoverOf(tx, envId))?.userId === viewer.userId;
  });
}

async function relay<T>(
  who: Who,
  envId: string,
  method: ComputerMethod,
  params: object,
  ms: number,
) {
  const head: ComputerFrameHead = {
    method,
    params: params as Record<string, unknown>,
    viewer: { workspaceId: who.workspaceId, userId: who.userId },
  };
  const r = await relayFrame(
    computerTarget(envId),
    { head: head as unknown as Record<string, unknown>, body: Buffer.alloc(0) },
    AbortSignal.timeout(ms),
  );
  const e = r.head.error as { code: string } | undefined;
  if (e)
    throw new ApiFailure(409, e.code === 'no_browser' ? 'computer.no_browser' : 'computer.offline');
  return r.head.result as T;
}

/** 现在的画面（比 `after` 新的才回，最多等一会儿）、谁在操作 */
export async function viewComputer(
  db: Db,
  who: Who,
  envId: string,
  after?: number,
): Promise<ComputerView> {
  const at = await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const row = await owned(tx, who.userId, envId);
    if (!row) throw new ApiFailure(404, 'computer.not_found');
    return { state: row.state as ComputerState, takeover: await takeoverOf(tx, envId) };
  });
  let frame: ViewFrameResult = {
    seq: 0,
    image: '',
    url: '',
    title: '',
    ai_point: null,
    ai_active: false,
  };
  if (at.state === 'online') {
    try {
      frame = await relay<ViewFrameResult>(
        who,
        envId,
        'view.frame',
        {
          ...(after === undefined ? {} : { after }),
          wait_ms: after === undefined ? 0 : FRAME_WAIT_MS,
        },
        RELAY_MS,
      );
    } catch {
      // 刚断开：照旧回状态，下一次再取
    }
  }
  return {
    env_id: envId,
    state: at.state,
    seq: frame.seq,
    image: frame.image,
    url: frame.url,
    title: frame.title,
    ai_point: frame.ai_point,
    holder: at.takeover ? 'human' : frame.ai_active ? 'ai' : 'none',
    takeover: at.takeover && {
      user_id: at.takeover.userId,
      since: at.takeover.since.toISOString(),
      mine: at.takeover.userId === who.userId,
    },
  };
}

/** 接手，或者续上自己的接手；电脑得开着 */
export async function takeOverComputer(db: Db, who: Who, envId: string): Promise<ComputerView> {
  await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const row = await owned(tx, who.userId, envId);
    if (!row) throw new ApiFailure(404, 'computer.not_found');
    if (row.state !== 'online') throw new ApiFailure(409, 'computer.offline');
    const now = await takeoverOf(tx, envId);
    if (now && now.userId !== who.userId) throw new ApiFailure(409, 'computer.taken');
    await takeOver(tx, {
      workspaceId: who.workspaceId,
      envId,
      userId: who.userId,
      until: new Date(Date.now() + COMPUTER_TAKEOVER_MS),
    });
  });
  return viewComputer(db, who, envId);
}

/** 接手的人在画面上的一下操作 */
export async function sendViewInput(
  db: Db,
  who: Who,
  envId: string,
  input: ViewInput,
): Promise<void> {
  const mine = await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    if (!(await owned(tx, who.userId, envId))) throw new ApiFailure(404, 'computer.not_found');
    return (await takeoverOf(tx, envId))?.userId === who.userId;
  });
  if (!mine) throw new ApiFailure(409, 'computer.not_taken');
  await relay(who, envId, 'view.input', input, RELAY_MS);
}

/** 交还给 AI：等着的电脑工具接着跑 */
export async function handBackComputer(db: Db, who: Who, envId: string): Promise<void> {
  await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    if (!(await owned(tx, who.userId, envId))) throw new ApiFailure(404, 'computer.not_found');
    await handBack(tx, envId, who.userId);
  });
}

/** AI 要用这台电脑时：有人接手着就是 true（以会话主人的身份读） */
export async function takenOver(db: Db, who: Who, envId: string): Promise<boolean> {
  return inWorkspace(
    db,
    who.userId,
    who.workspaceId,
    async (tx) => !!(await takeoverOf(tx, envId)),
  );
}
