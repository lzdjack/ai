// 安全审计 in /admin (M2p-5; docs/06 §2.11, 01 PC-企业管理后台-安全审计): the events recorded as
// security_audit (roles, allow and deny rules, plugins, scoped configs, domains, /admin sign-ins,
// reset links, rollbacks), read by time and type, and exported whole as CSV or JSON. Seeing them
// takes `core:audit:read` on top of /admin itself; by default only owners have it, so the audit
// also covers what admins do. An export holds every row the filter matches or none at all (over
// the limit it asks for a narrower range, never cuts), and is recorded as an audit event itself,
// after reading, so it never counts itself.
import crypto from 'node:crypto';
import {
  AUDIT_EXPORT_TYPE,
  AUDIT_PERMISSION,
  grants,
  type AuditEvent,
  type AuditExportRequest,
  type AuditQuery,
  type AuditTypeCount,
  type AuditTypesQuery,
} from '@cloudcraft/core-protocol';
import { and, asc, count, desc, eq, gte, inArray, lt, type SQL } from 'drizzle-orm';
import { dbNow, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import { events } from '../db/events.ts';
import { users } from '../db/schema/index.ts';
import { recordEvent } from '../db/write.ts';
import { asAdmin } from './admin-service.ts';
import { ApiFailure } from './errors.ts';
import { hasText, tr, type Locale } from './i18n.ts';
import { permissionsOf } from './iam-service.ts';

type Ev = typeof events.$inferSelect;
type Snapshot = Record<string, unknown>;
interface Range {
  from: Date;
  to: Date;
  types: string[];
}

/** when CC_AUDIT_EXPORT_MAX_ROWS is not set */
export const AUDIT_EXPORT_MAX = 50_000;
const PAGE = 50;

function asAuditor<T>(
  db: Db,
  userId: string,
  wsId: string,
  fn: (tx: Tx, ctx: ActorCtx) => Promise<T>,
): Promise<T> {
  return asAdmin(db, userId, wsId, async (tx, ctx) => {
    if (!grants(await permissionsOf(tx, userId), AUDIT_PERMISSION))
      throw new ApiFailure(403, 'audit.forbidden');
    return fn(tx, ctx);
  });
}

/**
 * from ≤ t < to; a `to` later than now counts as now. Now is the database's, the clock
 * `created_at` is written by: this process's clock may be behind it, and then the newest
 * rows would fall out. It is the transaction's start, so what it writes itself (the
 * export's own record) stays out too.
 */
async function rangeOf(tx: Tx, from: string, to: string, types: string[]): Promise<Range> {
  const f = new Date(from);
  const asked = new Date(to);
  if (Number.isNaN(f.getTime()) || Number.isNaN(asked.getTime()))
    throw new ApiFailure(400, 'audit.bad_range');
  const now = await dbNow(tx);
  const t = asked < now ? asked : now;
  if (!(f < t)) throw new ApiFailure(400, 'audit.bad_range');
  return { from: f, to: t, types: [...new Set(types.map((x) => x.trim()).filter(Boolean))] };
}

const typesOf = (q?: string) => (q ? q.split(',').slice(0, 50) : []);

const where = (ws: string, r: Range, typed = true): SQL =>
  and(
    eq(events.workspaceId, ws),
    eq(events.eventCategory, 'security_audit'),
    gte(events.createdAt, r.from),
    lt(events.createdAt, r.to),
    ...(typed && r.types.length ? [inArray(events.entityType, r.types)] : []),
  )!;

/** what the change recorded: after it, or before it for a delete */
const detailOf = (e: Ev) => (e.afterSnapshot ?? e.beforeSnapshot ?? null) as Snapshot | null;

/** the member a change is about, when it is someone else than who did it */
function subjectOf(e: Ev): string | null {
  const id = detailOf(e)?.user_id;
  return typeof id === 'string' && id !== e.actorUserId ? id : null;
}

async function peopleOf(tx: Tx, rows: Ev[]) {
  const ids = [
    ...new Set(rows.flatMap((e) => [e.actorUserId, subjectOf(e)]).filter((x): x is string => !!x)),
  ];
  const found = ids.length
    ? await tx
        .select({ id: users.id, name: users.displayName, email: users.email })
        .from(users)
        .where(inArray(users.id, ids))
    : [];
  return new Map(found.map((u) => [u.id, u]));
}

/** 类型 chips: how many of each type the range holds */
export function listAuditTypes(
  db: Db,
  userId: string,
  wsId: string,
  q: AuditTypesQuery,
): Promise<AuditTypeCount[]> {
  return asAuditor(db, userId, wsId, async (tx, ctx) => {
    const r = await rangeOf(tx, q.from, q.to, []);
    const rows = await tx
      .select({ entity_type: events.entityType, count: count() })
      .from(events)
      .where(where(ctx.workspaceId, r, false))
      .groupBy(events.entityType)
      .orderBy(desc(count()), asc(events.entityType));
    return rows;
  });
}

/** the list, newest first, by `seq` */
export function listAudit(
  db: Db,
  max: number | undefined,
  userId: string,
  wsId: string,
  q: AuditQuery,
) {
  const limit = q.limit ?? PAGE;
  return asAuditor(db, userId, wsId, async (tx, ctx) => {
    const r = await rangeOf(tx, q.from, q.to, typesOf(q.types));
    const rows = await tx
      .select()
      .from(events)
      .where(
        and(where(ctx.workspaceId, r), q.cursor ? lt(events.seq, Number(q.cursor)) : undefined),
      )
      .orderBy(desc(events.seq))
      .limit(limit + 1);
    const shown = rows.slice(0, limit);
    const people = await peopleOf(tx, shown);
    const person = (id: string | null) => {
      const u = id ? people.get(id) : undefined;
      return u ? { id: u.id, name: u.name } : null;
    };
    const items: AuditEvent[] = shown.map((e) => ({
      id: e.id,
      seq: e.seq,
      at: e.createdAt.toISOString(),
      actor: person(e.actorUserId),
      entity_type: e.entityType,
      action: e.actionKind,
      display: e.entityDisplay,
      subject: person(subjectOf(e)),
      detail: detailOf(e),
    }));
    const more = rows.length > limit;
    return {
      items,
      next_cursor: more ? String(shown.at(-1)!.seq) : null,
      has_more: more,
      export_max: max ?? AUDIT_EXPORT_MAX,
    };
  });
}

/** a CSV cell: quoted when needed; text a spreadsheet would run as a formula gets a leading ' */
function cell(v: unknown): string {
  let s = v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const typeLabel = (t: string, l: Locale) =>
  hasText(`adm.aud.type.${t}`) ? tr(`adm.aud.type.${t}`, undefined, l) : t;
/** a plugin change says which (install, disable…); otherwise by type and action */
function actionLabel(e: Ev, l: Locale) {
  const change = detailOf(e)?.change;
  for (const k of [
    typeof change === 'string' ? `adm.aud.act.${e.entityType}.${change}` : null,
    `adm.aud.act.${e.entityType}.${e.actionKind}`,
    `adm.aud.act.${e.actionKind}`,
  ])
    if (k && hasText(k)) return tr(k, undefined, l);
  return e.actionKind;
}
/** lets spreadsheets read the CSV as UTF-8 */
const BOM = String.fromCharCode(0xfeff);
const day = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '');

const CSV_COLUMNS = [
  'at',
  'actor',
  'actor_email',
  'type',
  'action',
  'object',
  'subject',
  'project_id',
  'seq',
  'event_id',
  'entity_id',
  'before',
  'after',
] as const;

export interface AuditFile {
  filename: string;
  contentType: string;
  body: string;
  count: number;
}

export function exportAudit(
  db: Db,
  max: number | undefined,
  userId: string,
  wsId: string,
  req: AuditExportRequest,
  locale: Locale,
): Promise<AuditFile> {
  const limit = max ?? AUDIT_EXPORT_MAX;
  return asAuditor(db, userId, wsId, async (tx, ctx) => {
    const r = await rangeOf(tx, req.from, req.to, req.types);
    const [n] = await tx.select({ n: count() }).from(events).where(where(ctx.workspaceId, r));
    if (n!.n > limit) throw new ApiFailure(400, 'audit.too_many', { max: limit, count: n!.n });
    const rows = await tx
      .select()
      .from(events)
      .where(where(ctx.workspaceId, r))
      .orderBy(asc(events.seq));
    const people = await peopleOf(tx, rows);
    const who = (id: string | null) => (id ? (people.get(id) ?? null) : null);

    let body: string;
    if (req.format === 'csv') {
      const head = CSV_COLUMNS.map((c) => tr(`adm.aud.csv.${c}`, undefined, locale));
      const lines = rows.map((e) =>
        [
          e.createdAt.toISOString(),
          who(e.actorUserId)?.name ??
            (e.actorUserId ? '' : tr('adm.aud.system', undefined, locale)),
          who(e.actorUserId)?.email,
          typeLabel(e.entityType, locale),
          actionLabel(e, locale),
          e.entityDisplay,
          who(subjectOf(e))?.name,
          e.projectId,
          e.seq,
          e.id,
          e.entityId,
          e.beforeSnapshot,
          e.afterSnapshot,
        ]
          .map(cell)
          .join(','),
      );
      body = `${BOM}${[head.map(cell).join(','), ...lines].join('\r\n')}\r\n`;
    } else {
      const person = (id: string | null) => {
        const u = who(id);
        return u ? { id: u.id, name: u.name, email: u.email } : null;
      };
      body = JSON.stringify(
        {
          from: r.from.toISOString(),
          to: r.to.toISOString(),
          types: r.types,
          count: rows.length,
          items: rows.map((e) => ({
            seq: e.seq,
            id: e.id,
            at: e.createdAt.toISOString(),
            actor: person(e.actorUserId),
            entity_type: e.entityType,
            action: e.actionKind,
            entity_id: e.entityId,
            display: e.entityDisplay,
            subject: person(subjectOf(e)),
            project_id: e.projectId,
            client_source: e.clientSource,
            before: e.beforeSnapshot,
            after: e.afterSnapshot,
          })),
        },
        null,
        2,
      );
    }
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'create',
      entityType: AUDIT_EXPORT_TYPE,
      entityId: crypto.randomUUID(),
      after: {
        from: r.from.toISOString(),
        to: r.to.toISOString(),
        types: r.types,
        format: req.format,
        count: rows.length,
      },
    });
    return {
      filename: `security-audit-${day(r.from)}-${day(r.to)}.${req.format}`,
      contentType:
        req.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      body,
      count: rows.length,
    };
  });
}
