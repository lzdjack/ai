// 引用（docs/06 §16.1）：人问的时候指着一处代码、一步日志、一份 Skill 或开工向导的一步。发送时按本人身份核对它指的
// 东西在、看得见，补上名字，随这句话存进会话记录；给模型的只有编号和该用哪个工具去读，内容由它现查。
import { AI_ASK_ENTRY, type AiRef } from '@cloudcraft/core-protocol';
import type { EntryRecord } from '@cloudcraft/durable-session';
import { and, eq, isNull } from 'drizzle-orm';
import type { Orm } from '../db/client.ts';
import { flowInstances, nodeRuns, rounds, skills, tickets } from '../db/schema/index.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { ApiFailure } from '../service/errors.ts';
import { ticketName } from '../service/ticket-action.ts';

/** 一句话连同它的引用，收件箱和会话记录里都是这个样子 */
export interface Ask {
  text: string;
  refs?: AiRef[];
}

const missing = () => new ApiFailure(422, 'ai.ref_not_found');

/** 核对引用并补上名字；指到看不见的、不存在的就整条退回，不让 AI 去猜 */
export async function resolveRefs(tx: Orm, refs: AiRef[]): Promise<AiRef[]> {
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
        case 'code':
        case 'log': {
          if (!r.work_item_id || !r.round_no) throw missing();
          const [x] = await tx
            .select({
              seqNo: tickets.seqNo,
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
            return { ...at, location: r.location };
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
  }
}

/** 提交给 pi-durable 的样子：带引用的放进自己的条目，data 留原话，模型那份在原话后面附上引用 */
export function askInput(ask: Ask) {
  const refs = ask.refs ?? [];
  if (!refs.length) return { content: ask.text };
  return {
    content: `${ask.text}\n\n${refs.map(refLine).join('\n')}`,
    entry: {
      kind: AI_ASK_ENTRY,
      data: JSON.parse(JSON.stringify({ text: ask.text, refs })) as never,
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

/** 这一条是用户说的话时，原话和引用；不是就没有 */
export function askOf(e: Pick<EntryRecord, 'kind' | 'data' | 'model'>): Ask | undefined {
  if (e.kind === AI_ASK_ENTRY) return e.data as unknown as Ask;
  return e.kind === 'pi.user' ? { text: textOf(e.model?.[0]) } : undefined;
}
