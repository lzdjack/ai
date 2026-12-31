// 固定环节照哪份 Skill（docs/06 §16.20.1 第 2、3、8 条）。环节只在这里登记，加一个环节加一行；哪个环节照哪份
// 存在 skill_stage_bindings，取用只有 resolveStageSkill 一个入口。
import {
  grants,
  type SaveStageBodyRequest,
  type SetSkillStageRequest,
  type SkillStageList,
  type SkillStageView,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { skills, skillStageBindings, skillVersions } from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { tr } from './i18n.ts';
import {
  addVersionTx,
  canManageSkills,
  createSkillTx,
  ensureBuiltinSkills,
  freeKey,
} from './skill-service.ts';

export interface SkillStage {
  stage: string;
  /** 没选、或选的那份用不了时照的平台内置那份 */
  builtinKey: string;
  /** 谁能换 */
  permission: string;
}

export const SKILL_STAGES = [
  { stage: 'triage', builtinKey: 'intake-triage', permission: 'core:team_agent:manage' },
  { stage: 'layout', builtinKey: 'layout', permission: 'core:layouts:manage' },
  { stage: 'colleague', builtinKey: 'colleague', permission: 'core:workspace:manage' },
  { stage: 'routine', builtinKey: 'routine', permission: 'core:workspace:manage' },
  { stage: 'same', builtinKey: 'same-problem', permission: 'core:team_agent:manage' },
  { stage: 'second_review', builtinKey: 'second-review', permission: 'core:workspace:manage' },
  { stage: 'learning', builtinKey: 'learning', permission: 'core:workspace:manage' },
] as const satisfies readonly SkillStage[];

export type SkillStageKey = (typeof SKILL_STAGES)[number]['stage'];

export interface StageSkill {
  id: string;
  name: string;
  version: number;
  body: string;
  /** 原来选的那份用不了了，这是平台内置的 */
  fallback: boolean;
}

/** 空间级、发布过、没归档的那份；不说哪一版就是最新版 */
async function published(tx: Tx, which: SQL | undefined, versionNo: number | null) {
  const [hit] = await tx
    .select({
      id: skills.id,
      name: skills.name,
      version: skillVersions.versionNo,
      body: skillVersions.body,
    })
    .from(skills)
    .innerJoin(skillVersions, eq(skillVersions.skillId, skills.id))
    .where(
      and(
        which,
        eq(skills.status, 'active'),
        isNull(skills.projectId),
        isNull(skills.deletedAt),
        versionNo === null ? undefined : eq(skillVersions.versionNo, versionNo),
      ),
    )
    .orderBy(desc(skillVersions.versionNo))
    .limit(1);
  return hit;
}

async function bindingOf(tx: Tx, stage: string) {
  const [b] = await tx
    .select()
    .from(skillStageBindings)
    .where(and(eq(skillStageBindings.stage, stage), isNull(skillStageBindings.deletedAt)));
  return b;
}

async function resolve(tx: Tx, ctx: ActorCtx, s: SkillStage) {
  await ensureBuiltinSkills(tx, ctx);
  const b = await bindingOf(tx, s.stage);
  const picked = b?.skillId
    ? await published(tx, eq(skills.id, b.skillId), b.versionNo)
    : undefined;
  if (picked)
    return { skill: { ...picked, fallback: false }, followsLatest: b!.versionNo === null };
  const builtin = await published(
    tx,
    and(eq(skills.skillKey, s.builtinKey), eq(skills.provenance, 'official')),
    null,
  );
  return { skill: { ...builtin!, fallback: !!b?.skillId }, followsLatest: true };
}

/** 这个环节现在照哪份的哪一版；选的那份归档、删除或没有这一版时退回平台内置的最新版，环节不停 */
export async function resolveStageSkill(
  tx: Tx,
  ctx: ActorCtx,
  stage: SkillStageKey,
): Promise<StageSkill> {
  return (
    await resolve(
      tx,
      ctx,
      SKILL_STAGES.find((s) => s.stage === stage)!,
    )
  ).skill;
}

/** 哪几份正被哪几个环节照着 */
export async function stagesInUse(tx: Tx, ctx: ActorCtx): Promise<Map<string, string[]>> {
  const by = new Map<string, string[]>();
  for (const s of SKILL_STAGES) {
    const { skill } = await resolve(tx, ctx, s);
    by.set(skill.id, [...(by.get(skill.id) ?? []), s.stage]);
  }
  return by;
}

async function view(
  tx: Tx,
  ctx: ActorCtx,
  s: SkillStage,
  perms: Set<string>,
): Promise<SkillStageView> {
  const { skill, followsLatest } = await resolve(tx, ctx, s);
  const [row] = await tx
    .select({ provenance: skills.provenance })
    .from(skills)
    .where(eq(skills.id, skill.id));
  return {
    stage: s.stage,
    skill_id: skill.id,
    skill_name: skill.name,
    version_no: skill.version,
    builtin: row!.provenance === 'official',
    follows_latest: followsLatest,
    fallback: skill.fallback,
    can_edit: grants(perms, s.permission),
  };
}

/** 每个环节现在照的那份，连正文；`can_write`：能直接改正文（换得了，也改得了 Skill） */
export async function stageTexts(tx: Tx, ctx: ActorCtx, userId: string) {
  const perms = await permissionsOf(tx, userId);
  const manage = await canManageSkills(tx, userId);
  const out = new Map<string, { view: SkillStageView; body: string; canWrite: boolean }>();
  for (const s of SKILL_STAGES) {
    const { skill } = await resolve(tx, ctx, s);
    const v = await view(tx, ctx, s, perms);
    out.set(s.stage, { view: v, body: skill.body, canWrite: v.can_edit && manage });
  }
  return out;
}

export function listSkillStages(db: Db, userId: string, ws: string): Promise<SkillStageList> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const perms = await permissionsOf(tx, userId);
    const items: SkillStageView[] = [];
    for (const s of SKILL_STAGES) items.push(await view(tx, ctx, s, perms));
    return { items, next_cursor: null, has_more: false };
  });
}

/** 一个环节现在照哪份、谁能换 */
export function skillStage(db: Db, userId: string, ws: string, stage: string) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => stageView(tx, ctx, userId, stage));
}
export const stageView = async (tx: Tx, ctx: ActorCtx, userId: string, stage: string) =>
  view(tx, ctx, stageOf(stage), await permissionsOf(tx, userId));

function stageOf(stage: string): SkillStage {
  const s = SKILL_STAGES.find((x) => x.stage === stage);
  if (!s) throw new ApiFailure(404, 'skill.stage_unknown');
  return s;
}

/** 能不能换这个环节照的那份；`write`：还要直接改它的正文 */
export async function mustSetStage(tx: Tx, userId: string, stage: string, write = false) {
  const { permission } = stageOf(stage);
  if (!grants(await permissionsOf(tx, userId), permission))
    throw new ApiFailure(403, 'auth.forbidden', { permission });
  if (write && !(await canManageSkills(tx, userId)))
    throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:projects:manage' });
}

/** 换一份：只能选发布过、没归档的空间级 Skill；都不填就回到平台内置的 */
export async function setSkillStageTx(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  stage: string,
  req: SetSkillStageRequest,
): Promise<SkillStageView> {
  await mustSetStage(tx, userId, stage);
  if (req.skill_id && !(await published(tx, eq(skills.id, req.skill_id), req.version_no)))
    throw new ApiFailure(409, 'skill.stage_unavailable');
  await lockStage(tx, ctx.workspaceId, stage);
  await bind(tx, ctx, stage, req.skill_id, req.skill_id ? req.version_no : null);
  return stageView(tx, ctx, userId, stage);
}

/** 两个人同时改一个环节：后一个等前一个写完 */
const lockStage = (tx: Tx, ws: string, stage: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:skill_stage'), hashtext(${`${ws}:${stage}`}))`,
  );

async function bind(
  tx: Tx,
  ctx: ActorCtx,
  stage: string,
  skillId: string | null,
  versionNo: number | null,
) {
  const b = await bindingOf(tx, stage);
  if (b) await updateRow(tx, ctx, skillStageBindings, b.id, { skillId, versionNo });
  else await insertRow(tx, ctx, skillStageBindings, { stage, skillId, versionNo });
}

/**
 * 直接改这个环节的做法（06 §16.26）：照的是平台内置的，就写进团队自己的那份（没有就建一份）并换成照它；已经是团队自己的，
 * 出一个新版。内置那份不动，「恢复默认」就是换回去。
 */
export async function saveStageBodyTx(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  stage: string,
  /** 照现在的正文写出新的；说了是照哪一版改的，别人先改过就不收 */
  write: (now: string) => string,
  base?: Pick<SaveStageBodyRequest, 'base_skill_id' | 'base_version_no'>,
): Promise<SkillStageView> {
  await mustSetStage(tx, userId, stage, true);
  const s = stageOf(stage);
  await lockStage(tx, ctx.workspaceId, stage);
  const { skill: now, followsLatest } = await resolve(tx, ctx, s);
  if (base && (now.id !== base.base_skill_id || now.version !== base.base_version_no))
    throw new ApiFailure(409, 'common.rev_conflict');
  const body = write(now.body);
  const [row] = await tx.select().from(skills).where(eq(skills.id, now.id));
  if (row!.provenance !== 'official') {
    const { version } = await addVersionTx(tx, ctx, now.id, { body });
    if (!followsLatest) await bind(tx, ctx, stage, now.id, version.versionNo);
    return stageView(tx, ctx, userId, stage);
  }
  const key = `${s.builtinKey}-team`;
  const own = await published(
    tx,
    and(eq(skills.skillKey, key), ne(skills.provenance, 'official')),
    null,
  );
  if (own) await addVersionTx(tx, ctx, own.id, { body });
  const skillId =
    own?.id ??
    (
      await createSkillTx(tx, ctx, userId, {
        skill_key: await freeKey(tx, key, null),
        name: tr('skill.team_name', { name: row!.name }),
        description: row!.description,
        body,
        load_mode: 'on_demand',
      })
    ).id;
  await bind(tx, ctx, stage, skillId, null);
  return stageView(tx, ctx, userId, stage);
}
