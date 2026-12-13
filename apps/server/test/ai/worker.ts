// 故障演练用的工作进程（`tsx worker.ts '<json 配置>'`）：用正式的认领、存储、收件箱和出口代码推进会话，模型是假的。
// 正式的 worker 循环在 AC2。一个进程同时带几个会话；配了故障点就在那里把自己杀掉或停住。
import {
  BACKGROUND_CONTEXT as ctx,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  PgStorage,
  type SessionTransaction,
} from '@cloudcraft/durable-session';
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  num,
  obj,
} from '@cloudcraft/durable-session/testing';
import type { AiEffectClass } from '@cloudcraft/core-protocol';
import { configureFaults } from '../../src/ai/faults.ts';
import { consumeInbox, queuedInbox } from '../../src/ai/inbox.ts';
import { OutletRefusedError, throughOutlet } from '../../src/ai/outlet.ts';
import {
  AiLeaseLostError,
  claimAiSession,
  releaseAiSession,
  renewAiSession,
  sessionTransaction,
  withAiSessionTx,
  type AiLeaseSettings,
  type AiSessionLease,
} from '../../src/ai/sessions.ts';
import { createDb } from '../../src/db/client.ts';

export interface WorkerConfig extends AiLeaseSettings {
  appUrl: string;
  name: string;
  slots: number;
  faults?: string;
}
/** 用户消息：假模型照它一步步调工具，单数步是不可逆的 charge，双数步是只读的 lookup */
export interface Script {
  steps: number;
}

const cfg = JSON.parse(process.argv[2]!) as WorkerConfig;
configureFaults(cfg.faults);
const db = createDb(cfg.appUrl, { max: cfg.slots + 3 });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log(cfg.name, ...a);

// 假模型：按已有的工具结果数决定下一步，所以崩溃后重问会得到同样的回答
const faux = fauxProvider({ tokensPerSecond: 2000 });
type Step = Extract<Parameters<typeof faux.setResponses>[0][number], (...a: never[]) => unknown>;
const step: Step = (context) => {
  faux.appendResponses([step]);
  const first = context.messages.find((m) => m.role === 'user')!;
  const text =
    typeof first.content === 'string'
      ? first.content
      : first.content.map((b) => ('text' in b ? b.text : '')).join('');
  const script = JSON.parse(text) as Script;
  const done = context.messages.filter((m) => m.role === 'toolResult').length;
  if (done >= script.steps) return fauxAssistantMessage([fauxText('完成')]);
  return fauxAssistantMessage(
    [fauxToolCall(done % 2 === 0 ? 'charge' : 'lookup', { step: done + 1 })],
    { stopReason: 'toolUse' },
  );
};
faux.setResponses([step]);
const models = createModels();
models.setProvider(faux.provider);

async function drive(lease: AiSessionLease) {
  const id = lease.durableSessionId;
  const tool = (name: string, effect: AiEffectClass) =>
    defineTool({
      name,
      description: name,
      parameters: obj({ step: num() }),
      replay: effect === 'irreversible' ? 'unsafe' : 'safe',
      async execute(args, api) {
        const callKey = String(api.taskId);
        await throughOutlet(
          db,
          { lease, callKey, sessionId, tool: { name, version: '1', effect }, args },
          async () => {
            await db.pool.query(
              'insert into test_effects (durable_session_id, call_key, tool, worker) values ($1, $2, $3, $4)',
              [id, callKey, name, cfg.name],
            );
            return { value: undefined };
          },
        ).catch((e: unknown) => {
          if (e instanceof OutletRefusedError) log('refused', e.answer, id);
          throw e;
        });
        return { output: [{ type: 'text', text: `${name} ok` }] };
      },
    });
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: 'drill',
      tools: [tool('charge', 'irreversible'), tool('lookup', 'read')],
    }),
  );

  // 每次记录提交都在同一事务里留下「谁、凭哪个令牌」，测试据此看有没有两个进程交错着写
  const base = sessionTransaction(db, lease, cfg);
  const transaction: SessionTransaction = (mode, fn) =>
    base(mode, async (c) => {
      const out = await fn(c);
      if (mode === 'commit')
        await c.query(
          'insert into test_commits (durable_session_id, token, worker) values ($1, $2, $3)',
          [id, lease.token, cfg.name],
        );
      return out;
    });
  const storage = await PgStorage.open(lease, transaction);
  let lost = false;
  let sessionId = '';
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      // 演练里同一个会话会被连着打断很多次，上限放宽，免得先撞上熔断
      settings: { retry: { enabled: true, maxRetries: 50, baseDelayMs: 50 }, restartLimit: 50 },
      onReport: (r) => {
        if (r.kind === 'storage_failed') lost = true;
        else log('report', r.kind, 'reason' in r ? r.reason : '', String(r.error).slice(0, 160));
      },
    },
    ctx,
  );
  const renewal = setInterval(() => {
    renewAiSession(db, lease, cfg.leaseMs).then(
      (ok) => (lost ||= !ok),
      () => {},
    );
  }, cfg.leaseMs / 3);
  try {
    const model = faux.getModel();
    const root = await harness.root(ctx, {
      agent: { model: { provider: model.provider, modelId: model.id } },
    });
    let resumed = false;
    for (let idle = 0; !lost; await wait(20)) {
      const inbox = await withAiSessionTx(db, lease, (tx) => queuedInbox(tx, id), cfg);
      sessionId ||= inbox[0]?.sessionId ?? (await sessionOf(lease));
      if (!resumed) harness.resume();
      resumed = true;
      for (const m of inbox) {
        await root.submit(
          {
            type: 'input',
            content: (m.payload as { text: string }).text,
            requestId: m.id,
            whenBusy: 'steer',
          },
          ctx,
        );
        await withAiSessionTx(db, lease, (tx) => consumeInbox(tx, m.id), cfg);
      }
      const wake = harness.wake();
      idle = wake.active || inbox.length > 0 ? 0 : idle + 1;
      if (idle < 3) continue;
      await harness.close(ctx);
      await releaseAiSession(db, lease, wake.at === undefined ? null : new Date(wake.at), cfg);
      return;
    }
  } finally {
    clearInterval(renewal);
    await harness.close(ctx).catch(() => {});
  }
}

const sessionOf = (lease: AiSessionLease) =>
  withAiSessionTx(
    db,
    lease,
    async (tx) => {
      const s = await tx.query.aiSessions.findFirst({
        where: (t, { eq }) => eq(t.durableSessionId, lease.durableSessionId),
      });
      return s!.id;
    },
    cfg,
  );

let running = 0;
process.on('unhandledRejection', (e) => log('UNHANDLED', e));
log('up', process.pid);
const parent = process.ppid;
// 启动它的测试没了就退出，免得混进下一次测试
while (process.ppid === parent) {
  const lease =
    running < cfg.slots
      ? await claimAiSession(db, { owner: cfg.name, workerVersion: 0, leaseMs: cfg.leaseMs }).catch(
          () => undefined,
        )
      : undefined;
  if (!lease) {
    await wait(30);
    continue;
  }
  running++;
  drive(lease)
    .catch((e: unknown) => {
      if (!(e instanceof AiLeaseLostError)) log('drive failed', e);
    })
    .finally(() => running--);
}
process.exit();
