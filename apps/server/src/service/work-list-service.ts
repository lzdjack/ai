// 统一任务列表（docs/10 §17.16 第 18～22、27 条）：把单子、没有单号的任务、还不知道放哪的问题、在等人答的项目对话读成
// 一份。分到哪一组由 work-service.ts 说，这里只凑它要的事实；角标、每个项目几件在等、AI 说的「几件在等你」都从这里数。
import {
  WORK_BY_HAND,
  WORK_DONE_SHOWN,
  WORK_GROUPS,
  WORK_NO_FIXER,
  WORK_PLACES_SHOWN,
  grants,
  missingOf,
  releaseAsk,
  stepNow,
  type AiSessionView,
  type ReleaseRow,
  type WorkGroup,
  type WorkLine,
  type WorkList,
  type WorkQuery,
  type WorkRef,
  type WorkRow,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { SNAPSHOT_READ, type Db, type Tx } from '../db/client.ts';
import {
  aiSessions,
  aiSessionViews,
  aiTasks,
  infoRequests,
  projects,
  ticketRequests,
  tickets,
} from '../db/schema/index.ts';
import { inSeenProject } from '../repo/ai-session-repo.ts';
import {
  reporterNames,
  reportsOfTickets,
  ticketsJoinedBy,
  type RequestRow,
} from '../repo/request-repo.ts';
import { phaseSql, ticketsRolledBack } from '../repo/ticket-repo.ts';
import { openTicketSql, releasedAt, workTickets, type WorkTicket } from '../repo/work-repo.ts';
import { settled } from './ai-colleague-service.ts';
import { flowsOutOfCredit } from './ai-task-resume.ts';
import {
  childrenNow,
  firstWaiting,
  needsPerson,
  tasksNow,
  type TaskNow,
  type WaitingChild,
} from './ai-task-service.ts';
import { peopleOf, retryable } from './delivery-service.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { releaseRows } from './release-list-service.ts';
import { mayCreateIn, placesOpen } from './request-places.ts';
import { handedOver, managesProjects, OPEN, readable } from './request-service.ts';
import { filesOf, requestTitle } from './request-ticket.ts';
import { fieldFilters } from './source-field-service.ts';
import { answerers, platformToConfirm } from './ticket-service.ts';
import {
  workGroup,
  type Doing,
  type Judged,
  type ReleaseNow,
  type Stop,
  type TaskFacts,
  type TicketNow,
} from './work-service.ts';

const PAGE = 50;
const ASSIGN = 'core:tickets:assign';

/** 一件事连同它的事实；只有要给人看的那几行才补名字、项目建议这些 */
export interface WorkItem {
  ref: WorkRef;
  judged: Judged;
  title: string;
  no: string | null;
  project: { id: string; name: string } | null;
  fixers: string[];
  at: string;
  ticket?: WorkTicket;
  /** 看的人自己的任务：没有单号的那个，或者正在做这张单的 */
  task?: TaskNow;
  child?: WaitingChild;
  release?: ReleaseRow[];
  request?: RequestRow;
  session?: string;
}

type Filter = Omit<WorkQuery, 'cursor' | 'limit' | 'group'> & { only?: WorkRef };

/** 按一件件算的时候一样的事只查一次 */
function once<T>(read: (id: string) => Promise<T>) {
  const had = new Map<string, Promise<T>>();
  return (id: string) => {
    const was = had.get(id) ?? read(id);
    had.set(id, was);
    return was;
  };
}

// ---------- 任务 ----------

const stopOf = (x: TaskNow, child: WaitingChild | undefined): Stop | null => {
  const own = needsPerson(x);
  if (own) return { needs: own, plan: x.plan === 'waiting', asked: x.asked?.text ?? null };
  return child ? { needs: child.needs, child: child.title } : null;
};

const doingOf = (x: TaskNow): Doing => ({
  at: stepNow(x.steps),
  ...(x.steps.length && x.steps.every((s) => s.state === 'done') ? { all: x.steps.length } : {}),
  planning: x.plan === 'writing',
  queued: x.state === 'queued',
});

const BUSY = ['running', 'queued'];

function taskFacts(x: TaskNow, kids: TaskNow[], child: WaitingChild | undefined): TaskFacts {
  const facts = (state: TaskFacts['state']): TaskFacts => ({
    state,
    stop: stopOf(x, child),
    doing: doingOf(x),
    at: x.at,
  });
  if (x.task.status === 'cancelled') return facts(x.task.mergeInto ? 'merged' : 'dropped');
  if (x.task.status !== 'active') return facts('done');
  if (x.state === 'stopped') return facts('stopped');
  // 它自己说完了，拆出来的还在做，就还在做
  return facts(
    BUSY.includes(x.state) || kids.some((k) => BUSY.includes(k.state)) ? 'going' : 'idle',
  );
}

interface Mine {
  /** 没有单号的 */
  loose: TaskNow[];
  /** 正在做哪张单的，按单子分 */
  of: Map<string, TaskNow[]>;
  kids: Map<string, TaskNow[]>;
  waiting: Map<string, WaitingChild>;
}

/** 本人的顶层任务：在做的全要，结束了的没有单号的只要最近的 */
async function myTasks(tx: Tx, userId: string, f: Filter, done: Done | null): Promise<Mine> {
  const only = f.only;
  const top = and(eq(aiTasks.ownerUserId, userId), isNull(aiTasks.parentTaskId));
  const which =
    only?.type === 'task'
      ? eq(aiTasks.id, only.id)
      : only?.type === 'ticket'
        ? and(eq(aiTasks.workItemId, only.id), eq(aiTasks.status, 'active'))
        : done?.older
          ? or(eq(aiTasks.status, 'active'), isNull(aiTasks.workItemId))
          : done
            ? or(
                eq(aiTasks.status, 'active'),
                sql`${aiTasks.id} in (select d.id from ai_tasks d
                where d.owner_user_id = ${userId}::uuid and d.parent_task_id is null
                  and d.work_item_id is null and d.status <> 'active' and d.deleted_at is null
                order by d.last_activity_at desc nulls last, d.id limit ${WORK_DONE_SHOWN})`,
              )
            : eq(aiTasks.status, 'active');
  const all =
    only && !['task', 'ticket'].includes(only.type) ? [] : await tasksNow(tx, and(top, which)!);
  const active = all.filter((x) => x.task.status === 'active');
  const kids = await childrenNow(
    tx,
    active.map((x) => x.task.id),
  );
  const by = <T>(rows: T[], key: (x: T) => string) => {
    const out = new Map<string, T[]>();
    for (const x of rows) out.set(key(x), [...(out.get(key(x)) ?? []), x]);
    return out;
  };
  return {
    loose: all.filter((x) => !x.task.workItemId),
    of: by(
      active.filter((x) => x.task.workItemId),
      (x) => x.task.workItemId!,
    ),
    kids: by(kids, (x) => x.task.parentTaskId!),
    waiting: firstWaiting(kids),
  };
}

// ---------- 单子 ----------

const GOOD: ReleaseRow['state'][] = ['retest_passed', 'effective'];
const ENDED: ReleaseRow['state'][] = [
  'review_rejected',
  'retest_rejected',
  'main_conflict',
  'cancelled',
];

/** 这一步在等谁；只说得出一个人的才写名字 */
function waitsFor(x: ReleaseRow): string | null {
  switch (x.state) {
    case 'merge_review':
      return x.reviewers?.users?.length === 1 ? x.reviewers.users[0]! : null;
    case 'pending_retest':
      return x.tester_id;
    case 'main_request':
    case 'before':
      return x.assignee_id;
    default:
      return null;
  }
}

async function releaseNow(
  tx: Tx,
  userId: string,
  t: WorkTicket,
  rows: ReleaseRow[],
  mine: boolean,
): Promise<ReleaseNow | null> {
  if (!rows.length) return null;
  const waiting = rows.find((x) => x.group === 'waiting' && releaseAsk(x));
  const held = rows.find((x) => x.group === 'running' && releaseAsk(x));
  const failed = rows.some((x) => x.state === 'failed');
  return {
    ask: waiting ? releaseAsk(waiting) : null,
    tested: rows.find((x) => x.stage === 'test' && x.state === 'retest_passed')?.tester_id ?? null,
    failed: failed ? { retry: mine || (await mayRetry(tx, userId, t.id)) } : null,
    halted: rows.some((x) => ENDED.includes(x.state)),
    waits: held ? { ask: releaseAsk(held)!, who: waitsFor(held) } : null,
    over: !t.releasing && rows.every((x) => GOOD.includes(x.state)),
  };
}

const ticketRow = async (tx: Tx, id: string) =>
  (await tx.select().from(tickets).where(eq(tickets.id, id)))[0]!;

const mayRetry = async (tx: Tx, userId: string, id: string) => {
  try {
    await retryable(tx, userId, await ticketRow(tx, id));
    return true;
  } catch (e) {
    if (e instanceof ApiFailure) return e.code === 'delivery.account_missing';
    throw e;
  }
};
const mayConfirm = async (tx: Tx, userId: string, id: string) => {
  try {
    return (await platformToConfirm(tx, userId, await ticketRow(tx, id))).length > 0;
  } catch (e) {
    if (e instanceof ApiFailure) return false;
    throw e;
  }
};

/** 请提的人补充的：问的是不是看的人 */
async function repliesOf(tx: Tx, userId: string, rows: WorkTicket[]) {
  const asked = rows.filter((t) => t.asking_reporter);
  const out = new Map<string, 'me' | 'other'>(asked.map((t) => [t.id, 'other']));
  if (!asked.length) return out;
  const ids = asked.map((t) => t.id);
  const inApp = await tx
    .selectDistinct({ id: infoRequests.ticketId })
    .from(infoRequests)
    .where(
      and(
        inArray(infoRequests.ticketId, ids),
        eq(infoRequests.status, 'sent'),
        eq(infoRequests.channel, 'in_app'),
        isNull(infoRequests.deletedAt),
      ),
    );
  const reports = await reportsOfTickets(tx, ids);
  for (const t of asked)
    if (
      inApp.some((x) => x.id === t.id) &&
      answerers(t.created_by, reports.get(t.id) ?? []).includes(userId)
    )
      out.set(t.id, 'me');
  return out;
}

async function judgeTickets(
  tx: Tx,
  userId: string,
  rows: WorkTicket[],
  mine: Mine,
): Promise<WorkItem[]> {
  const approved = rows.filter((t) => t.status === 'approved').map((t) => t.id);
  const releases = approved.length ? (await releaseRows(tx, userId, approved)).items : [];
  const release = new Map<string, ReleaseRow[]>();
  for (const x of releases) release.set(x.ticket_id, [...(release.get(x.ticket_id) ?? []), x]);
  const over = rows.filter((t) => t.delivered).map((t) => t.id);
  const back = await ticketsRolledBack(tx, over);
  const live = await releasedAt(tx, over);
  const replies = await repliesOf(tx, userId, rows);
  const unpaid = await flowsOutOfCredit(
    tx,
    rows.flatMap((t) => (t.status === 'fixing' && t.flow_id ? [t.flow_id] : [])),
  );
  const perms = once((id) => permissionsOf(tx, userId, id));
  const out: WorkItem[] = [];
  for (const t of rows) {
    const his = t.fixers.includes(userId);
    const tasks = mine.of.get(t.id) ?? [];
    const inFlow = tasks.filter((x) => x.task.workflowInstanceId === t.flow_id && t.flow_id);
    const aside = tasks.find((x) => !x.task.workflowInstanceId);
    const halted = tasks.find((x) => stopOf(x, mine.waiting.get(x.task.id)));
    const task = halted ?? inFlow.at(-1) ?? aside;
    const child = halted && !needsPerson(halted) ? mine.waiting.get(halted.task.id) : undefined;
    const rel = (release.get(t.id) ?? []).filter((x) => x.round_no === t.round_no);
    const now: TicketNow = {
      status: t.status,
      closeReason: t.close_reason,
      mine: his,
      fixer: t.fixers[0] ?? null,
      mayClaim:
        !t.fixers.length && t.status !== 'approved' && t.status !== 'done'
          ? grants(await perms(t.project_id), ASSIGN)
          : false,
      taken: t.taken_by
        ? { by: t.taken_by, me: t.taken_by === userId, checking: t.checking }
        : null,
      round: t.round_status
        ? { status: t.round_status, queue: t.queue_reason, stopped: t.stopped }
        : null,
      missing: missingOf(t.help_reason ?? ''),
      decided: t.decided,
      unpaid: !!t.flow_id && unpaid.has(t.flow_id),
      stop: halted ? stopOf(halted, child) : null,
      doing: inFlow.length ? doingOf(inFlow.at(-1)!) : null,
      reply: replies.get(t.id) ?? null,
      delivered: t.delivered,
      rolledBack: back.has(t.id),
      release: await releaseNow(tx, userId, t, rel, his),
      confirm: t.confirming ? { me: his || (await mayConfirm(tx, userId, t.id)) } : null,
      recalled: t.recalled,
      aside: aside
        ? taskFacts(aside, mine.kids.get(aside.task.id) ?? [], mine.waiting.get(aside.task.id))
        : null,
      closedAt: t.closed_at ? new Date(t.closed_at) : null,
      releasedAt: live.get(t.id) ?? null,
    };
    out.push({
      ref: { type: 'ticket', id: t.id },
      judged: workGroup({ type: 'ticket', now }),
      title: t.title,
      no: t.no,
      project: { id: t.project_id, name: t.project_name },
      fixers: t.fixers,
      // 停下来以后，任务的动静比单子新；在做的时候不看它，不然一直换位置
      at: [t.updated_at, ...(halted ? [halted.at.toISOString()] : [])].sort().at(-1)!,
      ticket: t,
      ...(task ? { task } : {}),
      ...(child ? { child } : {}),
      ...(rel.length ? { release: rel } : {}),
    });
  }
  return out;
}

// ---------- 合成一份 ----------

const like = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
const has = (x: { no?: string | null; title: string }, q: string | undefined) =>
  !q || `${x.no ?? ''} ${x.title}`.toLowerCase().includes(q.trim().toLowerCase());

/** 只有单子才有的几样：筛了它们，别的种类都不在里面 */
const ticketsOnly = (f: Filter) => !!(f.kind || f.phase || f.label || f.field);

async function ticketFilter(tx: Tx, f: Filter): Promise<SQL | undefined> {
  const q = f.q?.trim();
  return and(
    f.only ? eq(tickets.id, f.only.id) : undefined,
    f.project ? eq(tickets.projectId, f.project) : undefined,
    f.source === WORK_BY_HAND
      ? isNull(tickets.connectorId)
      : f.source
        ? eq(tickets.connectorId, f.source)
        : undefined,
    f.kind ? eq(tickets.kind, f.kind) : undefined,
    f.phase ? eq(phaseSql, f.phase) : undefined,
    f.label ? sql`${f.label} = any(${tickets.labels})` : undefined,
    ...(await fieldFilters(tx, f.field)),
    q
      ? sql`(coalesce(tickets.external_key, '') || ' ' || coalesce(tickets.no, '') || ' ' || tickets.title) ilike ${like(q)}`
      : undefined,
    f.fixer === WORK_NO_FIXER
      ? sql`not exists (select 1 from ticket_assignees a
          where a.ticket_id = tickets.id and a.deleted_at is null)`
      : f.fixer
        ? fixedBy(f.fixer)
        : undefined,
  );
}
const fixedBy = (userId: string) => sql`exists (select 1 from ticket_assignees a
  where a.ticket_id = tickets.id and a.user_id = ${userId}::uuid and a.deleted_at is null)`;

/** 和这个人有关：他修的、他提的、和他说的是同一件的 */
const concerns = (userId: string, joined: string[]) =>
  or(
    fixedBy(userId),
    and(eq(tickets.createdBy, userId), isNull(tickets.connectorId)),
    joined.length ? inArray(tickets.id, joined) : undefined,
  )!;

interface Done {
  /** 从哪一件往后；不写就是最近的那几件 */
  after: { at: string; id: string } | null;
  limit: number;
  /** 一页页往前翻，不只要最近的 */
  older?: boolean;
}

async function readAll(tx: Tx, userId: string, f: Filter, done: Done | null): Promise<WorkItem[]> {
  const where = await ticketFilter(tx, f);
  const all = where ?? sql`true`;
  const joined = f.scope === 'me' ? await ticketsJoinedBy(tx, userId) : [];
  const mine = await myTasks(tx, userId, f, done);
  const wantsTickets = !f.only || f.only.type === 'ticket';
  const open = wantsTickets
    ? await workTickets(tx, f.only ? all : sql`${openTicketSql} and ${all}`)
    : [];
  const old =
    wantsTickets && done && !f.only
      ? await workTickets(
          tx,
          and(
            sql`not ${openTicketSql}`,
            all,
            f.scope === 'me' ? concerns(userId, joined) : undefined,
            done.after
              ? sql`(date_trunc('milliseconds', tickets.updated_at), tickets.id)
                  < (${done.after.at}::timestamptz, ${done.after.id}::uuid)`
              : undefined,
          )!,
          { limit: done.limit },
        )
      : [];
  const items = await judgeTickets(tx, userId, [...open, ...old], mine);
  const his = (x: WorkItem) =>
    x.judged.group === 'needs_you' ||
    x.fixers.includes(userId) ||
    !!x.task ||
    !!x.release?.some((r) => r.mine) ||
    (x.ticket!.created_by === userId && !x.ticket!.connector_id) ||
    joined.includes(x.ref.id);
  const out = f.scope === 'me' ? items.filter(his) : items;
  if (ticketsOnly(f)) return out;
  const byHand = !f.source || f.source === WORK_BY_HAND;
  const names = new Map(
    (
      await tx
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(isNull(projects.deletedAt))
    ).map((p) => [p.id, p.name]),
  );
  if (byHand && (!f.fixer || f.fixer === userId)) {
    for (const x of mine.loose) {
      const id = x.task.projectId;
      if ((id && !names.has(id)) || (f.project && id !== f.project) || !has(x, f.q)) continue;
      const child = mine.waiting.get(x.task.id);
      const facts = taskFacts(x, mine.kids.get(x.task.id) ?? [], child);
      out.push({
        ref: { type: 'task', id: x.task.id },
        judged: workGroup({ type: 'task', now: facts }),
        title: x.title,
        no: null,
        project: id ? { id, name: names.get(id)! } : null,
        fixers: [userId],
        at: (BUSY.includes(x.state) ? x.task.createdAt : x.at).toISOString(),
        task: x,
        ...(child && !needsPerson(x) ? { child } : {}),
      });
    }
    out.push(...(await talks(tx, userId, f, names)));
  }
  if (!f.project && (!f.fixer || f.fixer === WORK_NO_FIXER))
    out.push(...(await asks(tx, userId, f)));
  return out;
}

/** 项目对话里有一张卡在等本人答 */
async function talks(
  tx: Tx,
  userId: string,
  f: Filter,
  names: Map<string, string>,
): Promise<WorkItem[]> {
  if (f.only && f.only.type !== 'talk') return [];
  const rows = await tx
    .select({
      id: aiSessions.id,
      projectId: aiSessions.projectId,
      view: aiSessionViews.view,
      at: aiSessionViews.updatedAt,
    })
    .from(aiSessions)
    .innerJoin(aiSessionViews, eq(aiSessionViews.sessionId, aiSessions.id))
    .where(
      and(
        eq(aiSessions.kind, 'project'),
        eq(aiSessions.ownerUserId, userId),
        isNull(aiSessions.deletedAt),
        inSeenProject,
        f.only ? eq(aiSessions.id, f.only.id) : undefined,
        f.project ? eq(aiSessions.projectId, f.project) : undefined,
        sql`${aiSessionViews.view}->'turn'->>'state' = 'waiting'`,
      ),
    );
  const views = await settled(
    tx,
    rows.map((r) => r.view as AiSessionView | null),
  );
  return rows.flatMap((r, i): WorkItem[] => {
    const v = views[i];
    const what = v?.turn?.state === 'waiting' ? v.approvals[0]?.description : undefined;
    const name = names.get(r.projectId!);
    if (!what || !name || !has({ title: what }, f.q)) return [];
    return [
      {
        ref: { type: 'talk', id: r.id },
        judged: workGroup({ type: 'talk' }),
        title: what,
        no: null,
        project: { id: r.projectId!, name },
        fixers: [userId],
        at: r.at.toISOString(),
        session: r.id,
      },
    ];
  });
}

/** 还不知道放哪个项目的 */
async function asks(tx: Tx, userId: string, f: Filter): Promise<WorkItem[]> {
  if (f.only && f.only.type !== 'request') return [];
  const rows = await tx
    .select()
    .from(ticketRequests)
    .where(
      and(
        await readable(tx, userId),
        inArray(ticketRequests.status, [...OPEN]),
        f.only ? eq(ticketRequests.id, f.only.id) : undefined,
        f.source === WORK_BY_HAND
          ? isNull(ticketRequests.connectorId)
          : f.source
            ? eq(ticketRequests.connectorId, f.source)
            : undefined,
      ),
    )
    .orderBy(asc(ticketRequests.createdAt));
  if (!rows.length) return [];
  const manages = await managesProjects(tx, userId);
  const out: WorkItem[] = [];
  for (const r of rows) {
    const away = handedOver(r, userId);
    const own = r.createdBy === userId && r.origin !== 'collect';
    const asked = r.askedUserId ?? (r.origin === 'collect' ? null : r.createdBy);
    const his = own || asked === userId || (!asked && manages);
    if (f.scope === 'me' && !his) continue;
    // 交给别人看的，那个人补的话不给提的人看
    const text = away ? r.text.slice(0, r.place?.said) : r.text;
    const title = requestTitle({ ...r, text }, await filesOf(tx, r.id));
    const no = (r.item as { key?: string } | null)?.key ?? null;
    if (!has({ no, title }, f.q)) continue;
    out.push({
      ref: { type: 'request', id: r.id },
      judged: workGroup({
        type: 'request',
        now: {
          status: r.status,
          reason: r.reason,
          placed: !!r.place?.project_id,
          handedTo: away ? r.scopeUserId : null,
          asks: asked === userId || (!asked && manages) ? 'me' : asked,
          manages,
        },
      }),
      title,
      no,
      project: null,
      fixers: [],
      at: r.updatedAt.toISOString(),
      request: r,
    });
  }
  return out;
}

const order = (a: WorkItem, b: WorkItem) =>
  WORK_GROUPS.indexOf(a.judged.group) - WORK_GROUPS.indexOf(b.judged.group) ||
  b.at.localeCompare(a.at) ||
  b.ref.id.localeCompare(a.ref.id);

// ---------- 一行 ----------

/** 这几个项目能放：AI 觉得像的在前，不够的拿看的人能建单的补上 */
async function placesOf(
  tx: Tx,
  userId: string,
  r: RequestRow,
  open: { id: string; name: string }[],
) {
  const why = new Map<string, string>();
  const add = (id: string | null | undefined, w: string) => {
    if (id && !why.has(id) && !r.place?.excluded?.includes(id)) why.set(id, w);
  };
  for (const c of r.question?.candidates ?? []) add(c.project_id, c.why);
  add(r.place?.project_id, '');
  for (const c of r.leads?.others ?? []) add(c.project_id, c.why);
  for (const p of open) add(p.id, '');
  const out: NonNullable<WorkRow['places']> = [];
  for (const [id, w] of why) {
    if (out.length === WORK_PLACES_SHOWN) break;
    const p = open.find((x) => x.id === id);
    if (p && (await mayCreateIn(tx, userId, id))) out.push({ id, name: p.name, why: w });
  }
  return out;
}

const lineOf = (j: Judged, names: Record<string, string>): WorkLine => {
  const who = j.who ? names[j.who] : undefined;
  return {
    key: `work.line.${j.line}${j.who && !who ? '_any' : ''}`,
    params: { ...j.params, ...(who ? { who } : {}) },
  };
};

export async function rowsOf(tx: Tx, userId: string, items: WorkItem[]): Promise<WorkRow[]> {
  const names = await peopleOf(
    tx,
    items.flatMap((x) => [x.judged.who, x.fixers[0], x.ticket?.created_by]),
  );
  const said = await reporterNames(
    tx,
    items.flatMap((x) => x.request ?? []),
  );
  const open = items.some((x) => x.judged.line === 'place' || x.judged.line === 'connect')
    ? await placesOpen(tx)
    : [];
  const out: WorkRow[] = [];
  for (const x of items) {
    const t = x.ticket;
    const r = x.request;
    const item = r?.item as { url?: string | null } | null | undefined;
    const fixer = x.fixers.includes(userId) ? userId : x.fixers[0];
    out.push({
      ref: x.ref,
      no: x.no,
      title: x.title,
      project: x.project,
      by: t
        ? (t.reporter ?? names[t.created_by ?? ''] ?? null)
        : r
          ? (said.get(r.id) ?? null)
          : x.task
            ? (names[userId] ?? null)
            : null,
      source: t?.connector_id
        ? { connector_id: t.connector_id, external_key: t.external_key, url: t.source_url }
        : r?.connectorId
          ? { connector_id: r.connectorId, external_key: x.no, url: item?.url ?? null }
          : null,
      fixer: fixer ? { id: fixer, name: names[fixer] ?? '', me: fixer === userId } : null,
      group: x.judged.group,
      line: lineOf(x.judged, names),
      warn: x.judged.warn ?? false,
      ...(r && open.length && x.judged.group === 'needs_you'
        ? { places: await placesOf(tx, userId, r, open) }
        : {}),
      updated_at: x.at,
    });
  }
  return out;
}

// ---------- 读 ----------

const cursorOf = (x: WorkItem) => `${WORK_GROUPS.indexOf(x.judged.group)}|${x.at}|${x.ref.id}`;
function parseCursor(c: string | undefined) {
  if (c === undefined) return null;
  const m = /^([0-3])\|(\d{4}-\d\d-\d\dT[\d:.]+Z)\|([0-9a-f-]{36})$/.exec(c);
  if (!m) throw new ApiFailure(400, 'common.invalid_input');
  return { group: WORK_GROUPS[Number(m[1])]!, at: m[2]!, id: m[3]! };
}

export const listWork = (db: Db, userId: string, ws: string, q: WorkQuery): Promise<WorkList> =>
  inWorkspace(db, userId, ws, (tx) => workList(tx, userId, q), SNAPSHOT_READ);

export async function workList(tx: Tx, userId: string, q: WorkQuery): Promise<WorkList> {
  const { cursor, limit = PAGE, group, ...f } = q;
  const from = parseCursor(cursor);
  const older = group === 'done';
  const all = (
    await readAll(
      tx,
      userId,
      f,
      older
        ? { after: from && { at: from.at, id: from.id }, limit: limit + 1, older }
        : { after: null, limit: WORK_DONE_SHOWN },
    )
  ).sort(order);
  const in_ = (g: WorkGroup) => all.filter((x) => x.judged.group === g);
  const done = in_('done');
  const shown = older
    ? done
    : [...all.filter((x) => x.judged.group !== 'done'), ...done.slice(0, WORK_DONE_SHOWN)].filter(
        (x) => !group || x.judged.group === group,
      );
  const at =
    from && ({ judged: { group: from.group }, at: from.at, ref: { id: from.id } } as WorkItem);
  const rest = at ? shown.filter((x) => order(at, x) < 0) : shown;
  const page = rest.slice(0, limit);
  const more = rest.length > limit;
  return {
    items: await rowsOf(tx, userId, page),
    next_cursor: more ? cursorOf(page.at(-1)!) : null,
    has_more: more,
    counts: {
      needs_you: in_('needs_you').length,
      going: in_('going').length,
      stopped: in_('stopped').length,
      done: Math.min(done.length, WORK_DONE_SHOWN),
    },
  };
}

/** 等这个人处理的，按最近有动静的排；角标、每个项目几件、AI 说的都数它 */
export async function workWaiting(tx: Tx, userId: string): Promise<WorkItem[]> {
  const all = await readAll(tx, userId, { scope: 'me' } as Filter, null);
  return all.filter((x) => x.judged.group === 'needs_you').sort(order);
}

/** 每个项目几件在等；还不知道放哪的不算在哪个项目里 */
export async function waitingByProject(tx: Tx, userId: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const { project } of await workWaiting(tx, userId))
    if (project) out.set(project.id, (out.get(project.id) ?? 0) + 1);
  return out;
}

/** 一件；看不到的、没有的都没有 */
export async function workOne(tx: Tx, userId: string, only: WorkRef): Promise<WorkItem> {
  const [x] = await readAll(tx, userId, { only } as Filter, { after: null, limit: 1 });
  if (!x) throw new ApiFailure(404, 'work.not_found');
  return x;
}
