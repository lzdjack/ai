// What the global assistant may look up (docs/06 §11.3; 01 §4 跨工单、发布、收单情况). Every tool runs the
// queries the pages run, as the person asking and in a transaction of its own (RLS, permission keys), so
// it never reads more than that person's own pages. What a tool hands out is data with refs; only those
// refs, tickets and lines can become blocks of the answer.
import type {
  AssistantTicketRow,
  CollectStatus,
  ReleaseRow,
  TicketStatus,
} from '@cloudcraft/core-protocol';
import { grants, TICKET_STATUSES } from '@cloudcraft/core-protocol';
import { and, desc, eq, gte, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { Type, type Static, type TObject } from 'typebox';
import { Value } from 'typebox/value';
import { SNAPSHOT_READ, type Db, type Tx } from '../db/client.ts';
import { projects, rounds, ticketAssignees, tickets } from '../db/schema/index.ts';
import { ticketName } from './assistant-action-service.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { tr } from './i18n.ts';
import { collectStatus, recentIntake } from './intake-service.ts';
import type { PluginSettings } from './plugin-event-service.ts';
import { releaseList } from './release-list-service.ts';
import type { SourceSettings } from './source-service.ts';
import { fence, ticketMaterial, type Source } from './ticket-ai-service.ts';
import { ticketNo, waitingOnMe } from './ticket-service.ts';

const ROWS = 30;
const TICKET_CHARS = 24_000;

const FindTickets = Type.Object({
  text: Type.Optional(
    Type.String({
      maxLength: 200,
      description: 'words in the title or report, or a ticket number',
    }),
  ),
  status: Type.Optional(Type.Array(Type.Union(TICKET_STATUSES.map((s) => Type.Literal(s))))),
  mine: Type.Optional(Type.Boolean({ description: 'only tickets the person fixes' })),
  waiting_for_me: Type.Optional(
    Type.Union(
      [
        Type.Literal('review'),
        Type.Literal('answer'),
        Type.Literal('merge_review'),
        Type.Literal('retest'),
      ],
      {
        description:
          'review: delivered, this person reviews it; answer: it needs help from this person; merge_review / retest: a release step waits on this person',
      },
    ),
  ),
  project: Type.Optional(Type.String({ maxLength: 120, description: 'project name' })),
  updated_within_days: Type.Optional(Type.Integer({ minimum: 1, maximum: 3650 })),
});
const ReadTicket = Type.Object({
  ticket: Type.String({ maxLength: 120, description: 'its number, e.g. M-12 or OKR-412' }),
});
const ListReleases = Type.Object({
  group: Type.Optional(
    Type.Union([Type.Literal('running'), Type.Literal('waiting'), Type.Literal('done')], {
      description: 'running: in progress; waiting: waits for this person; done: finished',
    }),
  ),
  mine: Type.Optional(Type.Boolean()),
  ticket: Type.Optional(Type.String({ maxLength: 120 })),
});
const IntakeStatus = Type.Object({});

/** What one answer has been handed so far: the only things its blocks may show. */
export interface Seen {
  sources: Map<string, Source>;
  tickets: Map<string, AssistantTicketRow>;
}

export interface LookupCtx {
  db: Db;
  /** the plugins loaded, and running their tools */
  sources: SourceSettings;
  plugins: PluginSettings | undefined;
  userId: string;
  ws: string;
  evidenceDir: string;
  seen: Seen;
}

export interface Lookup<T extends TObject = TObject> {
  name: string;
  description: string;
  parameters: T;
  /** what the progress line says */
  label(args: Static<T>): string;
  run(c: LookupCtx, args: Static<T>): Promise<string>;
}
export const lookup = <T extends TObject>(l: Lookup<T>) => l as unknown as Lookup;

export const inRead = <T>(c: LookupCtx, fn: (tx: Tx) => Promise<T>) =>
  inWorkspace(c.db, c.userId, c.ws, fn, SNAPSHOT_READ);

/** The tickets a person means by these numbers (ours or the source platform's), as far as they see them. */
export async function ticketsNamed(tx: Tx, names: string[]) {
  const out: (typeof tickets.$inferSelect)[] = [];
  const unknown: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    const no = /^M-(\d{1,9})$/i.exec(name)?.[1];
    const [t] = await tx
      .select()
      .from(tickets)
      .where(
        and(
          isNull(tickets.deletedAt),
          no ? eq(tickets.seqNo, Number(no)) : sql`lower(${tickets.externalKey}) = lower(${name})`,
        ),
      )
      // the same report handed over again is a newer ticket
      .orderBy(desc(tickets.seqNo))
      .limit(1);
    if (!t) unknown.push(name);
    else if (!out.some((x) => x.id === t.id)) out.push(t);
  }
  return { found: out, unknown };
}

async function rowsOf(
  tx: Tx,
  userId: string,
  found: { t: typeof tickets.$inferSelect; project: string | null }[],
): Promise<AssistantTicketRow[]> {
  const mine = await assignedTo(tx, userId);
  const waiting = await waitingOnMe(tx, userId, mine);
  return found.map(({ t, project }) => ({
    id: t.id,
    no: ticketNo(t.seqNo),
    external_key: t.externalKey,
    title: t.title,
    status: t.status as TicketStatus,
    priority: t.priority,
    current_round: t.currentRound,
    project_name: project,
    is_assignee: mine.has(t.id),
    waiting_on_me: waiting.get(t.id) ?? null,
  }));
}

const assignedTo = async (tx: Tx, userId: string) =>
  new Set(
    (
      await tx
        .select({ id: ticketAssignees.ticketId })
        .from(ticketAssignees)
        .where(eq(ticketAssignees.userId, userId))
    ).map((x) => x.id),
  );

/** Hands a ticket out: it may be listed, and named as a source. */
function show(seen: Seen, row: AssistantTicketRow): string {
  const ref = `ticket:${row.no}`;
  seen.tickets.set(row.no.toUpperCase(), row);
  if (row.external_key && !seen.tickets.has(row.external_key.toUpperCase()))
    seen.tickets.set(row.external_key.toUpperCase(), row);
  seen.sources.set(ref, {
    label: `${row.external_key ?? row.no} ${row.title}`,
    kind: 'ticket',
    round_no: null,
    target: null,
    ticket_id: row.id,
  });
  return ref;
}

/** Text people or other systems wrote goes to the model fenced, as data. */
export const material = (body: unknown) =>
  `<material>\n${fence(JSON.stringify(body))}\n</material>`;

const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const findTickets = lookup<typeof FindTickets>({
  name: 'find_tickets',
  description:
    'Searches the tickets this person can see, newest change first. Also the way to answer what waits for them.',
  parameters: FindTickets,
  label: () => tr('global_ai.step.find_tickets'),
  run: (c, a) =>
    inRead(c, async (tx) => {
      const mine = await assignedTo(tx, c.userId);
      const waiting = a.waiting_for_me ? await waitingOnMe(tx, c.userId, mine) : new Map();
      const among = (ids: Iterable<string>) => {
        const list = [...ids];
        return list.length ? inArray(tickets.id, list) : sql`false`;
      };
      const step = a.waiting_for_me;
      const where = and(
        isNull(tickets.deletedAt),
        a.text
          ? or(
              ilike(tickets.title, like(a.text)),
              ilike(tickets.body, like(a.text)),
              ilike(tickets.externalKey, like(a.text)),
              /^M-\d{1,9}$/i.test(a.text.trim())
                ? eq(tickets.seqNo, Number(a.text.trim().slice(2)))
                : undefined,
            )
          : undefined,
        a.status?.length ? inArray(tickets.status, a.status) : undefined,
        a.mine ? among(mine) : undefined,
        step === 'review' || step === 'answer'
          ? and(among(mine), eq(tickets.status, step === 'review' ? 'in_review' : 'needs_help'))
          : undefined,
        step === 'merge_review' || step === 'retest'
          ? among([...waiting].filter(([, w]) => w === step).map(([id]) => id as string))
          : undefined,
        a.project ? ilike(projects.name, like(a.project)) : undefined,
        a.updated_within_days
          ? gte(tickets.updatedAt, new Date(Date.now() - a.updated_within_days * 86_400_000))
          : undefined,
      );
      const found = await tx
        .select({ t: tickets, project: projects.name, reason: rounds.helpReason })
        .from(tickets)
        .leftJoin(projects, eq(projects.id, tickets.projectId))
        .leftJoin(
          rounds,
          and(eq(rounds.ticketId, tickets.id), eq(rounds.roundNo, tickets.currentRound)),
        )
        .where(where)
        .orderBy(desc(tickets.updatedAt))
        .limit(ROWS);
      const [total] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(tickets)
        .leftJoin(projects, eq(projects.id, tickets.projectId))
        .where(where);
      const rows = await rowsOf(tx, c.userId, found);
      return material({
        total: total!.n,
        listed: rows.length,
        tickets: rows.map((r, i) => ({
          ref: show(c.seen, r),
          no: r.no,
          ...(r.external_key ? { source_no: r.external_key } : {}),
          title: r.title,
          status: r.status,
          priority: r.priority,
          round: r.current_round,
          project: r.project_name,
          fixed_by_this_person: r.is_assignee,
          waits_for_this_person:
            r.waiting_on_me ??
            (r.is_assignee && r.status === 'in_review'
              ? 'review'
              : r.is_assignee && r.status === 'needs_help'
                ? 'answer'
                : null),
          ...(r.status === 'needs_help' ? { needs_help: found[i]!.reason } : {}),
          updated_at: found[i]!.t.updatedAt.toISOString(),
        })),
      });
    }),
});

const readTicket = lookup<typeof ReadTicket>({
  name: 'read_ticket',
  description:
    "Reads one ticket: its report, deliveries, reviews, the Bot's questions, code changes and logs, each with a ref.",
  parameters: ReadTicket,
  // the line is shown before the arguments are checked
  label: (a) => tr('global_ai.step.read_ticket', { no: String(a.ticket ?? '').slice(0, 40) }),
  run: (c, a) =>
    inRead(c, async (tx) => {
      const { found } = await ticketsNamed(tx, [a.ticket]);
      const t = found[0];
      if (!t) throw new ApiFailure(404, 'ticket.not_found');
      const [p] = await tx
        .select({ name: projects.name })
        .from(projects)
        .where(eq(projects.id, t.projectId));
      const [row] = await rowsOf(tx, c.userId, [{ t, project: p?.name ?? null }]);
      show(c.seen, row!);
      const m = await ticketMaterial(tx, c.evidenceDir, c.ws, t, {
        chars: TICKET_CHARS,
        prefix: `${row!.no}/`,
      });
      for (const [ref, src] of m.sources)
        c.seen.sources.set(ref, {
          ...src,
          label: `${ticketName(t)} ${src.label}`,
          ticket_id: t.id,
        });
      return `${row!.no} status ${t.status}, round ${t.currentRound}, priority ${t.priority}\n${m.material}`;
    }),
});

const listReleases = lookup<typeof ListReleases>({
  name: 'list_releases',
  description:
    'Lists the releases this person can see (a ticket round going to the test or production environment) and where each stands.',
  parameters: ListReleases,
  label: () => tr('global_ai.step.list_releases'),
  run: async (c, a) => {
    const only = a.ticket
      ? await inRead(c, async (tx) => (await ticketsNamed(tx, [a.ticket!])).found[0]?.id ?? null)
      : undefined;
    if (only === null) throw new ApiFailure(404, 'ticket.not_found');
    const list = await releaseList(c.db, c.userId, c.ws);
    const hits = list.items.filter(
      (r: ReleaseRow) =>
        (!a.group || r.group === a.group) &&
        (!a.mine || r.mine) &&
        (only === undefined || r.ticket_id === only),
    );
    return material({
      total: hits.length,
      listed: Math.min(hits.length, ROWS),
      releases: hits.slice(0, ROWS).map((r) => {
        const ref = `release:${r.key}`;
        c.seen.sources.set(ref, {
          label: tr('global_ai.source.release', {
            no: r.ticket_no,
            env: r.environment_name ?? tr(`global_ai.stage.${r.stage}`),
          }),
          kind: 'release',
          round_no: r.round_no,
          target: r.key,
          ticket_id: r.ticket_id,
        });
        return {
          ref,
          ticket: r.ticket_no,
          title: r.ticket_title,
          round: r.round_no,
          stage: r.stage,
          environment: r.environment_name,
          version: r.version,
          bundle: r.bundle_no,
          group: r.group,
          state: r.state,
          steps_done: `${r.steps_done}/5`,
          mine: r.mine,
          fixer: r.assignee_id ? (list.people[r.assignee_id] ?? null) : null,
          at: r.at,
        };
      }),
    });
  },
});

const intakeStatus = lookup<typeof IntakeStatus>({
  name: 'intake_status',
  description:
    'Tells how collecting tickets from the connected sources is going: last run, errors, and what happened to the latest reports.',
  parameters: IntakeStatus,
  label: () => tr('global_ai.step.intake_status'),
  run: async (c) => {
    const { items } = await collectStatus(c.db, c.userId, c.ws);
    const recent = (await recentIntake(c.db, c.userId, c.ws)).items;
    const seenIds = await inRead(c, async (tx) => {
      const ids = recent.flatMap((x) => (x.ticket_id ? [x.ticket_id] : []));
      const ps = recent.flatMap((x) => (x.project_id ? [x.project_id] : []));
      const t = ids.length
        ? await tx.select({ id: tickets.id }).from(tickets).where(inArray(tickets.id, ids))
        : [];
      const p = ps.length
        ? await tx.select({ id: projects.id }).from(projects).where(inArray(projects.id, ps))
        : [];
      return {
        ids: new Set([...t, ...p].map((x) => x.id)),
        // a report no project took has no project to see it by: those who manage the sources do
        unmatched: grants(await permissionsOf(tx, c.userId), 'core:connectors:manage'),
      };
    });
    const visible = recent.filter((x) =>
      x.ticket_id
        ? seenIds.ids.has(x.ticket_id)
        : x.project_id
          ? seenIds.ids.has(x.project_id)
          : seenIds.unmatched,
    );
    return material({
      sources: items.map((s: CollectStatus) => {
        const ref = `intake:${s.connector_id}`;
        c.seen.sources.set(ref, {
          label: tr('global_ai.source.intake', { name: s.name }),
          kind: 'intake',
          round_no: null,
          target: s.connector_id,
        });
        return {
          ref,
          name: s.name,
          last_run: s.last_run,
          last_ok_at: s.last_ok_at,
          next_run_at: s.next_run_at,
          overdue: s.stale,
          credential_rejected: s.auth_failed,
        };
      }),
      latest_reports: visible.slice(0, ROWS).map((x) => ({
        source: `intake:${x.connector_id}`,
        key: x.key,
        title: x.title,
        result: x.result,
        missing_people: x.missing_people,
        at: x.at,
      })),
    });
  },
});

/** models write null for what they leave out */
export const givenOf = (args: Record<string, unknown> | null) =>
  args && Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null));

export const LOOKUPS: Lookup[] = [findTickets, readTicket, listReleases, intakeStatus];

/** Runs a lookup with what the model wrote as its arguments; a refusal comes back as a code. */
export async function runLookup(
  c: LookupCtx,
  l: Lookup,
  args: Record<string, unknown> | null,
): Promise<{ text: string; error: string | null }> {
  const given = givenOf(args);
  if (!given || !Value.Check(l.parameters, given))
    return { text: 'error: invalid arguments', error: 'global_ai.bad_args' };
  try {
    return { text: await l.run(c, given as never), error: null };
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    return { text: `error: ${e.code}`, error: e.code };
  }
}

/** The new file's lines from..to as the patch has them; '' when the patch does not reach them. */
export function newLines(patch: string, from: number, to: number): string {
  const out: string[] = [];
  let no = 0;
  for (const line of patch.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (h) {
      no = Number(h[1]);
      continue;
    }
    if (no === 0 || line.startsWith('-') || line.startsWith('\\')) continue;
    if (no >= from && no <= to) out.push(line.slice(1));
    no += 1;
  }
  return out.join('\n');
}
