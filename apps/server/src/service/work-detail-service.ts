// 点开一件任务（docs/10 §17.16 第 23～25 条）：列表那一行，加上底部那一个主按钮、下面那句话去哪、拆出来的几件、在项目
// 对话里说起它的几句。内容还由单子详情和任务详情给。按钮能不能点，问的就是那个操作自己的检查，不另判一遍。
import {
  stepNow,
  type WorkChild,
  type WorkDetail,
  type WorkFoot,
  type WorkLine,
  type WorkMainAction,
  type WorkRef,
  type WorkSaid,
  type WorkSay,
} from '@cloudcraft/core-protocol';
import { and, eq, isNotNull } from 'drizzle-orm';
import { transcript, type Reader } from '../ai/read.ts';
import type { Db, Tx } from '../db/client.ts';
import { aiTasks, tickets } from '../db/schema/index.ts';
import { projectSessionOf } from '../repo/ai-session-repo.ts';
import type { Who } from './ai-colleague-service.ts';
import { needsPerson, tasksNow, type TaskNow } from './ai-task-service.ts';
import {
  approvalOpen,
  deliveryGoing,
  mainMergeReady,
  mergeApprovable,
  planDelivery,
  prodReady,
  retestable,
  retryable,
} from './delivery-service.ts';
import { ApiFailure } from './errors.ts';
import { readInWorkspace } from './iam-service.ts';
import { agreeable } from './plan-service.ts';
import { handable, stoppable } from './takeover-service.ts';
import { approvable, platformToConfirm, reviewable } from './ticket-service.ts';
import { changeable } from './triage-service.ts';
import { rowsOf, workOne, type WorkItem } from './work-list-service.ts';

type Ticket = typeof tickets.$inferSelect;
type Args = WorkFoot['args'];

/** 在项目对话里往回看这么多条，找说起这一件的 */
const SAID_LOOK = 200;
const SAID_MAX = 20;

/** 能做就答看到的是哪一版；只差绑自己的账号的也算能点，点了会说去哪绑 */
async function may<T>(ask: () => Promise<T>): Promise<{ now: T | null } | null> {
  try {
    return { now: await ask() };
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    return e.code === 'delivery.account_missing' ? { now: null } : null;
  }
}

/** 审核通过：页面看到的是哪份交付、哪版验收检查一起交回去 */
async function reviewing(tx: Tx, userId: string, t: Ticket): Promise<Args | null> {
  const r = await reviewable(tx, userId, t);
  if ('code' in r) return null;
  const { round } = r;
  const seen = await may(() =>
    approvable(tx, userId, t, {}, { client: 'pc', accept_failed_checks: true, acceptance: 'card' }),
  );
  const version = seen?.now?.acceptance?.version;
  return {
    round: round.roundNo,
    seen: {
      delivery_digest: round.deliveryDigest,
      review_rev: round.reviewRev,
      ...(version === undefined ? {} : { acceptance_version: version }),
    },
  };
}

type Offer = [WorkMainAction, Args, string?];
/** 没有要发的：这张单的流程审核之后没有步骤，或者一行代码都没改 */
const NOTHING_TO_RELEASE = ['delivery.no_steps', 'delivery.nothing_changed'];

/** 发布那几步，按第 24 条的次序取第一个 */
async function releasing(
  tx: Tx,
  userId: string,
  t: Ticket,
  line: string,
): Promise<Offer | ApiFailure | null> {
  let held: ApiFailure | null = null;
  // 发完了在等确认的，再发一遍不是他现在要做的
  if (line.startsWith('may_test') && !(await deliveryGoing(tx, t.id, t.currentRound)))
    try {
      await planDelivery(tx, userId, t, { round_no: t.currentRound });
      return ['release.to_test', { round: t.currentRound, straight: true }];
    } catch (e) {
      if (!(e instanceof ApiFailure)) throw e;
      held = e;
    }
  const merge = await may(() => mergeApprovable(tx, userId, t));
  if (merge) {
    const head = merge.now?.mr.headSha;
    return ['release.approve_merge', head ? { head } : {}];
  }
  const test = await may(() => retestable(tx, userId, t, { decision: 'pass' }));
  if (test)
    return [
      'release.retest',
      {
        decision: 'pass',
        ...(test.now?.rec.releaseTaskId ? { release_task_id: test.now.rec.releaseTaskId } : {}),
      },
    ];
  if (await may(() => approvalOpen(tx, userId, t, null)))
    return ['release.approve', { decision: 'approve' }];
  if (await may(() => mainMergeReady(tx, userId, t))) return ['release.merge_main', {}];
  if (await may(() => prodReady(tx, userId, t))) return ['release.to_production', {}, 'production'];
  const again = await may(() => retryable(tx, userId, t));
  if (again) return ['release.retry', again.now ? { node_key: again.now.run.nodeKey } : {}];
  // 还有东西没发的，不先让他回原单说好了
  if (line === 'confirm' || (held && NOTHING_TO_RELEASE.includes(held.code))) {
    const one = (await may(() => platformToConfirm(tx, userId, t)))?.now?.[0];
    if (one) return ['item.platform_done', { report: one.externalId }];
  }
  // 轮到他发、现在还发不了的，说差什么
  return held;
}

async function ticketOffer(
  tx: Tx,
  userId: string,
  x: WorkItem,
): Promise<Offer | ApiFailure | null> {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, x.ref.id));
  if (!t || x.judged.group === 'done') return null;
  if (x.judged.line === 'claim')
    return (await may(() => changeable(tx, userId, t, 'assignee')))
      ? ['item.change', { field: 'assignee', value: userId }]
      : null;
  const review = await reviewing(tx, userId, t);
  if (review) return ['item.approve', review];
  if (t.status === 'approved') return releasing(tx, userId, t, x.judged.line);
  if (await may(() => handable(tx, userId, t.id))) return ['item.hand_in', {}];
  return t.status === 'fixing' && (await may(() => stoppable(tx, userId, t.id)))
    ? ['item.stop', {}]
    : null;
}

/** 原因那句话里填的几样 */
const wordsOf = (data: unknown): WorkLine['params'] =>
  Object.fromEntries(
    Object.entries((data ?? {}) as Record<string, unknown>).filter(
      (x): x is [string, string | number] => ['string', 'number'].includes(typeof x[1]),
    ),
  );

async function footOf(tx: Tx, userId: string, x: WorkItem, line: WorkFoot['note']) {
  const plain = { note: line, action: null, args: {} } satisfies WorkFoot;
  const made = ([action, args, note]: Offer): WorkFoot => ({
    note: note ? { key: `work.note.${note}`, params: {} } : null,
    action,
    args: x.ticket && !action.startsWith('task.') ? { item: x.ref.id, ...args } : args,
  });
  const { task } = x;
  if (task?.plan === 'waiting') {
    const version = task.task.plan!.version;
    if (await may(() => agreeable(tx, task.task.id, version)))
      return made(['task.agree_plan', { task: task.task.id, version }, 'plan']);
  }
  if (x.ticket) {
    const offer = await ticketOffer(tx, userId, x);
    if (offer instanceof ApiFailure)
      return { ...plain, note: { key: `error.${offer.code}`, params: wordsOf(offer.data) } };
    if (offer) return made(offer);
    return x.judged.line === 'releasing'
      ? { ...plain, note: { key: 'work.note.releasing', params: {} } }
      : plain;
  }
  return task?.turn && x.judged.group !== 'done'
    ? made(['task.stop', { session_id: task.sessionId, turn_id: task.turn }])
    : plain;
}

/** 下面那句话去哪（第 25 条） */
function sayOf(userId: string, x: WorkItem): WorkSay | null {
  const say = (to: WorkSay['to'], hint: string): WorkSay => ({
    to,
    hint: { key: `work.say.${hint}`, params: {} },
  });
  const { group, line } = x.judged;
  if (x.ref.type === 'request')
    return group === 'needs_you'
      ? say({ kind: 'request', id: x.ref.id, ref: null }, 'place')
      : null;
  const project = (hint: string) =>
    x.project && say({ kind: 'project', id: x.project.id, ref: x.ref }, hint);
  const task = x.task && { kind: 'task' as const, id: x.task.sessionId, ref: null };
  const inTask = (hint = x.task?.plan === 'waiting' ? 'plan' : 'more') => say(task!, hint);
  if (x.ref.type === 'talk') return project('card');
  if (x.ref.type === 'task') return group === 'done' ? project('after') : inTask();
  if (!x.fixers.includes(userId)) return project('ask');
  const t = x.ticket!;
  if (group === 'done') return project('after');
  if (t.status === 'in_review') return project('wrong');
  if (t.status === 'approved') return project(line.startsWith('may_release') ? 'hold' : 'after');
  // 他接手在改的、停下了的，任务里没有 AI 在听
  if (t.taken_by) return project('ask');
  if (t.status === 'fixing' && !t.stopped && task) return inTask();
  return project(group === 'going' ? 'ask' : 'resume');
}

const childOf = (k: TaskNow): WorkChild => {
  const needs = needsPerson(k);
  return {
    session_id: k.sessionId,
    name: k.title,
    steps: {
      done: k.steps.filter((s) => s.state === 'done').length,
      total: k.steps.length,
      now: stepNow(k.steps)?.title ?? null,
    },
    // 子任务说完话就闲着，没在问人就是做完了
    state: k.state === 'asking' && !needs ? 'done' : k.state,
    answerable: needs === 'asking',
  };
};

async function childrenOf(tx: Tx, userId: string, x: WorkItem): Promise<WorkChild[]> {
  const where = x.ticket
    ? and(eq(aiTasks.workItemId, x.ref.id), isNotNull(aiTasks.parentTaskId))
    : x.task && eq(aiTasks.parentTaskId, x.task.task.id);
  if (!where) return [];
  const kids = await tasksNow(tx, and(where, eq(aiTasks.ownerUserId, userId))!);
  return kids.sort((a, b) => a.task.createdAt.getTime() - b.task.createdAt.getTime()).map(childOf);
}

/** 项目对话里带着这一件说的那几句，和跟着答的 */
async function saidOf(r: Reader, who: Who, x: WorkItem): Promise<WorkSaid[]> {
  const s = x.project && (await projectSessionOf(r.orm, who.userId, x.project.id));
  if (!s || x.ref.type === 'talk') return [];
  const { items } = await transcript(r, {
    workspaceId: who.workspaceId,
    durableSessionId: s.durableSessionId,
    sessionId: s.id,
    conversationId: s.conversationId,
    forkedFrom: null,
    limit: SAID_LOOK,
  });
  const out: WorkSaid[] = [];
  let about = false;
  for (const i of items) {
    if (i.kind === 'user')
      about = !!i.refs?.some((a) => (a.task_id ?? a.work_item_id) === x.ref.id);
    if (about && i.text && (i.kind === 'user' || i.kind === 'assistant'))
      out.push({ id: i.id, by: i.kind === 'user' ? 'me' : 'ai', text: i.text, at: i.at });
  }
  return out.slice(-SAID_MAX);
}

export const workDetail = (db: Db, who: Who, ref: WorkRef): Promise<WorkDetail> =>
  readInWorkspace(db, who, async (r) => {
    const tx = r.orm as Tx;
    const x = await workOne(tx, who.userId, ref);
    const [row] = await rowsOf(tx, who.userId, [x]);
    return {
      row: row!,
      session_id: x.task?.sessionId ?? x.session ?? null,
      foot: await footOf(tx, who.userId, x, row!.line),
      say: sayOf(who.userId, x),
      children: await childrenOf(tx, who.userId, x),
      said: await saidOf(r, who, x),
    };
  });
