// 主对话里 AI 主动问的一句（docs/06 §16.20.1 第 20、27、41 条）：
//   告诉全队：AI 替本人记下、全队也用得上的，攒满几件或最早一件满几天，一周最多问一次
//   整理成 Skill：一个项目记到几十件，问能管 Skill 的人，一个项目一个月最多一次；说好就建一份草稿、开它的话题让 AI 写
//   放在一起：两个项目的仓库总在同一张单上一起改，问能管这两个项目的人，不要就三个月内不再问
// 都是读的时候现算：条件不满足了就不在了，没答的一直是同一句。不推送、不响铃，等人自己打开主对话。
import type {
  AiOffer,
  AiOfferKind,
  AiOfferList,
  AnsweredAiOffer,
  AnswerAiOfferRequest,
} from '@cloudcraft/core-protocol';
import crypto from 'node:crypto';
import type { AiWaker } from '../ai/wake.ts';
import type { Db, Tx } from '../db/client.ts';
import { ticketsChangingRepo } from '../repo/connector-repo.ts';
import {
  answersOf,
  crowdedProjects,
  lockOffers,
  recordAnswer,
  reposChangedTogether,
  suggestedMemories,
} from '../repo/offers-repo.ts';
import { aiCommand, createAiTopic } from './ai-colleague-service.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { canManageSkills, createSkillFromLessons } from './skill-service.ts';
import { need, saveRepoAccess, type SourceSettings } from './source-service.ts';

export interface OfferLimits {
  /** 攒满几件就问要不要告诉全队 */
  shareItems: number;
  /** 或者最早一件满几天 */
  shareDays: number;
  /** 一个项目记到几件就问要不要整理成 Skill */
  skillItems: number;
}

const DAY_MS = 86_400_000;
/** 答过以后多少天内不再问同一件事；放在一起只有说不要才算 */
const QUIET_DAYS: Record<AiOfferKind, number> = { share: 7, skill: 30, together: 90 };
/** 多少天内有几张单一起改过，才算「总是」 */
const TOGETHER = { days: 60, tickets: 3 };

let limits: OfferLimits = { shareItems: 5, shareDays: 7, skillItems: 30 };

/** 启动时按 CC_LEARNING_SHARE_* 和 CC_LEARNING_SKILL_AFTER_ITEMS 定一次 */
export function configureOffers(l: OfferLimits) {
  limits = l;
}

interface Who {
  userId: string;
  workspaceId: string;
}

/** 该问的时候：条件满足那一刻，或者上次答过以后安静期满了；还在安静期里就是空 */
function due(at: number, last: { at: Date } | undefined, kind: AiOfferKind): string | null {
  const again = last ? last.at.getTime() + QUIET_DAYS[kind] * DAY_MS : 0;
  return again <= Date.now() ? new Date(Math.max(at, again)).toISOString() : null;
}

async function shareOffer(tx: Tx, userId: string): Promise<AiOffer[]> {
  const rows = await suggestedMemories(tx, userId);
  if (!rows.length) return [];
  const old = rows[0]!.createdAt.getTime() + limits.shareDays * DAY_MS;
  const full = rows[limits.shareItems - 1]?.createdAt.getTime() ?? Infinity;
  if (rows.length < limits.shareItems && old > Date.now()) return [];
  const last = (await answersOf(tx, 'share')).get(userId);
  const at = due(Math.min(old, full), last, 'share');
  return at
    ? [
        {
          kind: 'share',
          id: 'share',
          at,
          items: rows.map((r) => ({
            memory_id: r.id,
            rev: r.rev,
            text: r.text,
            place: r.place,
          })),
        },
      ]
    : [];
}

async function skillOffers(tx: Tx, userId: string): Promise<AiOffer[]> {
  if (!(await canManageSkills(tx, userId))) return [];
  const full = await crowdedProjects(tx, limits.skillItems);
  if (!full.length) return [];
  const answers = await answersOf(tx, 'skill');
  const out: AiOffer[] = [];
  for (const p of full) {
    const at = due(p.at.getTime(), answers.get(p.id), 'skill');
    if (at && (await canManageSkills(tx, userId, p.id)))
      out.push({
        kind: 'skill',
        id: `skill:${p.id}`,
        at,
        project: { id: p.id, name: p.name },
        count: p.n,
      });
  }
  return out;
}

async function togetherOffers(tx: Tx, userId: string): Promise<AiOffer[]> {
  // 挪仓库要的是整个空间的「管理项目」（saveRepoAccess）
  if (!(await canManageSkills(tx, userId))) return [];
  const pairs = await reposChangedTogether(tx, TOGETHER.days, TOGETHER.tickets);
  if (!pairs.length) return [];
  const answers = await answersOf(tx, 'together');
  const out: AiOffer[] = [];
  for (const x of pairs) {
    const topic = `${x.a_id}:${x.b_id}`;
    const at = due(Date.parse(x.at), answers.get(topic), 'together');
    if (
      !at ||
      !(await canManageSkills(tx, userId, x.a_project)) ||
      !(await canManageSkills(tx, userId, x.b_project))
    )
      continue;
    const a = { id: x.a_id, name: x.a_name };
    const b = { id: x.b_id, name: x.b_name };
    // 挪到仓库多的那个项目，一样多就挪到先建的
    const toA = x.a_repos === x.b_repos ? x.a_first : x.a_repos > x.b_repos;
    const repo = toA ? b : a;
    // 正有单在改它：等修完再问，挪走了那张单就没有仓库了
    if ((await ticketsChangingRepo(tx, repo.id)).length) continue;
    out.push({
      kind: 'together',
      id: `together:${topic}`,
      at,
      repo,
      other: toA ? a : b,
      project: toA
        ? { id: x.a_project, name: x.a_project_name }
        : { id: x.b_project, name: x.b_project_name },
      tickets: x.n,
    });
  }
  return out;
}

const offersOf = async (tx: Tx, userId: string): Promise<AiOffer[]> =>
  [
    ...(await shareOffer(tx, userId)),
    ...(await skillOffers(tx, userId)),
    ...(await togetherOffers(tx, userId)),
  ].sort((a, b) => a.at.localeCompare(b.at));

export function listOffers(db: Db, who: Who): Promise<AiOfferList> {
  return inWorkspace(db, who.userId, who.workspaceId, async (tx) => ({
    items: await offersOf(tx, who.userId),
    next_cursor: null,
    has_more: false,
  }));
}

/** 答一句。告诉全队的「好」不走这里：要逐条交上去（lesson-service shareMemories） */
export async function answerOffer(
  db: Db,
  s: SourceSettings,
  who: Who,
  req: AnswerAiOfferRequest,
  waker: AiWaker,
): Promise<AnsweredAiOffer> {
  const none: AnsweredAiOffer = { skill_id: null, session_id: null };
  const done = await inWorkspace(db, who.userId, who.workspaceId, async (tx, ctx) => {
    await lockOffers(tx, who.workspaceId);
    // 别人先答了、条件变了或者没有权限，都当没有这一句
    const offer = (await offersOf(tx, who.userId)).find((o) => o.id === req.id);
    if (!offer || (offer.kind === 'share' && req.yes)) throw new ApiFailure(409, 'offer.gone');
    const topic = offer.kind === 'share' ? who.userId : offer.id.slice(offer.kind.length + 1);
    // 放在一起的「好」办成了就不会再问，没办成还要能再点一次
    if (!(offer.kind === 'together' && req.yes))
      await recordAnswer(tx, ctx, { kind: offer.kind, topic, userId: who.userId, yes: req.yes });
    const skillId =
      offer.kind === 'skill' && req.yes
        ? await createSkillFromLessons(tx, ctx, who.userId, offer.project)
        : null;
    return { offer, skillId };
  });
  const { offer, skillId } = done;
  if (offer.kind === 'together' && req.yes)
    await inWorkspace(db, who.userId, who.workspaceId, async (tx, ctx) => {
      await need(tx, who.userId, 'core:projects:manage');
      await saveRepoAccess(tx, ctx, offer.repo.id, { project_id: offer.project.id }, null);
    });
  if (offer.kind !== 'skill' || !skillId) return none;
  const topic = await createAiTopic(db, who, { skill_id: skillId.id });
  await aiCommand(
    db,
    who,
    {
      type: 'send',
      client_msg_id: crypto.randomUUID(),
      session_id: topic.id,
      mode: 'auto',
      text: tr('offer.skill.ask_ai', { place: offer.project.name, n: offer.count }),
      refs: [{ kind: 'skill', skill_id: skillId.id, rev: skillId.rev }],
    },
    waker,
  );
  return { skill_id: skillId.id, session_id: topic.id };
}
