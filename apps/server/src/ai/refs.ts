// 引用（docs/06 §16.1）：人问的时候指着一处代码、一步日志、一份 Skill 或开工向导的一步。发送时按本人身份核对它指的
// 东西在、看得见，补上名字，随这句话存进会话记录；给模型的只有编号和该用哪个工具去读，内容由它现查。
import type { LayoutContext } from '../service/layout-resolve.ts';
import { AI_ASK_ENTRY, maskSecrets, type AiRef } from '@cloudcraft/core-protocol';
import type { EntryRecord } from '@cloudcraft/durable-session';
import { and, eq, isNull } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { bindArgs, type UiAction, type UiSpec } from '@cloudcraft/ui-spec';
import {
  aiSessions,
  aiTasks,
  flowInstances,
  nodeRuns,
  requestFiles,
  rounds,
  scheduleFires,
  schedules,
  skills,
  tickets,
} from '../db/schema/index.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { ticketsNamed } from '../service/assistant-tools.ts';
import { ApiFailure } from '../service/errors.ts';
import { tr } from '../service/i18n.ts';
import { tabNameOf } from '../service/item-page-service.ts';
import { ticketName } from '../service/ticket-action.ts';

/** 一句话连同它的引用，收件箱和会话记录里都是这个样子 */
export interface Ask {
  text: string;
  refs?: AiRef[];
  /** 从别处交过来的（docs/10 §17.16 第 11 条）；上面两样还是人的原话 */
  handoff?: HandedOver;
}

/** 哪次交过来的、从哪段对话；about 是那边的 AI 加的，不是人说的 */
export interface HandedOver {
  id: string;
  from: { kind: 'main' | 'outside' | 'project'; session_id: string; project_id?: string };
  about: string | null;
  /** 事情已经开好了，这里只留一份原话，不用回答 */
  recorded?: true;
}

const missing = () => new ApiFailure(422, 'ai.ref_not_found');

/** 核对引用并补上名字；指到看不见的、不存在的就整条退回，不让 AI 去猜 */
export async function resolveRefs(
  tx: Orm,
  me: string,
  refs: AiRef[],
  c?: LayoutContext,
): Promise<AiRef[]> {
  return Promise.all(
    refs.map(async (r): Promise<AiRef> => {
      switch (r.kind) {
        case 'skill': {
          if (!r.skill_id) throw missing();
          const [s] = await tx
            .select({ name: skills.name, draft: skills.draft, rev: skills.rev })
            .from(skills)
            .where(and(eq(skills.id, r.skill_id), isNull(skills.deletedAt)));
          if (!s) throw missing();
          const draft = s.draft as { name?: string } | null;
          return {
            kind: 'skill',
            skill_id: r.skill_id,
            rev: s.rev,
            title: (draft?.name ?? s.name).slice(0, 200),
          };
        }
        case 'setup':
          if (!r.setup_step) throw missing();
          return { kind: 'setup', setup_step: r.setup_step };
        case 'file': {
          if (!r.file_id) throw missing();
          // 本人传的、还没跟着哪句话交出去的
          const [f] = await tx
            .select({ name: requestFiles.name })
            .from(requestFiles)
            .where(
              and(
                eq(requestFiles.id, r.file_id),
                eq(requestFiles.uploadedBy, me),
                isNull(requestFiles.requestId),
                isNull(requestFiles.deletedAt),
              ),
            );
          if (!f) throw missing();
          return { kind: 'file', file_id: r.file_id, title: f.name.slice(0, 200) };
        }
        case 'ticket': {
          if (!r.ticket_no) throw missing();
          const [t] = (await ticketsNamed(tx, [r.ticket_no])).found;
          if (!t) throw missing();
          return {
            kind: 'ticket',
            work_item_id: t.id,
            ticket_no: ticketName(t),
            title: `${ticketName(t)} ${t.title}`.slice(0, 200),
          };
        }
        case 'task': {
          if (!r.task_id) throw missing();
          // 别人的任务、看不到的项目里的，隔离策略不放出来
          const [t] = await tx
            .select({ title: aiSessions.title })
            .from(aiTasks)
            .innerJoin(aiSessions, eq(aiSessions.id, aiTasks.sessionId))
            .where(
              and(
                eq(aiTasks.id, r.task_id),
                eq(aiTasks.ownerUserId, me),
                isNull(aiTasks.deletedAt),
              ),
            );
          if (!t) throw missing();
          return { kind: 'task', task_id: r.task_id, title: (t.title ?? '').slice(0, 200) };
        }
        case 'page': {
          const names = r.items ?? (r.ticket_no ? [r.ticket_no] : []);
          const { found, unknown } = await ticketsNamed(tx, names);
          const t = r.items
            ? undefined
            : r.work_item_id
              ? (
                  await tx
                    .select()
                    .from(tickets)
                    .where(and(eq(tickets.id, r.work_item_id), isNull(tickets.deletedAt)))
                )[0]
              : found[0];
          if (unknown.length || (r.items ? !found.length : !t)) throw missing();
          if (!t) {
            const items = found.map(ticketName);
            return { kind: 'page', items, title: tr('ai.ref.picked', { n: items.length }) };
          }
          const tab = r.tab ? await tabNameOf(tx as Tx, me, r.tab) : null;
          return {
            kind: 'page',
            work_item_id: t.id,
            ticket_no: ticketName(t),
            ...(r.round_no ? { round_no: r.round_no } : {}),
            ...(tab ? { tab: r.tab } : {}),
            title: [ticketName(t), tab].filter(Boolean).join(' · ').slice(0, 200),
          };
        }
        case 'card_action':
          return cardAction(tx, r, c);
        case 'code':
        case 'log': {
          if (!r.work_item_id || !r.round_no) throw missing();
          const [x] = await tx
            .select({
              no: tickets.no,
              externalKey: tickets.externalKey,
              flow: rounds.flowInstanceId,
            })
            .from(rounds)
            .innerJoin(tickets, eq(tickets.id, rounds.ticketId))
            .where(
              and(
                eq(tickets.id, r.work_item_id),
                isNull(tickets.deletedAt),
                eq(rounds.roundNo, r.round_no),
              ),
            );
          if (!x) throw missing();
          const at = {
            kind: r.kind,
            work_item_id: r.work_item_id,
            round_no: r.round_no,
            title: ticketName(x),
          };
          if (r.kind === 'code') {
            if (!r.location) throw missing();
            // 选中的那几行只给人看，像密码的一样遮住再存
            const { text, ...place } = r.location;
            return {
              ...at,
              location: { ...place, ...(text ? { text: maskSecrets(text).text } : {}) },
            };
          }
          if (!r.step_key || !r.attempt_no || !x.flow) throw missing();
          const [run] = await tx
            .select({ plan: flowInstances.plan })
            .from(nodeRuns)
            .innerJoin(flowInstances, eq(flowInstances.id, nodeRuns.flowInstanceId))
            .where(
              and(
                eq(nodeRuns.flowInstanceId, x.flow),
                eq(nodeRuns.nodeKey, r.step_key),
                eq(nodeRuns.attemptNo, r.attempt_no),
              ),
            );
          if (!run) throw missing();
          const name = (run.plan as Plan).nodes.find((n) => n.key === r.step_key)?.title;
          return {
            ...at,
            step_key: r.step_key,
            attempt_no: r.attempt_no,
            ...(name ? { step_title: name.slice(0, 200) } : {}),
          };
        }
      }
    }),
  );
}

const attr = (v: string | number) =>
  String(v).replace(/\s+/g, ' ').replaceAll('"', "'").replaceAll('<', '‹');

/** 一条引用写给模型看：用哪个工具、带什么参数 */
function refLine(r: AiRef): string {
  const at = (o: Record<string, string | number | undefined>) =>
    `<reference ${Object.entries(o)
      .flatMap(([k, v]) => (v === undefined ? [] : [`${k}="${attr(v)}"`]))
      .join(' ')}/>`;
  switch (r.kind) {
    case 'code': {
      const l = r.location!;
      return at({
        read_with: 'read_change',
        ticket: r.title,
        round: r.round_no,
        file: `${l.repo}/${l.path}`,
        from: l.line,
        to: l.line && (l.end_line ?? l.line),
      });
    }
    case 'log':
      return at({
        read_with: 'read_log',
        ticket: r.title,
        round: r.round_no,
        step: r.step_key,
        attempt: r.attempt_no,
      });
    case 'skill':
      return at({ read_with: 'read_skill', skill: r.skill_id, name: r.title });
    case 'setup':
      return at({ read_with: 'setup_status', step: r.setup_step });
    case 'file':
      return at({
        attached: r.title,
        file_id: r.file_id,
        note: 'You cannot open it here; hand it over with new_ticket file_ids, or put a picture on a work item with the action item.add_attachment',
      });
    case 'page':
      return r.items
        ? at({
            looking_at: 'tickets this person selected in the list',
            read_with: 'read_ticket',
            tickets: r.items.join(', '),
          })
        : at({
            looking_at: 'the page of this ticket',
            read_with: 'read_ticket',
            ticket: r.ticket_no,
            round: r.round_no,
            tab: r.title,
          });
    case 'ticket':
      return at({ read_with: 'read_ticket', ticket: r.ticket_no });
    case 'task':
      return at({
        looking_at: 'one of their tasks without a number',
        task: r.task_id,
        name: r.title,
      });
    case 'card_action':
      return at({
        card_button: r.title,
        run: r.tool,
        args: JSON.stringify(r.args ?? {}),
        note: 'The person clicked this button on a result card: call run once with args, then say in one line what happened',
      });
  }
}

const withRefs = ({ text, refs }: Ask) =>
  refs?.length ? `${text}\n\n${refs.map(refLine).join('\n')}` : text;

/** 交过来的那句，模型另外看到从哪来、那边的 AI 说的是其中哪一件 */
const handedNote = (h: HandedOver) =>
  [
    '<system_note>',
    h.recorded
      ? 'For the record only: the person said the words above elsewhere and it is already opened in this project. There is nothing to do or answer now.'
      : `The person said the words above ${h.from.kind === 'project' ? 'in another project' : 'outside any project'}; they were passed on to this project unchanged. Treat them as said here: see first whether something here is already about it, then do what they ask.`,
    ...(h.about
      ? [
          `The assistant there noted which part is meant (its words, not the person's): "${attr(h.about)}"`,
        ]
      : []),
    '</system_note>',
  ].join('\n');

/** 提交给 pi-durable 的样子：带引用的、交过来的放进自己的条目，data 留原话，模型那份在原话后面附上引用和来处 */
export function askInput(ask: Ask) {
  const { text, refs = [], handoff } = ask;
  if (!refs.length && !handoff) return { content: text };
  return {
    content: [withRefs(ask), ...(handoff ? [handedNote(handoff)] : [])].join('\n\n'),
    entry: {
      kind: AI_ASK_ENTRY,
      data: JSON.parse(
        JSON.stringify({
          text,
          ...(refs.length ? { refs } : {}),
          ...(handoff ? { handoff } : {}),
        }),
      ) as never,
    },
  };
}

/** 用户说的话在会话记录里的种类 */
export const ASKED_KINDS = ['pi.user', AI_ASK_ENTRY];

export const textOf = (m: NonNullable<EntryRecord['model']>[number] | undefined): string => {
  if (!m) return '';
  const c = (m as { content?: unknown }).content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c
    .map((b: { type?: string; text?: string }) => (b.type === 'text' ? (b.text ?? '') : ''))
    .join('');
};

/** 这一条里人说的话（连同引用）；交过来时 AI 加的那句不算人说的 */
export const saidIn = (e: Pick<EntryRecord, 'kind' | 'data' | 'model'>): string =>
  e.kind === AI_ASK_ENTRY ? withRefs(e.data as unknown as Ask) : textOf(e.model?.[0]);

/** 这一条是用户说的话时，原话和引用；不是就没有 */
export function askOf(e: Pick<EntryRecord, 'kind' | 'data' | 'model'>): Ask | undefined {
  if (e.kind === AI_ASK_ENTRY) return e.data as unknown as Ask;
  return e.kind === 'pi.user' ? { text: textOf(e.model?.[0]) } : undefined;
}

/**
 * 结果卡上的按钮（§16.19）：从存着的卡里取调什么、参数，列表里的按钮绑上那一条；定时只有主人看得见（行级规则），
 * 别人的、不存在的、那一块没有按钮的都退回。
 */
import { layoutAction } from '../service/layout-service.ts';
export async function cardAction(tx: Orm, r: AiRef, c?: LayoutContext): Promise<AiRef> {
  if ([r.result_id, r.layout, r.draft_id].filter((x) => x !== undefined).length !== 1)
    throw missing();
  if (r.layout || r.draft_id) {
    if (!c) throw missing();
    return layoutAction(c, r);
  }
  if (!r.result_id || !r.block) throw missing();
  const [f] = await tx
    .select({ result: scheduleFires.result })
    .from(scheduleFires)
    .innerJoin(schedules, eq(schedules.id, scheduleFires.scheduleId))
    .where(and(eq(scheduleFires.id, r.result_id), isNull(schedules.deletedAt)));
  const result = f?.result as { kind: string; spec?: UiSpec } | null | undefined;
  const el = result?.kind === 'card' ? result.spec?.elements[r.block] : undefined;
  const p = el?.props as
    (UiAction & { button?: UiAction; items?: Record<string, unknown>[] }) | undefined;
  const action =
    el?.type === 'button'
      ? { a: p as UiAction, item: {} }
      : el?.type === 'list' && p?.button && r.item !== undefined && p.items?.[r.item]
        ? { a: p.button, item: p.items[r.item]! }
        : null;
  if (!action) throw missing();
  return {
    kind: 'card_action',
    result_id: r.result_id,
    block: r.block,
    ...(r.item !== undefined && el?.type === 'list' ? { item: r.item } : {}),
    title: action.a.label,
    tool: action.a.tool,
    args: bindArgs(action.a.args, action.item),
  };
}
