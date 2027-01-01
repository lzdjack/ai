// 「AI 同事」里操作的对象：本人的记忆、要求、定时、电脑，和全队共用的经验。页面给编号，人和 AI 说的是里面的几个字；本人的只在
// 自己的里面找，全队的只找他看得到的。
import { sql } from 'drizzle-orm';
import type { aiEnvironments, constraints, memoryItems } from '../../db/schema/index.ts';
import { lockLessons, type Lesson } from '../../repo/lessons-repo.ts';
import { myComputers } from '../../repo/computer-repo.ts';
import { lessonSeen, lessonsSeen } from '../../service/lesson-service.ts';
import { constraintsOf } from '../../service/ai-colleague-service.ts';
import { memoriesOf } from '../../service/ai-memory-service.ts';
import { routinesOf } from '../../service/ai-routine-service.ts';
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
