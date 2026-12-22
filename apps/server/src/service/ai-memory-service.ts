// 记忆与规则（docs/06 §16.2 D12，AC7c）：个人记忆（本人写的、AI 记下的）和团队知识。个人的只有本人看得到、
// 改得了；AI 在读过外部内容的那一轮记下的先放「待你确认」，本人点了才用。团队知识空间里都看得到、都会带上，
// 只记事实；成员提，管理 AI 设置的人批准才生效（他们自己写的直接生效）。
import type {
  AiMemory,
  AiMemoryList,
  CreateAiMemoryRequest,
  UpdateAiMemoryRequest,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { aiSessions, memoryItems, users } from '../db/schema/index.ts';
import { NotFoundError } from '../db/write.ts';
import { AI_WORKER_DEFAULTS } from '../ai/settings.ts';
import { canEdit } from './ai-settings-service.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';

interface Who {
  userId: string;
  workspaceId: string;
}

type Row = typeof memoryItems.$inferSelect;

const LIVE = ['active', 'pending_confirm'] as const;

async function rows(tx: Tx, who: Who, id?: string) {
  return tx
    .select({
      m: memoryItems,
      author: users.displayName,
      title: aiSessions.title,
    })
    .from(memoryItems)
    .leftJoin(users, eq(users.id, memoryItems.authorUserId))
    .leftJoin(aiSessions, eq(aiSessions.id, memoryItems.sourceSessionId))
    .where(
      and(
        id ? eq(memoryItems.id, id) : undefined,
        inArray(memoryItems.status, [...LIVE]),
        isNull(memoryItems.deletedAt),
        or(eq(memoryItems.scope, 'space'), eq(memoryItems.ownerUserId, who.userId)),
      ),
    )
    .orderBy(desc(memoryItems.updatedAt));
}

const dto = (who: Who, x: { m: Row; author: string | null; title: string | null }): AiMemory => ({
  id: x.m.id,
  scope: x.m.scope as AiMemory['scope'],
  text: x.m.text,
  status: x.m.status as AiMemory['status'],
  by: x.m.authorUserId ? 'person' : 'ai',
  author: x.m.scope === 'space' ? x.author : null,
  mine: x.m.authorUserId === who.userId,
  source_session_id: x.m.authorUserId ? null : x.m.sourceSessionId,
  source_title: x.m.authorUserId ? null : x.title,
  updated_at: x.m.updatedAt.toISOString(),
});

/** 我的记忆和团队知识；keeps 是每次回答带上的个人记忆条数 */
export async function listMemories(db: Db, who: Who): Promise<AiMemoryList> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => ({
    items: (await rows(tx, who)).map((x) => dto(who, x)),
    can_approve: await canEdit(tx, who.userId),
    keeps: AI_WORKER_DEFAULTS.memoryItems,
  }));
}

/** 本人写一条记忆，或提一条团队知识（能批准的人提的直接生效） */
export async function createMemory(
  db: Db,
  who: Who,
  body: CreateAiMemoryRequest,
): Promise<AiMemory> {
  const text = body.text.trim();
  if (!text) throw new ApiFailure(422, 'ai.memory.empty');
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const space = body.scope === 'space';
    const [m] = await tx
      .insert(memoryItems)
      .values({
        workspaceId: who.workspaceId,
        scope: body.scope,
        ownerUserId: space ? null : who.userId,
        authorUserId: who.userId,
        text,
        sourceTrust: 'trusted',
        status: space && !(await canEdit(tx, who.userId)) ? 'pending_confirm' : 'active',
      })
      .returning({ id: memoryItems.id });
    const [x] = await rows(tx, who, m!.id);
    return dto(who, x!);
  });
}

/**
 * 能动这一条吗：个人的只有本人；团队知识能批准的人都行，提的人在批准之前也能改、能撤
 */
async function mayChange(tx: Tx, who: Who, id: string) {
  const [x] = await rows(tx, who, id);
  if (!x) throw new NotFoundError();
  if (x.m.scope === 'user') return x;
  if (await canEdit(tx, who.userId)) return x;
  if (x.m.status === 'pending_confirm' && x.m.authorUserId === who.userId) return x;
  throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:workspace:manage' });
}

/** 改一条：改过的算本人写的；待确认的个人记忆改了就算确认 */
export async function updateMemory(
  db: Db,
  who: Who,
  id: string,
  body: UpdateAiMemoryRequest,
): Promise<AiMemory> {
  const text = body.text.trim();
  if (!text) throw new ApiFailure(422, 'ai.memory.empty');
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const x = await mayChange(tx, who, id);
    await tx
      .update(memoryItems)
      .set({
        text,
        authorUserId: who.userId,
        sourceTrust: 'trusted',
        status: x.m.scope === 'user' ? 'active' : x.m.status,
        version: sql`${memoryItems.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(memoryItems.id, id));
    const [n] = await rows(tx, who, id);
    return dto(who, n!);
  });
}

/** 确认：待确认的个人记忆由本人确认，团队知识由能批准的人批准 */
export async function confirmMemory(db: Db, who: Who, id: string): Promise<AiMemory> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const x = await mayChange(tx, who, id);
    if (x.m.status !== 'pending_confirm') return dto(who, x);
    if (x.m.scope === 'space' && !(await canEdit(tx, who.userId)))
      throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:workspace:manage' });
    await tx
      .update(memoryItems)
      .set({ status: 'active', sourceTrust: 'trusted', updatedAt: new Date() })
      .where(eq(memoryItems.id, id));
    const [n] = await rows(tx, who, id);
    return dto(who, n!);
  });
}

/** 删一条：下一轮起不再带上 */
export async function deleteMemory(db: Db, who: Who, id: string): Promise<void> {
  await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    await mayChange(tx, who, id);
    await tx
      .update(memoryItems)
      .set({ status: 'deleted', deletedAt: new Date() })
      .where(eq(memoryItems.id, id));
  });
}

/**
 * AI 记一条（工具 remember）：只记个人的；这一轮读过外部内容就先放待确认，本人点了才用（§16.11）
 */
export async function aiRemember(
  tx: Tx,
  who: Who & { sessionId: string },
  text: string,
  tainted: boolean,
): Promise<'active' | 'pending_confirm'> {
  const status = tainted ? 'pending_confirm' : 'active';
  await tx.insert(memoryItems).values({
    workspaceId: who.workspaceId,
    scope: 'user',
    ownerUserId: who.userId,
    text: text.trim(),
    sourceSessionId: who.sessionId,
    sourceTrust: tainted ? 'untrusted' : 'trusted',
    status,
  });
  return status;
}
