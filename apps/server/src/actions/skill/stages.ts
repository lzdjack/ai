// 设置 · 全局 AI：每个固定环节（分诊、AI 同事……）照哪份技能做、直接改它的做法。做事的代码在 service/skill-stages.ts。
import { SaveStageBodyRequest, type SkillStageView } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import {
  mustSetStage,
  saveStageBodyTx,
  setSkillStageTx,
  stageView,
} from '../../service/skill-stages.ts';
import type { Tx } from '../../db/client.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { tryOut } from '../plugins/targets.ts';
import { beforeAfter, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { edited, editRows, Edits, forStage, stageKey, stageName, StageRef } from './targets.ts';

const closed = { additionalProperties: false };
const same = { page: 'ai', fix: 'change_back', level: 'confirm', permission: null } as const;

const using = (v: SkillStageView) =>
  tr(v.follows_latest ? 'ai.card.skill.stage_latest' : 'ai.card.skill.stage_pinned', {
    name: v.skill_name,
    no: v.version_no,
  });

interface Pick {
  stage: string;
  skill?: string;
  version_no?: number;
}
const wanted = async (tx: Tx, a: Pick) => ({
  skill_id: a.skill ? await forStage(tx, a.skill) : null,
  version_no: a.version_no ?? null,
});

export const setStage = defineAction({
  ...same,
  id: 'skills.set_stage',
  no_rev: 'pick',
  description:
    '换掉一个固定环节照哪份技能做：分诊、搭界面、AI 同事、定时、认出同一个问题、二次审查、从纠正里学。不写技能就恢复成平台内置的。',
  use_when: '人说某个环节以后照哪份技能做，或者让某个环节恢复默认的做法。',
  not_for: '在某个项目里开关技能；直接改环节里的一句话；换环节用的模型。',
  examples: [
    { say: '分诊以后照「接口约定」这份技能来', args: { stage: '分诊', skill: '接口约定' } },
    {
      say: '二次审查固定用「前端规范」的第 1 版',
      args: { stage: '二次审查', skill: '前端规范', version_no: 1 },
    },
    { say: '定时的做法恢复默认吧', args: { stage: '定时' } },
  ],
  input: Type.Object(
    {
      stage: StageRef,
      skill: Type.Optional(said('照哪份技能，用人说的名字；恢复默认就不写')),
      version_no: Type.Optional(
        Type.Integer({ minimum: 1, description: '固定用第几版；没说就不写，一直用最新的' }),
      ),
    },
    closed,
  ),
  on: SPACE,
  ref: null,
  check: (tx, userId, _space, a) =>
    refusalFrom(async () => a && mustSetStage(tx, userId, stageKey(a.stage))),
  async run(tx, ctx, userId, _space, a) {
    const stage = stageKey(a.stage);
    const v = await setSkillStageTx(tx, ctx, userId, stage, await wanted(tx, a));
    return { stage: stageName(stage), skill: v.skill_name, no: v.version_no };
  },
  async card(tx, userId, _space, a) {
    const stage = stageKey(a.stage);
    const want = await wanted(tx, a);
    return {
      text: tr(a.skill ? 'ai.card.skill.set_stage' : 'ai.card.skill.reset_stage', {
        stage: stageName(stage),
      }),
      fields: await tryOut(tx, userId, async (sp, ctx) =>
        beforeAfter(
          using(await stageView(sp, ctx, userId, stage)),
          using(await setSkillStageTx(sp, ctx, userId, stage, want)),
        ),
      ),
    };
  },
});

const S = SaveStageBodyRequest.properties;
interface BodyArgs extends Edits {
  body?: string;
}
/** 页面送的是整份，AI 说的是改哪几处 */
const writing = (a: BodyArgs) => (now: string) => {
  const next = edited(a.body ?? now, a);
  if (next === now && a.body === undefined) throw new ApiFailure(409, 'skill.nothing_changed');
  return next;
};

export const stageBody = defineAction({
  ...same,
  id: 'skills.stage_body',
  description:
    '直接改一个固定环节的做法：改其中几处，或者在后面加内容，马上生效。照的是平台内置的，就写进团队自己的那份并换成照它，内置的不变。先读过现在的内容再改。',
  use_when: '人说分诊、AI 同事、定时、二次审查这些环节以后要怎么做、多注意什么。',
  not_for: '只对说话的人自己算数的要求；换成照另一份技能；改普通的技能。',
  examples: [
    {
      say: '分诊的做法里加一条：先看报错时间再看日志',
      args: { stage: '分诊', add: '先看报错时间，再看日志。' },
    },
    {
      say: '二次审查以后还要看有没有漏掉手机端，写进它的做法里',
      args: { stage: '二次审查', add: '看有没有漏掉手机端。' },
    },
    {
      say: '全空间的定时都按这个来：结果最多写三行，写到定时的做法里',
      args: { stage: '定时', add: '结果最多写三行。' },
    },
  ],
  input: Type.Object(
    {
      stage: StageRef,
      ...Edits,
      body: Type.Optional(S.body),
      base_skill_id: Type.Optional(S.base_skill_id),
      base_version_no: Type.Optional(S.base_version_no),
    },
    closed,
  ),
  page_only: ['body', 'base_skill_id', 'base_version_no'],
  on: SPACE,
  ref: null,
  check: (tx, userId, _space, a) =>
    refusalFrom(async () => a && mustSetStage(tx, userId, stageKey(a.stage), true)),
  async run(tx, ctx, userId, _space, a) {
    const stage = stageKey(a.stage);
    const { base_skill_id, base_version_no } = a;
    const base =
      base_skill_id && base_version_no !== undefined
        ? { base_skill_id, base_version_no }
        : undefined;
    const v = await saveStageBodyTx(tx, ctx, userId, stage, writing(a), base);
    return { stage: stageName(stage), skill: v.skill_name, no: v.version_no };
  },
  async card(tx, userId, _space, a) {
    const stage = stageKey(a.stage);
    return {
      text: tr('ai.card.skill.stage_body', { stage: stageName(stage) }),
      fields: await tryOut(tx, userId, async (sp, ctx) => [
        ...beforeAfter(
          using(await stageView(sp, ctx, userId, stage)),
          using(await saveStageBodyTx(sp, ctx, userId, stage, writing(a))),
        ),
        ...editRows(a),
      ]),
    };
  },
});
