// The custom fields picked on a ticket-source connector (docs/06 §4.8): listing what the platform has,
// picking, a field that went from the platform and came back, and the ticket list's filters. How a
// report's fields decide its project is in source-fields.ts and intake-service.ts.
import {
  SOURCE_FIELD_LIMITS,
  isTicketSource,
  type FieldCondition,
  type SaveTicketFieldsRequest,
  type SaveTicketFieldsResponse,
  type SourceFieldDef,
  type SourceFieldList,
  type TicketField,
  type TicketFieldFilters,
  type TicketSourceConnector,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { withAllProjects, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import { connectors, projects, tickets, triggers } from '../db/schema/index.ts';
import { onTopOf, updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, membersWith } from './iam-service.ts';
import { namedIn } from './named.ts';
import { notify } from './notify-service.ts';
import { lastChangeOf } from './oplog-service.ts';
import { need, openConnector, type SourceSettings } from './source-service.ts';
import { keepDefs, usable } from './source-fields.ts';
import { connectorsIn } from './workspace-connectors.ts';

type Connector = typeof connectors.$inferSelect;

/** how long someone waits for the platform's list of fields */
const LIST_TIMEOUT_MS = 10_000;

/**
 * The connector, held for this transaction: what is picked on it, its rules' conditions and the reports
 * waiting on them change one after another, never past each other.
 */
export async function lockConnector(tx: Tx, id: string): Promise<Connector> {
  const [c] = await tx
    .select()
    .from(connectors)
    .where(
      and(eq(connectors.id, id), eq(connectors.scope, 'workspace'), isNull(connectors.deletedAt)),
    )
    .for('no key update');
  if (!c) throw new ApiFailure(404, 'connector.not_found');
  return c;
}

/** The platform's fields, asked now, outside any transaction. */
export async function askFields(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string,
): Promise<SourceFieldDef[]> {
  const o = await inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:connectors:manage');
    const [c] = await tx
      .select()
      .from(connectors)
      .where(
        and(eq(connectors.id, id), eq(connectors.scope, 'workspace'), isNull(connectors.deletedAt)),
      );
    if (!c) throw new ApiFailure(404, 'connector.not_found');
    if (c.status !== 'enabled') throw new ApiFailure(409, 'connector.disabled');
    const plugin = (await connectorsIn(tx, s)).get(c.pluginId);
    if (!plugin || !isTicketSource(plugin) || !plugin.fields)
      throw new ApiFailure(409, 'connector.fields_unsupported');
    const { config, credential } = await openConnector(tx, s, id);
    return { plugin: plugin as Required<TicketSourceConnector>, config, credential };
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return keepDefs(
      await Promise.race([
        o.plugin.fields(o.config, o.credential),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`no answer in ${LIST_TIMEOUT_MS / 1000} s`)),
            LIST_TIMEOUT_MS,
          );
        }),
      ]),
    );
  } catch (e) {
    throw new ApiFailure(502, 'connector.fields_failed', { error_raw: (e as Error).message });
  } finally {
    clearTimeout(timer);
  }
}

/** Names and options as the platform has them now; whether a field is gone is the pulls' to say. */
const refreshed = (picked: TicketField[], defs: SourceFieldDef[]) =>
  picked.map((f) => {
    const d = defs.find((x) => x.key === f.key);
    return d ? { ...d, missing: f.missing } : f;
  });

const same = (a: TicketField[], b: TicketField[]) => canonical(a) === canonical(b);
// jsonb gives keys back in its own order
const canonical = (fs: TicketField[]) =>
  JSON.stringify(
    fs.map((f) => [
      f.key,
      f.name,
      f.type_label,
      f.missing,
      f.options?.map((o) => [o.id, o.text]) ?? null,
    ]),
  );

/** 添加字段: the platform's fields now; what is picked takes their current names and options. */
export async function listSourceFields(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string,
): Promise<SourceFieldList> {
  const defs = await askFields(db, s, userId, ws, id);
  await inWorkspace(db, userId, ws, async (tx, ctx) => {
    const c = await lockConnector(tx, id);
    const next = refreshed(c.ticketFields, defs);
    if (!same(next, c.ticketFields))
      await updateRow(tx, ctx, connectors, id, { ticketFields: next } as never, {
        revertMode: 'non_revertible',
      });
  });
  return { items: defs, next_cursor: null, has_more: false };
}

/** 页面送来选好的全部；说话只说要加、要去掉的名字 */
export interface FieldsChange {
  add?: string[];
  remove?: string[];
  field_unmatched?: SaveTicketFieldsRequest['field_unmatched'];
  keys?: string[];
}

/** What the platform has is only asked when a field is new, so taking one away also works while it is down. */
export const needsDefs = (c: Connector, a: FieldsChange) =>
  !!a.add?.length || !!a.keys?.some((k) => !c.ticketFields.some((f) => f.key === k));

/** The fields after this change; `defs`: the platform's fields now. */
export function plannedFields(
  c: Connector,
  a: FieldsChange,
  defs: SourceFieldDef[],
): SaveTicketFieldsRequest {
  const named = (all: SourceFieldDef[], said: string) =>
    namedIn(
      all.map((f) => ({ id: f.key, name: f.name })),
      said,
      'connector.field',
    ).id;
  const gone = new Set((a.remove ?? []).map((x) => named(c.ticketFields, x)));
  const keys = a.keys ?? [
    ...c.ticketFields.map((f) => f.key).filter((k) => !gone.has(k)),
    ...(a.add ?? []).map((x) => named(defs, x)),
  ];
  return { keys: [...new Set(keys)], field_unmatched: a.field_unmatched ?? c.fieldUnmatched };
}

/**
 * Which fields come with the reports, and what becomes of a report no rule takes (06 §4.8 items 11 and
 * 13). Names and options are the platform's, never the client's.
 */
export async function saveTicketFields(
  tx: Tx,
  ctx: ActorCtx,
  c: Connector,
  said: SaveTicketFieldsRequest,
  defs: SourceFieldDef[],
): Promise<SaveTicketFieldsResponse> {
  const { ticket_fields: keys, field_unmatched } = await onTopOf(
    tx,
    ctx,
    {
      type: 'connectors',
      id: c.id,
      rev: c.rev,
      names: Object.fromEntries([...defs, ...c.ticketFields].map((f) => [f.key, f.name])),
    },
    said.was && { ticket_fields: said.was.keys, field_unmatched: said.was.field_unmatched },
    { ticket_fields: c.ticketFields.map((f) => f.key), field_unmatched: c.fieldUnmatched },
    { ticket_fields: said.keys, field_unmatched: said.field_unmatched },
  );
  const req = { keys, field_unmatched };
  if (req.keys.length > SOURCE_FIELD_LIMITS.fields)
    throw new ApiFailure(400, 'connector.fields_too_many', { max: SOURCE_FIELD_LIMITS.fields });
  const now = refreshed(c.ticketFields, defs);
  const next = req.keys.map((key): TicketField => {
    const f = now.find((x) => x.key === key);
    if (f) return f;
    const d = defs.find((x) => x.key === key);
    if (!d)
      throw new ApiFailure(502, 'connector.fields_failed', { error_raw: `no such field: ${key}` });
    return { ...d, missing: false };
  });
  await assertNotInUse(tx, c, next);
  if (same(next, c.ticketFields) && req.field_unmatched === c.fieldUnmatched)
    return { ticket_fields: next, field_unmatched: c.fieldUnmatched, event_id: null };
  await updateRow(tx, ctx, connectors, c.id, {
    ticketFields: next,
    fieldUnmatched: req.field_unmatched,
  } as never);
  return {
    ticket_fields: next,
    field_unmatched: req.field_unmatched,
    event_id: await lastChangeOf(tx, c.id),
  };
}

/** A field a rule still has a condition on is not taken away; also not by a restore (操作记录). */
export async function assertNotInUse(tx: Tx, c: Connector, next: readonly TicketField[]) {
  const gone = c.ticketFields.filter((f) => !next.some((x) => x.key === f.key));
  if (!gone.length) return;
  const visible = new Set((await tx.select({ id: projects.id }).from(projects)).map((p) => p.id));
  const using = await withAllProjects(tx, async () =>
    (
      await tx
        .select({ id: projects.id, name: projects.name, conditions: triggers.fieldConditions })
        .from(triggers)
        .leftJoin(projects, eq(projects.id, triggers.projectId))
        .where(and(eq(triggers.connectorId, c.id), isNull(triggers.deletedAt)))
        .orderBy(asc(triggers.createdAt))
    ).filter((r) => r.conditions.some((x) => gone.some((f) => f.key === x.key))),
  );
  if (!using.length) return;
  // a project this person does not see is counted, not named
  const names = using
    .filter((r) => !r.id || visible.has(r.id))
    .map((r) => r.name ?? tr('source_field.rule_without_place'));
  const hidden = using.length - names.length;
  throw new ApiFailure(409, 'connector.field_in_use', {
    fields: gone.map((f) => f.name),
    projects: [
      ...names,
      ...(hidden ? [tr('source_field.hidden_projects', { count: hidden })] : []),
    ].join(tr('ik.sep')),
  });
}

/** A rule's field conditions as saved: on usable fields, one condition each, named by the platform. */
export function checkedConditions(raw: FieldCondition[], picked: TicketField[]): FieldCondition[] {
  if (new Set(raw.map((c) => c.key)).size !== raw.length)
    throw new ApiFailure(400, 'common.invalid_request');
  return raw.map((c) => {
    const f = picked.find((x) => x.key === c.key);
    if (!usable(f)) throw new ApiFailure(400, 'trigger.field_unknown', { key: c.key });
    const by = new Map(c.values.map((v) => [v.id, v]));
    return {
      key: c.key,
      values: [...by.values()].map((v) => ({
        id: v.id,
        text: v.id === '' ? '' : (f.options!.find((o) => o.id === v.id)?.text ?? (v.text || v.id)),
      })),
    };
  });
}

/**
 * What a pull said about the fields it was asked for (06 §4.8 item 10): one the platform no longer has
 * is marked, and who manages connectors is told once; one that is back is unmarked.
 */
export async function markMissing(
  tx: Tx,
  ctx: ActorCtx,
  c: Connector,
  asked: readonly string[],
  missing: readonly string[],
): Promise<TicketField[]> {
  const next = c.ticketFields.map((f) =>
    asked.includes(f.key) ? { ...f, missing: missing.includes(f.key) } : f,
  );
  if (same(next, c.ticketFields)) return c.ticketFields;
  await updateRow(tx, ctx, connectors, c.id, { ticketFields: next } as never, {
    revertMode: 'non_revertible',
  });
  const gone = next.filter((f, i) => f.missing && !c.ticketFields[i]!.missing);
  if (gone.length)
    for (const u of await membersWith(tx, 'core:connectors:manage'))
      await notify(tx, ctx, u, {
        eventType: 'source_field_missing',
        // told when it goes; if it comes back and goes again, that is another time
        dedupeKey: `source_field_missing:${c.id}:${Date.now()}`,
        refType: 'connector',
        refId: c.id,
        title: tr('notify.source_field_missing.title', {
          name: c.name,
          fields: gone.map((f) => f.name).join(tr('ik.sep')),
        }),
        body: tr('notify.source_field_missing.body'),
      });
  return next;
}

// ---------- the ticket list's filters ----------

/** `<connector>:<key>:<value id>`, each part encodeURIComponent'ed. */
function parseFilter(raw: string) {
  const bad = () => new ApiFailure(400, 'common.invalid_request');
  const parts = raw.split(':');
  if (parts.length !== 3) throw bad();
  try {
    const [connector, key, id] = parts.map(decodeURIComponent) as [string, string, string];
    if (!/^[0-9a-f-]{36}$/i.test(connector)) throw bad();
    return { connector: connector.toLowerCase(), key, id };
  } catch {
    throw bad();
  }
}

/** 人说的字段名对得上的那几个（几个平台可能都有一个「客户」）；`values` 不写就是填了的都算 */
export async function fieldNamedFilter(tx: Tx, name: string, values?: string[]): Promise<SQL> {
  const said = name.trim().toLowerCase();
  const cs = await tx
    .select({ id: connectors.id, picked: connectors.ticketFields })
    .from(connectors)
    .where(isNull(connectors.deletedAt));
  const hit = cs.flatMap((c) =>
    c.picked
      .filter((f) => f.name.toLowerCase() === said || f.key.toLowerCase() === said)
      .map((f) => {
        const has = (v: object) =>
          sql`${tickets.sourceFields} @> ${JSON.stringify([{ key: f.key, ...v }])}::jsonb`;
        return and(
          eq(tickets.connectorId, c.id),
          values
            ? or(
                sql`false`,
                ...values.flatMap((x) => [
                  has({ values: [{ text: x }] }),
                  has({ values: [{ id: x }] }),
                ]),
              )
            : has({}),
        );
      }),
  );
  return or(sql`false`, ...hit)!;
}

/** 这张单那个字段填的是什么；没填是空的 */
export async function fieldValuesOf(
  tx: Tx,
  t: Pick<typeof tickets.$inferSelect, 'connectorId' | 'sourceFields'>,
  name: string,
): Promise<string[]> {
  if (!t.connectorId) return [];
  const said = name.trim().toLowerCase();
  const [c] = await tx
    .select({ picked: connectors.ticketFields })
    .from(connectors)
    .where(eq(connectors.id, t.connectorId));
  const f = c?.picked.find((x) => x.name.toLowerCase() === said || x.key.toLowerCase() === said);
  return (t.sourceFields.find((x) => x.key === f?.key)?.values ?? [])
    .map((v) => v.id || v.text)
    .filter(Boolean);
}

/**
 * The ticket list's `field` parameters: the values of one field are 「或」, different fields 「且」. A field
 * no longer picked, or without fixed options, finds nothing.
 */
export async function fieldFilters(tx: Tx, raw: string | string[] | undefined): Promise<SQL[]> {
  const asked = (raw === undefined ? [] : [raw].flat()).map(parseFilter);
  if (!asked.length) return [];
  const cs = await tx
    .select({ id: connectors.id, picked: connectors.ticketFields })
    .from(connectors)
    .where(isNull(connectors.deletedAt));
  const groups = new Map<string, typeof asked>();
  for (const f of asked) {
    const of = JSON.stringify([f.connector, f.key]);
    groups.set(of, [...(groups.get(of) ?? []), f]);
  }
  return [...groups.values()].map((values) => {
    const { connector, key } = values[0]!;
    const field = cs.find((c) => c.id === connector)?.picked.find((f) => f.key === key);
    if (!field?.options) return sql`false`;
    const has = (v: object) =>
      sql`${tickets.sourceFields} @> ${JSON.stringify([{ key, ...v }])}::jsonb`;
    return and(
      eq(tickets.connectorId, connector),
      or(
        ...values.map((v) =>
          v.id
            ? has({ values: [{ id: v.id }] })
            : // an empty list is contained in every list, so it is counted
              sql`(${has({})} and exists (
                select 1 from jsonb_array_elements(${tickets.sourceFields}) f
                where f->>'key' = ${key} and jsonb_array_length(f->'values') = 0))`,
        ),
      ),
    )!;
  });
}

/** What the ticket list can be filtered by, with how many of the tickets this person sees have it. */
export function ticketFieldFilters(
  db: Db,
  userId: string,
  ws: string,
): Promise<TicketFieldFilters> {
  return inWorkspace(db, userId, ws, fieldsToFilterBy);
}

export async function fieldsToFilterBy(tx: Tx): Promise<TicketFieldFilters> {
  const cs = await tx
    .select()
    .from(connectors)
    .where(
      and(
        eq(connectors.category, 'ticket_source'),
        eq(connectors.scope, 'workspace'),
        isNull(connectors.deletedAt),
        sql`jsonb_array_length(${connectors.ticketFields}) > 0`,
      ),
    )
    .orderBy(asc(connectors.createdAt));
  if (!cs.length) return { items: [], next_cursor: null, has_more: false };
  const { rows } = await tx.execute<{
    connector_id: string;
    key: string;
    id: string;
    text: string;
    count: number;
  }>(sql`
      select t.connector_id, f->>'key' as key, coalesce(v->>'id', '') as id,
             coalesce(max(v->>'text'), '') as text, count(distinct t.id)::int as count
      from ${tickets} t
      cross join lateral jsonb_array_elements(t.source_fields) f
      left join lateral jsonb_array_elements(f->'values') v on true
      where t.deleted_at is null and t.connector_id is not null
      group by 1, 2, 3`);
  return {
    items: cs.flatMap((c) =>
      c.ticketFields.flatMap((f) => {
        if (!f.options) return [];
        const counted = rows.filter((r) => r.connector_id === c.id && r.key === f.key);
        const count = (id: string) => counted.find((r) => r.id === id)?.count ?? 0;
        const known = new Set(f.options.map((o) => o.id));
        return [
          {
            connector_id: c.id,
            connector_name: c.name,
            key: f.key,
            name: f.name,
            options: [
              ...f.options.map((o) => ({ ...o, count: count(o.id) })),
              // an option added on the platform since its list was last read
              ...counted
                .filter((r) => r.id && !known.has(r.id))
                .map((r) => ({ id: r.id, text: r.text, count: r.count })),
              ...(count('') ? [{ id: '', text: '', count: count('') }] : []),
            ],
          },
        ];
      }),
    ),
    next_cursor: null,
    has_more: false,
  };
}
