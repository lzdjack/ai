// What the AI colleague may look up (docs/06 §16.16; 01 §4 跨工单、发布、收单情况). Every tool runs the
// queries the pages run, as the person asking and in a transaction of its own (RLS, permission keys), so
// it never reads more than that person's own pages. What a tool hands out is data.
import type { AiTaintSource, CollectStatus, ReleaseRow } from '@cloudcraft/core-protocol';
import {
  AI_PROACTIVE_CHECKS,
  AI_PROACTIVE_STALE_HOURS,
  grants,
  releaseSteps,
  RESERVED_PREFIXES,
  FindTickets,
  ListReleases,
  TicketStats,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, gte, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { Type, type Static, type TObject } from 'typebox';
import { Value } from 'typebox/value';
import { SNAPSHOT_READ, type Db, type Orm, type Tx } from '../db/client.ts';
import {
  infoRequests,
  projects,
  rounds,
  ticketAssignees,
  tickets,
  triageResults,
} from '../db/schema/index.ts';
import type { StoredTriageSuggestion } from '../db/schema/triage.ts';
import { attentionOf, canOpsHealth } from './attention.ts';
import { DEFAULT_ATTENTION_SETTINGS, type AttentionSettings } from './attention-settings.ts';
import { ApiFailure } from './errors.ts';
import { kindsNow } from './item-kind-service.ts';
import { fieldToGroup, itemFieldNamed } from './item-field-service.ts';
import { fieldNamedFilter } from './source-field-service.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { collectStatus, recentIntake } from './intake-service.ts';
import type { PluginSettings } from './plugin-event-service.ts';
import { like } from '../repo/search-repo.ts';
import { tr } from './i18n.ts';
import { kindNames } from './item-kind-service.ts';
import { phaseSql, phasesOf, ticketGroups, withinTickets } from '../repo/ticket-repo.ts';
import { releaseAsksOf, releaseRows } from './release-list-service.ts';
import { requestsOpen } from './request-service.ts';
import { fence, ticketMaterial } from './ticket-material.ts';
import { ticketNo } from './ticket-service.ts';
import { waitingText } from './ticket-waiting.ts';
import type { Vault } from './vault.ts';

const ROWS = 30;
/** 还没建成工单的问题最多带几个 */
const REQUESTS = 10;
const TICKET_CHARS = 24_000;

const ReadTicket = Type.Object({
  ticket: Type.String({ maxLength: 120, description: 'its number, e.g. M-12 or OKR-412' }),
});
const IntakeStatus = Type.Object({
  since: Type.Optional(
    Type.String({
      format: 'date-time',
      description: 'count triage results at or after this time (default: last 24 hours)',
    }),
  ),
});
const FindAttention = Type.Object({
  checks: Type.Optional(
    Type.Array(Type.Union(AI_PROACTIVE_CHECKS.map((c) => Type.Literal(c))), {
      description:
        'which to look at (default: all this person may see). stale_reviews: delivered and waiting for review too long; stuck_tasks: their tickets needing help, their tasks waiting on them or idle; pending_releases: releases of theirs not retested, waiting for confirmation too long, or failed; ops_health: collecting or team runners in trouble (managers only)',
    }),
  ),
  stale_hours: Type.Optional(
    Type.Union(
      AI_PROACTIVE_STALE_HOURS.map((h) => Type.Literal(h)),
      {
        description: 'how long counts as too long, in hours (default 24)',
      },
    ),
  ),
});

export interface LookupCtx {
  db: Db;
  /** where the person's keys are used: plugin calls, repository files (06 §16.2 D9) */
  vault: Vault;
  /** null: no plugins on this server */
  plugins: PluginSettings | undefined;
  userId: string;
  ws: string;
  evidenceDir: string;
  /** 什么算要本人关注（CC_AI_ATTENTION_*）；不传用推荐默认值 */
  attention?: AttentionSettings;
}

interface DataOptions {
  tx: Tx;
  within?: string[];
  /** 字段的值要是这几个里的一个（「和这张单一样」查出来的），代替 value */
  values?: string[];
}
export interface LookupData {
  total?: number;
  tickets?: Record<string, unknown>[];
  releases?: Record<string, unknown>[];
  groups?: Record<string, unknown>[];
  listed?: number;
}
export interface Lookup<T extends TObject = TObject> {
  name: string;
  description: string;
  parameters: T;
  /** 返回别人写的内容（报告、日志）：读过以后这一回合对外写要问人（§16.11） */
  taints?: AiTaintSource;
  /** 任务会话用不到（§16.24） */
  notInTasks?: true;
  data?(c: LookupCtx, args: Static<T>, opts?: DataOptions): Promise<LookupData>;
  run(c: LookupCtx, args: Static<T>): Promise<string>;
}
export const lookup = <T extends TObject>(l: Lookup<T>) => l as unknown as Lookup;

export const inRead = <T>(c: LookupCtx, fn: (tx: Tx) => Promise<T>) =>
  inWorkspace(c.db, c.userId, c.ws, fn, SNAPSHOT_READ);

/** The tickets a person means by these numbers (ours or the source platform's), as far as they see them. */
export async function ticketsNamed(tx: Tx | Orm, names: string[]) {
  const out: (typeof tickets.$inferSelect)[] = [];
  const unknown: string[] = [];
  /** 数字对、开头的字母不对：B-9 其实是 F-9。不当成那一张，由人确认 */
  const meant: { said: string; no: string; n: number }[] = [];
  for (const raw of names) {
    const name = raw.trim();
    const [t] = await tx
      .select()
      .from(tickets)
      .where(
        and(
          isNull(tickets.deletedAt),
          or(
            eq(tickets.no, name.toUpperCase()),
            sql`lower(${tickets.externalKey}) = lower(${name})`,
          ),
        ),
      )
      // 外部编号整个一样的先认；the same report handed over again is a newer ticket
      .orderBy(
        desc(sql`lower(${tickets.externalKey}) is not distinct from lower(${name})`),
        desc(tickets.seqNo),
      )
      .limit(1);
    if (!t) {
      unknown.push(name);
      const near = await sameNumber(tx, name);
      if (near) meant.push({ said: name, ...near });
    } else if (!out.some((x) => x.id === t.id)) out.push(t);
  }
  return { found: out, unknown, meant };
}

/** 字母不一样、数字一样的那一张；R 开头的是发布记录，不算 */
async function sameNumber(tx: Tx | Orm, name: string) {
  const m = /^([a-z]{1,4})-?(\d{1,9})$/i.exec(name);
  if (!m || RESERVED_PREFIXES.includes(m[1]!.toUpperCase())) return null;
  const n = Number(m[2]);
  const [t] = await tx
    .select({ no: tickets.no })
    .from(tickets)
    .where(and(isNull(tickets.deletedAt), eq(tickets.seqNo, n)));
  return t?.no ? { no: t.no, n } : null;
}

/** 说的就是这一张；没有就说没找到，字母不对的说出它其实是哪张 */
export async function ticketNamed(tx: Tx | Orm, name: string) {
  const { found, meant } = await ticketsNamed(tx, [name]);
  if (found[0]) return found[0];
  throw meant[0] ? otherLetter(meant[0]) : new ApiFailure(404, 'ticket.not_found');
}
export const otherLetter = (x: { said: string; no: string; n: number }) =>
  new ApiFailure(404, 'ticket.other_letter', {
    ...x,
    problems: [
      `There is no ${x.said}; number ${x.n} is ${x.no}. Tell the person so, and use ${x.no} only after they say that is the one.`,
    ],
  });

async function rowsOf(
  tx: Tx,
  userId: string,
  found: { t: typeof tickets.$inferSelect; project: string | null }[],
) {
  const mine = await assignedTo(tx, userId);
  const waiting = await releaseAsksOf(tx, userId);
  const phases = await phasesOf(
    tx,
    found.map(({ t }) => t.id),
  );
  return found.map(({ t, project }) => ({
    id: t.id,
    no: ticketNo(t),
    external_key: t.externalKey,
    title: t.title,
    status: t.status,
    phase: phases.get(t.id)!,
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

/** Text people or other systems wrote goes to the model fenced, as data. */
export const material = (body: unknown) =>
  `<material>\n${fence(JSON.stringify(body))}\n</material>`;

function query<T extends TObject>(
  l: Omit<Lookup<T>, 'run' | 'data'> & {
    data: (c: LookupCtx, a: Static<T>, o: DataOptions) => Promise<LookupData>;
  },
) {
  const data = (c: LookupCtx, a: Static<T>, opts?: DataOptions) =>
    opts ? l.data(c, a, opts) : inRead(c, (tx) => l.data(c, a, { tx }));
  return lookup<T>({ ...l, data, run: async (c, a) => material(await data(c, a)) });
}
async function ticketFilters(
  tx: Tx,
  c: LookupCtx,
  a: Static<typeof FindTickets>,
  { within, values }: Pick<DataOptions, 'within' | 'values'> = {},
) {
  const mine = await assignedTo(tx, c.userId);
  const among = (ids: Iterable<string>) => {
    const list = [...ids];
    return list.length ? inArray(tickets.id, list) : sql`false`;
  };
  const step = a.waiting_for_me;
  return and(
    withinTickets(within),
    isNull(tickets.deletedAt),
    a.text
      ? or(
          ilike(tickets.title, like(a.text)),
          ilike(tickets.body, like(a.text)),
          ilike(tickets.externalKey, like(a.text)),
          eq(tickets.no, a.text.trim().toUpperCase()),
        )
      : undefined,
    a.status?.length ? inArray(tickets.status, a.status) : undefined,
    a.phase?.length ? inArray(phaseSql, a.phase) : undefined,
    a.mine ? among(mine) : undefined,
    step === 'review' || step === 'answer'
      ? and(among(mine), eq(tickets.status, step === 'review' ? 'in_review' : 'needs_help'))
      : undefined,
    step && step !== 'review' && step !== 'answer'
      ? among(
          [...(await releaseAsksOf(tx, c.userId))].filter(([, w]) => w === step).map(([id]) => id),
        )
      : undefined,
    a.project ? ilike(projects.name, like(a.project)) : undefined,
    a.updated_within_days
      ? gte(tickets.updatedAt, new Date(Date.now() - a.updated_within_days * 86_400_000))
      : undefined,
    a.created_within_days
      ? gte(tickets.createdAt, new Date(Date.now() - a.created_within_days * 86_400_000))
      : undefined,
    a.created_since ? gte(tickets.createdAt, new Date(a.created_since)) : undefined,
    a.updated_since ? gte(tickets.updatedAt, new Date(a.updated_since)) : undefined,
    a.field ? await byField(tx, a.field, a, values) : undefined,
  );
}
/** 团队自己加的字段和原单带来的字段，名字对得上的都算；范围只有团队自己加的数字、日期有 */
async function byField(
  tx: Tx,
  name: string,
  a: { value?: string | undefined; from?: string | undefined; to?: string | undefined },
  same: string[] | undefined,
) {
  const values = same ?? (a.value ? [a.value] : undefined);
  const own = await itemFieldNamed(tx, name, {
    values,
    from: a.from,
    to: a.to,
    exact: !!same,
  });
  if (a.from || a.to) {
    if (!own) throw new ApiFailure(422, 'item_field.filter_odd', { name });
    return own;
  }
  return or(own ?? undefined, await fieldNamedFilter(tx, name, values));
}
const ticketStats = query<typeof TicketStats>({
  name: 'ticket_stats',
  notInTasks: true,
  taints: 'ticket',
  description:
    'Group visible tickets by project, kind, phase (not started, going on, waiting for a person, done), status, priority, or a field the team added (group_by field, with group_field). Count arrivals, fixes and rejected rounds in the last within_days days.',
  parameters: TicketStats,
  async data(c, a, { tx, within, values }) {
    const where = await ticketFilters(tx, c, a, { within, values });
    if (a.group_by === 'field') {
      const f = await fieldToGroup(tx, a.group_field ?? '');
      const groups = await ticketGroups(tx, where, a.group_by, a.within_days, f);
      const label = (key: string) =>
        key ? (f.words.get(key) ?? key) : tr('item_field.not_filled');
      return { groups: groups.map((g) => ({ ...g, label: label(g.key) })) };
    }
    const groups = await ticketGroups(tx, where, a.group_by, a.within_days);
    const words = { phase: 'phase.', status: 'ly.status.' }[a.group_by as string];
    if (a.group_by === 'kind') {
      const names = await kindNames(tx);
      return { groups: groups.map((g) => ({ ...g, label: names.get(g.key) ?? g.key })) };
    }
    return {
      groups: words ? groups.map((g) => ({ ...g, label: tr(words + g.key) })) : groups,
    };
  },
});
/** 本人提的、还没建成工单的问题：在找、在问放哪、要人看看 */
async function notItemsYet(tx: Tx, userId: string) {
  const all = await requestsOpen(tx, userId, REQUESTS);
  if (!all.length) return [];
  const names = new Map(
    (await tx.select({ id: projects.id, name: projects.name }).from(projects)).map((p) => [
      p.id,
      p.name,
    ]),
  );
  return all.map((r) => ({
    request: r.id,
    title: r.title,
    status: r.status,
    ...(r.reason ? { why: r.reason } : {}),
    ...(r.question
      ? {
          which_project: r.question.candidates.map((x) => ({
            project: names.get(x.project_id),
            why: x.why,
          })),
        }
      : {}),
    ...(r.attach?.state === 'ask' ? { add_repo: r.attach.repo } : {}),
    ...(r.helper ? { may_ask: r.helper.name } : {}),
  }));
}

const findTickets = query<typeof FindTickets>({
  name: 'find_tickets',
  taints: 'ticket',
  description:
    'Searches the tickets this person can see, newest change first. Also the way to answer what waits for them.',
  parameters: FindTickets,
  async data(c, a, { tx, within, values }) {
    const where = await ticketFilters(tx, c, a, { within, values });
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
    // 列表和卡片只要单子；AI 还要知道本人提了什么还没建成单、停在哪一问
    const open = within ? [] : await notItemsYet(tx, c.userId);
    return {
      ...(open.length ? { not_tickets_yet: open } : {}),
      total: total!.n,
      listed: rows.length,
      tickets: rows.map((r, i) => ({
        ref: `ticket:${r.no}`,
        no: r.no,
        ...(r.external_key ? { source_no: r.external_key } : {}),
        title: r.title,
        phase: r.phase,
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
    };
  },
});

/** 单号的样子：M-8、OKR-412。像单号又查不到的（UTF-8）不算 */
const TICKET_NO = /(?<![A-Za-z0-9_-])[A-Za-z][A-Za-z0-9_]{0,19}-\d{1,9}(?![A-Za-z0-9_-])/g;
/** 一句话里最多认几个像单号的 */
const NAMES_LOOKED = 10;

/**
 * 话里写了单号的、在哪张单的话题里问的：按这个人的权限先查好，和话一起给 AI（docs/10 §4.2）。话里写的排在前面，看不到
 * 的不提。只有系统自己记的情况，没有别人写的字（标题、正文、反馈）：带上了不算读过外部内容，确认的规矩不变
 */
export async function ticketsAsked(
  c: LookupCtx,
  words: string,
  topicOf: string | null,
  most: number,
): Promise<string[]> {
  const names = [...new Set(words.match(TICKET_NO) ?? [])].slice(0, NAMES_LOOKED);
  if (!names.length && !topicOf) return [];
  return inRead(c, async (tx) => {
    const { found, meant } = await ticketsNamed(tx, names);
    if (topicOf && !found.some((t) => t.id === topicOf))
      found.push(
        ...(await tx
          .select()
          .from(tickets)
          .where(and(eq(tickets.id, topicOf), isNull(tickets.deletedAt)))),
      );
    const rows = await rowsOf(
      tx,
      c.userId,
      found.slice(0, most).map((t) => ({ t, project: null })),
    );
    const lines = rows.map((r) => {
      const typed = names.find((n) => n.toLowerCase() === r.external_key?.toLowerCase());
      return [
        `${r.no}${typed ? ` (${typed})` : ''}: status ${r.status}`,
        `round ${r.current_round}`,
        `priority ${r.priority}`,
        r.is_assignee ? 'this person fixes it' : 'someone else fixes it, or nobody yet',
        ...(r.waiting_on_me ? [`waits for this person: ${r.waiting_on_me}`] : []),
      ].join(', ');
    });
    if (!meant.length) return lines;
    // UTF-8 这样的不算：开头要是这个空间用着的字母
    const letters = new Set((await kindsNow(tx)).map((k) => k.prefix));
    return [
      ...lines,
      ...meant
        .filter((x) => letters.has(x.said.split('-')[0]!.toUpperCase()))
        .map((x) => `${x.said}: no such ticket, number ${x.n} is ${x.no}; ask which one is meant`),
    ];
  });
}

const readTicket = lookup<typeof ReadTicket>({
  name: 'read_ticket',
  taints: 'ticket',
  description:
    "Reads one ticket: its report, deliveries, reviews, the Bot's questions, code changes and logs, each with a ref.",
  parameters: ReadTicket,
  run: (c, a) =>
    inRead(c, async (tx) => {
      const t = await ticketNamed(tx, a.ticket);
      const [p] = await tx
        .select({ name: projects.name })
        .from(projects)
        .where(eq(projects.id, t.projectId));
      const [row] = await rowsOf(tx, c.userId, [{ t, project: p?.name ?? null }]);
      const body = await ticketMaterial(tx, c.evidenceDir, c.ws, t, {
        chars: TICKET_CHARS,
        prefix: `${row!.no}/`,
      });
      return `${row!.no} status ${t.status}, round ${t.currentRound}, priority ${t.priority}\n${await waitingText(tx, c.userId, t, `${row!.no}/`)}${body}`;
    }),
});

const listReleases = query<typeof ListReleases>({
  name: 'list_releases',
  notInTasks: true,
  description:
    'Lists the releases this person can see (a ticket round going to the test or production environment, or only merged into main when its workflow ends there) and where each stands.',
  parameters: ListReleases,
  async data(c, a, { tx, within }) {
    const only = a.ticket ? (await ticketNamed(tx, a.ticket)).id : undefined;
    const list = await releaseRows(tx, c.userId, within);
    const hits = list.items.filter(
      (r: ReleaseRow) =>
        (!a.group || r.group === a.group) &&
        (!a.mine || r.mine) &&
        (only === undefined || r.ticket_id === only),
    );
    return {
      total: hits.length,
      listed: Math.min(hits.length, ROWS),
      releases: hits.slice(0, ROWS).map((r) => ({
        ticket: r.ticket_no,
        title: r.ticket_title,
        round: r.round_no,
        stage: r.stage,
        environment: r.environment_name,
        version: r.version,
        bundle: r.bundle_no,
        group: r.group,
        state: r.state,
        merges_to_main_only: !r.stages.test && !r.stages.production,
        steps_done: `${r.steps_done}/${releaseSteps(r.stage, r.stages).length}`,
        mine: r.mine,
        fixer: r.assignee_id ? (list.people[r.assignee_id] ?? null) : null,
        at: r.at,
      })),
    };
  },
});

const intakeStatus = lookup<typeof IntakeStatus>({
  name: 'intake_status',
  notInTasks: true,
  taints: 'ticket',
  description:
    'Tells how collecting tickets from the connected sources and team intake triage are going: last run, errors, latest reports, and visible triage counts (triaged, low confidence, failed, waiting on reporter).',
  parameters: IntakeStatus,
  run: async (c, a) => {
    const { items } = await collectStatus(c.db, c.userId, c.ws);
    const recent = (await recentIntake(c.db, c.userId, c.ws)).items;
    const since = a.since ? new Date(a.since) : new Date(Date.now() - 24 * 3_600_000);
    const seen = await inRead(c, async (tx) => {
      const ids = recent.flatMap((x) => (x.ticket_id ? [x.ticket_id] : []));
      const ps = recent.flatMap((x) => (x.project_id ? [x.project_id] : []));
      const t = ids.length
        ? await tx.select({ id: tickets.id }).from(tickets).where(inArray(tickets.id, ids))
        : [];
      const p = ps.length
        ? await tx.select({ id: projects.id }).from(projects).where(inArray(projects.id, ps))
        : [];

      // 分诊统计按问的人在 RLS 下能看到的工单过滤（06 §16.18.12）
      const triageRows = await tx
        .select({
          ticketId: triageResults.ticketId,
          runNo: triageResults.runNo,
          status: triageResults.status,
          suggestions: triageResults.suggestions,
          errorCode: triageResults.errorCode,
          no: tickets.no,
          externalKey: tickets.externalKey,
          title: tickets.title,
          ticketStatus: tickets.status,
        })
        .from(triageResults)
        .innerJoin(tickets, and(eq(tickets.id, triageResults.ticketId), isNull(tickets.deletedAt)))
        .where(gte(triageResults.createdAt, since))
        .orderBy(desc(triageResults.runNo));

      const latestByTicket = new Map<string, (typeof triageRows)[number]>();
      for (const row of triageRows) {
        if (!latestByTicket.has(row.ticketId)) latestByTicket.set(row.ticketId, row);
      }

      let triaged = 0;
      const lowConfidenceTickets: {
        ref: string;
        no: string;
        source_no?: string;
        title: string;
        status: string;
        low_confidence_fields: string[];
      }[] = [];
      const failedTickets: {
        ref: string;
        no: string;
        source_no?: string;
        title: string;
        error_code: string | null;
      }[] = [];

      for (const r of latestByTicket.values()) {
        const no = ticketNo(r);
        if (r.status === 'done') {
          triaged++;
          const sugs = (r.suggestions ?? []) as StoredTriageSuggestion[];
          const lowFields = sugs.filter((s) => s.confidence === 'low').map((s) => s.key);
          if (lowFields.length > 0) {
            lowConfidenceTickets.push({
              ref: `ticket:${no}`,
              no,
              ...(r.externalKey ? { source_no: r.externalKey } : {}),
              title: r.title,
              status: r.ticketStatus,
              low_confidence_fields: lowFields,
            });
          }
        } else if (r.status === 'failed') {
          failedTickets.push({
            ref: `ticket:${no}`,
            no,
            ...(r.externalKey ? { source_no: r.externalKey } : {}),
            title: r.title,
            error_code: r.errorCode,
          });
        }
      }

      const openReqs = await tx
        .select({
          ticketId: infoRequests.ticketId,
          channel: infoRequests.channel,
          status: infoRequests.status,
          keys: infoRequests.keys,
          no: tickets.no,
          externalKey: tickets.externalKey,
          title: tickets.title,
        })
        .from(infoRequests)
        .innerJoin(
          tickets,
          and(
            eq(tickets.id, infoRequests.ticketId),
            isNull(tickets.deletedAt),
            ne(tickets.status, 'done'),
          ),
        )
        .where(inArray(infoRequests.status, ['pending_confirm', 'sent']))
        .orderBy(desc(infoRequests.createdAt));

      const waitingMap = new Map<string, (typeof openReqs)[number]>();
      for (const r of openReqs) {
        if (!waitingMap.has(r.ticketId)) waitingMap.set(r.ticketId, r);
      }
      const waitingReporterTickets = [...waitingMap.values()].map((r) => {
        const no = ticketNo(r);
        return {
          ref: `ticket:${no}`,
          no,
          ...(r.externalKey ? { source_no: r.externalKey } : {}),
          title: r.title,
          channel: r.channel,
          status: r.status,
          missing_keys: r.keys,
        };
      });

      return {
        ids: new Set([...t, ...p].map((x) => x.id)),
        // a report no project took has no project to see it by: those who manage the sources do
        unmatched: grants(await permissionsOf(tx, c.userId), 'core:connectors:manage'),
        triaged,
        lowConfidenceTickets,
        failedTickets,
        waitingReporterTickets,
      };
    });
    const visible = recent.filter((x) =>
      x.ticket_id
        ? seen.ids.has(x.ticket_id)
        : x.project_id
          ? seen.ids.has(x.project_id)
          : seen.unmatched,
    );
    return material({
      sources: items.map((s: CollectStatus) => ({
        name: s.name,
        last_run: s.last_run,
        last_ok_at: s.last_ok_at,
        next_run_at: s.next_run_at,
        overdue: s.stale,
        credential_rejected: s.auth_failed,
      })),
      latest_reports: visible.slice(0, ROWS).map((x) => ({
        source: items.find((s) => s.connector_id === x.connector_id)?.name ?? null,
        key: x.key,
        title: x.title,
        result: x.result,
        missing_people: x.missing_people,
        at: x.at,
      })),
      triaged: seen.triaged,
      triage_low_confidence: seen.lowConfidenceTickets.length,
      triage_failed: seen.failedTickets.length,
      waiting_reporter: seen.waitingReporterTickets.length,
      triage_low_confidence_tickets: seen.lowConfidenceTickets.slice(0, ROWS),
      triage_failed_tickets: seen.failedTickets.slice(0, ROWS),
      waiting_reporter_tickets: seen.waitingReporterTickets.slice(0, ROWS),
    });
  },
});

const findAttention = lookup<typeof FindAttention>({
  name: 'find_attention',
  notInTasks: true,
  taints: 'ticket',
  description:
    'Finds what needs this person now: reviews waiting too long, fixes stuck or asking for help, releases not retested or failed, and (for managers) collecting or runners in trouble. Each finding has its numbers and items with refs.',
  parameters: FindAttention,
  run: (c, a) =>
    inRead(c, async (tx) => {
      const ops = await canOpsHealth(tx, c.userId);
      const checks = (a.checks?.length ? a.checks : AI_PROACTIVE_CHECKS).filter(
        (k) => k !== 'ops_health' || ops,
      );
      const now = new Date();
      const found = await attentionOf(tx, c.userId, {
        checks,
        staleHours: a.stale_hours ?? 24,
        settings: c.attention ?? DEFAULT_ATTENTION_SETTINGS,
        now,
      });
      return material({
        checked_at: now.toISOString(),
        stale_hours: a.stale_hours ?? 24,
        nothing_found_for: checks.filter((k) => !found.some((f) => f.check === k)),
        findings: found.map((f) => ({
          check: f.check,
          total: f.total,
          ...f.counts,
          items: f.items,
        })),
      });
    }),
});

/** models write null for what they leave out */
export const givenOf = (args: Record<string, unknown> | null) =>
  args && Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null));

export const LOOKUPS: Lookup[] = [
  findTickets,
  ticketStats,
  readTicket,
  listReleases,
  intakeStatus,
  findAttention,
];

/** Runs a lookup with what the model wrote as its arguments; a refusal comes back as a code. */
export async function runLookup(
  c: LookupCtx,
  l: Lookup,
  args: Record<string, unknown> | null,
): Promise<{ text: string; error: string | null }> {
  const given = givenOf(args);
  if (!given || !Value.Check(l.parameters, given))
    return { text: 'error: invalid arguments', error: 'ai.bad_arguments' };
  try {
    return { text: await l.run(c, given as never), error: null };
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    return { text: `error: ${e.code}`, error: e.code };
  }
}
