// 每次请求模型前补上的背景（docs/06 §16.2 D12）：约束清单和记忆放在对话最前面，活跃任务放在最近一条用户消息前面。
// 都从数据库现查，不靠模型自己记，也不参与压缩；一个回合里只查一次，前后一致才吃得到提示缓存。
import type { AiTaintSource } from '@cloudcraft/core-protocol';
import { GenerationTask, hook, LiveDoc, type ConversationId } from '@cloudcraft/durable-session';
import { and, desc, eq, gt, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import { lessonsKnownTo } from '../repo/lessons-repo.ts';
import { pickRelevant, type Picked } from '../repo/relevance.ts';
import { activeMemoriesOf } from '../service/ai-memory-service.ts';
import { resolveStageSkill, type StageSkill } from '../service/skill-stages.ts';
import { inWorkspace } from '../service/iam-service.ts';
import type { Db, Orm } from '../db/client.ts';
import { aiTasks, constraints, projects, skills, tickets, users } from '../db/schema/index.ts';
import { markTaint } from './guard.ts';
import { keyBackground, mayRemember, offers } from './key-rules.ts';
import {
  AHEAD_RULE,
  LAYOUT_RULE,
  PERSONAL_RULE,
  routineBackground,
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
    ['task', 'routine_run', 'triage'].includes(who.kind) ||
    (who.key && !mayRemember(who.key))
  )
    return { recent: [], matched: [], waiting: [] };
  const owner = who.ownerUserId;
  return inWorkspace(db, owner, ws, async (tx) => {
    const known = await lessonsKnownTo(tx, owner, 'fix');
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
    const [about] = who.workItemId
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
  const speaker = key ? keyBackground(key, session.show) : '';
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
  const tasks = await tx
    .select({
      id: aiTasks.id,
      source: aiTasks.workItemKind,
      workItemId: aiTasks.workItemId,
      kind: aiTasks.kind,
      round: aiTasks.roundNo,
      branch: aiTasks.branch,
    })
    .from(aiTasks)
    .where(and(eq(aiTasks.ownerUserId, owner), eq(aiTasks.status, 'active')))
    .orderBy(desc(aiTasks.createdAt))
    .limit(s.activeTasks);
  // 工作项话题（§16.1）：在哪张单上问的；单子的内容随时会变，每句话现查一次（askedTickets）
  const [about] = session.workItemId
    ? await tx
        .select({ seqNo: tickets.seqNo, externalKey: tickets.externalKey, title: tickets.title })
        .from(tickets)
        .where(eq(tickets.id, session.workItemId))
    : [];
  const [skill] =
    session.aboutKind === 'skill'
      ? await tx.select({ name: skills.name }).from(skills).where(eq(skills.id, session.aboutId!))
      : [];
  return {
    standing: [
      speaker,
      about
        ? `This topic is about ticket ${ticketName(about)}: ${flat(about.title)}. What it looks like now comes with each message.`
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
 * 先查好的单子（docs/10 §4.2）。只给人说话的会话：任务、定时、分诊照自己的说明查。单子里是别人写的话，带进来就和读过
 * 一样，这一回合对外写要问人（§16.11）
 */
async function askedTickets(
  space: { ws: string; ahead: AiTool | undefined },
  who: AiToolSession,
  s: Pick<AiWorkerSettings, 'askedTickets' | 'askedTicketChars'>,
  words: string,
  tainted: (source: AiTaintSource) => Promise<unknown>,
): Promise<string> {
  const { ahead: tool } = space;
  if (!tool?.ahead || !who.ownerUserId || !['main', 'topic'].includes(who.kind)) return '';
  if (who.key && !offers(who.key, tool)) return '';
  const found = await tool.ahead(
    { sessionId: who.id, userId: who.ownerUserId, workspaceId: space.ws, key: who.key },
    { words, topicOf: who.workItemId, tickets: s.askedTickets, chars: s.askedTicketChars },
  );
  if (!found.length) return '';
  if (tool.taints) await tainted(tool.taints);
  return `${AHEAD_RULE.text}\n\n${found.join('\n\n')}`;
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
  space: { db: Db; ws: string; layout: boolean; ahead: AiTool | undefined },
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
      tickets: Promise<string>;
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
        const input = live?.run?.inputs[0];
        const tickets = askedTickets(space, who, s, words, async (source) => {
          if (input !== undefined) await inTx((tx) => markTaint(tx, who.id, input, source));
        });
        kept.set(api.conversationId, (now = { turn, skill: skillFor(who), text, tickets }));
        Promise.all([now.text, now.skill, now.tickets]).catch(() =>
          kept.delete(api.conversationId),
        );
      }
      const [{ standing, tasks }, skill, tickets] = await Promise.all([
        now.text,
        now.skill,
        now.tickets,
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
          ...note(tickets),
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
