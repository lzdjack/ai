// 「AI 同事」里操作的对象：本人的记忆、要求、定时、电脑，和全队共用的经验。页面给编号，人和 AI 说的是里面的几个字；本人的只在
// 自己的里面找，全队的只找他看得到的。
import { eq, sql } from 'drizzle-orm';
import {
  aiTasks,
  type aiEnvironments,
  type constraints,
  type memoryItems,
} from '../../db/schema/index.ts';
import { lockLessons, type Lesson } from '../../repo/lessons-repo.ts';
import { myComputers } from '../../repo/computer-repo.ts';
import { lessonSeen, lessonsSeen } from '../../service/lesson-service.ts';
import { constraintsOf } from '../../service/ai-colleague-service.ts';
import { memoriesOf } from '../../service/ai-memory-service.ts';
import { routinesOf } from '../../service/ai-routine-service.ts';
import { tasksNow } from '../../service/ai-task-service.ts';
import { ofTask, type Piece } from '../../service/merge-service.ts';
import { waitsOf } from '../../service/wait-service.ts';
import type { Tx } from '../../db/client.ts';
import { ApiFailure } from '../../service/errors.ts';
import { namedIn } from '../../service/named.ts';
import type { TargetKind } from '../define.ts';
import { ACTING_USER, ID } from '../settings/targets.ts';

/** 都是本人自己的，不看权限，谁在这个空间里都能做 */
export const mine = { page: 'colleague', permission: null } as const;
export const closed = { additionalProperties: false };

const actingUser = async (tx: Tx) => (await tx.execute<{ id: string }>(ACTING_USER)).rows[0]!.id;

/** 本人自己的一条，按编号，或者按里面的几个字 */
const own = <T extends { id: string; text: string }>(
  type: string,
  all: (tx: Tx, userId: string) => Promise<T[]>,
): TargetKind<T & { projectId: null }> => ({
  type,
  async find(tx, ref) {
    const items = await all(tx, await actingUser(tx));
    const id = ID.test(ref)
      ? ref.toLowerCase()
      : namedIn(
          items.map((x) => ({ id: x.id, name: x.text })),
          ref,
          `${type}.named`,
        ).id;
    const it = items.find((x) => x.id === id);
    if (!it) throw new ApiFailure(404, `${type}.not_found`);
    return { ...it, projectId: null };
  },
});

export const MEMORY = own<typeof memoryItems.$inferSelect>('memory', memoriesOf);
export const ROUTINE = own('routine', async (tx, userId) =>
  (await routinesOf(tx, userId)).map((r) => ({ ...r, text: r.title })),
);
export const WAIT = own('wait', async (tx, userId) =>
  (await waitsOf(tx, userId)).map((w) => ({ ...w, text: w.next })),
);
export const RULE = own<typeof constraints.$inferSelect>('constraint', constraintsOf);

/** 全队共用的一条；要改的先排队，两个人同时点头不会超上限。按编号也找得到处理过的，好说清楚是哪种情况 */
export const LESSON: TargetKind<Lesson> = {
  type: 'lesson',
  async find(tx, ref, lock) {
    const userId = await actingUser(tx);
    if (lock) {
      const { rows } = await tx.execute<{ ws: string }>(
        sql`select current_setting('app.current_workspace_id') as ws`,
      );
      await lockLessons(tx, rows[0]!.ws);
    }
    const id = ID.test(ref)
      ? ref.toLowerCase()
      : namedIn(
          (await lessonsSeen(tx, userId)).map((l) => ({ id: l.id, name: l.text })),
          ref,
          'lesson.named',
        ).id;
    return lessonSeen(tx, userId, id);
  },
};

type Computer = typeof aiEnvironments.$inferSelect;
/** 本人的电脑；没说哪一台就是他自己登记的那台 */
export const COMPUTER: TargetKind<Computer & { projectId: null }> = {
  type: 'computer',
  async find(tx, ref) {
    const all = await myComputers(tx, await actingUser(tx));
    const c = all.find((x) => (ref ? x.id === ref.toLowerCase() : x.kind === 'device'));
    if (!c) throw new ApiFailure(404, 'computer.not_found');
    return { ...c, projectId: null };
  },
};

/** 本人的一个任务：按编号什么样的都找得到，好说清楚是哪种情况；按标题里的几个字只在还在做的里面找 */
export async function taskPiece(tx: Tx, ref: string): Promise<Piece> {
  if (ID.test(ref)) return ofTask(tx, ref.toLowerCase());
  const open = await tasksNow(tx, eq(aiTasks.status, 'active'));
  return ofTask(
    tx,
    namedIn(
      open.map((x) => ({ id: x.task.id, name: x.title })),
      ref,
      'task.named',
    ).id,
  );
}
export const TASK: TargetKind<{ id: string; projectId: null; piece: Piece }> = {
  type: 'task',
  async find(tx, ref) {
    const piece = await taskPiece(tx, ref);
    return {
      id: piece.type === 'task' ? piece.task.id : piece.ticket.id,
      projectId: null,
      piece,
    };
  },
};
