// 人说的名字对应哪一个：页面给编号，人和 AI 说名字。重名、对不上的列出来让人选，不替他猜。
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { projects, users, workspaceMembers } from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';

/** `what`：词条 `error.<what>_not_found`、`error.<what>_ambiguous` */
export function namedIn<T extends { id: string; name: string }>(
  all: T[],
  said: string,
  what: string,
): T {
  const want = said.trim().toLowerCase();
  const byId = all.find((x) => x.id === want);
  if (byId) return byId;
  const same = all.filter((x) => x.name.trim().toLowerCase() === want);
  const found = same.length ? same : all.filter((x) => x.name.toLowerCase().includes(want));
  if (found.length === 1) return found[0]!;
  const problems = (found.length ? found : all).slice(0, 20).map((x) => x.name);
  throw new ApiFailure(
    found.length ? 409 : 404,
    `${what}_${found.length ? 'ambiguous' : 'not_found'}`,
    { said, names: problems.join(tr('ob.list_sep')), problems },
  );
}

/** 看得到这个项目的在职成员里的一位；「我」是说话的人 */
export async function personNamed(
  tx: Tx,
  userId: string,
  projectId: string,
  said: string,
  what: string,
): Promise<string> {
  if (said.trim() === tr('named.me', undefined, 'zh-CN')) return userId;
  const all = await tx
    .select({ id: users.id, name: users.displayName })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        eq(workspaceMembers.status, 'active'),
        eq(workspaceMembers.accountType, 'human'),
        isNull(workspaceMembers.deletedAt),
        sql`${projectId}::uuid = any(app_visible_to(${users.id}))`,
      ),
    )
    .orderBy(asc(users.displayName));
  return namedIn(all, said, what).id;
}

/** 本人看得到的一个项目 */
export async function projectNamed(tx: Tx, said: string, what: string): Promise<string> {
  const all = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(isNull(projects.deletedAt))
    .orderBy(asc(projects.name));
  return namedIn(all, said, what).id;
}
