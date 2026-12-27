// 全队共用的记住的（docs/06 §16.20.1 第 9～13、16a 条）：谁都能提，能管这个项目（或全团队）的人点头；
// 开轮时挑一份冻结进这一轮，修单中途可以再查。个人的记忆在 ai-memory-service，永远不进修单。
import {
  estimateTokens,
  grants,
  LESSON_ACTIVE_MAX,
  LESSON_PENDING_PER_USER_MAX,
  LESSON_TEXT_MAX,
  maskSecrets,
  SECRET_MASK,
  type ApproveLessonRequest,
  type CreatedLesson,
  LESSON_MATCH_MAX,
  LESSON_MATCH_MIN,
  type CreateLessonRequest,
  type DeleteLessonQuery,
  type LessonRow,
  type LessonSource,
  type LessonUse,
  type LessonVia,
  type RejectLessonRequest,
  type RoundLesson,
  type SharedMemories,
  type ShareMemoriesRequest,
  type UpdateLessonRequest,
} from '@cloudcraft/core-protocol';
import { plain } from '@cloudcraft/ui-spec';
import crypto from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { withAllProjects, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import { memoryItems, projects, sharedLessons, tickets, users } from '../db/schema/index.ts';
import { insertRow, redact, softDelete, updateRow } from '../db/write.ts';
import {
  alreadySaid,
  appendRoundLessons,
  countActive,
  countPendingBy,
  dropShared,
  fixLessonsOf,
  lastEditor,
  lessonById,
  lessonTexts,
  lockLessons,
  placeLessonsOf,
  similarLessons,
  type Lesson,
} from '../repo/lessons-repo.ts';
import { lockOffers, recordAnswer } from '../repo/offers-repo.ts';
import { mostSimilar, pickRelevant } from '../repo/relevance.ts';
import { ApiFailure } from './errors.ts';
import { tr, type Locale } from './i18n.ts';
import { inWorkspace, permissionsOf, projectMembersWith } from './iam-service.ts';
import { notify, settleLessonNotices } from './notify-service.ts';
import { activeMember } from './org-service.ts';
import { canSeeProject } from './ticket-owner.ts';

const PROJECT = 'core:projects:manage';
const TEAM = 'core:workspace:manage';
const permissionOf = (projectId: string | null) => (projectId ? PROJECT : TEAM);

/** 记住的一句话：去掉标签和控制符，1～300 字；像有密码或密钥的、话里已经遮过一段的不收（第 48 条） */
export function lessonText(raw: string, max = LESSON_TEXT_MAX): string {
  const text = plain(raw);
  const reason = !text
    ? 'empty'
    : [...text].length > max
      ? 'too_long'
      : raw.includes(SECRET_MASK) ||
          maskSecrets(raw).lines.length ||
          maskSecrets(text).lines.length ||
          redact(text) !== text
        ? 'secret'
        : null;
  if (reason) throw new ApiFailure(422, 'lesson.text_invalid', { reason, max });
  return text;
}

/** 能不能点头：说的是哪个项目就要能管那个项目，全团队的要能管这个空间 */
export async function canDecide(tx: Tx, userId: string, projectId: string | null) {
  if (projectId && !(await canSeeProject(tx, userId, projectId))) return false;
  return grants(await permissionsOf(tx, userId, projectId ?? undefined), permissionOf(projectId));
}

/** 能点头的人 */
export async function decidersOf(tx: Tx, projectId: string | null) {
  const exact = (u: string) => canDecide(tx, u, projectId);
  return projectMembersWith(tx, permissionOf(projectId), projectId, exact);
}

const HOUR_MS = 3_600_000;

async function askDeciders(tx: Tx, ctx: ActorCtx, l: Lesson): Promise<string[]> {
  const [by] = l.proposedBy
    ? await tx.select({ name: users.displayName }).from(users).where(eq(users.id, l.proposedBy))
    : [];
  const hour = Math.floor(Date.now() / HOUR_MS);
  const deciders = await decidersOf(tx, l.projectId);
  for (const u of deciders) {
    if (u.userId === l.proposedBy) continue;
    await notify(tx, ctx, u.userId, {
      eventType: 'lesson_pending',
      // 同一项目一小时只响一次
      dedupeKey: `lesson_pending:${l.projectId ?? 'team'}:${hour}`,
      refType: 'shared_lesson',
      refId: l.id,
      title: by
        ? tr('notify.lesson_pending.title', { name: by.name })
        : tr('notify.lesson_pending.title_learned'),
      body: l.text,
    });
  }
  return deciders.map((d) => d.name);
}

/**
 * 换掉了别人教的那条，要告诉谁：教它的人还在团队里、还看得到那个地方，而且不是教新的这条的人、也不是点头的人。
 * 结果卡上的「已经告诉」用的也是它（ai-teach 的 told）
 */
export async function tellsReplaced(
  tx: Tx,
  old: Pick<Lesson, 'proposedBy' | 'projectId'>,
  now: Pick<Lesson, 'proposedBy' | 'decidedBy'>,
): Promise<string | null> {
  const to = old.proposedBy;
  if (!to || to === now.proposedBy || to === now.decidedBy || !(await activeMember(tx, to)))
    return null;
  return !old.projectId || (await canSeeProject(tx, to, old.projectId)) ? to : null;
}

/** 新的一条生效，换掉旧的：旧的停用，教它的是别人就告诉他 */
async function swapOut(tx: Tx, ctx: ActorCtx, old: Lesson, now: Lesson) {
  await updateRow(tx, ctx, sharedLessons, old.id, { status: 'disabled' });
  const to = await tellsReplaced(tx, old, now);
  if (!to) return;
  const [by] = now.proposedBy
    ? await tx.select({ name: users.displayName }).from(users).where(eq(users.id, now.proposedBy))
    : [];
  const seen = !now.projectId || (await canSeeProject(tx, to, now.projectId));
  await notify(tx, ctx, to, {
    eventType: 'lesson_replaced',
    dedupeKey: `lesson_replaced:${old.id}:${now.id}`,
    refType: 'shared_lesson',
    refId: now.id,
    title: by
      ? tr('notify.lesson_replaced.title', { name: by.name })
      : tr('notify.lesson_replaced.title_learned'),
    body: seen
      ? tr('notify.lesson_replaced.body', { old: old.text, text: now.text })
      : tr('notify.lesson_replaced.body_old', { old: old.text }),
  });
}

async function rowOf(tx: Tx, l: Lesson): Promise<LessonRow> {
  const old = l.replacesId ? (await lessonTexts(tx, [l.replacesId])).get(l.replacesId) : undefined;
  return {
    id: l.id,
    text: l.text,
    status: l.status as LessonRow['status'],
    used_for: l.usedFor as LessonUse,
    project_id: l.projectId,
    replaces: old === undefined ? null : { id: l.replacesId!, text: old },
    rev: l.rev,
  };
}

/** 看得到、还在列表里的那条；看不到的项目的当作没有 */
async function mustSee(tx: Tx, userId: string, id: string): Promise<Lesson> {
  const l = await lessonById(tx, id);
  if (
    !l ||
    l.status === 'rejected' ||
    l.status === 'disabled' ||
    (l.projectId && !(await canSeeProject(tx, userId, l.projectId)))
  )
    throw new ApiFailure(404, 'lesson.not_found');
  return l;
}

const forbidden = (projectId: string | null) =>
  new ApiFailure(403, 'auth.forbidden', { permission: permissionOf(projectId) });

async function mustDecide(tx: Tx, userId: string, l: Lesson) {
  if (!(await canDecide(tx, userId, l.projectId))) throw forbidden(l.projectId);
}

/** 生效的还放得下一条吗；`replacing` 会被换掉，不占位置 */
async function assertRoom(
  tx: Tx,
  l: { use: LessonUse; projectId: string | null },
  replacing: string | null,
) {
  const max =
    l.use === 'triage'
      ? LESSON_ACTIVE_MAX.triage
      : l.projectId
        ? LESSON_ACTIVE_MAX.project
        : LESSON_ACTIVE_MAX.team;
  // 分单用的全空间一起数，看不到的项目也算
  const n = await withAllProjects(tx, () => countActive(tx, l.use, l.projectId, replacing));
  if (n < max) return;
  const [p] = l.projectId
    ? await tx.select({ name: projects.name }).from(projects).where(eq(projects.id, l.projectId))
    : [];
  throw new ApiFailure(409, 'lesson.active_limit', {
    max,
    place:
      l.use === 'triage' ? tr('remembered.full.triage') : (p?.name ?? tr('remembered.full.team')),
  });
}

/**
 * 换掉哪一条：要在同一范围、同一用途里，还生效着。说的是同一段话的代码在哪时，以前说在别处的也换得掉，
 * 只是得能管那一处
 */
async function replaceable(
  tx: Tx,
  userId: string,
  id: string | null,
  l: { use: LessonUse; projectId: string | null; match: string | null },
): Promise<Lesson | null> {
  if (!id) return null;
  const old = await lessonById(tx, id);
  if (!old || old.status !== 'active' || old.usedFor !== l.use) return null;
  if (old.projectId === l.projectId) return old;
  return l.match && old.match === l.match && (await canDecide(tx, userId, old.projectId))
    ? old
    : null;
}

/** 说的是代码在哪：那段话要逐字出自看得到的那张单，或者这个人刚说的话，句子由系统拼（第 9 条） */
async function placeText(
  tx: Tx,
  req: { match: string; project_id?: string | null; source_ticket_id?: string | null },
  said = '',
): Promise<string> {
  const [t] = req.source_ticket_id
    ? await tx
        .select({ title: tickets.title, body: tickets.body })
        .from(tickets)
        .where(and(eq(tickets.id, req.source_ticket_id), isNull(tickets.deletedAt)))
    : [];
  const [p] = req.project_id
    ? await tx
        .select({ name: projects.name })
        .from(projects)
        .where(and(eq(projects.id, req.project_id), isNull(projects.deletedAt)))
    : [];
  if (!p || !`${t ? `${t.title}\n${t.body}` : ''}\n${said}`.includes(req.match))
    throw new ApiFailure(422, 'lesson.text_invalid', { reason: 'match' });
  return lessonText(tr('remembered.place_text', { match: req.match, place: p.name }));
}

/**
 * 提一条：自己能点头的直接生效，别的等能点头的人。同一范围里很像的一起列出来，没说换哪条就换掉最像的，
 * 生效时旧的停用（第 11、12 条）。
 */
export function createLesson(
  db: Db,
  userId: string,
  ws: string,
  req: CreateLessonRequest,
): Promise<CreatedLesson> {
  return inWorkspace(db, userId, ws, (tx, ctx) => createLessonTx(tx, ctx, userId, req));
}

/** 对话里教的（第 21 条）比页面上写的多知道的 */
export interface TaughtBy {
  /** 同一次调用重来时还是这一条 */
  id: string;
  /** 这一回合人亲口说的话：代码在哪的那段话可以出自这里 */
  said: string;
  /** 认定了是人这一回合亲口说的；认不定的只算提交，点头之前谁都不用（第 24 条） */
  trusted: boolean;
}

/** 在调用方的事务里提一条 */
export async function createLessonTx(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  req: CreateLessonRequest,
  by?: TaughtBy,
): Promise<CreatedLesson> {
  const projectId = req.project_id ?? null;
  const use = req.used_for ?? 'fix';
  const { match } = req;
  // 分单用的只有说代码在哪时才写项目（第 9 条）
  if (use === 'triage' ? (match === undefined) !== (projectId === null) : match !== undefined)
    throw new ApiFailure(422, 'lesson.text_invalid', { reason: 'match' });
  if (projectId && !(await canSeeProject(tx, userId, projectId)))
    throw new ApiFailure(404, 'project.not_found');
  const text =
    match === undefined
      ? lessonText(req.text ?? '')
      : await placeText(tx, { ...req, match }, by?.said);
  if (req.source_ticket_id) {
    const [t] = await tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(and(eq(tickets.id, req.source_ticket_id), isNull(tickets.deletedAt)));
    if (!t) throw new ApiFailure(404, 'ticket.not_found');
  }
  return propose(tx, ctx, userId, {
    id: by?.id,
    text,
    use,
    projectId,
    source: match !== undefined ? 'place' : by ? 'chat' : (req.source ?? 'manual'),
    match: match ?? null,
    sourceTicketId: req.source_ticket_id ?? null,
    replacesId: req.replaces_id,
    trusted: by?.trusted ?? true,
  });
}

/**
 * 人换过地方的当场记（第 37 条）：指的人能管那个项目才记，马上生效；别人指的只算这一张，不产生等人点头的。
 * 那段话在报告里逐字找不到、像有密码、位置满了的不记，换地方照常。以前说这段话在别处的，他能管的一起停用。
 */
export async function learnPlace(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  o: { phrase: string | undefined; report: string; projectId: string; ticketId: string | null },
): Promise<void> {
  const match = o.phrase;
  if (!match || match.trim().length < LESSON_MATCH_MIN || !o.report.includes(match)) return;
  if (!(await canDecide(tx, userId, o.projectId))) return;
  const [p] = await tx
    .select({ name: projects.name })
    .from(projects)
    .where(eq(projects.id, o.projectId));
  try {
    const text = lessonText(tr('remembered.place_text', { match, place: p!.name }));
    await lockLessons(tx, ctx.workspaceId);
    let known = false;
    for (const l of await placeLessonsOf(tx, match))
      if (l.projectId === o.projectId) known = true;
      else if (await canDecide(tx, userId, l.projectId))
        await updateRow(tx, ctx, sharedLessons, l.id, { status: 'disabled' });
    if (known) return;
    await propose(tx, ctx, userId, {
      text,
      use: 'triage',
      projectId: o.projectId,
      source: 'place',
      match,
      sourceTicketId: o.ticketId,
      // 系统拼的句子除了那段话都一样，不能按「很像」换掉别的
      replacesId: null,
    });
  } catch (e) {
    if (
      e instanceof ApiFailure &&
      (e.code === 'lesson.text_invalid' || e.code === 'lesson.active_limit')
    )
      return;
    throw e;
  }
}

async function propose(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  o: {
    id?: string;
    text: string;
    use: LessonUse;
    projectId: string | null;
    source: LessonSource;
    match: string | null;
    sourceTicketId: string | null;
    replacesId: string | null | undefined;
    trusted?: boolean;
  },
): Promise<CreatedLesson> {
  const { trusted = true } = o;
  const now = trusted && (await canDecide(tx, userId, o.projectId));
  await lockLessons(tx, ctx.workspaceId);
  if (!now && (await countPendingBy(tx, userId)) >= LESSON_PENDING_PER_USER_MAX)
    throw new ApiFailure(409, 'lesson.pending_limit', { max: LESSON_PENDING_PER_USER_MAX });
  // 代码在哪的句子除了那段话都一样，不能按「像不像」认：只有说同一段话的才算
  const similar = o.match
    ? (await placeLessonsOf(tx, o.match)).map(({ id, text }) => ({ id, text }))
    : await similarLessons(tx, o);
  const old = await replaceable(
    tx,
    userId,
    o.replacesId === undefined ? (similar[0]?.id ?? null) : o.replacesId,
    o,
  );
  if (now) await assertRoom(tx, o, old?.id ?? null);
  const row = await insertRow(tx, ctx, sharedLessons, {
    ...(o.id ? { id: o.id } : {}),
    text: o.text,
    usedFor: o.use,
    projectId: o.projectId,
    status: now ? 'active' : 'pending',
    proposedBy: userId,
    ...(now ? { decidedBy: userId, decidedAt: new Date() } : {}),
    source: o.source,
    match: o.match,
    sourceTicketId: o.sourceTicketId,
    sourceTrust: trusted ? 'trusted' : 'untrusted',
    replacesId: old?.id ?? null,
  });
  if (now && old) await swapOut(tx, ctx, old, row);
  // 认不定是他说的不去惊动别人，只放在「AI 记住的」最前面
  const deciders = now || !trusted ? [] : await askDeciders(tx, ctx, row);
  return { ...(await rowOf(tx, row)), similar, deciders };
}

/**
 * 从打回里学到的（第 26 条）：没有人亲口教过，一律等能点头的人点头；像有密码的、太长的、已经记着的不提。
 * 说代码在哪的只给那段话，句子由系统拼。
 */
export async function proposeLearned(
  tx: Tx,
  ctx: ActorCtx,
  o: {
    text?: string;
    match?: string;
    use: LessonUse;
    projectId: string | null;
    topic: string;
    ticketIds: string[];
  },
): Promise<void> {
  const match = o.match ?? null;
  if (match && (match.length < LESSON_MATCH_MIN || match.length > LESSON_MATCH_MAX)) return;
  let text;
  try {
    text = match
      ? await placeText(tx, { match, project_id: o.projectId }, match)
      : lessonText(o.text ?? '');
  } catch (e) {
    if (e instanceof ApiFailure && e.code === 'lesson.text_invalid') return;
    throw e;
  }
  await lockLessons(tx, ctx.workspaceId);
  if (await alreadySaid(tx, { text, use: o.use, projectId: o.projectId })) return;
  const [old] = match
    ? await placeLessonsOf(tx, match)
    : await similarLessons(tx, { text, use: o.use, projectId: o.projectId });
  const row = await insertRow(tx, ctx, sharedLessons, {
    text,
    usedFor: o.use,
    projectId: o.projectId,
    status: 'pending',
    source: 'feedback',
    match,
    topic: o.topic,
    ticketIds: o.ticketIds,
    sourceTrust: 'untrusted',
    replacesId: old?.id ?? null,
  });
  await askDeciders(tx, ctx, row);
}

// ---------- 告诉全队（第 20 条） ----------

type Shared = SharedMemories['items'][number];

/**
 * AI 替本人记下的几条交给全队：逐条当他自己教的提（第 11、12 条），一条没成不影响别的。生效的删掉本人那条，等人点头的
 * 等同意了再删；去掉勾选的以后不再问。
 */
export function shareMemories(
  db: Db,
  userId: string,
  ws: string,
  req: ShareMemoriesRequest,
  locale: Locale,
): Promise<SharedMemories> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await lockOffers(tx, ws);
    const mine = and(
      eq(memoryItems.ownerUserId, userId),
      eq(memoryItems.status, 'active'),
      eq(memoryItems.share, 'suggested'),
      isNull(memoryItems.lessonId),
      isNull(memoryItems.deletedAt),
    );
    const bump = { rev: sql`${memoryItems.rev} + 1`, updatedAt: new Date() };
    const share = async (sp: Tx, it: ShareMemoriesRequest['items'][number]): Promise<Shared> => {
      const [m] = await sp
        .select()
        .from(memoryItems)
        .where(and(mine, eq(memoryItems.id, it.memory_id)))
        .for('update');
      if (!m) throw new ApiFailure(404, 'lesson.not_found');
      if (m.rev !== it.rev) throw new ApiFailure(409, 'common.rev_conflict', { rev: m.rev });
      const text = lessonText(it.text ?? m.text);
      const known = await alreadySaid(sp, { text, use: 'fix', projectId: m.projectId });
      const l =
        known ??
        (await createLessonTx(
          sp,
          ctx,
          userId,
          { text, project_id: m.projectId },
          { id: crypto.randomUUID(), said: '', trusted: true },
        ));
      const waits = l.status === 'pending';
      await sp
        .update(memoryItems)
        .set({
          ...bump,
          lessonId: l.id,
          ...(waits ? {} : { status: 'deleted', deletedAt: new Date() }),
        })
        .where(eq(memoryItems.id, m.id));
      const deciders = waits ? (await decidersOf(sp, m.projectId)).map((d) => d.name) : [];
      return { memory_id: m.id, state: waits ? 'pending' : 'active', deciders, refused: null };
    };
    const items: Shared[] = [];
    for (const it of req.items)
      try {
        items.push(await tx.transaction((sp) => share(sp, it)));
      } catch (e) {
        if (!(e instanceof ApiFailure)) throw e;
        const params = e.data as Record<string, string | number> | undefined;
        items.push({
          memory_id: it.memory_id,
          state: 'refused',
          deciders: [],
          refused: { code: e.code, message: tr(`error.${e.code}`, params, locale) },
        });
      }
    const declined = req.declined?.length
      ? await tx
          .update(memoryItems)
          .set({ ...bump, share: 'declined' })
          .where(and(mine, inArray(memoryItems.id, req.declined)))
          .returning({ id: memoryItems.id })
      : [];
    // 一条都没成的不算答过，改好了还能再来
    if (declined.length || items.some((x) => x.state !== 'refused'))
      await recordAnswer(tx, ctx, { kind: 'share', topic: userId, userId, yes: true });
    return { items };
  });
}

/** 两个人同时改：说出是谁刚改的，页面先给看那个人写的 */
async function mustBeCurrent(tx: Tx, l: Lesson, rev: number) {
  if (l.rev !== rev)
    throw new ApiFailure(409, 'common.rev_conflict', {
      rev: l.rev,
      by: await lastEditor(tx, l.id),
    });
}

/**
 * 改字：能点头的人都行，改完马上用新的；提的人在点头之前能改自己的。说代码在哪的句子是系统拼的，只能换那段话，
 * 记着原单的照旧要逐字出自那张单
 */
export function updateLesson(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: UpdateLessonRequest,
): Promise<LessonRow> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const l = await mustSee(tx, userId, id);
    if (!(l.status === 'pending' && l.proposedBy === userId)) await mustDecide(tx, userId, l);
    if (l.match ? req.match === undefined || req.text !== undefined : req.match !== undefined)
      throw new ApiFailure(422, 'lesson.text_invalid', { reason: 'match' });
    await mustBeCurrent(tx, l, req.rev);
    const { match } = req;
    const patch =
      match === undefined
        ? { text: lessonText(req.text ?? '') }
        : {
            match,
            text: await placeText(
              tx,
              { match, project_id: l.projectId, source_ticket_id: l.sourceTicketId },
              // 不是从哪张单来的：这个人现在写的就是他说的
              l.sourceTicketId ? '' : match,
            ),
          };
    return rowOf(tx, await updateRow(tx, ctx, sharedLessons, id, patch, { expectedRev: req.rev }));
  });
}

/**
 * 删：下一张单起不再带上，正在修的不受影响；提的人在点头之前能撤回自己的。undo 是刚教的撤销掉：它生效时换掉的
 * 那条接着用（第 22 条）
 */
export async function deleteLesson(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  { rev, undo }: DeleteLessonQuery,
) {
  await inWorkspace(db, userId, ws, async (tx, ctx) => {
    if (undo) await lockLessons(tx, ctx.workspaceId);
    const l = await mustSee(tx, userId, id);
    if (!(l.status === 'pending' && l.proposedBy === userId)) await mustDecide(tx, userId, l);
    await softDelete(tx, ctx, sharedLessons, id, { expectedRev: rev });
    const old =
      undo && l.status === 'active' && l.replacesId ? await lessonById(tx, l.replacesId) : null;
    if (old?.status === 'disabled') {
      await updateRow(tx, ctx, sharedLessons, old.id, { status: 'active' });
      await settleLessonNotices(tx, ctx, id);
    }
  });
}

/** 等点头的那条：先看权限，再看是不是已经有人处理过、有没有被改过 */
async function mustPending(tx: Tx, ctx: ActorCtx, userId: string, id: string, rev: number) {
  await lockLessons(tx, ctx.workspaceId);
  const l = await lessonById(tx, id);
  if (!l || (l.projectId && !(await canSeeProject(tx, userId, l.projectId))))
    throw new ApiFailure(404, 'lesson.not_found');
  await mustDecide(tx, userId, l);
  if (l.status !== 'pending') throw new ApiFailure(409, 'lesson.not_pending');
  await mustBeCurrent(tx, l, rev);
  return l;
}

export function approveLesson(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: ApproveLessonRequest,
): Promise<LessonRow> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const l = await mustPending(tx, ctx, userId, id, req.rev);
    if (l.match && req.text !== undefined)
      throw new ApiFailure(422, 'lesson.text_invalid', { reason: 'match' });
    const at = { use: l.usedFor as LessonUse, projectId: l.projectId, match: l.match };
    const old = await replaceable(
      tx,
      userId,
      req.replaces_id === undefined ? l.replacesId : req.replaces_id,
      at,
    );
    await assertRoom(tx, at, old?.id ?? null);
    const row = await updateRow(tx, ctx, sharedLessons, id, {
      ...(req.text === undefined ? {} : { text: lessonText(req.text) }),
      status: 'active',
      decidedBy: userId,
      decidedAt: new Date(),
      replacesId: old?.id ?? null,
    });
    if (old) await swapOut(tx, ctx, old, row);
    await dropShared(tx, id);
    return rowOf(tx, row);
  });
}

export function rejectLesson(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: RejectLessonRequest,
): Promise<LessonRow> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await mustPending(tx, ctx, userId, id, req.rev);
    return rowOf(
      tx,
      await updateRow(tx, ctx, sharedLessons, id, {
        status: 'rejected',
        decidedBy: userId,
        decidedAt: new Date(),
        rejectReason: req.reason ? plain(req.reason) || null : null,
      }),
    );
  });
}

/** 恢复一条删掉的：在用的位置已经满了就回到等点头 */
export async function restoredLesson(tx: Tx, l: Lesson) {
  if (l.status !== 'active') return {};
  try {
    await assertRoom(tx, { use: l.usedFor as LessonUse, projectId: l.projectId }, null);
    return {};
  } catch (e) {
    if (e instanceof ApiFailure && e.code === 'lesson.active_limit')
      return { status: 'pending', decidedBy: null, decidedAt: null };
    throw e;
  }
}

// ---------- 修单带上它（第 13、16a 条） ----------

const entry = (l: Lesson, via: LessonVia): RoundLesson => ({
  id: l.id,
  text: l.text,
  scope: l.projectId ? 'project' : 'team',
  via,
});

let budget = 800;

/** 启动时按 CC_AI_ROUND_LESSON_TOKENS 定一次；0 = 开轮时不带 */
export function configureRoundLessons(tokens: number) {
  budget = tokens;
}

/** 开轮时带上的：只看这个项目和这张单，不看修复人是谁；放不下的按 token 预算砍 */
export async function roundLessons(
  tx: Tx,
  projectId: string,
  ticket: { title: string; body: string },
): Promise<RoundLesson[]> {
  if (budget <= 0) return [];
  const all = await fixLessonsOf(tx, projectId);
  if (!all.length) return [];
  const cost = new Map(all.map((l) => [l.id, estimateTokens(l.text)]));
  const total = [...cost.values()].reduce((a, b) => a + b, 0);
  const limit = total <= budget ? all.length : Math.floor((budget * all.length) / total);
  const said = `${ticket.title}\n${ticket.body.slice(0, 500)}`;
  const picked = await pickRelevant(tx, all, said, Math.max(limit, 1));
  let left = budget;
  return [...picked.recent, ...picked.matched].flatMap((l) => {
    const n = cost.get(l.id)!;
    if (n > left) return [];
    left -= n;
    return [entry(l, 'start')];
  });
}

/** 修单中途再查：最像的几条，已经带上的不重复；查到的追加进这一轮的快照（调用方先锁住那一轮） */
export async function moreLessons(
  tx: Tx,
  round: { id: string; projectId: string; lessonsSnapshot: RoundLesson[] },
  query: string,
  limit: number,
  via: Exclude<LessonVia, 'start'>,
): Promise<RoundLesson[]> {
  const had = new Set(round.lessonsSnapshot.map((l) => l.id));
  const rest = (await fixLessonsOf(tx, round.projectId)).filter((l) => !had.has(l.id));
  const found = (await mostSimilar(tx, rest, query, limit)).map((l) => entry(l, via));
  await appendRoundLessons(tx, round.id, found);
  return found;
}
