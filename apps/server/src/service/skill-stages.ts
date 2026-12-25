// 固定环节照哪份 Skill（docs/06 §16.20.1 第 2、3、8 条）。环节只在这里登记，加一个环节加一行；哪个环节照哪份
// 存在 skill_stage_bindings，取用只有 resolveStageSkill 一个入口。
import {
  grants,
  type SetSkillStageRequest,
  type SkillStageList,
  type SkillStageView,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { skills, skillStageBindings, skillVersions } from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { ensureBuiltinSkills } from './skill-service.ts';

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

export function listSkillStages(db: Db, userId: string, ws: string): Promise<SkillStageList> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const perms = await permissionsOf(tx, userId);
    const items: SkillStageView[] = [];
    for (const s of SKILL_STAGES) items.push(await view(tx, ctx, s, perms));
    return { items, next_cursor: null, has_more: false };
  });
}

/** 换一份：只能选发布过、没归档的空间级 Skill；都不填就回到平台内置的 */
export function setSkillStage(
  db: Db,
  userId: string,
  ws: string,
  stage: string,
  req: SetSkillStageRequest,
): Promise<SkillStageView> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const s = SKILL_STAGES.find((x) => x.stage === stage);
    if (!s) throw new ApiFailure(404, 'skill.stage_unknown');
    const perms = await permissionsOf(tx, userId);
    if (!grants(perms, s.permission))
      throw new ApiFailure(403, 'auth.forbidden', { permission: s.permission });
    if (req.skill_id && !(await published(tx, eq(skills.id, req.skill_id), req.version_no)))
      throw new ApiFailure(409, 'skill.stage_unavailable');
    // 两个人同时第一次选：后一个等前一个写完再改那一行
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('cc:skill_stage'), hashtext(${`${ws}:${stage}`}))`,
    );
    const values = {
      skillId: req.skill_id,
      versionNo: req.skill_id ? req.version_no : null,
    };
    const b = await bindingOf(tx, stage);
    if (b) await updateRow(tx, ctx, skillStageBindings, b.id, values);
    else await insertRow(tx, ctx, skillStageBindings, { stage, ...values });
    return view(tx, ctx, s, perms);
  });
}
