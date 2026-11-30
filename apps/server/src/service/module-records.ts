// The documents of plugins (docs/06 §12.3 module_records): what a plugin stored, and the cards and
// badges it put on a ticket, which are documents of the reserved `core:` types. Every function here is
// told whose documents it works on; RLS keeps them to the workspace and the visible projects.
import {
  BADGE_ENTITY,
  CARD_ENTITY,
  CONFIRM_ENTITY,
  CORE_ENTITY,
  pluginEventType,
  HOST_DATA_LIMIT,
  type BadgeTone,
  type ConfirmCard,
  type ConfirmState,
  type ModuleRecordList,
  type ModuleRecordQuery,
  type ModuleRecordRow,
  type PluginBadge,
  type PluginCard,
  type PostCardRequest,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, notLike, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { moduleRecords, users } from '../db/schema/index.ts';
import { lockModuleRecords } from '../repo/module-repo.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { manifestOf, moduleRows } from './module-keys.ts';

type RecordEntity = typeof moduleRecords.$inferSelect;

export const wireRecord = (r: RecordEntity): ModuleRecordRow => ({
  id: r.id,
  ticket_id: r.ticketId,
  entity_type: r.entityType,
  key: r.recordKey,
  data: r.data,
  created_at: r.createdAt.toISOString(),
  updated_at: r.updatedAt.toISOString(),
});

/** The plugin's own documents about one ticket, or about none; newest first. */
export async function recordPage(
  tx: Tx,
  moduleId: string,
  q: ModuleRecordQuery,
): Promise<ModuleRecordList> {
  const limit = q.limit ?? 50;
  const rows = await tx
    .select()
    .from(moduleRecords)
    .where(
      and(
        eq(moduleRecords.moduleId, moduleId),
        isNull(moduleRecords.deletedAt),
        notLike(moduleRecords.entityType, `${CORE_ENTITY}%`),
        q.ticket_id ? eq(moduleRecords.ticketId, q.ticket_id) : isNull(moduleRecords.ticketId),
        q.entity_type ? eq(moduleRecords.entityType, q.entity_type) : undefined,
        q.cursor
          ? sql`(${moduleRecords.createdAt}, ${moduleRecords.id}) < (select c.created_at, c.id from module_records c where c.id = ${q.cursor}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(moduleRecords.createdAt), desc(moduleRecords.id))
    .limit(limit + 1);
  const shown = rows.slice(0, limit);
  const more = rows.length > limit;
  return {
    items: shown.map(wireRecord),
    next_cursor: more ? shown.at(-1)!.id : null,
    has_more: more,
  };
}

export interface RecordRef {
  moduleId: string;
  entityType: string;
  key: string;
  ticketId: string | null;
}

export async function recordOf(tx: Tx, r: RecordRef): Promise<RecordEntity | null> {
  const [row] = await tx
    .select()
    .from(moduleRecords)
    .where(
      and(
        eq(moduleRecords.moduleId, r.moduleId),
        eq(moduleRecords.entityType, r.entityType),
        eq(moduleRecords.recordKey, r.key),
        r.ticketId ? eq(moduleRecords.ticketId, r.ticketId) : isNull(moduleRecords.ticketId),
        isNull(moduleRecords.deletedAt),
      ),
    );
  return row ?? null;
}

/** Writes the document with this key, new or again: a repeated delivery changes nothing twice. */
export async function putRecord(
  tx: Tx,
  ctx: ActorCtx,
  r: RecordRef & { projectId: string | null },
  data: unknown,
): Promise<RecordEntity> {
  if (Buffer.byteLength(JSON.stringify(data ?? null)) > HOST_DATA_LIMIT)
    throw new ApiFailure(413, 'host.data_too_large');
  // a JSON null, not a missing value
  const stored = data ?? sql`'null'::jsonb`;
  await lockModuleRecords(tx, ctx.workspaceId, r.moduleId);
  const was = await recordOf(tx, r);
  const [row] = was
    ? await tx
        .update(moduleRecords)
        .set({ data: stored, rev: was.rev + 1, updatedAt: sql`now()` })
        .where(eq(moduleRecords.id, was.id))
        .returning()
    : await tx
        .insert(moduleRecords)
        .values({
          workspaceId: ctx.workspaceId,
          moduleId: r.moduleId,
          projectId: r.projectId,
          ticketId: r.ticketId,
          entityType: r.entityType,
          recordKey: r.key,
          data: stored,
          createdBy: ctx.actorUserId,
        })
        .returning();
  return row!;
}

// ---------- cards and badges on a ticket ----------

type OnTicket = { id: string; projectId: string };

async function publishRecord(tx: Tx, ctx: ActorCtx, t: OnTicket, r: RecordEntity) {
  // its own entity: the ticket's rev is what people's confirmations are checked against
  await publish(tx, ctx, {
    entity: 'module_record',
    entityId: r.id,
    op: 'upsert',
    rev: r.rev,
    projectId: t.projectId,
    row: { module_id: r.moduleId, ticket_id: t.id, entity_type: r.entityType },
  });
}

export async function putCard(
  tx: Tx,
  ctx: ActorCtx,
  moduleId: string,
  t: OnTicket,
  card: PostCardRequest,
): Promise<RecordEntity> {
  const row = await putRecord(
    tx,
    ctx,
    { moduleId, entityType: CARD_ENTITY, key: card.key, ticketId: t.id, projectId: t.projectId },
    { title: card.title, body: card.body, link: card.link ?? null },
  );
  await publishRecord(tx, ctx, t, row);
  return row;
}

export async function putBadge(
  tx: Tx,
  ctx: ActorCtx,
  moduleId: string,
  t: OnTicket,
  badge: { text: string; tone: BadgeTone } | null,
): Promise<void> {
  const ref = { moduleId, entityType: BADGE_ENTITY, key: 'badge', ticketId: t.id };
  const row = await putRecord(tx, ctx, { ...ref, projectId: t.projectId }, badge);
  await publishRecord(tx, ctx, t, row);
}

/** Cards stay readable while their plugin is disabled (06 §12.2); a badge is what it says now. */
export async function onTicket(
  tx: Tx,
  ticketId: string,
): Promise<{ cards: PluginCard[]; badges: PluginBadge[] }> {
  const rows = await tx
    .select()
    .from(moduleRecords)
    .where(
      and(
        eq(moduleRecords.ticketId, ticketId),
        inArray(moduleRecords.entityType, [CARD_ENTITY, BADGE_ENTITY]),
        isNull(moduleRecords.deletedAt),
      ),
    )
    .orderBy(asc(moduleRecords.createdAt));
  if (!rows.length) return { cards: [], badges: [] };
  const byId = new Map((await moduleRows(tx)).map((m) => [m.moduleId, m]));
  const cards: PluginCard[] = [];
  const badges: PluginBadge[] = [];
  for (const r of rows) {
    const m = byId.get(r.moduleId);
    if (!m || m.status === 'uninstalled') continue;
    const of = { module_id: r.moduleId, module_name: manifestOf(m).name };
    if (r.entityType === CARD_ENTITY)
      cards.push({
        ...of,
        ...(r.data as Pick<PluginCard, 'title' | 'body' | 'link'>),
        id: r.id,
        created_at: r.createdAt.toISOString(),
        updated_at: r.updatedAt.toISOString(),
      });
    else if (m.status === 'enabled' && r.data)
      badges.push({ ...of, ...(r.data as Pick<PluginBadge, 'text' | 'tone'>) });
  }
  return { cards, badges };
}

// ---------- confirmation cards (06 §12.6 tile 3) ----------

/** notices about a confirmation card point at its record */
export const CONFIRM_REF = 'plugin_confirm';
export const confirmEventType = (moduleId: string) => pluginEventType(moduleId, 'core:confirm');

export interface ConfirmData {
  title: string;
  body: string | null;
  tool: string;
  arguments: Record<string, unknown>;
  confirm_label: string | null;
  user_ids: string[];
  state: ConfirmState;
  decided_by: string | null;
  /** the step of a flow that waits for the answer, instead of a tool run by the answer itself */
  node_run_id?: string;
  /** whoever answers must hold this role */
  role_id?: string;
}

/** The cards behind some notices, as their recipients see them. */
export async function confirmCards(tx: Tx, ids: string[]): Promise<Map<string, ConfirmCard>> {
  if (!ids.length) return new Map();
  const rows = await tx
    .select()
    .from(moduleRecords)
    .where(and(inArray(moduleRecords.id, ids), eq(moduleRecords.entityType, CONFIRM_ENTITY)));
  const deciders = rows
    .map((r) => (r.data as ConfirmData).decided_by)
    .filter((x): x is string => !!x);
  const names = new Map(
    deciders.length
      ? (
          await tx
            .select({ id: users.id, name: users.displayName })
            .from(users)
            .where(inArray(users.id, deciders))
        ).map((u) => [u.id, u.name])
      : [],
  );
  return new Map(
    rows.map((r) => {
      const d = r.data as ConfirmData;
      return [
        r.id,
        {
          id: r.id,
          module_id: r.moduleId,
          // a card whose record went (the plugin uninstalled) can no longer be answered
          state: r.deletedAt && d.state === 'pending' ? 'declined' : d.state,
          confirm_label: d.confirm_label,
          decided_by: d.decided_by ? (names.get(d.decided_by) ?? null) : null,
        },
      ];
    }),
  );
}
