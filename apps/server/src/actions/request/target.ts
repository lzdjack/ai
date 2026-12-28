// 对象是一个提上来的问题：页面给编号，人和 AI 说单号或标题里的几个字，什么都不说就是本人最近的那个。
import type { RequestStatus } from '@cloudcraft/core-protocol';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { ticketRequests, workspaces } from '../../db/schema/index.ts';
import type { RequestRow } from '../../repo/find-code-repo.ts';
import { ticketsNamed } from '../../service/assistant-tools.ts';
import { ApiFailure } from '../../service/errors.ts';
import { lockRequest } from '../../service/find-code-service.ts';
import { projectNamed } from '../../service/named.ts';
import { requestNamed } from '../../service/request-service.ts';
import { filesOf, requestTitle } from '../../service/request-ticket.ts';
import { tr } from '../../service/i18n.ts';
import type { ActionCard, TargetKind } from '../define.ts';
import { field } from '../item/ticket.ts';

export type Asked = RequestRow & { projectId: null };

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const RequestRef = Type.Optional(
  Type.String({
    minLength: 1,
    maxLength: 200,
    description:
      '哪个问题：建成工单的说单号，例如 M-8；还没建成的说它的编号，或者标题里的几个字。人没说就不写，是本人最近提的那个',
  }),
);
/** 页面上看到的是第几版 */
export const rev = Type.Optional(Type.Integer());

const speaker = async (tx: Tx) => {
  const { rows } = await tx.execute<{ id: string }>(
    sql`select current_setting('app.current_user_id') as id`,
  );
  return rows[0]!.id;
};

/** `statuses`：没说是哪个、说的是标题时，在到了这几步的里面找 */
export const request = (...statuses: RequestStatus[]): TargetKind<Asked> => ({
  type: 'request',
  async find(tx, ref, lock) {
    const said = ref.trim();
    const [t] = said && !ID.test(said) ? (await ticketsNamed(tx, [said])).found : [];
    const id = ID.test(said)
      ? said
      : await requestNamed(
          tx,
          await speaker(tx),
          t ? { ticketId: t.id } : said ? { words: said } : {},
          statuses,
        );
    const r = lock
      ? await lockRequest(tx, id)
      : (
          await tx
            .select()
            .from(ticketRequests)
            .where(and(eq(ticketRequests.id, id), isNull(ticketRequests.deletedAt)))
        )[0];
    if (!r) throw new ApiFailure(404, 'request.not_found');
    // 还没建成单的不属于哪个项目；能不能动它由 check 看，不看项目权限
    return { ...r, projectId: null };
  },
});

/** 整个空间：提一个新问题时还没有对象 */
export const SPACE: TargetKind<{ id: string; projectId: null }> = {
  type: 'workspace',
  async find(tx) {
    const [w] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, sql`current_setting('app.current_workspace_id')::uuid`));
    return { id: w!.id, projectId: null };
  },
};

/** 人说的是项目的名字；页面给的是编号，看不看得见由后面一起判断 */
export const placeOf = async (tx: Tx, said: string | undefined): Promise<string | undefined> =>
  said && !ID.test(said) ? projectNamed(tx, said, 'triage.project') : said;

export const requestCard = async (
  tx: Tx,
  id: string,
  r: RequestRow,
  fields: ActionCard['fields'] = [],
): Promise<ActionCard> => ({
  text: tr(`action.${id}.title`),
  fields: [field('request', requestTitle(r, await filesOf(tx, r.id))), ...fields],
});
