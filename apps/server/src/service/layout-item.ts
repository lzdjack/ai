// 跟着一件事走的三种内容（docs/10 §8.2）：填字段、图片、长文字。打开时按看的人现查，界面里只存放哪几样。
import {
  grants,
  TICKET_PRIORITIES,
  TRIAGE_FIELD_KEYS,
  type TriageFieldKey,
} from '@cloudcraft/core-protocol';
import type { LayoutProps } from '@cloudcraft/ui-spec';
import { and, asc, desc, eq, inArray, isNull, like } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { evidences, projects, rounds, tickets, triageResults } from '../db/schema/index.ts';
import { loadTeamAgentSettings } from '../repo/triage-repo.ts';
import { tr } from './i18n.ts';
import { permissionsOf } from './iam-service.ts';
import { membersSeeing } from './named.ts';
import { canChangeProjectTx, ticketFieldSnapshot } from './triage-service.ts';
import { kindChoices, kindName, mayEdit } from './item-kind-service.ts';

export type ItemRow = typeof tickets.$inferSelect;
/** 一张卡最多放几张图 */
const IMAGES = 12;
/** 原文最多给这么多字 */
const REPORT_CHARS = 20_000;

/** 「填字段」能放哪些 */
export const itemFieldList = () =>
  TRIAGE_FIELD_KEYS.map((key) => ({ key: key as string, name: tr(`triage.field.${key}`) }));

interface Option {
  value: string;
  text: string;
}
export interface ItemField {
  key: string;
  name: string;
  /** 能不能选几个 */
  many: boolean;
  value: string | string[] | null;
  text: string;
  options: Option[];
  can_change: boolean;
  /** 为什么不能改 */
  why?: string;
}

/** 现在这个已经停用了的，也留在里面 */
const withNow = (all: Option[], now: Option) =>
  all.some((x) => x.value === now.value) ? all : [...all, now];

async function optionsOf(
  tx: Tx,
  userId: string,
  t: ItemRow,
  key: TriageFieldKey,
): Promise<Option[]> {
  switch (key) {
    case 'kind':
      return withNow(
        (await kindChoices(tx, userId, t.projectId)).map((k) => ({ value: k.kind, text: k.name })),
        { value: t.kind, text: await kindName(tx, t.kind) },
      );
    case 'severity':
      return TICKET_PRIORITIES.map((x) => ({ value: x, text: x }));
    case 'project':
      return (
        await tx
          .select({ value: projects.id, text: projects.name })
          .from(projects)
          .where(and(eq(projects.status, 'active'), isNull(projects.deletedAt)))
          .orderBy(asc(projects.name))
      ).map((x) => x);
    case 'assignee':
      return (await membersSeeing(tx, t.projectId)).map((x) => ({ value: x.id, text: x.name }));
    case 'labels': {
      const { settings } = await loadTeamAgentSettings(tx, t.workspaceId);
      return [...new Set([...settings.labels, ...t.labels])].map((x) => ({ value: x, text: x }));
    }
  }
}

/** 每一项现在是什么、能改成什么、这个人能不能改；保存时服务端照样再查一遍 */
export async function itemFields(
  tx: Tx,
  c: { userId: string },
  t: ItemRow,
  p: LayoutProps<'fields'>,
): Promise<{ result_id: string | null; ticket_id: string; items: ItemField[] }> {
  const now = await ticketFieldSnapshot(tx, t);
  const may =
    grants(await permissionsOf(tx, c.userId, t.projectId), 'core:tickets:assign') &&
    (await mayEdit(tx, c.userId, t));
  const [last] = await tx
    .select({ id: triageResults.id, status: triageResults.status })
    .from(triageResults)
    .where(and(eq(triageResults.ticketId, t.id), isNull(triageResults.deletedAt)))
    .orderBy(desc(triageResults.runNo))
    .limit(1);
  const ready = last?.status === 'done';
  const items: ItemField[] = [];
  for (const f of p.fields) {
    const key = TRIAGE_FIELD_KEYS.find((x) => x === f.key);
    if (!key) continue;
    const why = !may
      ? 'ly.item_no_right'
      : !ready
        ? 'ly.item_not_sorted'
        : key === 'project' && !(await canChangeProjectTx(tx, t.id))
          ? 'error.ticket.project_locked'
          : null;
    const shown = now.display[key];
    items.push({
      key,
      name: f.name ?? tr(`triage.field.${key}`),
      many: key === 'labels',
      value: now.values[key],
      text: Array.isArray(shown) ? shown.join(tr('ob.list_sep')) : (shown ?? ''),
      options: why ? [] : await optionsOf(tx, c.userId, t, key),
      can_change: !why,
      ...(why ? { why: tr(why) } : {}),
    });
  }
  return { result_id: ready ? last.id : null, ticket_id: t.id, items };
}

/** 只给编号和名字，图按看证据的接口另外取，权限在那里查 */
export async function itemImages(
  tx: Tx,
  t: ItemRow,
  from: 'report' | 'evidence',
): Promise<{ id: string; name: string }[]> {
  if (from === 'report')
    return t.attachments
      .filter((f) => f.content_type.startsWith('image/'))
      .slice(0, IMAGES)
      .map((f) => ({ id: f.id, name: f.name }));
  const mine = tx
    .select({ id: rounds.id })
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
  return tx
    .select({ id: evidences.id, name: evidences.name })
    .from(evidences)
    .where(
      and(
        inArray(evidences.roundId, mine),
        eq(evidences.kind, 'screenshot'),
        eq(evidences.storageState, 'active'),
        like(evidences.contentType, 'image/%'),
        isNull(evidences.deletedAt),
      ),
    )
    .orderBy(asc(evidences.createdAt), asc(evidences.name))
    .limit(IMAGES);
}

export const itemReport = (t: ItemRow) => t.body.trim().slice(0, REPORT_CHARS);
