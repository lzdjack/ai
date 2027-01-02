// 「AI 记住的」一个列表（docs/06 §16.20.1 第 16 条）：全队共用的、本人的记忆、本人记住的要求拼成一样的行。
import type { RememberedList, RememberedQuery, RememberedRow } from '@cloudcraft/core-protocol';
import { SNAPSHOT_READ, type Db, type Tx } from '../db/client.ts';
import {
  cursorOf,
  lessonProjects,
  rememberedPage,
  rememberedTotals,
  ticketRefs,
  usedCounts,
  type RememberedRaw,
} from '../repo/lessons-repo.ts';
import { tr, type Locale } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { learnedFrom } from './learning-service.ts';
import { canDecide, decidersOf } from './lesson-service.ts';

const PAGE = 50;

/** 什么时候用、谁用；等我点头的写成问句 */
function scopeText(x: RememberedRaw, locale: Locale): string {
  const t = (k: string, v?: Record<string, string>) => tr(`remembered.scope.${k}`, v, locale);
  if (x.kind !== 'shared')
    return x.in_session ? t('topic', { title: x.session_title ?? t('untitled') }) : t('me');
  const key = x.used_for === 'triage' ? 'triage' : x.project_id ? 'place' : 'team';
  return t(x.mine_to_decide ? `ask_${key}` : key, { place: x.project_name ?? '' });
}

export function listRemembered(
  db: Db,
  userId: string,
  ws: string,
  q: RememberedQuery,
  locale: Locale,
): Promise<RememberedList> {
  return inWorkspace(
    db,
    userId,
    ws,
    async (tx) => {
      const managed: string[] = [];
      for (const p of await lessonProjects(tx, userId))
        if (await canDecide(tx, userId, p)) managed.push(p);
      const reader = { userId, managed, team: await canDecide(tx, userId, null) };
      const rows = await rememberedPage(tx, reader, {
        filter: q.filter ?? 'all',
        q: q.q?.trim() ?? '',
        project: q.project ?? null,
        cursor: q.cursor ?? null,
        limit: PAGE + 1,
      });
      const shown = rows.slice(0, PAGE);
      const more = rows.length > PAGE;
      return {
        items: await toRows(tx, userId, reader, shown, locale),
        next_cursor: more ? cursorOf(shown.at(-1)!) : null,
        has_more: more,
        ...(await rememberedTotals(tx, reader)),
      };
    },
    SNAPSHOT_READ,
  );
}

async function toRows(
  tx: Tx,
  userId: string,
  me: { managed: string[]; team: boolean },
  rows: RememberedRaw[],
  locale: Locale,
): Promise<RememberedRow[]> {
  const used = await usedCounts(
    tx,
    rows.flatMap((x) => (x.kind === 'shared' && !x.pending ? [x.id] : [])),
  );
  const refs = await ticketRefs(
    tx,
    rows.flatMap((x) => x.ticket_ids),
  );
  const names = new Map<string | null, string[]>();
  const out: RememberedRow[] = [];
  for (const x of rows) {
    const decides = x.project_id ? me.managed.includes(x.project_id) : me.team;
    const mayWrite = x.kind !== 'shared' || decides || (x.pending && x.by_id === userId);
    const waits = x.kind === 'shared' && x.pending && !decides;
    if (waits && !names.has(x.project_id))
      names.set(
        x.project_id,
        (await decidersOf(tx, x.project_id)).map((d) => d.name),
      );
    const learned =
      x.pending && x.topic
        ? await learnedFrom(tx, {
            topic: x.topic,
            ticketIds: x.ticket_ids,
            at: new Date(x.created_at),
          })
        : [];
    out.push({
      ref: { kind: x.kind, id: x.id },
      text: x.text,
      scope_text: scopeText(x, locale),
      by: x.by_id ? { user_id: x.by_id, name: x.by_name ?? '', left: x.by_left } : null,
      from: {
        kind: x.source,
        ticket_refs: x.ticket_ids.flatMap((id) => refs.get(id) ?? []),
        said: learned.map((c) => ({
          ticket_id: c.ticketId,
          ticket_ref: c.ticketNo,
          text: c.said,
          by: { user_id: c.by.id, name: c.by.name },
          at: c.at.toISOString(),
        })),
      },
      status: x.pending ? 'pending' : 'active',
      used_60d: x.kind === 'shared' && !x.pending ? (used.get(x.id) ?? 0) : null,
      expires_at: x.expires_at,
      can: {
        // 说代码在哪的句子是系统拼的：这个列表里不改字，刚教完时在结果卡上改那一小段
        edit: mayWrite && !x.match,
        delete: mayWrite,
        decide: x.mine_to_decide,
      },
      deciders: waits ? names.get(x.project_id)! : [],
      rev: x.rev,
      updated_at: x.updated_at,
    });
  }
  return out;
}
