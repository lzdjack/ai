// 全队共用的经验（docs/10 §6.2、06 §16.20.1）：教一次、改、删、点头，把 AI 替本人记的交给全队。谁能点头看管不管得了那个
// 地方，在 service 里判断；没有权限的也能提，等能点头的人。
import {
  LESSON_MATCH_MAX,
  LESSON_MATCH_MIN,
  LESSON_TEXT_MAX,
  ShareMemoriesRequest,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { aiSessions, projects } from '../../db/schema/index.ts';
import type { Lesson } from '../../repo/lessons-repo.ts';
import { memoriesOf } from '../../service/ai-memory-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import {
  approveLesson,
  deleteLesson,
  lessonApproved,
  lessonEdited,
  lessonSeen,
  mayDecideLesson,
  mayEditLesson,
  rejectLesson,
  shareMemories,
  updateLesson,
  useOldAgain,
} from '../../service/lesson-service.ts';
import { namedIn } from '../../service/named.ts';
import { settleLessonNotices } from '../../service/notify-service.ts';
import { undoWrites } from '../../service/oplog-service.ts';
import { ticketName } from '../../service/ticket-action.ts';
import {
  taughtView,
  teachTx,
  untaughtTicket,
  type TaughtRecord,
} from '../../service/teach-service.ts';
import { defineAction, refusalFrom, type SpokenTurn } from '../define.ts';
import { ItemRef, otherTicket } from '../item/ticket.ts';
import { beforeAfter, ID, Rev, row, said, undoOf } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { closed, LESSON, mine } from './targets.ts';

const NAME_MAX = 120;
const TEXT_MAX = 2000;
const TextIn = (description: string) =>
  Type.String({ maxLength: TEXT_MAX, description: `${description}，最多 ${LESSON_TEXT_MAX} 个字` });
const MatchIn = (description: string) =>
  Type.String({ minLength: 1, maxLength: LESSON_MATCH_MAX, description });
const Uuid = Type.String({ format: 'uuid' });

/** 没成的原因带上细处，好让 AI 换个写法再来 */
const explained = (e: ApiFailure) => {
  const data = (e.data ?? {}) as { problems?: string[] };
  return data.problems || !e.data
    ? e
    : new ApiFailure(e.status, e.code, { ...data, problems: [JSON.stringify(data)] });
};
const problemOf = (e: ApiFailure) => ({
  code: e.code,
  about: (explained(e).data as { problems?: string[] } | undefined)?.problems ?? [],
});

/** 话题挂着的那张单 */
async function topicTicket(tx: Tx, spoken: SpokenTurn | null) {
  if (!spoken) return null;
  const [s] = await tx
    .select({ id: aiSessions.workItemId })
    .from(aiSessions)
    .where(eq(aiSessions.id, spoken.sessionId));
  return s?.id ?? null;
}

export const teach = defineAction({
  ...mine,
  id: 'colleague.teach',
  at_hand: 'teach',
  description: `照人刚纠正的去做，再替全队记下来。人纠正你，或者说「以后都这样」「记住」，这一回合就要办，用这个或者别的工具，不要只答应。
ticket：把一张单换到它的代码在的地方。
lesson：写下一句以后都照做的话。说代码在哪的，to 写 triage，带上 project 和 match（match 是单子里、或者人刚说的话里，能认出这类单的那几个字，一字不差照抄，句子由系统写）；别的分单规矩 to 写 triage，不带 match；一个地方的代码怎么写，to 写 project；全队都要知道的，to 写 team。换掉以前哪一句，replaces 照抄那一句。只写人说过的，不写密码和密钥。
人说了以后都这样，才写 lesson；没说就只给 ticket，只改这一张，卡上有「以后都这样」给他点。说的是你刚换过的那张单，lesson 也要带上那张单，它不会再动。
看不出人为什么要改，先照做，再顺口问一次原因；不答就只改这一张，不要猜。
马上生效，回答下面的卡能撤销，不要先问要不要做。结果里 lesson.state：active 全队已经能用；known 以前就记着；pending 要等 deciders 里的人点头（这个人的 AI 现在就会用），告诉他等谁；unsaid 没听出是他本人说的，还没用，放在「AI 记住的」最前面等人点头，照实告诉他。problems 是没做成的，说清楚哪一项没成。`,
  use_when:
    '人纠正你一件和代码、团队、单子该去哪有关的事，说这张单该去别处，或者说以后都这样。拿不准是他自己的还是团队的，当团队的。',
  not_for:
    '只和他本人有关的习惯（用 remember；他说只给自己用，也用它）；在 Skill 的话题里改整套做法（用 suggest_skill）；改、删一条已经记着的。',
  examples: [
    {
      say: '以后导出的文件名都要带日期，记住',
      args: { lesson: { to: 'team', text: '导出的文件名要带日期' } },
    },
    { say: '这张 M-12 应该是运营后台的', args: { ticket: { ref: 'M-12', project: '运营后台' } } },
    {
      say: 'M-8 的代码在会员中心，以后提到「提交按钮」的都去那',
      args: {
        ticket: { ref: 'M-8', project: '会员中心' },
        lesson: {
          to: 'triage',
          project: '会员中心',
          match: '提交按钮',
        },
      },
    },
  ],
  input: Type.Object(
    {
      ticket: Type.Optional(
        Type.Object(
          {
            ref: ItemRef,
            project: Type.String({
              minLength: 1,
              maxLength: NAME_MAX,
              description: '它的代码在哪个地方，用名字',
            }),
          },
          closed,
        ),
      ),
      lesson: Type.Optional(
        Type.Object(
          {
            to: Type.Enum(['project', 'team', 'triage']),
            project: Type.Optional(Type.String({ minLength: 1, maxLength: NAME_MAX })),
            text: Type.Optional(TextIn('那句话；写了 match 的不用写')),
            match: Type.Optional(MatchIn(`照抄的那几个字，至少 ${LESSON_MATCH_MIN} 个字`)),
            replaces: Type.Optional(
              Type.String({
                minLength: 1,
                maxLength: TEXT_MAX,
                description: '换掉以前的哪一句，照抄',
              }),
            ),
          },
          closed,
        ),
      ),
      about: Type.Optional(Uuid),
      source: Type.Optional(Type.Literal('review')),
      replaces_id: Type.Optional(Type.Union([Uuid, Type.Null()])),
    },
    closed,
  ),
  // 页面上：说的是哪张单，打回时勾了「以后都这样」，换掉哪一条（null 是两条都留）
  page_only: ['about', 'source', 'replaces_id'],
  level: 'undoable',
  no_rev: 'new',
  // 认不定是他说的：记一句的只算提交，不惊动人；只换单子的先问
  unsaid: (a) => (a.lesson ? 'submit' : undefined),
  on: SPACE,
  ref: null,
  check: (tx, _userId, _w, a) =>
    refusalFrom(async () => {
      if (!a) return;
      if (!a.ticket && !a.lesson) throw new ApiFailure(400, 'teach.empty');
      if (a.ticket) await otherTicket(tx, a.ticket.ref);
      if (a.about) await otherTicket(tx, a.about);
    }),
  async run(tx, ctx, userId, _w, a, { spoken }) {
    const t = a.ticket && (await otherTicket(tx, a.ticket.ref));
    const sure = !spoken || spoken.sure;
    // 没说过「以后都这样」：这一句不记，单子也先不动，让 AI 只改这一张再来
    if (!sure && t && !spoken?.outside)
      throw new ApiFailure(409, 'teach.not_said', {
        problems: [
          'Call teach again with ticket alone, so only this one changes; the card offers "always".',
        ],
      });
    const { lesson: l } = a;
    const done = await teachTx(tx, ctx, userId, {
      ...(t && sure ? { ticket: { id: t.id, project: a.ticket!.project } } : {}),
      ...(l
        ? {
            lesson: {
              ...l,
              text: l.text ?? '',
              ...(a.source ? { source: a.source } : {}),
              ...('replaces_id' in a ? { replaces_id: a.replaces_id } : {}),
            },
          }
        : {}),
      aboutTicketId: t?.id ?? a.about ?? (await topicTicket(tx, spoken)),
      spoken,
    });
    // 一项都没做成：和没做一样，说第一个原因
    if (done.failures.length && !done.lesson && !done.ticketId) throw explained(done.failures[0]!);
    const view = await taughtView(tx, userId, done.record);
    return {
      ...(done.record.ticket || done.record.lesson ? { taught: done.record } : {}),
      ...(t
        ? {
            ticket: {
              no: ticketName(t),
              id: done.ticketId,
              state: view.ticket?.state ?? (done.already ? 'already_there' : 'not_moved'),
              place: view.ticket?.to?.name ?? null,
            },
          }
        : {}),
      ...(done.lesson
        ? {
            lesson: {
              ...done.lesson,
              state: view.lesson?.known ? 'known' : view.lesson?.state,
            },
          }
        : {}),
      ...(done.failures.length ? { problems: done.failures.map(problemOf) } : {}),
    };
  },
  async undo(tx, ctx, run) {
    const { ticket, lesson } = (run.result.taught ?? {}) as TaughtRecord;
    const wrote = lesson && 'id' in lesson && !lesson.known ? lesson.id : null;
    const moved = ticket && 'from' in ticket ? ticket : null;
    if (!wrote && !moved) throw new ApiFailure(409, 'action.cannot_undo');
    if (wrote) {
      const l = await lessonSeen(tx, ctx.actorUserId!, wrote);
      await undoWrites(tx, ctx, run, ['shared_lessons']);
      await useOldAgain(tx, ctx, l);
      await settleLessonNotices(tx, ctx, wrote);
    }
    if (moved) await untaughtTicket(tx, ctx, ctx.actorUserId!, moved);
  },
  card: async (_tx, _userId, _w, { ticket, lesson }) => ({
    text: [
      ticket && tr('teach.do.ticket', { ticket: ticket.ref, place: ticket.project }),
      lesson &&
        tr(lesson.match ? 'teach.do.place' : 'teach.do.lesson', {
          text: lesson.text ?? '',
          match: lesson.match ?? '',
          place: lesson.project ?? ticket?.project ?? '',
        }),
    ]
      .filter(Boolean)
      .join('\n'),
    fields: [],
  }),
});

const Which = said('哪一条，用它里面的几个字；说代码在哪的，用引号里那几个字');
const one = { ...mine, on: LESSON, ref: 'lesson' } as const;

/** 用在哪：分单时、修一个地方时、全队 */
async function whereOf(tx: Tx, l: Pick<Lesson, 'usedFor' | 'projectId'>) {
  if (l.usedFor === 'triage') return tr('remembered.scope.triage');
  if (!l.projectId) return tr('remembered.scope.team');
  const [p] = await tx
    .select({ name: projects.name })
    .from(projects)
    .where(eq(projects.id, l.projectId));
  return tr('remembered.scope.place', { place: p?.name ?? '' });
}
const about = async (tx: Tx, l: Lesson) => [
  row('lesson', l.text),
  row('used_for', await whereOf(tx, l)),
];

export const editLesson = defineAction({
  ...one,
  id: 'colleague.edit_lesson',
  description:
    '改全队共用的一条经验，改完马上用新的。说代码在哪的那种（提到「…」的单，代码在…）只能换引号里那几个字，写 match；别的写 text，是改完以后的整句话。',
  use_when: '人说团队记着的某句话不对、要换个说法，或者认单子的那几个字要改。',
  not_for: '改只有本人看得到的记忆；教一句新的；同意一条等点头的；改 Skill。',
  examples: [
    {
      say: '团队记的「导出走异步任务」改成「超过一千行的导出走异步任务」',
      args: { lesson: '导出走异步任务', text: '超过一千行的导出走异步任务' },
    },
    {
      say: '提到「优惠券」去会员中心的那条，改成认「优惠券过期」',
      args: { lesson: '优惠券', match: '优惠券过期' },
    },
  ],
  input: Type.Object(
    {
      lesson: Which,
      text: Type.Optional(TextIn('改完以后的整句话')),
      match: Type.Optional(MatchIn('引号里那几个字改成什么')),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  level: 'undoable',
  check: (tx, userId, l, a) =>
    refusalFrom(async () => {
      await mayEditLesson(tx, userId, l, a ?? {});
      if (a) await lessonEdited(tx, l, a).catch(rethrown);
    }),
  async run(tx, ctx, _userId, l, { text, match }) {
    return { lesson: await updateLesson(tx, ctx, l, { text, match }) };
  },
  undo: undoOf('shared_lessons'),
  card: async (tx, _userId, l, a) => ({
    text: tr('ai.card.edit_lesson'),
    fields: beforeAfter(l.text, (await lessonEdited(tx, l, a)).text),
  }),
});
function rethrown(e: unknown): never {
  throw e instanceof ApiFailure ? explained(e) : e;
}

export const dropLesson = defineAction({
  ...one,
  id: 'colleague.delete_lesson',
  fix: 'again',
  description: '删掉全队共用的一条经验，全队以后都不用它。下一张单起不再带上，正在修的不受影响。',
  use_when: '人说团队记着的某句话不要了、过时了。',
  not_for: '忘掉只有本人看得到的记忆；只改几个字；不同意一条等点头的。',
  examples: [
    { say: '团队记的「导出走异步任务」过时了，删掉', args: { lesson: '导出走异步任务' } },
    { say: '提到「优惠券」去会员中心的那条不要了', args: { lesson: '优惠券' } },
  ],
  input: Type.Object({ lesson: Which, rev: Rev, undo: Type.Optional(Type.Boolean()) }, closed),
  // 页面上：undo 是刚教的撤销掉，它换掉的那条接着用
  page_only: ['rev', 'undo'],
  level: 'confirm',
  check: (tx, userId, l, a) => refusalFrom(() => mayEditLesson(tx, userId, l, a ?? {})),
  async run(tx, ctx, _userId, l, { undo }) {
    await deleteLesson(tx, ctx, l, undo);
    return { text: l.text };
  },
  card: async (tx, _userId, l) => ({
    text: tr('ai.card.delete_lesson'),
    fields: await about(tx, l),
  }),
});

export const agreeLesson = defineAction({
  ...one,
  id: 'colleague.approve_lesson',
  fix: 'remove',
  description:
    '同意一条等点头的经验，全队马上能用；同意的时候可以顺便改字。它说要换掉旧的一句，那句就停用。',
  use_when: '人看了别人教的、或者 AI 从打回里总结的一条等点头的经验，说对、同意、可以用。',
  not_for: '确认只有本人看得到的记忆；教一句新的；改一条已经在用的。',
  examples: [
    { say: '「发版前要跑回归」那条同意，全队用吧', args: { lesson: '发版前要跑回归' } },
    {
      say: '「排班表按周分表」可以，不过改成「排班表按月分表」',
      args: { lesson: '排班表按周分表', text: '排班表按月分表' },
    },
  ],
  input: Type.Object(
    {
      lesson: Which,
      text: Type.Optional(TextIn('同意时改成的整句话；人没改就不写')),
      rev: Rev,
      replaces_id: Type.Optional(Type.Union([Uuid, Type.Null()])),
    },
    closed,
  ),
  page_only: ['rev', 'replaces_id'],
  level: 'confirm',
  check: (tx, userId, l, a) =>
    refusalFrom(async () => {
      await mayDecideLesson(tx, userId, l, a ?? {});
      if (a) await lessonApproved(tx, userId, l, a).catch(rethrown);
    }),
  async run(tx, ctx, userId, l, { text, replaces_id }) {
    return {
      lesson: await approveLesson(tx, ctx, userId, l, {
        ...(text === undefined ? {} : { text }),
        ...(replaces_id === undefined ? {} : { replaces_id }),
      }),
    };
  },
  async card(tx, userId, l, a) {
    const { text, old } = await lessonApproved(tx, userId, l, a);
    return {
      text: tr('ai.card.approve_lesson'),
      fields: [...(await about(tx, { ...l, text })), ...(old ? [row('replaces', old.text)] : [])],
    };
  },
});

export const refuseLesson = defineAction({
  ...one,
  id: 'colleague.reject_lesson',
  fix: 'again',
  description: '不同意一条等点头的经验，全队不会用它；可以写原因。',
  use_when: '人看了一条等点头的经验，说不对、不要用。',
  not_for: '删掉已经在用的经验；不要只有本人看得到的记忆；打回修好的单。',
  examples: [
    {
      say: '「排班表按周分表」这条不对，别用，表早就合并了',
      args: { lesson: '排班表按周分表', reason: '表早就合并了' },
    },
    { say: '等点头的「发版前要跑回归」不同意', args: { lesson: '发版前要跑回归' } },
  ],
  input: Type.Object(
    {
      lesson: Which,
      reason: Type.Optional(
        Type.Union([Type.String({ maxLength: 200 }), Type.Null()], {
          description: '为什么，用人说的话；没说就不写',
        }),
      ),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  level: 'confirm',
  check: (tx, userId, l, a) => refusalFrom(() => mayDecideLesson(tx, userId, l, a ?? {})),
  async run(tx, ctx, userId, l, { reason }) {
    return { lesson: await rejectLesson(tx, ctx, userId, l, reason) };
  },
  card: async (tx, _userId, l, { reason }) => ({
    text: tr('ai.card.reject_lesson'),
    fields: [...(await about(tx, l)), ...(reason ? [row('reason', reason)] : [])],
  }),
});

/** AI 替本人记下、全队也用得上、还没交出去的那几条 */
const offered = async (tx: Tx, userId: string) =>
  (await memoriesOf(tx, userId)).filter(
    (m) => m.status === 'active' && m.share === 'suggested' && !m.lessonId,
  );
type Shares = { memory: string; text?: string }[];
/** 说的是哪几条；页面给编号，已经不在的由 service 逐条说原因 */
async function picked(tx: Tx, userId: string, items: Shares) {
  const all = await offered(tx, userId);
  return items.map((x) => {
    const id = ID.test(x.memory)
      ? x.memory.toLowerCase()
      : namedIn(
          all.map((m) => ({ id: m.id, name: m.text })),
          x.memory,
          'memory.named',
        ).id;
    const m = all.find((y) => y.id === id);
    return { id, text: x.text, was: m?.text ?? '' };
  });
}

export const shareAll = defineAction({
  ...mine,
  id: 'colleague.share_memories',
  fix: 'remove',
  description:
    '把你干活时替这个人记下、全队也用得上的几条交给全队。他能点头的马上全队生效，管不了的等能点头的人。结果里一条一条写着：active 已经生效，pending 等 deciders 里的人点头，refused 没成和原因。',
  use_when: '你问过要不要告诉全队，或者人说把记的某几条告诉全队、让大家都用。',
  not_for: '人刚说的一句新的规矩（用 teach）；只和他本人有关的记忆；同意别人教的。',
  examples: [
    {
      say: '「导出走异步任务」和「测试环境周三重置」告诉全队吧',
      args: { items: [{ memory: '导出走异步任务' }, { memory: '测试环境周三重置' }] },
    },
    {
      say: '「导出走异步任务」交给全队，写成「导出一律走异步任务」',
      args: { items: [{ memory: '导出走异步任务', text: '导出一律走异步任务' }] },
    },
  ],
  input: Type.Object(
    {
      items: Type.Array(
        Type.Object(
          {
            memory: said('哪一条，用它里面的几个字'),
            text: Type.Optional(TextIn('交出去时改成的整句话；人没改就不写')),
          },
          closed,
        ),
        { maxItems: 100 },
      ),
      revs: Type.Optional(Type.Array(Type.Integer(), { maxItems: 100 })),
      declined: ShareMemoriesRequest.properties.declined,
    },
    closed,
  ),
  // 页面上：每条看到的是第几版，去掉勾选、以后不再问的几条
  page_only: ['revs', 'declined'],
  level: 'confirm',
  on: SPACE,
  ref: null,
  check: (tx, userId, _w, a) => refusalFrom(async () => a && picked(tx, userId, a.items)),
  async run(tx, ctx, userId, _w, { items, revs, declined }) {
    const all = await picked(tx, userId, items);
    return {
      ...(await shareMemories(tx, ctx, userId, {
        items: all.map((x, i) => ({
          memory_id: x.id,
          ...(revs?.[i] === undefined ? {} : { rev: revs[i] }),
          ...(x.text === undefined ? {} : { text: x.text }),
        })),
        ...(declined ? { declined } : {}),
      })),
    };
  },
  card: async (tx, userId, _w, a) => ({
    text: tr('ai.card.share_memories', { n: a.items.length }),
    fields: (await picked(tx, userId, a.items)).map((x) => row('lesson', x.text ?? x.was)),
  }),
});
