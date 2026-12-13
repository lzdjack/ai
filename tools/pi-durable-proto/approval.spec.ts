// 等审批时重启：停在审批上的会话不占进程，进程全杀光后批准仍能继续，副作用只发生一次。
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { admin, reset } from './db.ts';
import { ask, assertNoStrays, killAll, post, reports, startWorker, until, wait } from './lib.ts';

const root = admin();
const up = (env = {}) => startWorker(env);
beforeAll(() => {
  assertNoStrays();
  return reset(root);
});
afterEach(killAll);
afterAll(() => root.end());

type S = Awaited<ReturnType<typeof ask>>;
const one = async (sql: string, s: S) => (await root.query(sql, [s.sessionId])).rows[0];
const pays = async (s: S) =>
  (await one('select count(*)::int n from pd.effects where session_id = $1', s)).n;
const status = async (s: S) =>
  (await one('select status from pd.submissions where session_id = $1 order by id limit 1', s))
    ?.status;
const sleeping = (s: S) =>
  one(`select id::int from pd.tasks where session_id = $1 and status = 'sleeping'`, s);
const free = async (s: S) =>
  (await one('select lease_owner is null f from pd.sessions where session_id = $1', s)).f;
const result = async (s: S) =>
  (
    await one(
      `select record::text t from pd.entries where session_id = $1 and record->>'kind' = 'pi.tool-result'`,
      s,
    )
  ).t as string;
const done = (s: S) => until('会话跑完', async () => (await status(s)) === 'done');
const poke = (s: S) =>
  root.query('update pd.sessions set wake_at = clock_timestamp() where session_id = $1', [
    s.sessionId,
  ]);
async function parked() {
  const s = await ask(root, { steps: 1, tool: 'pay' });
  const task = await until('停在审批', () => sleeping(s));
  await until('还掉租约', () => free(s));
  return { s, task: task.id as number };
}

it('杀光进程、重启、再批准：批准前不执行，批准后只执行一次', async () => {
  up();
  const { s, task } = await parked();
  await killAll();
  assertNoStrays();
  expect(await pays(s)).toBe(0);
  up();
  const before = (await one('select lease_token::int n from pd.sessions where session_id = $1', s))
    .n;
  await poke(s); // 逼新进程打开这个会话，确认它只是继续等
  await until(
    '新进程接手过又还回去',
    async () =>
      (await one('select lease_token::int n from pd.sessions where session_id = $1', s)).n >
        before && (await free(s)),
  );
  expect(await pays(s)).toBe(0);
  expect((await sleeping(s)).id).toBe(task);
  await post(root, s, { type: 'signal', taskId: task, allow: true });
  await done(s);
  expect(await pays(s)).toBe(1);
});

it('没有任何进程时批准，重复批准三次：启动后只执行一次', async () => {
  up();
  const { s, task } = await parked();
  await killAll();
  assertNoStrays();
  for (let i = 0; i < 3; i++) await post(root, s, { type: 'signal', taskId: task, allow: true });
  up();
  up();
  await done(s);
  await wait(500);
  expect(await pays(s)).toBe(1);
});

it('拒绝：不执行，会话照常说完', async () => {
  up();
  const { s, task } = await parked();
  await post(root, s, { type: 'signal', taskId: task, allow: false });
  await done(s);
  expect(await pays(s)).toBe(0);
  expect(await result(s)).toContain('已拒绝');
});

it('过期：中途重启不重新计时，到点自动结束，之后再批准无效', async () => {
  const env = { APPROVAL_MS: '3000' };
  up(env);
  const { s, task } = await parked();
  const deadline = (await one('select wake_at from pd.sessions where session_id = $1', s))
    .wake_at as Date;
  await killAll();
  assertNoStrays();
  await wait(1500);
  up(env);
  await done(s);
  expect(Date.now() - deadline.getTime()).toBeGreaterThanOrEqual(0);
  expect(Date.now() - deadline.getTime()).toBeLessThan(1400);
  expect(await result(s)).toContain('审批已过期');
  await post(root, s, { type: 'signal', taskId: task, allow: true });
  await until(
    '信号处理完',
    async () =>
      (await one('select count(*)::int n from pd.inbox where session_id = $1', s)).n === 0,
  );
  expect(await pays(s)).toBe(0);
});

it('等审批时插话：旧审批卡作废，之后再批准无效', async () => {
  up();
  const { s, task } = await parked();
  await post(root, s, { type: 'interject', text: '先别付' });
  await done(s);
  await until(
    '回应插话',
    async () =>
      (
        await one(
          `select count(*)::int n from pd.entries where session_id = $1 and record::text like '%收到：先别付%'`,
          s,
        )
      ).n > 0,
  );
  await post(root, s, { type: 'signal', taskId: task, allow: true });
  await until(
    '信号处理完',
    async () =>
      (await one('select count(*)::int n from pd.inbox where session_id = $1', s)).n === 0,
  );
  expect(await pays(s)).toBe(0);
  expect(await result(s)).toContain('因插话作废');
});

it('以上全程没有未处理的异常', () => {
  expect(reports.filter((l) => /UNHANDLED|drive failed|report/.test(l))).toEqual([]);
});
