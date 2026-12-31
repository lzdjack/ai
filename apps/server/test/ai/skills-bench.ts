// 演示空间里「Skills」和「全局 AI」环节做法这一块（action-bench.ts 用）：例子里说到的技能先备好，页面上每个按钮送的是什么也
// 写在这里，页面给的都是编号。「前端规范」「接口约定」在 settings-bench.ts 里建好了。
import type { SkillDetail, SkillList, SkillStageList } from '@cloudcraft/core-protocol';
import { edited, stageKey, type Edits } from '../../src/actions/skill/targets.ts';
import type { PageAt, Press, Ready, Stage } from './action-stages.ts';
import { addSkillVersion } from '../skills.ts';
import { skillFile } from './demo-platforms.ts';

const DRAFT = '发版说明';

/** 前端规范出到第 2 版；发版说明是改过的草稿；定时现在照接口约定 */
async function written({ send, picked, db, s: at }: Ready) {
  await addSkillVersion(db, at.userId, at.workspaceId, picked.get('前端规范')!, {
    body: '前端规范 第一版\n图片要压缩',
  });
  const d = await send<SkillDetail>('POST', '/skills', {
    name: DRAFT,
    load_mode: 'on_demand',
    body: '# 发版说明',
    draft: true,
    origin: { via: 'online' },
  });
  await send('PUT', `/skills/${d.id}/draft`, {
    name: DRAFT,
    description: '写发版说明时',
    body: '# 发版说明\n先写改了什么。',
    rev: d.rev,
  });
  await send('PUT', '/skill-stages/routine', {
    skill_id: picked.get('接口约定'),
    version_no: null,
  });
  for (const s of (await send<SkillList>('GET', '/skills')).items) picked.set(s.name, s.id);
}

/** 打开那个技能的抽屉 */
const opened = (x: PageAt) => x.get<SkillDetail>(`/skills/${x.id(x.args.skill)}`);

const BUTTONS: Record<string, (x: PageAt) => Promise<Press>> = {
  'skills.read_link': async ({ args }) => ({ url: '/skills/read-link', body: args }),
  // 导入链接的：页面先读回来放进编辑框，人点保存
  'skills.create': async ({ args: { name, body, link } }) => ({
    url: '/skills',
    body: {
      name,
      load_mode: 'on_demand',
      draft: true,
      ...(link
        ? {
            body: skillFile(String(link))!.text,
            origin: { via: 'link', file_name: String(link).split('/').pop(), url: link },
          }
        : { body, origin: { via: 'ai' } }),
    },
  }),
  'skills.copy': async ({ args, id }) => ({ url: `/skills/${id(args.skill)}/copy` }),
  'skills.edit_draft': async (x) => {
    const d = await opened(x);
    const now = d.draft ?? { name: d.name, description: d.description, body: d.latest.body };
    return {
      method: 'PUT',
      url: `/skills/${d.id}/draft`,
      body: {
        name: x.args.name ?? now.name,
        description: now.description,
        body: edited(now.body, x.args as Edits),
        rev: d.rev,
      },
    };
  },
  'skills.publish': async (x) => {
    const d = await opened(x);
    const no = x.args.version_no;
    return {
      url: `/skills/${d.id}/rollout`,
      body: {
        rev: d.rev,
        ...(no
          ? { version_id: d.versions.find((v) => v.version_no === no)!.id }
          : { publish_draft: true }),
        projects: ((x.args.projects ?? []) as string[]).map((name) => ({
          project_id: d.projects.find((p) => p.name === name)!.project_id,
          enabled: true,
        })),
      },
    };
  },
  'skills.set_stage': async ({ args, id }) => ({
    method: 'PUT',
    url: `/skill-stages/${stageKey(String(args.stage))}`,
    body: { skill_id: args.skill ? id(args.skill) : null, version_no: args.version_no ?? null },
  }),
  'skills.stage_body': async ({ args, get }) => {
    const stage = stageKey(String(args.stage));
    const at = (await get<SkillStageList>('/skill-stages')).items.find((x) => x.stage === stage)!;
    const d = await get<SkillDetail>(`/skills/${at.skill_id}`);
    const now = d.versions.find((v) => v.version_no === at.version_no)!;
    return {
      method: 'PUT',
      url: `/skill-stages/${stage}/body`,
      body: {
        body: edited(now.body, args as Edits),
        base_skill_id: at.skill_id,
        base_version_no: at.version_no,
      },
    };
  },
};

const NOW =
  "select to_jsonb(skills) - '{rev,updated_at}'::text[] as row from skills where workspace_id = $1 and deleted_at is null order by id";

export const SKILL_STAGES: Record<string, Stage> = Object.fromEntries(
  Object.entries(BUTTONS).map(([id, press]) => [
    id,
    { ready: written, now: NOW, press, ...(id === 'skills.read_link' ? { asks: true } : {}) },
  ]),
);
