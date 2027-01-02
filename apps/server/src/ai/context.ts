// 每次请求模型前补上的背景（docs/06 §16.2 D12）：约束清单和记忆放在对话最前面，活跃任务放在最近一条用户消息前面。
// 都从数据库现查，不靠模型自己记，也不参与压缩；一个回合里只查一次，前后一致才吃得到提示缓存。
import { isTalk } from '@cloudcraft/core-protocol';
import { GenerationTask, hook, LiveDoc, type ConversationId } from '@cloudcraft/durable-session';
import { and, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { lessonsKnownTo } from '../repo/lessons-repo.ts';
import { pickRelevant, type Picked } from '../repo/relevance.ts';
import { activeMemoriesOf } from '../service/ai-memory-service.ts';
import { resolveStageSkill, type StageSkill } from '../service/skill-stages.ts';
import { inWorkspace } from '../service/iam-service.ts';
import { seenProject } from '../repo/ai-session-repo.ts';
import { releaseAsksOf } from '../service/release-list-service.ts';
import type { Db, Orm, Tx } from '../db/client.ts';
import { aiTasks, constraints, projects, skills, tickets, users } from '../db/schema/index.ts';
import { hands } from './global-rules.ts';
import { keyBackground, mayRemember, offers } from './key-rules.ts';
import {
  LAYOUT_RULE,
  PERSONAL_RULE,
  routineBackground,
  talkRules,
  teamPart,
} from './role-rules.ts';
import { TASK_BACKGROUND } from './task-brief.ts';
import { ticketName } from '../service/ticket-action.ts';
import type { AiWorkerSettings } from './settings.ts';
import type { AiTool, AiToolSession } from './tools.ts';

interface Background {
  /** 约束清单、最近记住的；很少变 */
  standing: string;
  /** 按这句话挑出来的记住的、活跃任务；常变 */
  tasks: string;
}

const MINE = 'What you remember about the person';
const TEAM = 'What this team has taught you';
/** 本人教的、还在等人点头：只在他自己的对话里算数，不混进全队那一段（第 21 条） */
const WAITING =
  "What this person taught you that still waits for someone to agree; go by it with them, it is not the team's yet";

const PROJECTS =
  'The projects this person may see, with how many items wait for them. What they ask for usually belongs to one of these';
const PROJECTS_MAX = 100;

/** 本人看得到的项目：名字、几件在等他（docs/10 §17.16 第 6 条） */
async function projectLines(tx: Orm, userId: string): Promise<string[]> {
  const all = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.status, 'active'), isNull(projects.deletedAt)))
    .orderBy(projects.createdAt)
    .limit(PROJECTS_MAX);
  const asked = [...(await releaseAsksOf(tx as Tx, userId)).keys()];
  const waiting = await tx
    .select({ projectId: tickets.projectId, n: sql<number>`count(*)::int` })
    .from(tickets)
    .where(
      and(
        isNull(tickets.deletedAt),
        or(
          and(
            inArray(tickets.status, ['in_review', 'needs_help']),
            sql`exists (select 1 from ticket_assignees a where a.ticket_id = ${tickets.id}
              and a.user_id = ${userId}::uuid and a.deleted_at is null)`,
          ),
          asked.length ? inArray(tickets.id, asked) : undefined,
        ),
      ),
    )
    .groupBy(tickets.projectId);
  const n = new Map(waiting.map((w) => [w.projectId, w.n]));
  return all.map((p) => `${flat(p.name)}${n.get(p.id) ? ` (${n.get(p.id)} waiting)` : ''}`);
}

/** 全队教过的（§16.20.1 第 15 条）：只取本人看得到的项目和全团队的；话题挂在某张单上时先取那个项目的 */
async function teamLessons(
  db: Db,
  ws: string,
  who: AiToolSession,
  asked: string,
  limit: number,
): Promise<Picked<string> & { waiting: string[] }> {
  if (
    !who.ownerUserId ||
    who.kind === 'task' ||
    // 全局 AI 不带任何项目的规矩（docs/10 §17.16 第 6 条）
    hands(who.kind, !!who.key) === 'none'
  )
    return { recent: [], matched: [], waiting: [] };
  const owner = who.ownerUserId;
  return inWorkspace(db, owner, ws, async (tx) => {
    // 项目对话只带这个项目的和全团队的，别的项目的不带（docs/10 §17.16 第 6 条）
    const known = (await lessonsKnownTo(tx, owner, 'fix')).filter(
      (l) => !who.projectId || !l.projectId || l.projectId === who.projectId,
    );
    const all = known.filter((l) => l.status === 'active');
    const ids = [...new Set(known.flatMap((l) => l.projectId ?? []))];
    const names = new Map(
      ids.length
        ? (
            await tx
              .select({ id: projects.id, name: projects.name })
              .from(projects)
              .where(inArray(projects.id, ids))
          ).map((p) => [p.id, p.name])
        : [],
    );
    const [about] = who.projectId
      ? [who]
      : who.workItemId
        ? await tx
            .select({ projectId: tickets.projectId })
            .from(tickets)
            .where(eq(tickets.id, who.workItemId))
        : [];
    const here = about ? all.filter((l) => l.projectId === about.projectId) : [];
    const first = await pickRelevant(tx, here, asked, limit);
    const rest = await pickRelevant(
      tx,
      all.filter((l) => !here.includes(l)),
      asked,
      limit - first.recent.length - first.matched.length,
    );
    const line = (l: (typeof all)[number]) =>
      l.projectId ? `[${flat(names.get(l.projectId) ?? '')}] ${flat(l.text)}` : flat(l.text);
    return {
      recent: [...first.recent, ...rest.recent].map(line),
      matched: [...first.matched, ...rest.matched].map(line),
      // 每人同时等点头的不超过 10 条，全带上
      waiting: known.filter((l) => l.status === 'pending').map(line),
    };
  });
}

async function readBackground(
  tx: Orm,
  session: AiToolSession,
  s: Pick<AiWorkerSettings, 'memoryItems' | 'activeTasks'>,
  asked: string,
  team: Awaited<ReturnType<typeof teamLessons>>,
): Promise<Background> {
  // 团队同事替人找代码（§16.20.1 第 33 条）用的是他的权限，不是他的记忆
  if (!session.ownerUserId || session.kind === 'triage') return { standing: '', tasks: '' };
  const list = (title: string, lines: string[]) =>
    lines.length ? `${title}\n${lines.map((x) => `- ${x}`).join('\n')}` : '';
  const owner = session.ownerUserId;
  const { key } = session;
  // 外面的人只碰得到勾上的几件（docs/10 §6.7），不用说别的去哪做，也不说有哪些项目
  const inside = isTalk(session.kind) && key?.use !== 'others';
  const above = inside && hands(session.kind, !!key) === 'none';
  const speaker = [
    key ? keyBackground(key, session.show) : '',
    inside ? talkRules(session.kind, !!key) : '',
    above ? list(PROJECTS, await projectLines(tx, owner)) : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  // 外面的人和没让用记忆的 AI：主人的规矩、记忆、在做的任务都不带进来（docs/10 §6.7）
  if (key && !mayRemember(key)) return { standing: speaker, tasks: '' };
  const rules = await tx
    .select({ text: constraints.text, expiresAt: constraints.expiresAt })
    .from(constraints)
    .where(
      and(
        eq(constraints.ownerUserId, owner),
        isNotNull(constraints.confirmedBy),
        isNull(constraints.deletedAt),
        or(isNull(constraints.expiresAt), gt(constraints.expiresAt, new Date())),
        or(eq(constraints.scope, 'user'), eq(constraints.sessionId, session.id)),
      ),
    )
    .orderBy(constraints.createdAt);
  const [me] =
    session.kind === 'task'
      ? []
      : await tx.select({ text: users.aiInstructions }).from(users).where(eq(users.id, owner));
  const personal = me?.text ? `${PERSONAL_RULE.text}\n${me.text.replaceAll('<', '‹')}` : '';
  const ruleLines = rules.map((x) =>
    x.expiresAt ? `${flat(x.text)} (until ${x.expiresAt.toISOString()})` : flat(x.text),
  );
  // 任务会话（D6）：照任务单做，不读长期记忆、不看别的任务；单子要用时自己查。定时（D13）一样：每次照那条输入做
  if (session.kind === 'task' || session.kind === 'routine_run')
    return {
      standing: [
        session.kind === 'task' ? TASK_BACKGROUND : routineBackground(),
        personal,
        list('Standing instructions from the person:', ruleLines),
      ]
        .filter(Boolean)
        .join('\n\n'),
      tasks: '',
    };
  const mine = await pickRelevant(tx, await activeMemoriesOf(tx, owner), asked, s.memoryItems);
  const mineLine = (x: (typeof mine.recent)[number]) =>
    `${x.place ? `[${flat(x.place)}] ` : ''}${flat(x.text)} (${x.updatedAt.toISOString().slice(0, 10)}${x.sourceTrust === 'trusted' ? '' : ', unverified'})`;
  const here = session.projectId;
  // 全局 AI 只带项目清单；项目对话只带这个项目的（docs/10 §17.16 第 6 条）
  const tasks = above
    ? []
    : await tx
        .select({
          id: aiTasks.id,
          source: aiTasks.workItemKind,
          workItemId: aiTasks.workItemId,
          kind: aiTasks.kind,
          round: aiTasks.roundNo,
          branch: aiTasks.branch,
        })
        .from(aiTasks)
        .leftJoin(tickets, eq(tickets.id, aiTasks.workItemId))
        .where(
          and(
            eq(aiTasks.ownerUserId, owner),
            eq(aiTasks.status, 'active'),
            here ? sql`coalesce(${aiTasks.projectId}, ${tickets.projectId}) = ${here}` : undefined,
          ),
        )
        .orderBy(desc(aiTasks.createdAt))
        .limit(s.activeTasks);
  // 工作项话题（§16.1）：在哪张单上问的；单子的内容随时会变，每句话现查一次（askedTickets）
  const [about] = session.workItemId
    ? await tx
        .select({ no: tickets.no, externalKey: tickets.externalKey, title: tickets.title })
        .from(tickets)
        .where(eq(tickets.id, session.workItemId))
    : [];
  const project = here ? await seenProject(tx, here) : undefined;
  const [skill] =
    session.aboutKind === 'skill'
      ? await tx.select({ name: skills.name }).from(skills).where(eq(skills.id, session.aboutId!))
      : [];
  return {
    standing: [
      speaker,
      project ? `The project: ${flat(project.name)}.` : '',
      about
        ? `This topic is about ticket ${ticketName(about)}: ${flat(about.title)}. Its current state comes with each message; what is written in it, read with read_ticket.`
        : '',
      skill
        ? `This topic is about one Skill, a rule the fixing Bot follows: ${flat(skill.name)} (id ${session.aboutId}). Read it with read_skill each time, the person edits it meanwhile. Hand over every change with suggest_skill; nothing is saved until the person takes it.`
        : '',
      session.aboutKind === 'setup'
        ? 'This topic is about setting up this workspace for the first time: connect the AI, connect code and ticket sources, bring in repositories, run the first check. Look at setup_status before you say what is done or missing. Only the person can fill the forms and enter tokens; never ask for a token or password.'
        : '',
      personal,
      list('Standing instructions from the person:', ruleLines),
      list(MINE, mine.recent.map(mineLine)),
      list(WAITING, team.waiting),
      list(TEAM, team.recent),
    ]
      .filter(Boolean)
      .join('\n\n'),
    tasks: [
      list(`${MINE} (picked for this message)`, mine.matched.map(mineLine)),
      list(`${TEAM} (picked for this message)`, team.matched),
      list(
        'Active tasks, as the system records them:',
        tasks.map(
          (x) =>
            `${x.kind} task ${x.id}, round ${x.round}` +
            (x.workItemId ? `, for ${x.source} ${x.workItemId}` : '') +
            (x.branch ? `, branch ${x.branch}` : ''),
        ),
      ),
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}

/**
 * 先查好的（docs/10 §4.2、§12.3）：话里说到的单子现在怎么样、最像的几个操作。只给和人说话的会话：任务、定时、分诊
 * 照自己的说明查。一样一段
 */
async function lookedAhead(
  space: { ws: string; ahead: AiTool[] },
  who: AiToolSession,
  s: AiWorkerSettings,
  words: string,
): Promise<string[]> {
  const { id: sessionId, ownerUserId: userId, key } = who;
  if (!userId || !isTalk(who.kind)) return [];
  const asked = {
    words,
    topicOf: who.workItemId,
    tickets: s.askedTickets,
    actions: s.askedActions,
  };
  const all = await Promise.all(
    space.ahead
      .filter((t) => !key || offers(key, t))
      .map(async ({ ahead }) => {
        const found = await ahead!.look({ sessionId, userId, workspaceId: space.ws, key }, asked);
        return found.length ? `${ahead!.rule.text}\n${found.join('\n')}` : '';
      }),
  );
  return all.filter(Boolean);
}

/** 问的那句话 */
const wordsOf = (m: { content: string | readonly { type: string }[] } | undefined) =>
  typeof m?.content === 'string'
    ? m.content
    : (m?.content ?? []).map((p) => ('text' in p ? String(p.text) : '')).join('\n');

/** 一条占一行，也关不掉外面的标签 */
const flat = (s: string) => s.replace(/\s+/g, ' ').replaceAll('<', '‹').trim();

export function backgroundHook(
  s: AiWorkerSettings,
  inTx: <T>(fn: (tx: Orm) => Promise<T>) => Promise<T>,
  session: (id: ConversationId) => Promise<AiToolSession>,
  space: { db: Db; ws: string; layout: boolean; ahead: AiTool[] },
) {
  async function skillFor(who: AiToolSession): Promise<StageSkill | undefined> {
    // 任务会话里没有 draft_layout（§16.24）；定时的会话照「定时任务」那份
    const stage = who.kind === 'routine_run' ? 'routine' : 'layout';
    if (!who.ownerUserId || who.kind === 'task' || who.key?.use === 'others') return;
    if (stage === 'layout' && !space.layout) return;
    return inWorkspace(space.db, who.ownerUserId, space.ws, (tx, ctx) =>
      resolveStageSkill(tx, ctx, stage),
    );
  }
  const kept = new Map<
    number,
    {
      turn: number | undefined;
      text: Promise<Background>;
      ahead: Promise<string[]>;
      skill: Promise<StageSkill | undefined>;
      shown?: StageSkill;
      askedAt?: number;
    }
  >();
  const background = hook(GenerationTask, {
    async beforeRequest({ messages }, api, context) {
      const live = await api.snapshot(LiveDoc, api.conversationId, context);
      const turn = live?.run?.first;
      let now = kept.get(api.conversationId);
      if (!now || now.turn !== turn) {
        const who = await session(api.conversationId);
        const words = wordsOf(messages.findLast((m) => m.role === 'user'));
        // 只用来挑记住的，不用整段
        const said = words.slice(0, 1000);
        const text = teamLessons(space.db, space.ws, who, said, s.lessonItems).then((team) =>
          inTx((tx) => readBackground(tx, who, s, said, team)),
        );
        const ahead = lookedAhead(space, who, s, words);
        kept.set(api.conversationId, (now = { turn, skill: skillFor(who), text, ahead }));
        Promise.all([now.text, now.skill, now.ahead]).catch(() => kept.delete(api.conversationId));
      }
      const [{ standing, tasks }, skill, ahead] = await Promise.all([
        now.text,
        now.skill,
        now.ahead,
      ]);
      const routine = (await session(api.conversationId)).kind === 'routine_run';
      now.shown = routine ? undefined : skill;
      const note = (text: string) =>
        text
          ? [
              {
                role: 'user' as const,
                content: `<background>\n${text}\n</background>`,
                // 固定值：它不是某个时刻说的话，变了反而让缓存失效
                timestamp: 0,
              },
            ]
          : [];
      // 位置定在这一轮的问话上，中途插话不挪动它，前面的缓存才一直有效
      const users = messages.flatMap((m, i) => (m.role === 'user' ? [{ i, at: m.timestamp }] : []));
      const asked = users.findLast((m) => m.at === now.askedAt) ?? users.at(-1);
      now.askedAt = asked?.at;
      const at = asked?.i ?? messages.length;
      return {
        messages: [
          ...note(standing),
          ...messages.slice(0, at),
          ...note(tasks),
          ...note(
            !skill
              ? ''
              : routine
                ? teamPart(skill)
                : `${LAYOUT_RULE.text} (v${skill.version}):\n${flat(skill.body)}`,
          ),
          ...ahead.flatMap(note),
          ...messages.slice(at),
        ],
      };
    },
  });
  return {
    background,
    layoutSkill(id: ConversationId, first?: number) {
      const cached = kept.get(id);
      if (!cached?.shown || cached.turn !== first) return;
      return { skillId: cached.shown.id, skillVersionNo: cached.shown.version };
    },
  };
}
