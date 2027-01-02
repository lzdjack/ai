// AI 同事的会话和命令（docs/06 §16.2 D1、D7，§16.9）：每人每空间一段全局 AI 的对话、每个项目一段，各占一个写入单位；上行命令都变成
// 收件箱里的一条，由持有会话的 worker 去做，这里只核对、登记、给回执。读会话记录走 ai/read.ts，以本人身份只读。
import type { LayoutContext } from '../service/layout-resolve.ts';
import {
  maskSecrets,
  READ_TICKETS,
  SECRET_MASK,
  SEND_TO_PC,
  type AiAboutKind,
  type AiApprovalDecision,
  type AiApprovalOutcome,
  type AiCommand,
  type AiConstraint,
  type AiConstraintList,
  type AiProjectSession,
  type AiReceipt,
  type AiRef,
  type AiSessionDetail,
  type AiSessionLine,
  type AiSessionKind,
  type AiSessionList,
  type AiSessionSummary,
  type AiSessionView,
  type AiShow,
  type AiTaskSummary,
  type AiTurnState,
  type CreateAiTopicRequest,
  type AiInboxKind,
  queueOf,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Orm, Tx } from '../db/client.ts';
import type { SpokenVia } from '../db/events.ts';
import {
  aiAgentProfiles,
  aiApprovals,
  aiDurableSessions,
  aiInbox,
  aiSessions,
  aiSessionViews,
  constraints,
  skills,
  tickets,
  userChanges,
  users,
} from '../db/schema/index.ts';
import { NotFoundError } from '../db/write.ts';
import {
  inSeenProject,
  projectSessionOf,
  seenProject,
  sessionTitle,
} from '../repo/ai-session-repo.ts';
import { aiLine } from '../repo/ai-usage-repo.ts';
import { keyIn, spendMessage, spendRoom, type KeyWho } from './access-key-service.ts';
import { ApiFailure } from './errors.ts';
import { fillHandoffs } from './handoff-service.ts';
import { fillForms } from './ai-form-service.ts';
import { fillLookups } from './log-lookup-service.ts';
import { inWorkspace, readInWorkspace } from './iam-service.ts';
import { notify } from './notify-service.ts';
import { planInTask } from './plan-service.ts';
import { wantsPlan } from './plan-words.ts';
import { spokenVia } from './request-source.ts';
import { tr } from './i18n.ts';
import { postAiInbox } from '../ai/inbox.ts';
import { decideAiApproval } from '../ai/approvals.ts';
import { doneTurns } from '../ai/done.ts';
import {
  conversations,
  family,
  latestWithin,
  readStorage,
  transcript,
  versionsOf,
  type Reader,
} from '../ai/read.ts';
import { askOf, resolveRefs, type Ask } from '../ai/refs.ts';
import type { AiWaker } from '../ai/wake.ts';
import { taskSummaries } from './ai-task-service.ts';
import { fillUndos } from './action-undo-view.ts';
import { fillTaught } from './teach-service.ts';

export interface Who {
  userId: string;
  workspaceId: string;
  /** 拿登录钥匙来的：哪一把。只碰得到它自己开的对话（docs/10 §9.3） */
  key?: string;
}

/** 列表里出现的会话种类；定时、分诊的不在这里，Skill 和向导里的只在那两处看 */
const LISTED: AiSessionKind[] = ['main', 'project', 'outside', 'about', 'topic', 'task'];

type SessionRow = typeof aiSessions.$inferSelect;
type AnyTx = Tx | Orm;

/** 我的 AI 同事；没有就建一个（个人同事一人一个，§16.3 ai_agent_profiles） */
async function profileOf(tx: AnyTx, who: Who): Promise<string> {
  await tx
    .insert(aiAgentProfiles)
    .values({ workspaceId: who.workspaceId, kind: 'personal', userId: who.userId, displayName: '' })
    .onConflictDoNothing();
  const [p] = await tx
    .select({ id: aiAgentProfiles.id })
    .from(aiAgentProfiles)
    .where(and(eq(aiAgentProfiles.kind, 'personal'), eq(aiAgentProfiles.userId, who.userId)));
  return p!.id;
}

/** 话题是关于什么的（§16.1）：一张单、一份 Skill、这个空间的开工向导；至多一样 */
type About = Partial<Pick<SessionRow, 'workItemId' | 'aboutKind' | 'aboutId'>>;

/** 新开一个写入单位和它的根对话对应的会话；任务会话带上是哪个任务 */
export async function newSession(
  tx: AnyTx,
  who: Who,
  o: {
    kind: AiSessionKind;
    title?: string | null;
    about?: About;
    taskId?: string;
    projectId?: string;
    accessKeyId?: string;
    show?: AiShow;
  },
): Promise<SessionRow> {
  const agentProfileId = await profileOf(tx, who);
  const [durable] = await tx
    .insert(aiDurableSessions)
    .values({ workspaceId: who.workspaceId, ownerUserId: who.userId, queue: queueOf(o.kind) })
    .returning({ id: aiDurableSessions.id });
  const [row] = await tx
    .insert(aiSessions)
    .values({
      workspaceId: who.workspaceId,
      durableSessionId: durable!.id,
      ownerUserId: who.userId,
      agentProfileId,
      kind: o.kind,
      title: o.title ?? null,
      taskId: o.taskId ?? null,
      projectId: o.projectId ?? null,
      accessKeyId: o.accessKeyId ?? null,
      show: o.show ?? null,
      ...o.about,
    })
    .returning();
  await tx.insert(userChanges).values({
    workspaceId: who.workspaceId,
    userId: who.userId,
    kind: 'session_created',
    refId: row!.id,
  });
  return row!;
}

/** 主对话（D1）：第一次打开时建；两端同时打开也只有一个 */
export async function ensureMain(db: Db, who: Who): Promise<void> {
  await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const mine = () =>
      tx
        .select({ id: aiSessions.id })
        .from(aiSessions)
        .where(
          and(
            eq(aiSessions.kind, 'main'),
            eq(aiSessions.ownerUserId, who.userId),
            isNull(aiSessions.deletedAt),
          ),
        );
    if ((await mine()).length) return;
    // 同一个人的主对话串行建：另一个请求等这里提交了再看
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('cc:ai_main'), hashtext(${who.workspaceId + who.userId}))`,
    );
    if ((await mine()).length) return;
    await newSession(tx, who, { kind: 'main' });
  });
}

/** 本人在一个项目里的对话，没有就建（docs/10 §17.16 第 2 条）；看不到这个项目和它不存在一样 */
export async function projectSession(tx: AnyTx, who: Who, projectId: string): Promise<SessionRow> {
  if (!(await seenProject(tx, projectId))) throw new NotFoundError();
  const had = await projectSessionOf(tx, who.userId, projectId);
  if (had) return had;
  // 两个窗口同时打开：串行建，另一个等这里提交了再看
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:ai_project'), hashtext(${who.userId + projectId}))`,
  );
  return (
    (await projectSessionOf(tx, who.userId, projectId)) ??
    newSession(tx, who, { kind: 'project', projectId })
  );
}

export const openProjectSession = (
  db: Db,
  who: Who,
  projectId: string,
): Promise<AiProjectSession> =>
  inWorkspace(db, who.userId, who.workspaceId, async (tx) => ({
    id: (await projectSession(tx, who, projectId)).id,
  }));

/**
 * 快照里的确认卡以确认卡表为准：答过、过期、作废的卡在 worker 重写快照之前就不再下发（06 §16.10），
 * 不然刚答完的卡会随下一次推送闪回来。卡都没了而快照还写着在等卡，回合就是接着在跑。
 */
export async function settled(
  orm: Orm | Tx,
  views: (AiSessionView | null)[],
): Promise<(AiSessionView | null)[]> {
  const ids = views.flatMap((v) => v?.approvals?.map((c) => c.id) ?? []);
  if (!ids.length) return views;
  const open = new Set(
    (
      await orm
        .select({ id: aiApprovals.id })
        .from(aiApprovals)
        .where(and(inArray(aiApprovals.id, ids), eq(aiApprovals.status, 'pending')))
    ).map((x) => x.id),
  );
  return views.map((v) => {
    if (!v?.approvals?.length) return v;
    const approvals = v.approvals.filter((c) => open.has(c.id));
    if (approvals.length === v.approvals.length) return v;
    const turn = v.turn && {
      ...v.turn,
      state: approvals.length ? v.turn.state : ('running' as const),
    };
    return { ...v, turn, approvals };
  });
}

const stateOf = (view: AiSessionView | null | undefined): AiTurnState =>
  view?.turn ? view.turn.state : 'idle';

function summary(
  row: SessionRow,
  view: AiSessionView | null | undefined,
  task: AiTaskSummary | null = null,
  /** 现在叫什么：项目对话用项目的名字 */
  name: string | null = row.title,
): AiSessionSummary {
  return {
    id: row.id,
    kind: row.kind as AiSessionKind,
    title: name,
    ...(row.projectId ? { project: { id: row.projectId, name: name ?? '' } } : {}),
    parent_session_id: row.parentSessionId,
    work_item_id: row.workItemId,
    about: row.aboutKind
      ? {
          kind: row.aboutKind as AiAboutKind,
          skill_id: row.aboutKind === 'skill' ? row.aboutId : null,
        }
      : null,
    ...(row.accessKeyId ? { by_key: true } : {}),
    turn_state: stateOf(view),
    pending_cards: view?.approvals?.length ?? 0,
    task,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

const PAGE = 100;

/** 全局 AI 在最前，其余按最近活动；游标是上一页最后一条的「时间|编号」 */
export async function listAiSessions(db: Db, who: Who, cursor?: string): Promise<AiSessionList> {
  await ensureMain(db, who);
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const [at, id] = cursor ? cursor.split('|') : [];
    const rows = await tx
      .select({ s: aiSessions, view: aiSessionViews.view, name: sessionTitle })
      .from(aiSessions)
      .leftJoin(aiSessionViews, eq(aiSessionViews.sessionId, aiSessions.id))
      .where(
        and(
          eq(aiSessions.ownerUserId, who.userId),
          inArray(aiSessions.kind, LISTED),
          eq(aiSessions.status, 'active'),
          isNull(aiSessions.deletedAt),
          inSeenProject,
          at
            ? sql`(${aiSessions.kind} <> 'main' and (${aiSessions.updatedAt}, ${aiSessions.id}) < (${at}::timestamptz, ${id}::uuid))`
            : undefined,
        ),
      )
      .orderBy(
        desc(sql`${aiSessions.kind} = 'main'`),
        desc(aiSessions.updatedAt),
        desc(aiSessions.id),
      )
      .limit(PAGE + 1);
    const items = rows.slice(0, PAGE);
    const last = items.at(-1)?.s;
    const views = await settled(
      tx,
      items.map((x) => x.view as AiSessionView | null),
    );
    const tasks = await taskSummaries(
      tx,
      new Map(items.flatMap((x, i) => (x.s.kind === 'task' ? [[x.s.id, views[i] ?? null]] : []))),
    );
    return {
      items: items.map((x, i) => summary(x.s, views[i], tasks.get(x.s.id), x.name)),
      has_more: rows.length > PAGE,
      next_cursor: rows.length > PAGE && last ? `${last.updatedAt.toISOString()}|${last.id}` : null,
    };
  });
}

/** 要开的话题关于什么、默认叫什么；看不见的不能开 */
async function aboutOf(
  tx: AnyTx,
  who: Who,
  req: CreateAiTopicRequest,
): Promise<{ about: About; title: string | null } | null> {
  if (req.work_item_id) {
    const [t] = await tx
      .select({ title: tickets.title })
      .from(tickets)
      .where(and(eq(tickets.id, req.work_item_id), isNull(tickets.deletedAt)));
    if (!t) throw new NotFoundError();
    return { about: { workItemId: req.work_item_id }, title: t.title };
  }
  if (req.skill_id) {
    const [k] = await tx
      .select({ name: skills.name })
      .from(skills)
      .where(and(eq(skills.id, req.skill_id), isNull(skills.deletedAt)));
    if (!k) throw new NotFoundError();
    return { about: { aboutKind: 'skill', aboutId: req.skill_id }, title: k.name };
  }
  return req.setup
    ? { about: { aboutKind: 'setup', aboutId: who.workspaceId }, title: tr('ai.topic.setup') }
    : null;
}

/** 拿登录钥匙说的话：用钥匙的名字叫，归本人，本人在列表里看得到；和全局 AI 一样只查和分派 */
async function keyTopic(db: Db, who: KeyWho, req: CreateAiTopicRequest): Promise<AiSessionSummary> {
  await spendRoom(db, who, 'session');
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const key = await keyIn(tx, who.key);
    if (!key) throw new ApiFailure(401, 'auth.unauthenticated');
    const row = await newSession(tx, who, {
      kind: 'outside',
      title: key.name,
      accessKeyId: key.id,
      ...(req.show ? { show: req.show } : {}),
    });
    return summary(row, null);
  });
}

/** 开一个话题；关于同一样东西的一个人只有一个，已经有了就回到原来那个 */
export async function openTopic(
  tx: Tx,
  who: Who,
  req: CreateAiTopicRequest,
): Promise<{ row: SessionRow; fresh: boolean }> {
  const of = await aboutOf(tx, who, req);
  if (!of)
    return {
      row: await newSession(tx, who, {
        kind: 'topic',
        title: req.title && maskSecrets(req.title).text,
      }),
      fresh: true,
    };
  const { workItemId, aboutKind, aboutId } = of.about;
  // Skill 和开工向导里的是 about，只在那两处看得到（docs/10 §17.16 第 1 条）
  const kind = aboutKind ? 'about' : 'topic';
  const mine = async () => {
    const [had] = await tx
      .select()
      .from(aiSessions)
      .where(
        and(
          eq(aiSessions.kind, kind),
          eq(aiSessions.ownerUserId, who.userId),
          workItemId
            ? eq(aiSessions.workItemId, workItemId)
            : and(eq(aiSessions.aboutKind, aboutKind!), eq(aiSessions.aboutId, aboutId!)),
          isNull(aiSessions.parentSessionId),
          isNull(aiSessions.deletedAt),
        ),
      );
    return had;
  };
  const had = await mine();
  if (had) return { row: had, fresh: false };
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:ai_about'), hashtext(${who.userId + (workItemId ?? aboutId)}))`,
  );
  const raced = await mine();
  if (raced) return { row: raced, fresh: false };
  const row = await newSession(tx, who, {
    kind,
    title: req.title ?? of.title,
    about: of.about,
  });
  return { row, fresh: true };
}

/** 列表里的一行：刚开的，或者原来就有的那个 */
export const readAiTopic = (db: Db, who: Who, id: string): Promise<AiSessionSummary> =>
  readInWorkspace(db, who, async (r) => {
    const row = await sessionRow(r, who, id);
    return summary(row, (await liveState(r, id)).view, null, await nameOf(r.orm, row));
  });

export async function createAiTopic(
  db: Db,
  who: Who,
  req: CreateAiTopicRequest,
): Promise<AiSessionSummary> {
  if (who.key) return keyTopic(db, { ...who, key: who.key }, req);
  const { row } = await inWorkspace(db, who.userId, who.workspaceId, (tx) =>
    openTopic(tx, who, req),
  );
  return readAiTopic(db, who, row.id);
}

const nameOf = async (tx: AnyTx, row: SessionRow) =>
  row.projectId ? ((await seenProject(tx, row.projectId))?.name ?? null) : row.title;

/**
 * 以本人身份读会话行：别人的会话、团队同事会话（owner_user_id 为空）、已删的、现在看不到的项目里的、钥匙拿来问别的会话的
 * 都当不存在
 */
async function sessionRow(r: Reader, who: Who, sessionId: string): Promise<SessionRow> {
  const [row] = await r.orm
    .select()
    .from(aiSessions)
    .where(
      and(
        eq(aiSessions.id, sessionId),
        eq(aiSessions.ownerUserId, who.userId),
        who.key ? eq(aiSessions.accessKeyId, who.key) : undefined,
        isNull(aiSessions.deletedAt),
        inSeenProject,
      ),
    );
  if (!row) throw new NotFoundError();
  return row;
}

/** 还没轮到的话前面有几个；会话不是本人的、不存在一样查不到 */
export const readAiLine = (db: Db, who: Who, sessionId: string): Promise<AiSessionLine> =>
  readInWorkspace(db, who, async (r) => {
    await sessionRow(r, who, sessionId);
    return { line: await aiLine(r.orm, sessionId) };
  });

/** 回合现状和排队的消息：排队的有两种，还在收件箱里等 worker 取的，和已经交给 AI、它还没读到的 */
export async function liveState(
  r: Reader,
  sessionId: string,
): Promise<
  Pick<AiSessionDetail, 'turn' | 'last_end' | 'queued' | 'approvals'> & {
    view: AiSessionView | null;
  }
> {
  const [v] = await r.orm
    .select({ view: aiSessionViews.view })
    .from(aiSessionViews)
    .where(eq(aiSessionViews.sessionId, sessionId));
  const [view = null] = await settled(r.orm, [(v?.view ?? null) as AiSessionView | null]);
  const handed = (view?.queued ?? []).flatMap((x) => (x.inbox_id ? [x.inbox_id] : []));
  const rows = await r.orm
    .select({
      id: aiInbox.id,
      clientMsgId: aiInbox.clientMsgId,
      kind: aiInbox.kind,
      payload: aiInbox.payload,
      status: aiInbox.status,
    })
    .from(aiInbox)
    .where(
      and(
        eq(aiInbox.sessionId, sessionId),
        inArray(aiInbox.kind, ['message', 'steer', 'withdraw']),
        or(eq(aiInbox.status, 'queued'), handed.length ? inArray(aiInbox.id, handed) : undefined),
      ),
    )
    .orderBy(asc(aiInbox.createdAt), asc(aiInbox.orderNo));
  const byId = new Map(rows.map((x) => [x.id, x]));
  // 点了撤回的，还没轮到处理也不再显示
  const takenBack = new Set(
    rows.flatMap((x) =>
      x.kind === 'withdraw' ? [(x.payload as { client_msg_id?: string }).client_msg_id] : [],
    ),
  );
  const queued = [
    ...handed.flatMap((id) => {
      const x = byId.get(id);
      return x ? [x] : [];
    }),
    ...rows.filter((x) => x.status === 'queued' && x.kind !== 'withdraw'),
  ].flatMap((x) => {
    // 任务单和系统叫它接着做的话不是人说的，不显示，也就没有「撤回」
    const own = x.payload as { brief?: unknown; hidden?: boolean };
    if (takenBack.has(x.clientMsgId) || own.brief || own.hidden) return [];
    const { text, refs } = x.payload as Partial<Ask>;
    return {
      client_msg_id: x.clientMsgId,
      text: text ?? '',
      ...(refs ? { refs } : {}),
      ...(text?.includes(SECRET_MASK) ? { masked: true } : {}),
    };
  });
  return {
    view,
    turn: view?.turn
      ? { id: view.turn.id, state: view.turn.state, asking: view.turn.asking }
      : null,
    last_end: view?.last_end ? { reason: view.last_end.reason } : null,
    queued,
    approvals: view?.approvals ?? [],
  };
}

import { previewDraft } from './layout-service.ts';
export async function readAiSession(
  db: Db,
  who: Who,
  sessionId: string,
  q: { before?: number; limit?: number },
  layouts?: Omit<LayoutContext, 'ws' | 'userId'>,
): Promise<AiSessionDetail> {
  const detail = await readInWorkspace(db, who, async (r) => {
    const row = await sessionRow(r, who, sessionId);
    const t = await transcript(r, {
      workspaceId: who.workspaceId,
      durableSessionId: row.durableSessionId,
      sessionId,
      conversationId: row.conversationId,
      forkedFrom: row.forkedFromEntry,
      before: q.before,
      limit: q.limit ?? 200,
    });
    await fillTaught(r.orm, who.userId, t);
    await fillLookups(r.orm, who.userId, t);
    await fillForms(r.orm, who.userId, t);
    await fillHandoffs(r.orm, who.userId, t);
    await fillUndos(r.orm, t);
    const live = await liveState(r, sessionId);
    const tasks = await taskSummaries(r.orm, new Map([[sessionId, live.view]]));
    return {
      session: summary(row, live.view, tasks.get(sessionId), await nameOf(r.orm, row)),
      turn: live.turn,
      last_end: live.last_end,
      queued: live.queued,
      approvals: live.approvals,
      items: t.items,
      has_more: t.hasMore,
      head_seq: t.headSeq,
      ...(row.accessKeyId ? { done: await doneTurns(r, row) } : {}),
    };
  });
  // 会话持久化不含查询结果，每次读对话按当前权限恢复。
  if (layouts)
    for (const item of detail.items) {
      if (!item.layout_draft) continue;
      try {
        item.layout_draft = await previewDraft(
          { ...layouts, ws: who.workspaceId, userId: who.userId },
          item.layout_draft.draft_id,
        );
      } catch (e) {
        if (!(e instanceof ApiFailure)) throw e;
      }
    }
  return detail;
}

/** 某一条用户的话：在不在这个话题当前看的对话里、它的前一条、原文 */
async function userEntry(r: Reader, who: Who, row: SessionRow, entryId: number) {
  const storage = await readStorage(r, who.workspaceId, row.durableSessionId);
  const page = await storage.scanEntries(
    { conversationId: row.conversationId as never, maxEntryId: entryId as never },
    2,
    undefined,
  );
  const [entry, prev] = page.items;
  const said = entry && Number(entry.id) === entryId ? askOf(entry) : undefined;
  if (!entry || !said) return undefined;
  return {
    entry,
    said,
    prev: prev && Number(prev.id),
    prevConversation: prev && Number(prev.conversationId),
  };
}

const rejected = (clientMsgId: string, reason: AiReceipt['reason']): AiReceipt => ({
  client_msg_id: clientMsgId,
  status: 'rejected',
  reason,
});

/** 拿钥匙的只能说话、喊停和收回；重答、换版本、停下本人别的会话都不行 */
function needKeyCommand(cmd: AiCommand) {
  if (!['send', 'stop', 'stop_and_send', 'withdraw'].includes(cmd.type))
    throw new ApiFailure(403, 'auth.forbidden');
}

/** 拿钥匙说话时能指着的只有一张单和自己传的附件；给别人用的钥匙要勾过「查工单」才能指着单子 */
async function needKeyRefs(r: Reader, keyId: string, cmd: AiCommand) {
  const refs = 'refs' in cmd ? (cmd.refs ?? []) : [];
  if (!refs.length) return;
  const key = await keyIn(r.orm, keyId);
  const reads = key && (key.use !== 'others' || key.allowed?.includes(READ_TICKETS));
  if (refs.some((x) => x.kind !== 'file' && !(x.kind === 'ticket' && reads)))
    throw new ApiFailure(422, 'ai.ref_not_found');
}

/**
 * 上行命令：核对过就在收件箱登记一条，提交后叫醒 worker。同一个客户端编号再来一次得到 duplicate，不再登记。
 * 重答、换版本要先读会话记录：这一轮是不是只读过、前一条是哪条、换到哪个版本，算好放进这一条里。
 */
export async function aiCommand(
  db: Db,
  who: Who,
  cmd: AiCommand,
  waker: AiWaker,
  layouts?: Omit<LayoutContext, 'ws' | 'userId'>,
): Promise<AiReceipt> {
  const id = cmd.client_msg_id;
  if (who.key) needKeyCommand(cmd);
  if (cmd.type === 'stop_all') return stopAll(db, who, cmd.client_msg_id, waker);

  const prepared = await readInWorkspace(db, who, async (r) => {
    const row = await sessionRow(r, who, cmd.session_id);
    if (who.key) await needKeyRefs(r, who.key, cmd);
    const [known] = await r.orm
      .select({ id: aiInbox.id })
      .from(aiInbox)
      .where(and(eq(aiInbox.sessionId, row.id), eq(aiInbox.clientMsgId, id)));
    if (known) return { row, duplicate: true as const };
    const live = await liveState(r, row.id);
    const posts: {
      kind: AiInboxKind;
      payload?: Record<string, unknown>;
      expectedTurnId?: number;
      clientMsgId: string;
    }[] = [];
    /** 问的那句话连同核对过的引用；像密码的在这里就遮住，原文不存也不给模型（§16.20.1 第 48 条） */
    const asked = async (c: { text: string; refs?: AiRef[] }) => ({
      text: maskSecrets(c.text).text,
      ...(c.refs
        ? {
            refs: await resolveRefs(
              r.orm,
              who.userId,
              c.refs,
              layouts ? { ...layouts, userId: who.userId, ws: who.workspaceId } : undefined,
            ),
          }
        : {}),
    });
    switch (cmd.type) {
      case 'send': {
        const steer = cmd.mode === 'steer' || (cmd.mode === 'auto' && live.turn !== null);
        posts.push({
          kind: steer ? 'steer' : 'message',
          payload: await asked(cmd),
          expectedTurnId: steer
            ? cmd.mode === 'auto'
              ? live.turn?.id
              : (cmd.expected_turn_id ?? undefined)
            : undefined,
          clientMsgId: id,
        });
        break;
      }
      case 'withdraw':
        posts.push({
          kind: 'withdraw',
          payload: { client_msg_id: cmd.target_client_msg_id },
          clientMsgId: id,
        });
        break;
      case 'stop':
        posts.push({ kind: 'stop', expectedTurnId: cmd.turn_id, clientMsgId: id });
        break;
      case 'stop_and_send':
        // 一次请求：先停，再用这句话开新回合
        posts.push({ kind: 'stop', expectedTurnId: cmd.turn_id, clientMsgId: `${id}#stop` });
        posts.push({ kind: 'message', payload: await asked(cmd), clientMsgId: id });
        break;
      case 'regenerate': {
        if (live.turn) return { row, reject: 'busy' as const };
        const u = await userEntry(r, who, row, cmd.entry_id);
        if (!u) return { row, reject: 'not_found' as const };
        if (
          u.prev === undefined ||
          (row.forkedFromEntry !== null && cmd.entry_id <= row.forkedFromEntry)
        )
          return { row, reject: 'not_read_only' as const };
        const t = await transcript(r, {
          workspaceId: who.workspaceId,
          durableSessionId: row.durableSessionId,
          sessionId: row.id,
          conversationId: row.conversationId,
          forkedFrom: row.forkedFromEntry,
          before: undefined,
          limit: 500,
        });
        const item = t.items.find((x) => x.id === cmd.entry_id);
        if (!item?.read_only) return { row, reject: 'not_read_only' as const };
        posts.push({
          kind: 'regenerate',
          payload: { entry_id: cmd.entry_id, prev: u.prev, ...u.said },
          clientMsgId: id,
        });
        break;
      }
      case 'select_attempt': {
        if (live.turn) return { row, reject: 'busy' as const };
        const u = await userEntry(r, who, row, cmd.entry_id);
        if (!u || u.prev === undefined) return { row, reject: 'not_found' as const };
        const convs = await conversations(r, row.durableSessionId);
        const mine = family(convs, row.id, row.conversationId);
        const list = versionsOf(
          convs,
          mine,
          { id: cmd.entry_id, conversationId: Number(u.entry.conversationId) },
          { id: u.prev, conversationId: u.prevConversation! },
        );
        const version = list[cmd.attempt - 1];
        if (version === undefined) return { row, reject: 'not_found' as const };
        // 这一版里那句话：版本对话自己在前一条之后的第一条
        const from = await firstOwnEntry(r, row.durableSessionId, version, u.prev);
        posts.push({
          kind: 'select',
          payload: { conversation_id: latestWithin(convs, mine, version, from) },
          clientMsgId: id,
        });
        break;
      }
    }
    return { row, posts };
  });

  if ('duplicate' in prepared) return { client_msg_id: id, status: 'duplicate', reason: null };
  if ('reject' in prepared) return rejected(id, prepared.reject ?? null);
  const fresh = await inWorkspace(db, who.userId, who.workspaceId, async (tx, ctx) => {
    let any = false;
    // 对任务说了先看计划：这句话还没到 AI 那里就先拦住（docs/10 §17.15 第 10 条）
    const { taskId } = prepared.row;
    if (taskId && 'text' in cmd && wantsPlan(cmd.text)) await planInTask(tx, ctx, taskId);
    if (who.key && prepared.posts.some((p) => p.kind === 'message' || p.kind === 'steer'))
      await spendMessage(tx, who.key);
    for (const p of prepared.posts) {
      const row = await postAiInbox(tx, {
        sessionId: prepared.row.id,
        clientMsgId: p.clientMsgId,
        channel: spokenVia(),
        kind: p.kind,
        payload: p.payload,
        expectedTurnId: p.expectedTurnId,
      });
      any ||= row.fresh;
    }
    if (any)
      await tx
        .update(aiSessions)
        .set({ updatedAt: sql`now()` })
        .where(eq(aiSessions.id, prepared.row.id));
    return any;
  });
  if (!fresh) return { client_msg_id: id, status: 'duplicate', reason: null };
  waker.wake(prepared.row.durableSessionId);
  return { client_msg_id: id, status: 'accepted', reason: null };
}

async function firstOwnEntry(
  r: Reader,
  durableSessionId: string,
  conversationId: number,
  after: number,
) {
  const { rows } = await r.client.query<{ id: string }>(
    'select min(id) as id from ai_record_entries where durable_session_id = $1 and conversation_id = $2 and id > $3',
    [durableSessionId, conversationId, after],
  );
  return Number(rows[0]?.id ?? 0);
}

/**
 * 「在电脑上提醒我」（01「确认卡」手机一条）：手机上只能看的卡，给自己的电脑发一条「发到 PC」通知，点开到这个话题。
 * 只有话题主人能发；卡已经答过、过期或作废的不发。
 */
export async function sendAiCardToPc(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  card: { sessionId: string; name: string },
): Promise<void> {
  await notify(tx, ctx, userId, {
    eventType: SEND_TO_PC,
    dedupeKey: `send_to_pc:${crypto.randomUUID()}`,
    refType: 'ai_session',
    refId: card.sessionId,
    title: tr('notify.send_to_pc.ai_card'),
    body: card.name,
    alwaysPush: true,
  });
}

/** 本人还在等着点的确认卡，新的在前；好几件事的一张写全每一件 */
export const waitingCardsOf = (tx: Tx, userId: string) =>
  tx
    .select({
      id: aiApprovals.id,
      sessionId: aiApprovals.sessionId,
      name: sql<string>`coalesce((
        select string_agg(b.system_description, ${tr('ai.routine.sep')}::text order by b.batch_no) from ai_approvals b
         where b.batch_id = ${aiApprovals.id}), ${aiApprovals.systemDescription})`,
    })
    .from(aiApprovals)
    .innerJoin(aiSessions, eq(aiSessions.id, aiApprovals.sessionId))
    .where(
      and(
        eq(aiApprovals.status, 'pending'),
        eq(aiApprovals.batchNo, 0),
        sql`${aiApprovals.expiresAt} > clock_timestamp()`,
        eq(aiSessions.ownerUserId, userId),
        isNull(aiSessions.deletedAt),
        inSeenProject,
      ),
    )
    .orderBy(desc(aiApprovals.createdAt));

/** 全部停止（D7）：我的每个会话里正在跑的回合都停下；任务和定时随 AC6、AC7 加进来 */
/**
 * 答复一张确认卡（§16.10 第 3 条）：PC 和手机同时答也只有第一个合格的算数，算数就叫醒会话。没算数时说为什么、
 * 已有结论是谁给的。`via` 由路由按登录身份定。拿钥匙答的，钥匙要打开过「能用它点确认」，只答它自己对话里的，
 * 不能替本人「以后都允许」，要在本机验证本人的也不行。
 */
export async function decideAiCard(
  db: Db,
  who: Who,
  approvalId: string,
  d: AiApprovalDecision,
  via: SpokenVia,
  waker: AiWaker,
): Promise<AiApprovalOutcome> {
  const out = await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    if (who.key && !(await keyMayAnswer(tx, who.key, approvalId)))
      return { ok: false as const, reason: 'not_allowed' as const };
    return decideAiApproval(tx, {
      approvalId,
      decision: d.decision,
      userId: who.userId,
      via,
      remember: !who.key && d.remember,
      strongAuth: !who.key && d.strong_auth,
      skip: d.skip,
    });
  });
  if (out.ok) {
    waker.wake(out.durableSessionId);
    return { status: 'done', decided_by_name: null, void_reason: null };
  }
  if (out.reason === 'not_allowed' || !out.decidedBy)
    return {
      status: out.reason,
      decided_by_name: null,
      void_reason: out.reason === 'voided' ? (out.voidReason ?? null) : null,
    };
  const [by] = await inWorkspace(db, who.userId, who.workspaceId, (tx) =>
    tx.select({ name: users.displayName }).from(users).where(eq(users.id, out.decidedBy!)),
  );
  return { status: out.reason, decided_by_name: by?.name ?? null, void_reason: null };
}

async function keyMayAnswer(tx: Tx, keyId: string, approvalId: string): Promise<boolean> {
  const [card] = await tx
    .select({ id: aiApprovals.id })
    .from(aiApprovals)
    .innerJoin(aiSessions, eq(aiSessions.id, aiApprovals.sessionId))
    .where(and(eq(aiApprovals.id, approvalId), eq(aiSessions.accessKeyId, keyId)));
  if (!card) throw new NotFoundError();
  return !!(await keyIn(tx, keyId))?.canConfirm;
}

async function stopAll(db: Db, who: Who, id: string, waker: AiWaker): Promise<AiReceipt> {
  const woken = await inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const running = await tx
      .select({ s: aiSessions, view: aiSessionViews.view })
      .from(aiSessions)
      .innerJoin(aiSessionViews, eq(aiSessionViews.sessionId, aiSessions.id))
      .where(
        and(
          eq(aiSessions.ownerUserId, who.userId),
          isNull(aiSessions.deletedAt),
          sql`${aiSessionViews.view} -> 'turn' <> 'null'::jsonb`,
        ),
      );
    const out: string[] = [];
    for (const { s, view } of running) {
      const turn = (view as AiSessionView).turn;
      if (!turn) continue;
      await postAiInbox(tx, {
        sessionId: s.id,
        clientMsgId: `${id}#${s.id}`,
        kind: 'stop',
        expectedTurnId: turn.id,
      });
      out.push(s.durableSessionId);
    }
    return out;
  });
  for (const d of woken) waker.wake(d);
  return { client_msg_id: id, status: 'accepted', reason: null };
}

/** 回执（§16.9 GET /inbox/{client_msg_id}）：处理完以后能看到是转成了新消息还是被退回 */
export async function aiReceipt(
  db: Db,
  who: Who,
  sessionId: string,
  clientMsgId: string,
): Promise<AiReceipt> {
  return readInWorkspace(db, who, async (r) => {
    await sessionRow(r, who, sessionId);
    const [x] = await r.orm
      .select({ status: aiInbox.status, reason: aiInbox.rejectReason })
      .from(aiInbox)
      .where(and(eq(aiInbox.sessionId, sessionId), eq(aiInbox.clientMsgId, clientMsgId)));
    if (!x) throw new NotFoundError();
    const status =
      x.status === 'rejected' || x.status === 'withdrawn'
        ? 'rejected'
        : x.status === 'converted'
          ? 'converted'
          : 'accepted';
    return {
      client_msg_id: clientMsgId,
      status,
      reason: x.status === 'withdrawn' ? 'withdrawn' : (x.reason as AiReceipt['reason']),
    };
  });
}

type ConstraintRow = typeof constraints.$inferSelect;
const constraintDto = (c: ConstraintRow): AiConstraint => ({
  id: c.id,
  scope: c.scope as AiConstraint['scope'],
  session_id: c.sessionId,
  text: c.text,
  source_session_id: c.sourceSessionId,
  source_entry_id: Number(c.sourceEntryId),
  expires_at: c.expiresAt?.toISOString() ?? null,
  created_at: c.createdAt.toISOString(),
});

/**
 * 这个话题回答时会带上的要求（§16.2 D12）：所有对话的，加上只这个话题的；过期的不算。不给话题就列我所有的
 * （记忆与规则页，AC7c），带上「只在这个话题」的话题标题。
 */
export async function listAiConstraints(
  db: Db,
  who: Who,
  sessionId?: string,
): Promise<AiConstraintList> {
  return readInWorkspace(db, who, async (r) => {
    if (sessionId) await sessionRow(r, who, sessionId);
    const rows = await r.orm
      .select({ c: constraints, title: sessionTitle })
      .from(constraints)
      .leftJoin(aiSessions, eq(aiSessions.id, constraints.sessionId))
      .where(
        and(
          eq(constraints.ownerUserId, who.userId),
          isNull(constraints.deletedAt),
          or(isNull(constraints.expiresAt), gt(constraints.expiresAt, new Date())),
          sessionId
            ? or(eq(constraints.scope, 'user'), eq(constraints.sessionId, sessionId))
            : undefined,
        ),
      )
      .orderBy(asc(constraints.createdAt));
    return {
      items: rows.map((x) => ({
        ...constraintDto(x.c),
        ...(sessionId ? {} : { session_title: x.title }),
      })),
      next_cursor: null,
      has_more: false,
    };
  });
}

/** 本人还有效的要求，新的在前 */
export const constraintsOf = (tx: Tx, userId: string) =>
  tx
    .select()
    .from(constraints)
    .where(
      and(
        eq(constraints.ownerUserId, userId),
        isNull(constraints.deletedAt),
        or(isNull(constraints.expiresAt), gt(constraints.expiresAt, new Date())),
      ),
    )
    .orderBy(desc(constraints.createdAt));

export function readAiConstraint(db: Db, who: Who, id: string): Promise<AiConstraint> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => {
    const [c] = await tx.select().from(constraints).where(myConstraint(who.userId, id));
    if (!c) throw new ApiFailure(404, 'constraint.not_found');
    return constraintDto(c);
  });
}

/** 他在这个话题里说过的那句话；不是他说的为空 */
export const wordsAt = (db: Db, who: Who, sessionId: string, entryId: number) =>
  readInWorkspace(db, who, async (r) => {
    const row = await sessionRow(r, who, sessionId);
    return (await userEntry(r, who, row, entryId))?.said.text;
  });

/**
 * 要记的那一段（D12）：只收用户自己说过的话，原样存；只记一段时，那一段必须原样出自那句话，不让改写成用户没说过
 * 的意思
 */
export function ruleWords(said: string | undefined, part: string | undefined): string {
  const text = (part ?? said ?? '').trim();
  if (!said || !text || !said.includes(text)) throw new ApiFailure(422, 'ai.not_your_words');
  if (text.includes(SECRET_MASK) || maskSecrets(text).lines.length)
    throw new ApiFailure(422, 'lesson.text_invalid', { reason: 'secret' });
  return text;
}

export async function addConstraint(
  tx: Tx,
  who: Who,
  c: {
    text: string;
    scope: AiConstraint['scope'];
    sessionId: string;
    entryId: number;
    expiresAt: Date | null;
  },
): Promise<string> {
  const [row] = await tx
    .insert(constraints)
    .values({
      workspaceId: who.workspaceId,
      ownerUserId: who.userId,
      scope: c.scope,
      sessionId: c.scope === 'session' ? c.sessionId : null,
      text: c.text,
      sourceSessionId: c.sessionId,
      sourceEntryId: c.entryId,
      confirmedBy: who.userId,
      expiresAt: c.expiresAt,
    })
    .returning({ id: constraints.id });
  return row!.id;
}

const myConstraint = (userId: string, id: string) =>
  and(eq(constraints.id, id), eq(constraints.ownerUserId, userId), isNull(constraints.deletedAt));

/** 改作用范围或有效期，没说的不动；改成「只这个话题」时指回说这句话的话题 */
export async function updateConstraint(
  tx: Tx,
  c: ConstraintRow,
  patch: { scope?: AiConstraint['scope'] | undefined; expiresAt?: Date | null | undefined },
): Promise<void> {
  const scope = patch.scope ?? c.scope;
  await tx
    .update(constraints)
    .set({
      scope,
      sessionId: scope === 'session' ? (c.sessionId ?? c.sourceSessionId) : null,
      ...(patch.expiresAt === undefined ? {} : { expiresAt: patch.expiresAt }),
      updatedAt: new Date(),
    })
    .where(eq(constraints.id, c.id));
}

/** 不要了：之后的回答不再带上 */
export const deleteConstraint = (tx: Tx, c: Pick<ConstraintRow, 'id'>) =>
  tx.update(constraints).set({ deletedAt: new Date() }).where(eq(constraints.id, c.id));
