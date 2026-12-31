// 只有本人的记忆（docs/06 §16.2 D12、§16.20 第 9 条）：本人写的、AI 记下的，别人看不到，也不进修单。AI 在读过
// 外部内容的那一轮记下的先等本人确认。列表在 remembered-service，和全队共用的（lesson-service）一起。
import type { AiMemory } from '@cloudcraft/core-protocol';
import { and, desc, eq, getTableColumns, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Orm, Tx } from '../db/client.ts';
import { memoryItems, projects, sharedLessons } from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { lessonText } from './lesson-service.ts';

interface Who {
  userId: string;
  workspaceId: string;
}

type Row = typeof memoryItems.$inferSelect;

const TEXT_MAX = 500;
const LIVE = ['active', 'pending_confirm'];

const dto = (m: Row): AiMemory => ({
  id: m.id,
  text: m.text,
  status: m.status as AiMemory['status'],
  updated_at: m.updatedAt.toISOString(),
});

const own = (who: Who, id: string) =>
  and(
    eq(memoryItems.id, id),
    eq(memoryItems.ownerUserId, who.userId),
    inArray(memoryItems.status, LIVE),
    isNull(memoryItems.deletedAt),
  );

async function change(
  tx: Tx,
  who: Who,
  id: string,
  patch: Partial<typeof memoryItems.$inferInsert>,
): Promise<void> {
  const [m] = await tx
    .update(memoryItems)
    .set({
      ...patch,
      version: sql`${memoryItems.version} + 1`,
      rev: sql`${memoryItems.rev} + 1`,
      updatedAt: new Date(),
    })
    .where(own(who, id))
    .returning({ id: memoryItems.id });
  if (!m) throw new ApiFailure(404, 'memory.not_found');
}

/** 本人的一条，页面做完以后重新读 */
export async function readMemory(db: Db, who: Who, id: string): Promise<AiMemory> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const [m] = await tx.select().from(memoryItems).where(own(who, id));
    if (!m) throw new ApiFailure(404, 'memory.not_found');
    return dto(m);
  });
}

/** 本人还在用的和等确认的，新的在前 */
export const memoriesOf = (tx: Tx, userId: string) =>
  tx
    .select()
    .from(memoryItems)
    .where(
      and(
        eq(memoryItems.ownerUserId, userId),
        inArray(memoryItems.status, LIVE),
        isNull(memoryItems.deletedAt),
      ),
    )
    .orderBy(desc(memoryItems.updatedAt));

/** 这句话收不收；说团队、项目的以后要交给全队，一开始就按全队的长短写 */
export const memoryText = (text: string, about: MemoryAbout) =>
  about.of === 'me' ? lessonText(text, TEXT_MAX) : lessonText(text);

/** 改一条：待确认的改了就算确认 */
export const updateMemory = (tx: Tx, who: Who, id: string, text: string) =>
  change(tx, who, id, {
    text: lessonText(text, TEXT_MAX),
    sourceTrust: 'trusted',
    status: 'active',
  });

/** 确认 AI 记下的 */
export const confirmMemory = (tx: Tx, who: Who, id: string) =>
  change(tx, who, id, { sourceTrust: 'trusted', status: 'active' });

/** 删一条：下一轮起不再带上 */
export const deleteMemory = (tx: Tx, who: Who, id: string) =>
  change(tx, who, id, { status: 'deleted', deletedAt: new Date() });

/** 本人生效的记忆，说的是哪个项目的带上名字；已经提给全队、在等人点头的不算，那一句从全队的那边带上 */
export const activeMemoriesOf = (tx: Tx | Orm, userId: string) =>
  tx
    .select({ ...getTableColumns(memoryItems), place: projects.name })
    .from(memoryItems)
    .leftJoin(projects, eq(projects.id, memoryItems.projectId))
    .leftJoin(
      sharedLessons,
      and(
        eq(sharedLessons.id, memoryItems.lessonId),
        eq(sharedLessons.status, 'pending'),
        isNull(sharedLessons.deletedAt),
      ),
    )
    .where(
      and(
        eq(memoryItems.ownerUserId, userId),
        eq(memoryItems.status, 'active'),
        isNull(memoryItems.deletedAt),
        isNull(sharedLessons.id),
      ),
    );

/** 说的是谁的事：本人的、哪个项目的、全团队的。后两种先只有本人的 AI 用，攒几件再问要不要告诉全队（第 20 条） */
export type MemoryAbout = { of: 'me' | 'team' } | { of: 'project'; projectId: string };

/**
 * 记一条，都先记在本人名下。AI 记的带上是哪个会话；它那一轮读过外部内容就先放待确认，本人点了才用（§16.11）
 */
export async function rememberTx(
  tx: Tx,
  who: Who,
  m: { text: string; about: MemoryAbout; sessionId: string | null; tainted: boolean },
): Promise<{ id: string; status: 'active' | 'pending_confirm' }> {
  const status = m.tainted ? 'pending_confirm' : 'active';
  const [row] = await tx
    .insert(memoryItems)
    .values({
      workspaceId: who.workspaceId,
      ownerUserId: who.userId,
      text: memoryText(m.text, m.about),
      share: m.about.of === 'me' ? 'private' : 'suggested',
      projectId: m.about.of === 'project' ? m.about.projectId : null,
      sourceSessionId: m.sessionId,
      sourceTrust: m.tainted ? 'untrusted' : 'trusted',
      status,
    })
    .returning({ id: memoryItems.id });
  return { id: row!.id, status };
}
