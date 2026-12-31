// 「AI 同事」里操作的对象：本人的记忆、要求。页面给编号，人和 AI 说的是里面的几个字；只在本人自己的里面找。
import type { constraints, memoryItems } from '../../db/schema/index.ts';
import { constraintsOf } from '../../service/ai-colleague-service.ts';
import { memoriesOf } from '../../service/ai-memory-service.ts';
import { routinesOf } from '../../service/ai-routine-service.ts';
import type { Tx } from '../../db/client.ts';
import { ApiFailure } from '../../service/errors.ts';
import { namedIn } from '../../service/named.ts';
import type { TargetKind } from '../define.ts';
import { ACTING_USER, ID } from '../settings/targets.ts';

/** 都是本人自己的，不看权限，谁在这个空间里都能做 */
export const mine = { page: 'colleague', permission: null } as const;
export const closed = { additionalProperties: false };

/** 本人自己的一条，按编号，或者按里面的几个字 */
const own = <T extends { id: string; text: string }>(
  type: string,
  all: (tx: Tx, userId: string) => Promise<T[]>,
): TargetKind<T & { projectId: null }> => ({
  type,
  async find(tx, ref) {
    const { rows } = await tx.execute<{ id: string }>(ACTING_USER);
    const items = await all(tx, rows[0]!.id);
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
export const RULE = own<typeof constraints.$inferSelect>('constraint', constraintsOf);
