// 对象是整个空间：提一个新问题、检查设置、改空间的设置，都没有更小的对象可说。
import { eq, sql } from 'drizzle-orm';
import { workspaces } from '../db/schema/index.ts';
import { ApiFailure } from '../service/errors.ts';
import type { TargetKind } from './define.ts';

export const SPACE: TargetKind<{ id: string; projectId: null }> = {
  type: 'workspace',
  async find(tx) {
    const [w] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, sql`current_setting('app.current_workspace_id')::uuid`));
    if (!w) throw new ApiFailure(404, 'workspace.not_found');
    return { ...w, projectId: null };
  },
};
