// 教一次就照做（docs/06 §16.20.1 第 19、21～25 条）：人纠正一句，把这张单换到该去的地方，说了「以后都这样」的再给全队
// 记一句。不出确认卡：先做，结果卡上能撤销、能改。认不定是人这一回合亲口说的，只算提交，等人点头。
import { LESSON_MATCH_MAX, LESSON_MATCH_MIN, LESSON_TEXT_MAX } from '@cloudcraft/core-protocol';
import { obj, oneOf, opt, str } from '@cloudcraft/durable-session';
import { and, eq, inArray } from 'drizzle-orm';
import { aiSessions } from '../db/schema/index.ts';
import type { ApiFailure } from '../service/errors.ts';
import { tr } from '../service/i18n.ts';
import { inRead } from '../service/assistant-tools.ts';
import { NoSuchPlace, taughtView, teachTx } from '../service/teach-service.ts';
import { approvalIdOf } from './approvals.ts';
import { acting, ctxOf, oneTicket, refusing, type WorkToolDeps } from './as-owner.ts';
import { taintOf } from './guard.ts';
import { defineAiTool, type AiTool, type AiToolWho } from './tools.ts';

const NAME_MAX = 120;

/** 只在主对话和话题里教；返回话题挂着哪张单 */
const sessionOf = (d: WorkToolDeps, who: AiToolWho) =>
  inRead(ctxOf(d, who), async (tx) => {
    const [s] = await tx
      .select({ ticketId: aiSessions.workItemId })
      .from(aiSessions)
      .where(and(eq(aiSessions.id, who.sessionId), inArray(aiSessions.kind, ['main', 'topic'])));
    return s ?? null;
  });

/** 拒绝的原因写给模型看；没有这个地方时把他看得到的列出来 */
export const why = (e: ApiFailure) =>
  e instanceof NoSuchPlace
    ? `${e.code} (places this person sees: ${e.seen.slice(0, 20).join(', ') || 'none'})`
    : e.data
      ? `${e.code} ${JSON.stringify(e.data)}`
      : e.code;

const teach = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'teach',
    notInTasks: true,
    version: '1',
    description: `Do what the person just corrected you on, and write it down for the whole team. When the person corrects you, or says "always", "from now on" or "remember", you must handle it in this same turn, with this tool or another; never only promise it. Which one:
- about this person alone (their work, how they like things): remember;
- about the code, the team, or where tickets belong: this tool; when unsure, treat it as the team's;
- a whole way of working, in a topic about a Skill: suggest_skill.
ticket moves one ticket to where its code is. lesson writes one sentence down for good: to "triage" with project and match when it says where the code is (match is the few words in the ticket or in what the person said that tell such tickets apart, copied exactly; the system writes the sentence), "triage" without match for other rules of sorting tickets, "project" for one place's code, "team" for everyone. The words are looked for in the ticket you give and in what the person just said, so when they say "always" about a ticket you already moved, give that ticket again with the lesson; it stays where it is. replaces is the older sentence it takes the place of, copied exactly. Write only what the person said; never a secret.
Give lesson only when the person said it holds from now on. Otherwise give ticket alone: only this one changes, and the card offers "always". When you cannot see why they want it changed, do it first, then ask once, in passing, for the reason; if they do not answer, leave it at this one and do not guess a reason.
It takes effect at once and the card under your answer has undo; do not ask for confirmation. If the result says someone else has to agree, say who. If the person wants it only for themselves, undo is on the card, and you write it with remember.`,
    parameters: obj({
      ticket: opt(
        obj({
          ref: str({ minLength: 1, maxLength: NAME_MAX, description: 'the ticket number' }),
          project: str({
            minLength: 1,
            maxLength: NAME_MAX,
            description: 'where its code is, by name',
          }),
        }),
      ),
      lesson: opt(
        obj({
          to: oneOf(['project', 'team', 'triage']),
          project: opt(str({ minLength: 1, maxLength: NAME_MAX })),
          text: str({ minLength: 1, maxLength: LESSON_TEXT_MAX }),
          match: opt(str({ minLength: LESSON_MATCH_MIN, maxLength: LESSON_MATCH_MAX })),
          replaces: opt(str({ minLength: 1, maxLength: LESSON_TEXT_MAX })),
        }),
      ),
    }),
    effect: 'idempotent',
    needsTurn: true,
    needsSaid: true,
    // 别的会话里不做，也不用审
    classify: async (a, who) => ({
      tier: 'workspace',
      ...(who.userId && (await sessionOf(d, who)) ? { asked: a.lesson ? 'submit' : true } : {}),
    }),
    describe: (a) =>
      [
        a.ticket && tr('teach.do.ticket', { ticket: a.ticket.ref, place: a.ticket.project }),
        a.lesson &&
          tr(a.lesson.match ? 'teach.do.place' : 'teach.do.lesson', {
            text: a.lesson.text,
            match: a.lesson.match ?? '',
            place: a.lesson.project ?? a.ticket?.project ?? '',
          }),
      ]
        .filter(Boolean)
        .join('\n'),
    run: (a, call) =>
      refusing(async () => {
        const { ticket, lesson } = a;
        if (!ticket && !lesson)
          return { text: 'Not done: give ticket, lesson, or both.', refused: true };
        const here = await sessionOf(d, call);
        if (!here)
          return {
            text: 'Not done: things are taught only in the main conversation or a topic.',
            refused: true,
          };
        const t = ticket && (await oneTicket(d, call, ticket.ref));
        const trusted = call.approved === true;
        const { record, failures, view, already } = await acting(d, call, async (tx, ctx) => {
          const outside = (await taintOf(tx, call.sessionId, call.turn)).length > 0;
          // 没说过「以后都这样」：这一句不记，单子也先不动，让 AI 只改这一张再来
          if (!trusted && t && !outside)
            return { record: null, failures: [], view: null, already: false };
          const done = await teachTx(tx, ctx, call.userId!, {
            ...(t && trusted ? { ticket: { id: t.id, project: ticket.project } } : {}),
            ...(lesson ? { lesson } : {}),
            aboutTicketId: t?.id ?? here.ticketId,
            lessonId: approvalIdOf(call.outlet.durableSessionId, call.outlet.callKey),
            said: call.said ?? '',
            trusted,
            outside,
          });
          return { ...done, view: await taughtView(tx, call.userId!, done.record) };
        });
        if (!record)
          return {
            text: 'Not done: the person did not clearly say that this holds from now on. Call teach again with ticket alone, so only this one changes; the card offers "always".',
            refused: true,
          };
        const said: string[] = [];
        if (view.ticket)
          said.push(
            view.ticket.state === 'refused'
              ? `${view.ticket.no} was not moved.`
              : `${view.ticket.no} is now in ${view.ticket.to?.name ?? 'its new place'}.`,
          );
        else if (already) said.push(`${ticket!.ref} was already there; nothing was moved.`);
        else if (t)
          said.push(
            `${ticket.ref} was not moved: do that with ticket alone, if the person asked for it.`,
          );
        switch (view.lesson?.state) {
          case 'active':
            said.push(
              view.lesson.known
                ? `This was already written down: ${view.lesson.text}`
                : `Written down, the whole team has it now: ${view.lesson.text}`,
            );
            break;
          case 'pending':
            said.push(
              `Written down: ${view.lesson.text} You use it for this person already; the team has it once one of these agrees: ${view.lesson.deciders.join(', ')}.`,
            );
            break;
          case 'unsaid':
            said.push(
              'Not in use yet: it is not clear that the person said this themselves, so it waits at the top of what the AI remembers until someone who may decide agrees there. Tell them so plainly.',
            );
            break;
          case 'refused':
            said.push('Nothing was written down.');
        }
        if (failures.length) said.push(`Not done: ${failures.map(why).join('; ')}.`);
        const text = said.join('\n');
        return record.ticket || record.lesson ? { text, cards: { taught: record } } : { text };
      }),
  });

export const teachTools = (d: WorkToolDeps): AiTool[] => [teach(d)];
