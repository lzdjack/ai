// 人说的名字换成是哪一个：整个一样的优先，再看包含的；找不到、分不清就说出有哪些，不猜。页面给的是编号，也认。
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { projects, users, workspaceMembers } from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';

/** `code`：找不到、分不清时的错误码是它加 `_not_found`、`_ambiguous` */
export function namedIn<T extends { id: string; name: string }>(
  all: T[],
  said: string,
  code: string,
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
    `${code}_${found.length ? 'ambiguous' : 'not_found'}`,
    { said, names: problems.join(tr('ob.list_sep')), problems },
  );
}

/** 看得见这个项目的在职成员 */
export const membersSeeing = (tx: Tx, projectId: string) =>
  tx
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

/** 看得见这个项目的在职成员里，叫这个名字的 */
export const memberNamed = async (tx: Tx, projectId: string, said: string, code: string) =>
  namedIn(await membersSeeing(tx, projectId), said, code).id;

/** 同上；「我」是说话的人 */
export const personNamed = async (
  tx: Tx,
  userId: string,
  projectId: string,
  said: string,
  code: string,
): Promise<string> =>
  said.trim() === tr('named.me', undefined, 'zh-CN')
    ? userId
    : memberNamed(tx, projectId, said, code);

/** 本人看得到的一个项目 */
export async function projectNamed(tx: Tx, said: string, code: string): Promise<string> {
  const all = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(isNull(projects.deletedAt))
    .orderBy(asc(projects.name));
  return namedIn(all, said, code).id;
}
