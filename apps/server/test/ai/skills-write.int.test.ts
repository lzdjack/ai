// 从链接读、新建、复制、改草稿：各过一遍共用的检查。另看：链接里的原文算外面来的；AI 改草稿不会盖掉它没读到的。
import type { SkillDetail } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { copy, create, editDraft, readLink } from '../../src/actions/skill/skills.ts';
import type { DemoSpace } from './action-bench.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([readLink, create, copy, editDraft]);

const LINK = 'http://code.test/team/rules.md';
const detail = async (s: DemoSpace, id: string) =>
  (await bench().call(s, s.userId, 'GET', `/skills/${id}`)).body as SkillDetail;
const say = (s: DemoSpace, a: Parameters<typeof checkActions>[0][number], args: object) =>
  bench().talk(s, s.userId, a, args as Record<string, unknown>);

it('链接里的原文：密码打码，读过以后这一回合算读过外面的内容；读不了的说清原因', async () => {
  const b = bench();
  const s = await b.demoSpace(readLink);
  expect(await say(s, readLink, { url: LINK })).toBeNull();
  const { rows } = await b.su.query<{ result: { text: string } }>(
    "select result from action_runs where workspace_id = $1 and action = 'skills.read_link'",
    [s.workspaceId],
  );
  expect(rows[0]!.result.text).toContain('先写测试');
  expect(rows[0]!.result.text).not.toContain('hunter2');
  const read = await b.su.query<{ taint_sources: string[] }>(
    "select taint_sources from ai_sessions where workspace_id = $1 and owner_user_id = $2 and kind = 'main'",
    [s.workspaceId, s.userId],
  );
  expect(read.rows).toEqual([{ taint_sources: ['files'] }]);
  for (const [url, no] of [
    ['http://other.test/team/rules.md', 'skill.link_unknown'],
    ['http://code.test/src/a.ts', 'skill.link_not_text'],
    ['http://code.test/team/none.md', 'skill.link_not_found'],
  ])
    expect(await say(s, readLink, { url })).toBe(no);
}, 60_000);

it('从链接新建：照原文存成草稿，记着从哪来；写内容和给链接只能选一种', async () => {
  const b = bench();
  const s = await b.demoSpace(create);
  expect(await say(s, create, { name: '团队规范', link: LINK })).toBeNull();
  const { rows } = await b.su.query<{ id: string }>(
    "select id from skills where workspace_id = $1 and name = '团队规范'",
    [s.workspaceId],
  );
  const d = await detail(s, rows[0]!.id);
  expect(d).toMatchObject({
    status: 'draft',
    provenance: 'imported',
    trust_tier: 'T2',
    origin: { via: 'link', file_name: 'rules.md', url: LINK },
  });
  expect(d.latest.body).toBe(
    '# 团队规范\n1. 先写测试。\n2. 改动里不留多余的文件。\n密码: ********\n',
  );
  expect(await say(s, create, { name: '都给', link: LINK, body: 'x' })).toBe('skill.body_or_link');
  expect(await say(s, create, { name: '都没给' })).toBe('skill.body_or_link');
  expect(await say(s, create, { name: '团队规范', body: 'x' })).toBe('skill.key_taken');
}, 60_000);

it('改草稿：接着现在的草稿改，没提到的留着；对不上原文、没变化、内置的都不改', async () => {
  const b = bench();
  const s = await b.demoSpace(editDraft);
  const id = s.picked.get('发版说明')!;
  const was = (await detail(s, id)).draft!;
  expect(await say(s, editDraft, { skill: '发版说明', add: '再写怎么退回。' })).toBeNull();
  const now = (await detail(s, id)).draft!;
  expect(now).toMatchObject({ name: was.name, description: was.description });
  expect(now.body).toBe(`${was.body}\n再写怎么退回。`);

  for (const [args, no] of [
    [{ skill: '发版说明', edits: [{ old: '没有这句', new: 'x' }] }, 'skill.text_not_found'],
    [{ skill: '发版说明', edits: [{ old: '写', new: 'x' }] }, 'skill.text_repeated'],
    [{ skill: '发版说明', edits: [{ old: now.body, new: '' }] }, 'skill.text_empty'],
    [{ skill: '发版说明', name: '发版说明' }, 'skill.nothing_changed'],
    [{ skill: '最小改动修复', add: 'x' }, 'skill.official_read_only'],
  ] as const)
    expect(await say(s, editDraft, args)).toBe(no);
  expect((await detail(s, id)).draft).toEqual(now);

  // 别的空间的技能，知道编号也碰不到
  const other = await b.demoSpace(editDraft);
  for (const a of [editDraft, copy])
    expect(await say(other, a, { skill: id, ...(a === editDraft ? { add: 'x' } : {}) })).toBe(
      'skill.not_found',
    );
}, 60_000);
