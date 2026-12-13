/* eslint-disable @typescript-eslint/no-explicit-any -- 原型：pi-durable 的记录类型没有逐个写出，正式实现不沿用 */
// 随机杀进程、冻结进程，同时让一批会话各跑若干步；最后核对副作用有没有重复、会话有没有都跑完。
import { admin, reset } from './db.ts';
import { ask, assertNoStrays, killAll, reports, startWorker, until, wait } from './lib.ts';

const SESSIONS = Number(process.env.SESSIONS ?? 30);
const STEPS = Number(process.env.STEPS ?? 8);
assertNoStrays();
const root = admin();
await reset(root);
for (let i = 0; i < SESSIONS; i++) await ask(root, { steps: STEPS });

const env = { RETRIES: process.env.RETRIES ?? '50', RESTARTS: process.env.RESTARTS ?? '50' };
const workers = Array.from({ length: 3 }, () => startWorker(env));
const t0 = Date.now();
let kills = 0;
let freezes = 0;
let finished = false;
const chaos = (async () => {
  while (!finished) {
    await wait(200 + Math.random() * 500);
    const i = Math.floor(Math.random() * workers.length);
    if (Math.random() < 0.6) {
      workers[i]!.kill('SIGKILL');
      workers[i] = startWorker(env);
      kills++;
    } else {
      // 冻住超过租约，让别人接手，再放它醒来
      const p = workers[i]!;
      workers[i] = startWorker(env);
      p.kill('SIGSTOP');
      freezes++;
      setTimeout(() => p.kill('SIGCONT'), 2500 + Math.random() * 1500);
      setTimeout(() => p.kill('SIGKILL'), 7000);
    }
  }
})();
const settled = async () =>
  (
    await root.query(
      `select count(*)::int n from pd.submissions where status in ('done', 'unanswered')`,
    )
  ).rows[0].n;
let error: unknown;
await until(
  '全部会话跑完',
  async () => (await settled()) === SESSIONS,
  Number(process.env.LIMIT ?? 240_000),
).catch((e) => (error = e));
finished = true;
await chaos;
await wait(4500); // 让被冻住的进程都醒来，看它们会不会补做
const q = async (sql: string) => (await root.query(sql)).rows;
console.log(
  JSON.stringify(
    {
      error: error && String(error),
      outlet: process.env.OUTLET !== '0',
      seconds: Math.round((Date.now() - t0) / 1000),
      kills,
      freezes,
      submissions: await q('select status, count(*)::int n from pd.submissions group by 1'),
      effects: await q(
        'select tool, count(*)::int n, count(distinct (session_id, call_key))::int calls from pd.effects group by 1 order by 1',
      ),
      duplicated: await q(
        'select tool, count(*)::int calls from (select tool, session_id, call_key from pd.effects group by 1, 2, 3 having count(*) > 1) x group by 1',
      ),
      staleEffects: await q('select tool, count(*)::int n from pd.effects where stale group by 1'),
      // 逐条对账：模型看到的结果 × 外部是否真的执行过
      ledger:
        await q(`with r as (select e.session_id, e.record->>'byTaskId' task, e.record::text t from pd.entries e where e.record->>'kind' = 'pi.tool-result'),
    x as (select r.*, (select min(f.tool) from pd.effects f where f.session_id = r.session_id and f.call_key like '%:' || r.task) tool from r)
    select case when t like '%已执行"%' then '成功' when t like '%"interrupted"%' then '中断，结果不确定' when t like '%出口拒绝%' then '出口拒绝' else '其他：' || left(t, 400) end "模型看到",
      tool is not null "外部执行过", count(*)::int n from x group by 1, 2 order by 1, 2`),
      toolResults: await q(
        `select record->>'kind' kind, count(*)::int n from pd.entries group by 1 order by 1`,
      ),
      takeovers: (await q('select sum(lease_token)::int n from pd.sessions'))[0].n,
      reports: Object.entries(
        reports.reduce((a: any, l) => {
          const k = l
            .replace(/^w\d+ /, '')
            .replace(/[0-9a-f]{8}$|\d+/g, '')
            .slice(0, 90);
          a[k] = (a[k] ?? 0) + 1;
          return a;
        }, {}),
      ),
    },
    null,
    1,
  ),
);
await killAll();
assertNoStrays();
await root.end();
process.exit(0);
/* eslint-enable @typescript-eslint/no-explicit-any -- 与文件开头成对 */
