/* eslint-disable @typescript-eslint/no-explicit-any -- 原型：pi-durable 的记录类型没有逐个写出，正式实现不沿用 */
// 回合工作进程：认领到点的会话，用 pi-durable 推进，没活了就还回去。一个进程同时带多个会话。
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import {
  createRegistry,
  defineExtension,
  defineSignal,
  defineTool,
  Harness,
  hook,
  ToolTask,
} from '@earendil-works/pi-durable';
import { bool, num, obj, opt, str } from '@earendil-works/pi-schema';
import { app } from './db.ts';
import { LeaseLost, PgStorage } from './pg-storage.ts';

const ME = process.env.WORKER ?? 'w';
const TTL = Number(process.env.TTL ?? 1500);
const SLOTS = Number(process.env.SLOTS ?? 10);
const OUTLET = process.env.OUTLET !== '0'; // 0：关掉出口认领，看只靠 pi-durable 会怎样
const APPROVAL_MS = Number(process.env.APPROVAL_MS ?? 86_400_000);
const pool = app(SLOTS + 4);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log(ME, ...a);

// 假模型：按已有的工具结果数决定下一步，所以崩溃后重问会得到同样的回答
const faux = fauxProvider({ tokensPerSecond: Number(process.env.TPS ?? 400) });
const text = (m: any) =>
  typeof m.content === 'string' ? m.content : m.content.map((b: any) => b.text ?? '').join('');
const step = (context: any) => {
  faux.appendResponses([step]);
  const users = context.messages.filter((m: any) => m.role === 'user');
  const results = context.messages.filter((m: any) => m.role === 'toolResult');
  const script = JSON.parse(text(users[0]));
  const say = (t: string) => fauxAssistantMessage([fauxText(t)]);
  if (users.length > 1) return say(`收到：${text(users.at(-1))}`);
  if (script.answer) return say('字'.repeat(script.answer));
  const k = results.length;
  if (k >= script.steps) return say(`完成。最后结果：${text(results.at(-1))}`);
  const name = script.tool ?? (k % 2 === 0 ? 'charge' : 'lookup');
  return fauxAssistantMessage([fauxToolCall(name, { step: k + 1 })], { stopReason: 'toolUse' });
};
faux.setResponses([step as never]);
const models = createModels();
models.setProvider(faux.provider);

export const Approval = defineSignal({
  name: 'cc.approval',
  version: 1,
  schema: obj({ allow: bool(), reason: opt(str()) }),
});

/** 每个会话一份扩展：工具要带上本会话的租约令牌去出口 */
function extension(s: Session) {
  const effect = (name: string, replay: 'unsafe' | 'safe') =>
    defineTool({
      name,
      description: name,
      parameters: obj({ step: num() }),
      replay,
      async execute({ step: n }, api) {
        const key = `${n}:${api.taskId}`;
        if (OUTLET) {
          const { rows } = await pool.query('select pd.outlet_claim($1, $2, $3, $4) ok', [
            s.session_id,
            s.lease_token,
            key,
            replay === 'unsafe',
          ]);
          if (!rows[0].ok) throw new Error('出口拒绝：租约已换手或这次调用已经执行过');
        }
        await wait(20 + Math.random() * 80);
        await pool.query(
          'insert into pd.effects (session_id, call_key, tool, worker, stale) select $1, $2, $3, $4, lease_token <> $5 from pd.session_tokens where session_id = $1',
          [s.session_id, key, name, ME, s.lease_token],
        );
        await wait(20 + Math.random() * 80);
        return { output: [{ type: 'text', text: `${name} ${n} 已执行` }] };
      },
    });
  return defineExtension({
    name: 'proto',
    tools: [effect('charge', 'unsafe'), effect('lookup', 'safe'), effect('pay', 'unsafe')],
    hooks: [
      hook(ToolTask, {
        async beforeTool(call, api, context) {
          if (call.name !== 'pay') return undefined;
          const state = await api.readSignal(Approval, 'approval', context);
          const until = await api.memo('approval.until', api.now() + APPROVAL_MS, context);
          if (state === undefined) return { sleep: { signals: [Approval.key('approval')], until } };
          if (state.kind === 'expired') return { block: '审批已过期' };
          return state.value.allow ? undefined : { block: state.value.reason ?? '已拒绝' };
        },
      }),
    ],
  });
}

interface Session {
  session_id: string;
  workspace_id: string;
  lease_token: number;
}
const tx = async <T>(
  s: Session,
  fn: (q: (sql: string, ...p: unknown[]) => Promise<any[]>) => Promise<T>,
) => {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('app.workspace_id', $1, true)", [s.workspace_id]);
    const r = await fn(async (sql, ...p) => (await c.query(sql, p)).rows);
    await c.query('commit');
    c.release();
    return r;
  } catch (e) {
    c.release(true);
    throw e;
  }
};

async function drive(s: Session) {
  const storage = await PgStorage.open({
    pool,
    sessionId: s.session_id,
    workspaceId: s.workspace_id,
    leaseToken: s.lease_token,
  });
  const registry = createRegistry();
  registry.install(extension(s));
  let lost = false;
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      settings: {
        retry: { enabled: true, maxRetries: Number(process.env.RETRIES ?? 3), baseDelayMs: 100 },
        restartLimit: Number(process.env.RESTARTS ?? 5),
      },
      onReport: (r) => {
        if (r.kind === 'storage_failed') lost = true;
        else
          log(
            'report',
            r.kind,
            (r as any).reason ?? '',
            String((r as any).error ?? '').slice(0, 200),
          );
      },
    },
    ctx,
  );
  const renew = setInterval(() => {
    tx(s, (q) =>
      q(
        `update pd.sessions set lease_expires_at = clock_timestamp() + $3 * interval '1 ms'
      where session_id = $1 and lease_token = $2 returning 1`,
        s.session_id,
        s.lease_token,
        TTL,
      ),
    ).then(
      (r) => {
        if (r.length === 0) lost = true;
      },
      () => {},
    );
  }, TTL / 3);
  try {
    const root = await harness.root(ctx, {
      agent: { model: { provider: faux.getModel().provider, modelId: faux.getModel().id } },
    });
    harness.resume();
    let idle = 0;
    while (!lost) {
      const rows = await tx(s, (q) =>
        q('select id, payload from pd.inbox where session_id = $1 order by id', s.session_id),
      );
      for (const { id, payload: p } of rows) {
        // 处理完才删；中间崩了会再来一遍，靠 requestId 和「信号只收一次」去重
        if (p.type !== 'signal')
          await root.submit(
            { type: 'input', content: p.text, requestId: `inbox-${id}`, whenBusy: 'steer' },
            ctx,
          );
        const targets: number[] = p.type === 'signal' ? [p.taskId] : [];
        if (p.type === 'interject')
          // 插话：发过的审批卡全部作废。不能按 sleeping 找：会话刚被接手时任务会短暂变成 running
          for (const t of await tx(s, (q) =>
            q(
              "select id from pd.tasks where session_id = $1 and record->'memos'->>'approval.until' is not null",
              s.session_id,
            ),
          ))
            targets.push(Number(t.id));
        const value =
          p.type === 'signal' ? { allow: p.allow } : { allow: false, reason: '因插话作废' };
        for (const t of targets)
          log('signal', t, await harness.signal(t as never, Approval, 'approval', value, ctx));
        await tx(s, (q) => q('delete from pd.inbox where id = $1', id));
      }
      const wake = harness.wake();
      idle = wake.active || rows.length > 0 ? 0 : idle + 1;
      if (idle >= 3) {
        // 先停下自己的活，再还租约；锁住会话行之后再看一次收件箱，免得刚到的消息没人管
        await harness.close(ctx);
        await tx(s, async (q) => {
          await q('select 1 from pd.sessions where session_id = $1 for update', s.session_id);
          const [{ n }] = await q(
            'select count(*)::int n from pd.inbox where session_id = $1',
            s.session_id,
          );
          await q(
            `update pd.sessions set lease_expires_at = null, lease_owner = null, wake_at = $3 where session_id = $1 and lease_token = $2`,
            s.session_id,
            s.lease_token,
            n > 0 ? new Date() : wake.at === undefined ? null : new Date(wake.at),
          );
        });
        break;
      }
      await wait(50);
    }
    if (lost) log('lost', s.session_id.slice(0, 8));
  } finally {
    clearInterval(renew);
    await harness.close(ctx).catch(() => {});
  }
}

let running = 0;
process.on('unhandledRejection', (e) => log('UNHANDLED', e));
pool.on('error', () => {});
// 借出去的连接被数据库断开时（冻结太久）只让那次查询失败，不让进程崩
pool.on('connect', (c) => c.on('error', () => {}));
log('up', process.pid);
const parent = process.ppid;
for (;;) {
  if (process.ppid !== parent) process.exit(); // 启动它的脚本没了就退出，免得混进下一次测试
  const s =
    running < SLOTS
      ? (await pool.query('select * from pd.claim($1, $2)', [ME, TTL]).catch(() => ({ rows: [] })))
          .rows[0]
      : undefined;
  if (!s) {
    await wait(50);
    continue;
  }
  running++;
  drive({ ...s, lease_token: Number(s.lease_token) })
    .catch((e) => {
      if (!(e instanceof LeaseLost)) log('drive failed', String(e?.cause ?? e).slice(0, 200));
    })
    .finally(() => running--);
}
/* eslint-enable @typescript-eslint/no-explicit-any -- 与文件开头成对 */
