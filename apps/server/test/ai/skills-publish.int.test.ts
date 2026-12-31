// 发布技能、换环节照的技能、改环节的做法：各过一遍共用的检查。另看：没说的项目不跟着换；权限按项目算；出卡以后草稿又改了，
// 点了也不发。
import type { SkillDetail, SkillStageList } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { publish } from '../../src/actions/skill/skills.ts';
import { setStage, stageBody } from '../../src/actions/skill/stages.ts';
import type { DemoSpace } from './action-bench.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([publish, setStage, stageBody]);

const read = async <T>(s: DemoSpace, url: string) =>
  (await bench().call(s, s.userId, 'GET', url)).body as T;
const skill = (s: DemoSpace, name: string) =>
  read<SkillDetail>(s, `/skills/${s.picked.get(name)!}`);
const stage = async (s: DemoSpace, key: string) =>
  (await read<SkillStageList>(s, '/skill-stages')).items.find((x) => x.stage === key)!;
const say = (s: DemoSpace, a: Parameters<typeof checkActions>[0][number], args: object) =>
  bench().talk(s, s.userId, a, args as Record<string, unknown>);

it('在用旧版的项目，说了才换新版；没有草稿的不发', async () => {
  const s = await bench().demoSpace(publish);
  const used = async () =>
    (await skill(s, '发版说明')).projects.find((p) => p.name === '商城')!.version_no;
  expect(await say(s, publish, { skill: '发版说明', projects: ['商城'] })).toBeNull();
  expect(await used()).toBe(2);
  expect(await say(s, publish, { skill: '发版说明' })).toBe('skill.no_draft');
  expect(await say(s, publish, { skill: '发版说明', version_no: 9 })).toBe(
    'skill.version_not_found',
  );
  expect(await say(s, publish, { skill: '发版说明', version_no: 1 })).toBeNull();
  const d = await skill(s, '发版说明');
  expect(d.latest).toMatchObject({ version_no: 3, body: '# 发版说明' });
  expect(await used()).toBe(2);
  expect(await say(s, publish, { skill: '最小改动修复' })).toBe('skill.no_draft');
}, 60_000);

it('卡上写着要发的全文和各项目用的版本；出卡以后草稿又改了，点了也不发', async () => {
  const b = bench();
  const s = await b.demoSpace(publish);
  const d = await skill(s, '发版说明');
  const no = await b.talk(
    s,
    s.userId,
    publish,
    { skill: '发版说明', projects: ['商城'] },
    {
      unasked: {
        by: 'pc',
        async card(said) {
          expect(said.fields.map((f) => f.value)).toEqual([
            '第 2 版',
            '商城 第 2 版',
            d.draft!.body,
          ]);
          const { name, description, body } = d.draft!;
          const r = await b.call(s, s.userId, 'PUT', `/skills/${d.id}/draft`, {
            body: { name, description, body: `${body}！`, rev: d.rev },
          });
          expect(r.status).toBe(200);
        },
      },
    },
  );
  expect(no).toBe('action.card_changed');
  expect((await skill(s, '发版说明')).status).toBe('draft');
}, 60_000);

it('只管一个项目的人：能在那个项目启用发布过的，发不了新的一版', async () => {
  const b = bench();
  const s = await b.demoSpace(publish);
  await b.su.query(
    `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
     values ($1, $2, 'core:projects:manage', 'project', $3)`,
    [s.workspaceId, s.viewer, s.projectId],
  );
  const by = (args: Record<string, unknown>) => b.talk(s, s.viewer, publish, args);
  expect(await by({ skill: '发版说明', projects: ['商城'] })).toBe('auth.forbidden');
  expect(await by({ skill: '前端规范', version_no: 1 })).toBe('auth.forbidden');
  expect(await by({ skill: '前端规范', version_no: 1, projects: ['商城'] })).toBeNull();
  expect((await skill(s, '前端规范')).latest.version_no).toBe(2);
}, 60_000);

it('改内置的环节做法：写进团队自己的那份，内置的不变；草稿、说不清的环节换不了', async () => {
  const s = await bench().demoSpace(stageBody);
  const was = await stage(s, 'triage');
  expect(was.builtin).toBe(true);
  const text = (await read<SkillDetail>(s, `/skills/${was.skill_id}`)).latest.body;
  expect(await say(s, stageBody, { stage: '分诊', add: '先看报错时间。' })).toBeNull();
  const now = await stage(s, 'triage');
  expect(now).toMatchObject({ builtin: false, version_no: 1 });
  const body = async (id: string) => (await read<SkillDetail>(s, `/skills/${id}`)).latest.body;
  expect(await body(now.skill_id)).toBe(`${text.trimEnd()}\n先看报错时间。`);
  expect(await body(was.skill_id)).toBe(text);

  for (const [a, args, no] of [
    [setStage, { stage: '分诊', skill: '发版说明' }, 'skill.stage_unavailable'],
    [setStage, { stage: '修复', skill: '前端规范' }, 'skill.stage_unknown'],
    [
      stageBody,
      { stage: '分诊', edits: [{ old: '这里没有这句话', new: 'x' }] },
      'skill.text_not_found',
    ],
    [stageBody, { stage: '分诊' }, 'skill.nothing_changed'],
  ] as const)
    expect(await say(s, a, args)).toBe(no);
  expect(await say(s, setStage, { stage: '分诊' })).toBeNull();
  expect(await stage(s, 'triage')).toMatchObject({ skill_id: was.skill_id, builtin: true });
}, 60_000);
