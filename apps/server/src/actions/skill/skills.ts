// Dock「Skills」里的事：从链接读一份、新建、复制、改草稿、发布。做事的代码在 service/skill-service.ts。AI 写的都先是草稿，
// 发布要人点确认；它改正文只说改哪几处，没读到的部分不会被盖掉。
import {
  CreateSkillRequest,
  ImportSkillLinkRequest,
  maskSecrets,
  SaveSkillDraftRequest,
  SkillRolloutRequest,
  type SkillLinkFile,
} from '@cloudcraft/core-protocol';
import { and, desc, eq } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { skills, skillVersions } from '../../db/schema/index.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import {
  canManageSkills,
  copySkillTx,
  createSkillTx,
  draftOf,
  rolloutSkillTx,
  saveSkillDraftTx,
  skillDetailTx,
} from '../../service/skill-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { idsOf, tryOut } from '../plugins/targets.ts';
import { changes, list, PROJECT, row, undoOf, type Change } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import {
  edited,
  editRows,
  Edits,
  nameOf,
  officialNo,
  OWN_SKILL,
  SKILL,
  SkillRef,
} from './targets.ts';

type Skill = typeof skills.$inferSelect;
const closed = { additionalProperties: false };
const MANAGE = 'core:projects:manage' as const;
const page = 'skills';
const versionSaid = (no: number) => tr('ai.card.skill.version', { no });

const Link = ImportSkillLinkRequest.properties.url;

export const readLink = defineAction({
  id: 'skills.read_link',
  fix: 'none',
  page,
  description:
    '读一个文件链接，看里面的技能（规则、做法）写了什么。只认空间接好的代码平台上的 .md、.txt 文件；读完什么都不存。',
  use_when: '人给了一个文件链接，想先看看写的是什么，再决定要不要。',
  not_for: '把链接里的存成技能（新建技能时直接给链接，不用先读）；读网页；读仓库里的代码。',
  examples: [
    {
      say: '看看这个链接里的规范写了什么 http://code.test/team/rules.md',
      args: { url: 'http://code.test/team/rules.md' },
    },
    {
      say: '帮我读一下 http://code.test/team/release.md 这份做法',
      args: { url: 'http://code.test/team/release.md' },
    },
    {
      say: 'http://code.test/team/api.md 讲的是啥，先别存',
      args: { url: 'http://code.test/team/api.md' },
    },
  ],
  input: Type.Object({ url: { ...Link, description: '文件的网址，照人给的写' } }, closed),
  level: 'direct',
  permission: MANAGE,
  taints: 'files',
  on: SPACE,
  ref: null,
  check: async () => null,
  repeat: 'safe',
  prepare: (host, who, _space, a) => host.vault.setting(who, 'skill_link', a),
  run: async (_tx, _ctx, _userId, _space, _a, { prepared }) => ({
    name: prepared.file_name,
    path: prepared.path,
    text: maskSecrets(prepared.text).text,
  }),
  card: async (_tx, _userId, _space, a) => ({
    text: tr('ai.card.skill.read_link'),
    fields: [row('url', a.url)],
  }),
});

const C = CreateSkillRequest.properties;
export const create = defineAction({
  id: 'skills.create',
  page,
  description:
    '新建一个技能，存成草稿：内容由你写，或者从一个文件链接导入（给链接就不用写内容，照原文存）。草稿哪里都不生效，发布以后才用得上。',
  use_when: '人要把一套规则、做法写成新的技能，或者把链接里的那份收进来。',
  not_for: '改已经有的技能；照着现有的改一份（那是复制）；只记住一条要求；发布。',
  examples: [
    {
      say: '新建一个技能叫「提交前自查」，写上：先跑一遍测试，再看改动里有没有多余的文件',
      args: {
        name: '提交前自查',
        body: '# 提交前自查\n1. 先跑一遍测试。\n2. 看改动里有没有多余的文件。',
      },
    },
    {
      say: '把 http://code.test/team/rules.md 导进来，做成技能「团队规范」',
      args: { name: '团队规范', link: 'http://code.test/team/rules.md' },
    },
    {
      say: '写个技能「改接口先看文档」，内容就一条：动接口之前先读接口文档',
      args: { name: '改接口先看文档', body: '# 改接口先看文档\n动接口之前先读接口文档。' },
    },
  ],
  input: Type.Object(
    {
      name: { ...C.name, description: '技能的名字' },
      description: Type.Optional(
        Type.String({ maxLength: 200, description: '什么时候用它，一句话' }),
      ),
      body: Type.Optional({ ...C.body, description: '内容，Markdown；照人说的写，没说的不编' }),
      link: Type.Optional({ ...Link, description: '从哪个文件链接导入；给了就不写 body' }),
      skill_key: C.skill_key,
      project_id: C.project_id,
      load_mode: Type.Optional(C.load_mode),
      default_on: C.default_on,
      summary: C.summary,
      draft: C.draft,
      origin: C.origin,
    },
    closed,
  ),
  page_only: ['skill_key', 'project_id', 'load_mode', 'default_on', 'summary', 'draft', 'origin'],
  level: 'undoable',
  no_rev: 'new',
  permission: MANAGE,
  on: SPACE,
  ref: null,
  check: async (_tx, _userId, _space, a) =>
    a && !a.body === !a.link ? { status: 400, code: 'skill.body_or_link' } : null,
  repeat: 'safe',
  prepare: async (host, who, _space, a): Promise<SkillLinkFile | null> =>
    a.link ? host.vault.setting(who, 'skill_link', { url: a.link }) : null,
  async run(tx, ctx, userId, _space, a, { prepared, spoken }) {
    const { link, body, load_mode = 'on_demand', ...rest } = a;
    const s = await createSkillTx(tx, ctx, userId, {
      ...rest,
      load_mode,
      body: prepared?.text ?? body!,
      ...(spoken || prepared ? { draft: true } : {}),
      ...(prepared
        ? { origin: { via: 'link', file_name: prepared.file_name, url: link! } }
        : spoken
          ? { origin: { via: 'ai' } }
          : {}),
    });
    return { name: s.name, skill_id: s.id };
  },
  undo: undoOf('skills'),
  card: async (_tx, _userId, _space, a) => ({
    text: tr('ai.card.skill.create', { name: a.name }),
    fields: [
      ...(a.description ? [row('skill_when', a.description)] : []),
      a.link ? row('url', a.link) : row('text', a.body ?? ''),
    ],
  }),
});

export const copy = defineAction({
  id: 'skills.copy',
  page,
  description:
    '把一个技能复制一份来改，存成草稿，名字后面加「副本」。平台内置的也能复制，原来那份不变。',
  use_when: '人想照着某个技能改一份自己的，或者想改平台内置的技能。',
  not_for: '直接改自己的技能；换掉某个环节照的做法；新建一个空的。',
  examples: [
    { say: '把「前端规范」复制一份，我想改改', args: { skill: '前端规范' } },
    { say: '照着接口约定那个技能再来一份', args: { skill: '接口约定' } },
    { say: '内置的「最小改动修复」我想改成自己的，先复制一份', args: { skill: '最小改动修复' } },
  ],
  input: Type.Object({ skill: SkillRef }, closed),
  level: 'undoable',
  no_rev: 'new',
  permission: MANAGE,
  whole_space: true,
  on: SKILL,
  ref: 'skill',
  check: async () => null,
  async run(tx, ctx, userId, s) {
    const made = await copySkillTx(tx, ctx, userId, s.id);
    return { from: nameOf(s), name: made.name, skill_id: made.id };
  },
  undo: undoOf('skills'),
  card: async (_tx, _userId, s) => ({
    text: tr('ai.card.skill.copy', { name: nameOf(s) }),
    fields: [],
  }),
});

const latestOf = async (tx: Tx, skillId: string) =>
  (
    await tx
      .select()
      .from(skillVersions)
      .where(eq(skillVersions.skillId, skillId))
      .orderBy(desc(skillVersions.versionNo))
      .limit(1)
  )[0]!;

const D = SaveSkillDraftRequest.properties;
interface DraftArgs extends Edits {
  name?: string;
  description?: string;
  body?: string;
  rev?: number;
}
/** 现在写着什么（有草稿看草稿），改完是什么；页面送的是整份 */
async function draftAfter(tx: Tx, s: Skill, a: DraftArgs) {
  const now = draftOf(s) ?? {
    name: s.name,
    description: s.description,
    body: (await latestOf(tx, s.id)).body,
  };
  const next = {
    name: a.name ?? now.name,
    description: a.description ?? now.description,
    body: edited(a.body ?? now.body, a),
  };
  const same = (['name', 'description', 'body'] as const).every((k) => next[k] === now[k]);
  if (same && a.rev === undefined) throw new ApiFailure(409, 'skill.nothing_changed');
  return { now, next };
}

export const editDraft = defineAction({
  id: 'skills.edit_draft',
  page,
  description:
    '改一个技能，存成草稿：换名字、换用途、改其中几处、在后面加内容。在现在的草稿上接着改，没有草稿就从最新版改起。发布以后才生效。',
  use_when: '人要给某个技能加一条、改一句、删一段，或者换个名字。',
  not_for:
    '发布；改平台内置的（先复制一份）；整份重写（到这个技能的话题里出建议稿）；改分诊、AI 同事这些环节的做法。',
  examples: [
    {
      say: '「前端规范」最后加一条：图片都要写说明文字',
      args: { skill: '前端规范', add: '图片都要写说明文字' },
    },
    {
      say: '把前端规范里的「第一版」改成「正式版」',
      args: { skill: '前端规范', edits: [{ old: '第一版', new: '正式版' }] },
    },
    {
      say: '接口约定这个技能改名叫「接口规范」',
      args: { skill: '接口约定', name: '接口规范' },
    },
  ],
  input: Type.Object(
    {
      skill: SkillRef,
      name: Type.Optional({ ...D.name, description: '新的名字；没说就不写' }),
      description: Type.Optional({ ...D.description, description: '什么时候用它；没说就不写' }),
      ...Edits,
      body: Type.Optional(D.body),
      rev: Type.Optional(D.rev),
      lesson_ids: D.lesson_ids,
    },
    closed,
  ),
  page_only: ['body', 'rev', 'lesson_ids'],
  level: 'undoable',
  permission: MANAGE,
  whole_space: true,
  on: OWN_SKILL,
  ref: 'skill',
  check: async (tx, _userId, s, a) =>
    officialNo(s) ?? (a && (await refusalFrom(() => draftAfter(tx, s, a)))),
  async run(tx, ctx, userId, s, a) {
    const { next } = await draftAfter(tx, s, a);
    await saveSkillDraftTx(tx, ctx, userId, s.id, {
      ...next,
      rev: a.rev ?? s.rev,
      ...(a.lesson_ids ? { lesson_ids: a.lesson_ids } : {}),
    });
    return { name: next.name, skill_id: s.id };
  },
  undo: undoOf('skills'),
  async card(tx, _userId, s, a) {
    const { now, next } = await draftAfter(tx, s, a);
    const named = (
      [
        [tr('ai.card.f.name'), now.name, next.name],
        [tr('ai.card.f.skill_when'), now.description, next.description],
      ] as Change[]
    ).filter(([, was, is]) => was !== is);
    return {
      text: tr('ai.card.skill.edit_draft', { name: nameOf(s) }),
      fields: [...(named.length ? changes(named) : []), ...editRows(a)],
    };
  },
});

const R = SkillRolloutRequest.properties;
interface PublishArgs {
  projects?: string[];
  version_no?: number;
  rev?: number;
  publish_draft?: boolean;
  version_id?: string;
  note?: string;
  uses?: SkillRolloutRequest['projects'];
}
/** 页面送的是选好的；AI 没说哪一版的，发布草稿，一次都没发布过的发布第一版 */
async function rolloutOf(tx: Tx, s: Skill, a: PublishArgs): Promise<SkillRolloutRequest> {
  const { rev, publish_draft, version_id, note, uses } = a;
  if (rev !== undefined) return { rev, publish_draft, version_id, note, projects: uses ?? [] };
  const projects = (await idsOf(tx, PROJECT, a.projects ?? [])).map((project_id) => ({
    project_id,
    enabled: true,
  }));
  if (a.version_no === undefined) {
    if (!draftOf(s) && s.status !== 'draft') throw new ApiFailure(409, 'skill.no_draft');
    return { rev: s.rev, publish_draft: !!draftOf(s), projects };
  }
  const [v] = await tx
    .select({ id: skillVersions.id })
    .from(skillVersions)
    .where(and(eq(skillVersions.skillId, s.id), eq(skillVersions.versionNo, a.version_no)));
  if (!v) throw new ApiFailure(404, 'skill.version_not_found');
  return { rev: s.rev, version_id: v.id, projects };
}

/** 发布出新的一版要整个空间的权限，在哪个项目启用要那个项目的 */
async function mayPublish(tx: Tx, userId: string, req: SkillRolloutRequest) {
  const need = [
    ...(req.publish_draft || !req.projects.length ? [undefined] : []),
    ...req.projects.map((p) => p.project_id),
  ];
  for (const project of need)
    if (!(await canManageSkills(tx, userId, project)))
      throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
}

export const publish = defineAction({
  id: 'skills.publish',
  fix: 'change_back',
  page,
  description:
    '发布一个技能：把草稿发成新的一版，也可以退回以前的某一版。写了项目就同时在那些项目启用这一版；没写的项目，在用旧版的还用旧版。',
  use_when: '人说把改好的技能发布、正式用起来，或者说退回第几版。',
  not_for: '只在一个项目里开关一个发布过的技能；改内容；换某个环节照哪份技能。',
  examples: [
    { say: '「发版说明」这个技能写好了，发布吧', args: { skill: '发版说明' } },
    {
      say: '把发版说明发布，在商城启用',
      args: { skill: '发版说明', projects: ['商城'] },
    },
    {
      say: '前端规范退回第 1 版',
      args: { skill: '前端规范', version_no: 1 },
    },
  ],
  input: Type.Object(
    {
      skill: SkillRef,
      projects: Type.Optional(
        Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
          minItems: 1,
          maxItems: 50,
          description: '同时在哪些项目启用这一版，用人说的名字；没说就不写，只发布',
        }),
      ),
      version_no: Type.Optional(
        Type.Integer({ minimum: 1, description: '退回第几版；发布草稿就不写' }),
      ),
      rev: Type.Optional(R.rev),
      publish_draft: R.publish_draft,
      version_id: R.version_id,
      note: R.note,
      uses: Type.Optional(R.projects),
    },
    closed,
  ),
  page_only: ['rev', 'publish_draft', 'version_id', 'note', 'uses'],
  level: 'confirm',
  permission: null,
  on: OWN_SKILL,
  ref: 'skill',
  check: (tx, userId, s, a) =>
    refusalFrom(async () => {
      if (!a) return;
      // 先看权限，再说有没有草稿
      if (!a.uses?.length && !a.projects) await mayPublish(tx, userId, { rev: 0, projects: [] });
      await mayPublish(tx, userId, await rolloutOf(tx, s, a));
    }),
  async run(tx, ctx, userId, s, a) {
    const req = await rolloutOf(tx, s, a);
    return published(
      await skillDetailTx(tx, ctx, userId, await rolloutSkillTx(tx, ctx, userId, s.id, req)),
      req,
    );
  },
  async card(tx, userId, s, a) {
    const req = await rolloutOf(tx, s, a);
    const d = await tryOut(tx, userId, async (sp, ctx) =>
      skillDetailTx(sp, ctx, userId, await rolloutSkillTx(sp, ctx, userId, s.id, req)),
    );
    const { name, no } = published(d, req);
    const using = d.projects.filter((p) => p.applies);
    return {
      text: tr('ai.card.skill.publish', { name }),
      fields: [
        row(
          'version',
          a.version_no && a.version_no !== no
            ? tr('ai.card.skill.back_to', { from: a.version_no, no })
            : versionSaid(no),
        ),
        row(
          'skill_used',
          using.length
            ? list(using.map((p) => `${p.name} ${versionSaid(p.version_no!)}`))
            : tr('ai.card.none'),
        ),
        // 人点头的就是发出去的全文
        row('text', d.versions.find((v) => v.version_no === no)!.body),
      ],
    };
  },
});

type Detail = Awaited<ReturnType<typeof skillDetailTx>>;
/** 做完是第几版：只在项目里启用旧版的，不出新的一版 */
const published = (d: Detail, { projects, version_id }: SkillRolloutRequest) => {
  const picked = projects.length ? d.versions.find((v) => v.id === version_id) : undefined;
  const on = projects.filter((p) => p.enabled).map((p) => p.project_id);
  const names = d.projects.filter((p) => on.includes(p.project_id)).map((p) => p.name);
  return {
    name: d.name,
    skill_id: d.id,
    no: (picked ?? d.versions[0]!).version_no,
    places: names.length ? list(names) : tr('ai.card.none'),
  };
};
