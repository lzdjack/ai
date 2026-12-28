// 对话里「差一步，你来填」的卡（docs/10 §6.6）：填没填好不另外记，看用这张卡的编号做过操作没有。
import type { AiItem } from '@cloudcraft/core-protocol';
import { and, eq, inArray } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { actionRuns } from '../db/schema/index.ts';

export async function fillForms(tx: Tx | Orm, userId: string, t: { items: AiItem[] }) {
  const forms = t.items.flatMap((x) => x.form ?? []);
  if (!forms.length) return;
  const keys = forms.map((f) => f.id);
  const rows = await tx
    .select({ key: actionRuns.runKey })
    .from(actionRuns)
    .where(and(eq(actionRuns.userId, userId), inArray(actionRuns.runKey, keys)));
  const done = new Set(rows.map((r) => r.key));
  for (const f of forms) f.done = done.has(f.id);
}
