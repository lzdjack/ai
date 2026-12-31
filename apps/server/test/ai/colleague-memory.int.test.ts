// AI 同事的记忆和要求：过一遍共用的检查；记的时候读没读过外面的内容，决定要不要等本人确认；要求只收他的原话；
// 没打开「用我的记忆」的钥匙，找不到也做不了这几件。
import { expect, it } from 'vitest';
import { addRule, deleteRule, editRule } from '../../src/actions/colleague/rules.ts';
import { confirmed, editMemory, forget, remember } from '../../src/actions/colleague/memory.ts';
import { checkActions, useBench } from './action-checks.ts';
import { saidAt } from './colleague-bench.ts';

const bench = useBench();
checkActions([remember, editMemory, confirmed, forget, addRule, editRule, deleteRule]);

it('记忆：说的地方找不到就说有哪些；像密码的不收；记了什么不进操作记录；后来又改过的不撤', async () => {
  const b = bench();
  const s = await b.demoSpace(remember);
  const say = (args: object) => b.talk(s, s.userId, remember, args as never);
  expect(await say({ text: '导出走异步任务', about: '火星' })).toBe('request.place_unavailable');
  expect(await say({ text: '测试库密码是 Passw0rd-9x8y7z6w5v' })).toBe('lesson.text_invalid');
  expect(await say({ text: '导出走异步任务', about: '商城' })).toBeNull();
  const { rows } = await b.su.query<{ id: string; share: string; project_id: string }>(
    'select id, share, project_id from memory_items where workspace_id = $1',
    [s.workspaceId],
  );
  expect(rows).toEqual([{ id: rows[0]!.id, share: 'suggested', project_id: s.projectId }]);
  const kept = await b.su.query('select result from action_runs where workspace_id = $1', [
    s.workspaceId,
  ]);
  expect(JSON.stringify(kept.rows)).not.toContain('导出');

  const [run] = await b.runs(s);
  const change = { memory: rows[0]!.id, text: '导出走后台任务' };
  expect(await b.talk(s, s.userId, editMemory, change)).toBeNull();
  expect(await b.undo(s, s.userId, run!.id)).toBe('action.changed_since');
  // 确认过的不用再确认；别人的找不到
  expect(await b.talk(s, s.userId, confirmed, { memory: '后台任务' })).toBe('memory.not_pending');
  expect(await b.talk(s, s.viewer, forget, { memory: '后台任务' })).toBe('memory.named_not_found');
}, 60_000);

it('要求：不是他说的话不收，过去的时间不收；改过的能撤回到加的时候', async () => {
  const b = bench();
  const s = await b.demoSpace(addRule);
  const add = (args: object) =>
    b.rerun(s, addRule, args as never, crypto.randomUUID(), 'found', null);
  const words = { text: '以后都用表格列单子', scope: 'user' };
  // 页面上点的那句话里没有这几个字
  const page = await b.call(s, s.userId, 'POST', '/ai/constraints', {
    body: {
      ...words,
      text: '以后都删库',
      ...saidAt.get(s.workspaceId),
    },
  });
  expect(b.refusal(page)).toBe('ai.not_your_words');
  expect((await add({ ...words, expires_at: '2020-01-01T00:00:00Z' })).text).toContain(
    'constraint.past',
  );
  expect((await add(words)).text).toContain('Done');
  const edit = { rule: '用表格列单子', scope: 'session' };
  expect(await b.talk(s, s.userId, editRule, edit)).toBeNull();
  const [added, edited] = await b.runs(s);
  expect(await b.undo(s, s.userId, added!.id)).toBe('action.changed_since');
  expect(await b.undo(s, s.userId, edited!.id)).toBeNull();
  expect(await b.undo(s, s.userId, added!.id)).toBeNull();
  expect(await b.nowOf(s, addRule)).toEqual([]);
}, 60_000);

it('给别的 AI 用的钥匙没打开「用我的记忆」：找不到这几件，直接点名也做不了；打开了就能', async () => {
  const b = bench();
  const s = await b.demoSpace(forget);
  const args = { memory: '负责审批中心' };
  const keyed = async (use_memory: boolean) => {
    const { key } = await b.newKey(s, s.userId, {
      use: 'my_ai',
      use_memory,
      no_ask: ['colleague.forget'],
    });
    return (await b.sdk(key, forget, args, { as: 'found' })).refused;
  };
  await expect(keyed(false)).rejects.toThrow('may not do this');
  expect(await b.runs(s)).toEqual([]);
  expect(await keyed(true)).toBeNull();
}, 60_000);
