// 测试里备技能用：在自己的事务里做一步，读回做完的样子。
import type {
  CreateSkillRequest,
  SaveSkillDraftRequest,
  SaveStageBodyRequest,
  SetSkillStageRequest,
  SkillRolloutRequest,
} from '@cloudcraft/core-protocol';
import type { ActorCtx, Db, Tx } from '../src/db/client.ts';
import { inWorkspace } from '../src/service/iam-service.ts';
import {
  addVersionTx,
  copySkillTx,
  createSkillTx,
  rolloutSkillTx,
  saveSkillDraftTx,
  skillDetailTx,
} from '../src/service/skill-service.ts';
import { saveStageBodyTx, setSkillStageTx } from '../src/service/skill-stages.ts';

type Made = Awaited<ReturnType<typeof createSkillTx>>;
const step =
  <A extends unknown[]>(fn: (tx: Tx, ctx: ActorCtx, userId: string, ...a: A) => Promise<Made>) =>
  (db: Db, userId: string, ws: string, ...a: A) =>
    inWorkspace(db, userId, ws, async (tx, ctx) =>
      skillDetailTx(tx, ctx, userId, await fn(tx, ctx, userId, ...a)),
    );

export const createSkill = step<[CreateSkillRequest]>(createSkillTx);
export const copySkill = step<[string]>(copySkillTx);
export const saveSkillDraft = step<[string, SaveSkillDraftRequest]>(saveSkillDraftTx);
/** 直接出一版，不经过草稿 */
export const addSkillVersion = step<[string, Parameters<typeof addVersionTx>[3]]>(
  async (tx, ctx, _userId, id, v) => (await addVersionTx(tx, ctx, id, v)).skill,
);
export const rolloutSkill = step<[string, SkillRolloutRequest]>(rolloutSkillTx);

export const setSkillStage = (
  db: Db,
  userId: string,
  ws: string,
  stage: string,
  req: SetSkillStageRequest,
) => inWorkspace(db, userId, ws, (tx, ctx) => setSkillStageTx(tx, ctx, userId, stage, req));

export const saveStageBody = (
  db: Db,
  userId: string,
  ws: string,
  stage: string,
  { body, ...base }: SaveStageBodyRequest,
) =>
  inWorkspace(db, userId, ws, (tx, ctx) =>
    saveStageBodyTx(tx, ctx, userId, stage, () => body, base),
  );
