// 一个项目自己的几样：没负责人怎么办、开关技能（做完能撤回），截图保留、移除仓库、删项目（先确认）。
import {
  DeleteProjectQuery,
  EvidenceRetention,
  PROJECT_NO_OWNER_POLICIES,
  type ProjectNoOwnerPolicy,
} from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import type { Tx } from '../../db/client.ts';
import type { projects } from '../../db/schema/index.ts';
import { evidenceUsage } from '../../repo/evidence-repo.ts';
import { saveEvidenceRetention } from '../../service/evidence-retention-service.ts';
import { tr } from '../../service/i18n.ts';
import { memberNamed } from '../../service/named.ts';
import {
  fallbackOwnerFits,
  noOwnerText,
  saveProjectNoOwnerPolicy,
} from '../../service/project-owner-policy-service.ts';
import { projectSkillSettable, setProjectSkill, skillNamed } from '../../service/skill-service.ts';
import {
  deleteProject,
  deleteRepo,
  projectIdle,
  projectsUsing,
  repoUnused,
} from '../../service/source-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { defineAction, refusalFrom } from '../define.ts';
import {
  ID,
  beforeAfter,
  list,
  PROJECT,
  ProjectRef,
  REPO,
  Rev,
  row,
  said,
  undoOf,
} from './targets.ts';

const closed = { additionalProperties: false };
const MANAGE = 'core:projects:manage' as const;
type Project = typeof projects.$inferSelect;

// ---------- 没负责人的单 ----------

const ownerPlan = async (
  tx: Tx,
  userId: string,
  p: Project,
  a: { policy: ProjectNoOwnerPolicy; owner?: string; rev?: number },
) => ({
  policy: a.policy,
  fallback_owner_user_id:
    a.policy !== 'fallback' || !a.owner
      ? null
      : a.owner.trim() === '我'
        ? userId
        : ID.test(a.owner)
          ? a.owner
          : await memberNamed(tx, p.id, a.owner, 'project.owner'),
  rev: a.rev,
});

export const noOwner = defineAction({
  id: 'settings.no_owner',
  page: 'project_settings',
  description:
    '改这个项目收进来的单没写负责人时怎么办：自动算给最像的人、排队等认领，或者先交给一个人。从排队改成另外两种，正在排队的单会马上开始修。',
  use_when: '人说没人负责的单以后怎么处理。',
  not_for: '改某一张单的负责人；改自动采集规则。',
  examples: [
    { say: '商城没负责人的单先排队，等人来认领', args: { project: '商城', policy: 'wait' } },
    {
      say: '商城以后没人负责的单都先交给王敏',
      args: { project: '商城', policy: 'fallback', owner: '王敏' },
    },
    { say: '商城没写负责人的单自动派给最合适的人', args: { project: '商城', policy: 'auto' } },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      policy: Type.Enum([...PROJECT_NO_OWNER_POLICIES], {
        description: 'auto 自动算给最像的人；wait 排队等认领；fallback 先交给指定的人',
      }),
      owner: Type.Optional(said('policy 是 fallback 时先交给谁：人说的名字，说自己就写「我」')),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  level: 'undoable',
  permission: MANAGE,
  on: PROJECT,
  ref: 'project',
  check: (tx, userId, p, a) =>
    refusalFrom(async () => a && fallbackOwnerFits(tx, p.id, await ownerPlan(tx, userId, p, a))),
  async run(tx, ctx, userId, p, a) {
    const want = await ownerPlan(tx, userId, p, a);
    await saveProjectNoOwnerPolicy(tx, ctx, p.id, want);
    return {
      project: p.name,
      how: await noOwnerText(tx, want.policy, want.fallback_owner_user_id),
    };
  },
  undo: undoOf('projects'),
  async card(tx, userId, p, a) {
    const want = await ownerPlan(tx, userId, p, a);
    return {
      text: tr('ai.card.no_owner', { project: p.name }),
      fields: beforeAfter(
        await noOwnerText(tx, p.noOwnerPolicy, p.fallbackOwnerUserId),
        await noOwnerText(tx, want.policy, want.fallback_owner_user_id),
      ),
    };
  },
});

// ---------- 技能 ----------

const wantSkill = (a: { on: boolean; version_id?: string | null }) => ({
  enabled: a.on,
  version_id: a.version_id,
});
const state = (on: boolean) => tr(on ? 'ol.val.on' : 'ol.val.off');

export const toggleSkill = defineAction({
  id: 'settings.toggle_skill',
  page: 'project_settings',
  description: '在一个项目里启用或停用一个技能，从下一轮修复开始算。别的项目不受影响。',
  use_when: '人说某个项目要用、或者不要用某个技能（规则、做法）。',
  not_for: '改技能的内容、新建技能；给整个空间开关。',
  examples: [
    {
      say: '商城启用「前端规范」这个技能',
      args: { project: '商城', skill: '前端规范', on: true },
    },
    {
      say: '商城别用接口约定那个技能了',
      args: { project: '商城', skill: '接口约定', on: false },
    },
    {
      say: '在商城里把前端规范关掉',
      args: { project: '商城', skill: '前端规范', on: false },
    },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      skill: said('哪个技能，用人说的名字'),
      on: Type.Boolean({ description: 'true 启用，false 停用' }),
      version_id: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    },
    closed,
  ),
  page_only: ['version_id'],
  level: 'undoable',
  no_rev: 'pick',
  permission: MANAGE,
  on: PROJECT,
  ref: 'project',
  check: (tx, _userId, p, a) =>
    refusalFrom(
      async () =>
        a && projectSkillSettable(tx, p.id, (await skillNamed(tx, p.id, a.skill)).id, wantSkill(a)),
    ),
  async run(tx, ctx, _userId, p, a) {
    const s = await skillNamed(tx, p.id, a.skill);
    await setProjectSkill(tx, ctx, p.id, s.id, wantSkill(a));
    return { project: p.name, skill: s.name, state: state(a.on) };
  },
  undo: undoOf('project_skills'),
  async card(tx, _userId, p, a) {
    const s = await skillNamed(tx, p.id, a.skill);
    return {
      text: tr('ai.card.toggle_skill', { project: p.name, skill: s.name }),
      fields: beforeAfter(state(s.on), state(a.on)),
    };
  },
});

// ---------- 截图和录像保留 ----------

type Keep = Static<typeof EvidenceRetention>;
const kept = (p: Project): Keep => ({
  purge: p.evidencePurge,
  keep_days: p.evidenceKeepDays,
  keep_from: p.evidenceKeepFrom as Keep['keep_from'],
  purge_hour: p.evidencePurgeHour,
});
/** 只说天数，就是要到期删；没说的几项照现在的 */
const wantKeep = (p: Project, a: Partial<Keep>): Keep => {
  const now = kept(p);
  return {
    purge: a.purge ?? (a.keep_days !== undefined || now.purge),
    keep_days: a.keep_days ?? now.keep_days,
    keep_from: a.keep_from ?? now.keep_from,
    purge_hour: a.purge_hour ?? now.purge_hour,
  };
};
const keepText = (k: Keep) =>
  k.purge
    ? tr('ai.card.keep.on', {
        n: k.keep_days,
        from: tr(`er.from.${k.keep_from}`),
        hour: k.purge_hour,
      })
    : tr('ai.card.keep.off');
const keep = EvidenceRetention.properties;

export const keepEvidence = defineAction({
  id: 'settings.keep_evidence',
  fix: 'change_back',
  page: 'project_settings',
  description:
    '改这个项目的截图和录像保留多久，到期每天自动删；删掉的不能恢复。也能改回一直保留。只说天数就是打开自动删除。',
  use_when: '人说截图、录像要留几天，或者不要自动删。',
  not_for: '删某一张单的附件；改日志设置。',
  examples: [
    { say: '商城的截图和录像保留 60 天', args: { project: '商城', keep_days: 60 } },
    { say: '商城的截图录像别自动删了，一直留着', args: { project: '商城', purge: false } },
    {
      say: '商城的录像从拍下那天算，留 30 天',
      args: { project: '商城', keep_days: 30, keep_from: 'captured' },
    },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      keep_days: Type.Optional(
        Type.Integer({ ...keep.keep_days, description: '留几天；人没说就不写' }),
      ),
      purge: Type.Optional(
        Type.Boolean({ description: '到期自动删：人说不要自动删才写 false，说了天数不用写' }),
      ),
      keep_from: Type.Optional(
        Type.Enum(['ticket_end', 'captured'], {
          description: '从哪天算：ticket_end 工单结束那天，captured 拍下那天；人没说就不写',
        }),
      ),
      purge_hour: Type.Optional(
        Type.Integer({ ...keep.purge_hour, description: '每天几点删；人没说就不写' }),
      ),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  level: 'confirm',
  permission: MANAGE,
  on: PROJECT,
  ref: 'project',
  check: async (_tx, _userId, _p, a) =>
    a && Object.keys(a).every((k) => k === 'project' || k === 'rev')
      ? { status: 400, code: 'action.nothing_said' }
      : null,
  async run(tx, ctx, _userId, p, a) {
    const want = wantKeep(p, a);
    await saveEvidenceRetention(tx, ctx, p.id, { ...want, rev: a.rev });
    return { project: p.name, how: keepText(want) };
  },
  async card(tx, _userId, p, a) {
    const want = wantKeep(p, a);
    const due = want.purge ? await evidenceUsage(tx, p.id, want) : null;
    return {
      text: tr('ai.card.keep', { project: p.name }),
      fields: [
        ...beforeAfter(keepText(kept(p)), keepText(want)),
        ...(due
          ? [
              row(
                'deletes',
                due.screenshots || due.videos
                  ? tr('ai.card.keep.due', { screenshots: due.screenshots, videos: due.videos })
                  : tr('er.preview.none'),
              ),
            ]
          : []),
      ],
    };
  },
});

// ---------- 移除仓库、删项目 ----------

export const removeRepo = defineAction({
  id: 'settings.remove_repo',
  fix: 'restore',
  page: 'project_settings',
  description:
    '把一个代码仓库移出空间，所有项目都不再用它。代码平台上的代码不动，能在「操作记录」里恢复。',
  use_when: '人说某个仓库不用了、要移除。',
  not_for: '删代码平台上的仓库；删项目；只是不让 AI 改代码。',
  examples: [
    { say: '把 demo/web 这个仓库移除', args: { repo: 'demo/web' } },
    { say: 'demo/admin 已经不维护了，从云匠里移出去', args: { repo: 'demo/admin' } },
    { say: '去掉仓库 demo/web，以后不修它了', args: { repo: 'demo/web' } },
  ],
  input: Type.Object({ repo: said('哪个仓库：它的路径，例如 demo/web') }, closed),
  level: 'confirm',
  permission: MANAGE,
  whole_space: true,
  on: REPO,
  ref: 'repo',
  check: (tx, _userId, r) => refusalFrom(() => repoUnused(tx, r.id)),
  async run(tx, ctx, _userId, r) {
    const { event_id } = await deleteRepo(tx, ctx, r);
    return { repo: r.path, event_id };
  },
  async card(tx, _userId, r) {
    const used = await projectsUsing(tx, r.id);
    return {
      text: tr('ai.card.remove_repo', { repo: r.path }),
      fields: beforeAfter(
        used.length
          ? tr('ai.card.remove_repo.now', { projects: list(used) })
          : tr('ai.card.remove_repo.unused'),
        tr('ai.card.remove_repo.after'),
      ),
    };
  },
});

export const removeProject = defineAction({
  id: 'settings.delete_project',
  fix: 'restore',
  page: 'project_settings',
  description: '删掉整个项目：不再收单，仓库、环境和流程一起进回收站。能在「操作记录」里恢复。',
  use_when: '人明确说要删掉某个项目。',
  not_for: '移除一个仓库；取消工单；暂停收单。',
  examples: [
    { say: '把商城这个项目删掉', args: { project: '商城' } },
    { say: '商城项目不做了，删除', args: { project: '商城' } },
    { say: '删除项目「商城」', args: { project: '商城' } },
  ],
  input: Type.Object(
    { project: ProjectRef, reason: DeleteProjectQuery.properties.reason, rev: Rev },
    closed,
  ),
  page_only: ['reason', 'rev'],
  level: 'confirm',
  permission: MANAGE,
  whole_space: true,
  on: PROJECT,
  ref: 'project',
  check: (tx, _userId, p) =>
    refusalFrom(async () => {
      try {
        await projectIdle(tx, p.id);
      } catch (e) {
        if (!(e instanceof ApiFailure) || e.code !== 'project.busy') throw e;
        const { tickets } = e.data as { tickets: { key: string }[] };
        throw new ApiFailure(e.status, e.code, {
          tickets,
          n: tickets.length,
          list: list(tickets.slice(0, 5).map((x) => x.key)),
        });
      }
    }),
  async run(tx, ctx, _userId, p, a) {
    const { event_id } = await deleteProject(tx, ctx, p, a);
    return { project: p.name, event_id };
  },
  card: async (_tx, _userId, p) => ({
    text: tr('ai.card.delete_project', { project: p.name }),
    fields: [row('after', tr('project.delete.c1')), row('undo', tr('project.delete.sub'))],
  }),
});
