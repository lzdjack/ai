// Skill 没有类型（docs/06 §16.20.1 第 1～8 条）：修单只看得到启用的，固定环节照选定的那份、用不了退回内置，
// 定时按名字找任意一份发布过的，读 Skill 只读得到发布版，草稿只在改它的话题里读得到，目录有上限。
import crypto from 'node:crypto';
import os from 'node:os';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { WorkflowGraph } from '@cloudcraft/core-protocol';
import { workTools } from '../src/ai/work-tools.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { skills } from '../src/db/schema/index.ts';
import { softDelete } from '../src/db/write.ts';
import { createAiTopic } from '../src/service/ai-colleague-service.ts';
import { cardSkill } from '../src/service/ai-routine-service.ts';
import {
  addSkillVersion,
  configureSkills,
  createSkill,
  roundSkills,
  rolloutSkill,
  saveSkillDraft,
  setProjectSkill,
  skillDetail,
  workspaceSkillList,
} from '../src/service/skill-service.ts';
import {
  listSkillStages,
  resolveStageSkill,
  setSkillStage,
  type SkillStageKey,
} from '../src/service/skill-stages.ts';
import { localVault } from '../src/service/vault.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let S: Space;
let n = 0;
const DEFAULTS = { catalogMax: 30, staleDays: 60 };

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  su = new pg.Pool({ connectionString: t.superUrl, max: 2 });
});
beforeEach(async () => {
  S = await seedSpace(db, `skill-stages-${++n}`);
});
afterEach(() => configureSkills(DEFAULTS));
afterAll(async () => {
  await db?.close();
  await su?.end();
  await t?.drop();
});

const make = (name: string, o: { draft?: boolean; body?: string; description?: string } = {}) =>
  createSkill(db, S.userId, S.workspaceId, {
    name,
    description: o.description ?? `${name}的用途`,
    body: o.body ?? `${name} 第一版`,
    load_mode: 'on_demand',
    draft: o.draft ?? false,
  });
const list = () => workspaceSkillList(db, S.userId, S.workspaceId, async () => []);
const itemOf = async (id: string) => (await list()).items.find((x) => x.id === id)!;
const enable = (id: string) =>
  setProjectSkill(db, S.userId, S.workspaceId, S.projectId, id, { enabled: true });
/** 一轮修单的那一步拿到的：加载的（rules）和目录里列的 */
const fixStep = async (mounted: string[] = []) => {
  const graph = {
    nodes: [
      {
        key: 'fix',
        node_kind: 'ai_agent',
        config: {},
        skill_bindings: { skills: mounted.map((skill_id) => ({ skill_id, mode: 'merge' })) },
      },
    ],
  } as unknown as WorkflowGraph;
  const r = await withWorkspaceTx(db, S, (tx, ctx) => roundSkills(tx, ctx, S.projectId, graph));
  return r.byNode.fix!;
};
const resolved = (stage: SkillStageKey) =>
  withWorkspaceTx(db, S, (tx, ctx) => resolveStageSkill(tx, ctx, stage));
const set = (stage: string, skill_id: string | null, version_no: number | null = null) =>
  setSkillStage(db, S.userId, S.workspaceId, stage, { skill_id, version_no });
const readSkill = async (skill: string, sessionId: string = crypto.randomUUID()) => {
  const tool = workTools({
    db,
    vault: localVault(db, testSources(), undefined),
    plugins: undefined,
    evidenceDir: os.tmpdir(),
  }).find((x) => x.name === 'read_skill')!;
  const r = await tool.run(
    { skill },
    {
      sessionId,
      userId: S.userId,
      workspaceId: S.workspaceId,
      idempotencyKey: crypto.randomUUID(),
      outlet: { durableSessionId: crypto.randomUUID(), token: 1, callKey: '1' },
      signal: new AbortController().signal,
    },
  );
  return r.text;
};

it('修单只看得到默认开和启用的：内置分诊、搭界面、早报不进目录，任意一份启用后都能用', async () => {
  const own = await make('账单口径');
  const before = await fixStep();
  const names = [...before.rules, ...before.catalog].map((x) => x.name);
  const builtin = (await list()).items.filter((x) =>
    ['intake-triage', 'layout', 'morning-briefing'].includes(x.skill_key),
  );
  expect(builtin).toHaveLength(3);
  for (const b of builtin) expect(names).not.toContain(b.name);
  expect(names).not.toContain('账单口径');

  // 没有类型拦着：自己写的、内置的早报，启用了都进目录
  const brief = builtin.find((x) => x.skill_key === 'morning-briefing')!;
  await enable(own.id);
  await enable(brief.id);
  expect((await fixStep()).catalog.map((x) => x.name)).toEqual(
    expect.arrayContaining(['账单口径', brief.name]),
  );
  expect((await itemOf(own.id)).used_in).toEqual({
    projects: 1,
    stages: [],
    schedules: 0,
    workflows: 0,
  });
  // 发布过就能给定时用；没这份就给出用途最像的几份
  const card = (name: string) => withWorkspaceTx(db, S, (tx, ctx) => cardSkill(tx, ctx, name));
  expect(await card('账单口径')).toEqual({ skill: { id: own.id, version: 1 } });
  const draft = await make('账单周报', { draft: true });
  const miss = await card('账单周报');
  expect(miss.missing!.map((x) => x.name)).toContain('账单口径');
  expect(miss.missing!.length).toBeLessThanOrEqual(5);
  expect((await itemOf(draft.id)).used_in.projects).toBe(0);
});

it('两个环节换一份：跟最新版或固定一版；归档、删除、没这一版都退回内置并写明', async () => {
  const stages = async () =>
    (await listSkillStages(db, S.userId, S.workspaceId)).items.map((x) => [x.stage, x.builtin]);
  expect(await stages()).toEqual([
    ['triage', true],
    ['layout', true],
  ]);
  for (const stage of ['triage', 'layout'] as const) {
    const builtin = await resolved(stage);
    expect(builtin.fallback).toBe(false);
    const own = await make(`团队的 ${stage}`);
    await addSkillVersion(db, S.userId, S.workspaceId, own.id, { body: '第二版' });

    expect(await set(stage, own.id)).toMatchObject({ skill_id: own.id, follows_latest: true });
    expect(await resolved(stage)).toMatchObject({ id: own.id, version: 2, body: '第二版' });
    await addSkillVersion(db, S.userId, S.workspaceId, own.id, { body: '第三版' });
    expect((await resolved(stage)).version).toBe(3);
    await set(stage, own.id, 1);
    expect(await resolved(stage)).toMatchObject({ version: 1, body: `团队的 ${stage} 第一版` });
    expect((await itemOf(own.id)).used_in.stages).toEqual([stage]);
    expect((await itemOf(builtin.id)).used_in.stages).toEqual([]);

    // 换不成：草稿、没有的版本；原来的选择不动
    const draft = await make(`${stage} 草稿`, { draft: true });
    for (const [id, version] of [[draft.id], [own.id, 9]] as const)
      await expect(set(stage, id, version)).rejects.toMatchObject({
        status: 409,
        code: 'skill.stage_unavailable',
      });
    expect((await resolved(stage)).id).toBe(own.id);

    // 选好以后用不了了：环节不停，照内置最新版，页面看得出来
    const back = { ...builtin, fallback: true };
    await su.query("update skills set status='archived' where id=$1", [own.id]);
    expect(await resolved(stage)).toEqual(back);
    await su.query("update skills set status='active' where id=$1", [own.id]);
    expect((await resolved(stage)).id).toBe(own.id);
    await su.query('update skill_stage_bindings set version_no=9 where skill_id=$1', [own.id]);
    expect(await resolved(stage)).toEqual(back);
    await set(stage, own.id);
    await withWorkspaceTx(db, S, (tx, ctx) => softDelete(tx, ctx, skills, own.id));
    expect(await resolved(stage)).toEqual(back);
    const shown = (await listSkillStages(db, S.userId, S.workspaceId)).items;
    expect(shown.find((x) => x.stage === stage)).toMatchObject({ builtin: true, fallback: true });

    await set(stage, null);
    expect(await resolved(stage)).toEqual(builtin);
  }
  await expect(set('review', null)).rejects.toMatchObject({
    status: 404,
    code: 'skill.stage_unknown',
  });
  // 换来换去只有一行，每次都有操作记录
  const rows = await su.query(
    'select stage from skill_stage_bindings where workspace_id=$1 and deleted_at is null',
    [S.workspaceId],
  );
  expect(rows.rows.map((r) => r.stage).sort()).toEqual(['layout', 'triage']);
  const ev = await su.query(
    `select distinct action_kind from events where workspace_id=$1 and entity_type='skill_stage_bindings'`,
    [S.workspaceId],
  );
  expect(ev.rows.map((r) => r.action_kind).sort()).toEqual(['create', 'update']);
});

it('有没发布的草稿时，修单和别处读到的都是发布版；只有改它的话题里读到草稿', async () => {
  const s = await make('表单规范', { body: '只用旧组件' });
  await enable(s.id);
  const rev = (await skillDetail(db, S.userId, S.workspaceId, s.id)).rev;
  await saveSkillDraft(db, S.userId, S.workspaceId, s.id, {
    rev,
    name: '表单新规范',
    description: '草稿的用途',
    body: '改用新组件',
  });
  const step = (await fixStep()).catalog.find((x) => x.name === '表单规范')!;
  expect(step.body).toBe('只用旧组件');
  for (const key of ['表单规范', s.id, step.ref]) {
    const text = await readSkill(key);
    expect(text).toContain('只用旧组件');
    expect(text).not.toContain('改用新组件');
  }
  expect(await readSkill('表单新规范')).not.toContain('改用新组件');

  const only = await make('没发布过', { draft: true, body: '还在写' });
  for (const key of ['没发布过', only.id, only.latest.id])
    expect(await readSkill(key)).not.toContain('还在写');

  const who = { userId: S.userId, workspaceId: S.workspaceId };
  const topic = await createAiTopic(db, who, { skill_id: s.id });
  const mine = await readSkill('表单规范', topic.id);
  expect(mine).toContain('改用新组件');
  expect(mine).toContain('draft, not published');
  // 在这个话题里读别的草稿也不行
  expect(await readSkill('没发布过', topic.id)).not.toContain('还在写');
  const blank = await createAiTopic(db, who, { skill_id: only.id });
  expect(await readSkill('没发布过', blank.id)).toContain('还在写');
});

it('目录超上限只给前几份：节点挂的一定在，同层最近用过的在前；Skills 页写明哪个项目超了', async () => {
  const base = (await fixStep()).catalog.length;
  const made = [];
  for (let i = 1; i <= 8; i++) {
    const s = await make(`规则${i}`);
    await enable(s.id);
    made.push(s);
  }
  const names = (x: { catalog: { name: string }[] }) => x.catalog.map((c) => c.name);
  expect((await fixStep()).catalog).toHaveLength(base + 8);
  expect((await list()).catalog).toEqual({ max: 30, over: [] });

  configureSkills({ ...DEFAULTS, catalogMax: 5 });
  // 规则 8 刚被一步读过
  await su.query(
    `update node_runs set used_skill_versions = $2::jsonb, finished_at = now()
      where id = (select id from node_runs where workspace_id = $1 limit 1)`,
    [
      S.workspaceId,
      JSON.stringify([{ version_id: made[7]!.latest.id, name: '规则8', version_no: 1 }]),
    ],
  );
  const cut = names(await fixStep());
  expect(cut).toHaveLength(5);
  expect(cut).toContain('规则8');
  expect(cut.every((x) => x.startsWith('规则'))).toBe(true);
  // 节点挂的直接加载，不占目录的位置
  const mounted = await fixStep([made[6]!.id]);
  expect(mounted.rules.map((x) => x.name)).toContain('规则7');
  expect(mounted.catalog).toHaveLength(5);
  expect((await list()).catalog).toMatchObject({
    max: 5,
    over: [{ project_id: S.projectId, count: base + 8 }],
  });
});

it('发布时间：首次发布和每次发新版都写；用在哪和多久没用过现算', async () => {
  const at = async (id: string) =>
    (await su.query<{ at: Date | null }>('select published_at as at from skills where id=$1', [id]))
      .rows[0]!.at;
  const s = await make('新规范', { draft: true });
  expect(await at(s.id)).toBeNull();
  await rolloutSkill(db, S.userId, S.workspaceId, s.id, { rev: s.rev, projects: [] });
  const first = (await at(s.id))!;
  expect(first).toBeInstanceOf(Date);
  await addSkillVersion(db, S.userId, S.workspaceId, s.id, { body: '第二版' });
  expect((await at(s.id))!.getTime()).toBeGreaterThan(first.getTime());

  expect((await itemOf(s.id)).stale).toBe(false);
  await su.query(
    "update skills set published_at = now() - interval '61 days', created_at = now() - interval '61 days' where workspace_id = $1",
    [S.workspaceId],
  );
  const later = (await list()).items;
  expect(later.find((x) => x.id === s.id)).toMatchObject({ stale: true, last_used_at: null });
  // 内置的不提醒
  expect(later.filter((x) => x.provenance === 'official').some((x) => x.stale)).toBe(false);
  configureSkills({ ...DEFAULTS, staleDays: 90 });
  expect((await itemOf(s.id)).stale).toBe(false);
});

it('最近用过只看「多少天没用过」那段时间：以内的有时间、不算没用；更早的为空、算没用', async () => {
  const [fixed, triaged, scheduled] = [
    await make('修单照的'),
    await make('分诊照的'),
    await make('定时照的'),
  ];
  const all = [fixed, triaged, scheduled];
  await su.query(
    "update skills set published_at = now() - interval '100 days', created_at = now() - interval '100 days' where workspace_id = $1",
    [S.workspaceId],
  );
  const used = [{ version_id: fixed.latest.id, name: '修单照的', version_no: 1 }];
  /** 三处都是这么多天前用的 */
  const usedAgo = async (days: number) => {
    const at = new Date(Date.now() - days * 86_400_000);
    const c = await su.connect();
    try {
      // 只造用过的记录，所在的会话、动态和单子不造
      await c.query('begin; set local session_replication_role = replica');
      for (const x of ['schedule_fires', 'schedules', 'triage_results'])
        await c.query(`delete from ${x} where workspace_id = $1`, [S.workspaceId]);
      await c.query(
        `update node_runs set used_skill_versions = $2::jsonb, finished_at = $3
          where id = (select id from node_runs where workspace_id = $1 order by id limit 1)`,
        [S.workspaceId, JSON.stringify(used), at],
      );
      await c.query(
        `insert into triage_results (workspace_id, ticket_id, run_no, trigger, skill_id, started_at)
         values ($1, gen_random_uuid(), 1, 'created', $2, $3)`,
        [S.workspaceId, triaged.id, at],
      );
      await c.query(
        `with s as (
           insert into schedules (workspace_id, owner_user_id, agent_profile_id, session_id, title, prompt, rule, tool_scope, skill_id)
           values ($1, $2, gen_random_uuid(), gen_random_uuid(), '早报', '写早报', '{}', '{}', $3) returning id)
         insert into schedule_fires (workspace_id, schedule_id, planned_at, inbox_id)
         select $1, id, $4, gen_random_uuid() from s`,
        [S.workspaceId, S.userId, scheduled.id, at],
      );
      await c.query('commit');
    } finally {
      c.release();
    }
    const items = (await list()).items;
    return { at: at.toISOString(), items: all.map((s) => items.find((x) => x.id === s.id)!) };
  };
  const recent = await usedAgo(59);
  for (const x of recent.items) expect(x).toMatchObject({ stale: false, last_used_at: recent.at });
  const old = await usedAgo(61);
  for (const x of old.items) expect(x).toMatchObject({ stale: true, last_used_at: null });
});
