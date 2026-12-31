// 「Skills」页和「全局 AI」里操作的对象：技能、固定环节。页面给编号，人和 AI 说的是名字；看不见的项目自己的规则由数据库的
// 行级权限挡着，这里查不到。
import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import { Type, type Static } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { projects, skills } from '../../db/schema/index.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { namedIn } from '../../service/named.ts';
import { draftOf } from '../../service/skill-service.ts';
import { SKILL_STAGES } from '../../service/skill-stages.ts';
import type { TargetKind } from '../define.ts';
import { ID, row, said } from '../settings/targets.ts';

type Skill = typeof skills.$inferSelect;

export const SkillRef = said('哪个技能，用人说的名字；人没说就先问');

/** 没归档的技能；还没发布过的叫草稿里改好的名字，项目自己的和别的重名就写上项目 */
async function here(tx: Tx) {
  const rows = await tx
    .select({ s: skills, project: projects.name })
    .from(skills)
    .leftJoin(projects, eq(projects.id, skills.projectId))
    .where(and(isNull(skills.deletedAt), ne(skills.status, 'archived')))
    .orderBy(asc(skills.createdAt), asc(skills.skillKey));
  const all = rows.map((r) => ({ ...r, name: nameOf(r.s) }));
  return all.map(({ s, project, name }) => ({
    s,
    id: s.id,
    name: project && all.some((x) => x.s !== s && x.name === name) ? `${name}（${project}）` : name,
  }));
}
export const nameOf = (s: Skill) => (s.status === 'draft' ? draftOf(s)?.name : null) ?? s.name;

/** `first`：先在这些里找，没有再看别的——别的做不了，由做事的代码说原因 */
async function idIn(tx: Tx, ref: string, first: (s: Skill) => boolean) {
  if (ID.test(ref)) return ref;
  const all = await here(tx);
  const some = all.filter((x) => first(x.s));
  const want = ref.trim().toLowerCase();
  const pool = some.some((x) => x.name.toLowerCase().includes(want)) ? some : all;
  return namedIn(pool, ref, 'skill.named').id;
}

/** 固定环节能照的：整个空间的、发布过的 */
export const forStage = (tx: Tx, ref: string) =>
  idIn(tx, ref, (s) => !s.projectId && s.status === 'active');

const skill = (first: (s: Skill) => boolean): TargetKind<Skill> => ({
  type: 'skill',
  async find(tx, ref, lock) {
    const id = await idIn(tx, ref, first);
    const q = tx
      .select()
      .from(skills)
      .where(and(eq(skills.id, id), isNull(skills.deletedAt)));
    const [s] = await (lock ? q.for('update') : q);
    if (!s) throw new ApiFailure(404, 'skill.not_found');
    return s;
  },
});
export const SKILL = skill(() => true);
/** 能改的：内置的那几份只能复制 */
export const OWN_SKILL = skill((s) => s.provenance !== 'official');

export const officialNo = (s: Skill) =>
  s.provenance === 'official' ? { status: 409, code: 'skill.official_read_only' } : null;

// ---------- 固定环节 ----------

export const stageName = (stage: string) => tr(`sk.use.stage.${stage}`);
export const StageRef = said(
  '哪个环节：分诊、搭界面、AI 同事、定时、认出同一个问题、二次审查、从纠正里学；人没说清就先问',
);
export function stageKey(ref: string): string {
  const want = ref.trim();
  const s = SKILL_STAGES.find((x) => x.stage === want || stageName(x.stage) === want);
  if (!s) throw new ApiFailure(404, 'skill.stage_unknown');
  return s.stage;
}

// ---------- 改正文 ----------

export const BODY_CHARS = 20_000;
/** AI 改正文只说改哪几处：没读到的部分不会被它盖掉 */
export const Edits = {
  edits: Type.Optional(
    Type.Array(
      Type.Object(
        {
          old: Type.String({
            minLength: 1,
            maxLength: BODY_CHARS,
            description: '现在的原文，一字不差，只出现一次',
          }),
          new: Type.String({ maxLength: BODY_CHARS, description: '换成什么；空的就是删掉' }),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 20, description: '改哪几处；先读过现在的内容再写' },
    ),
  ),
  add: Type.Optional(
    Type.String({ minLength: 1, maxLength: BODY_CHARS, description: '接在最后面的内容' }),
  ),
};
export type Edits = { [K in keyof typeof Edits]?: Static<(typeof Edits)[K]> };

const short = (text: string) => (text.length > 40 ? `${text.slice(0, 40)}…` : text);

export function edited(now: string, { edits = [], add }: Edits): string {
  let body = now;
  for (const e of edits) {
    const parts = body.split(e.old);
    if (parts.length !== 2)
      throw new ApiFailure(409, parts.length < 2 ? 'skill.text_not_found' : 'skill.text_repeated', {
        text: short(e.old),
      });
    body = parts.join(e.new);
  }
  if (add) body = `${body.trimEnd()}\n${add}`;
  if (!body.trim()) throw new ApiFailure(400, 'skill.text_empty');
  if (body.length > BODY_CHARS) throw new ApiFailure(413, 'skill.text_too_long', { n: BODY_CHARS });
  return body;
}

export const editRows = ({ edits = [], add }: Edits) => [
  ...edits.flatMap((e) => [
    row('skill_old', e.old),
    row('skill_new', e.new || tr('ai.card.skill.removed')),
  ]),
  ...(add ? [row('skill_add', add)] : []),
];
