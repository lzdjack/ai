/* eslint-disable @typescript-eslint/no-explicit-any -- 原型：pi-durable 的记录类型没有逐个写出，正式实现不沿用 */
// 写库开销：一步工具调用几次提交、每次多久；流式输出写多少；一个进程带多少会话。
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import { createRegistry, defineExtension, defineTool, Harness } from '@earendil-works/pi-durable';
import { num, obj } from '@earendil-works/pi-schema';
import { admin, app, newSession, reset } from './db.ts';
import { PgStorage } from './pg-storage.ts';

const root = admin();
await reset(root);
const pool = app(20);
const registry = createRegistry();
registry.install(
  defineExtension({
    name: 'm',
    tools: [
      defineTool({
        name: 'noop',
        description: 'noop',
        parameters: obj({ step: num() }),
        replay: 'safe',
        async execute() {
          return { output: [{ type: 'text', text: 'ok' }] };
        },
      }),
    ],
  }),
);
const pct = (a: number[], p: number) =>
  Number(
    [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]!.toFixed(1),
  );

async function run(sessions: number, steps: number, answer: number, tokensPerSecond?: number) {
  const faux = fauxProvider(tokensPerSecond ? { tokensPerSecond } : {});
  const step = (context: any) => {
    faux.appendResponses([step as never]);
    const k = context.messages.filter((m: any) => m.role === 'toolResult').length;
    return k < steps
      ? fauxAssistantMessage([fauxToolCall('noop', { step: k })], { stopReason: 'toolUse' })
      : fauxAssistantMessage([fauxText('word '.repeat(answer))]);
  };
  faux.setResponses([step as never]);
  const models = createModels();
  models.setProvider(faux.provider);
  const wal = async () =>
    Number((await root.query("select pg_wal_lsn_diff(pg_current_wal_lsn(), '0/0') n")).rows[0].n);
  const opened = await Promise.all(
    Array.from({ length: sessions }, async () => {
      const storage = await PgStorage.open({ pool, ...(await newSession(root)), leaseToken: 0 });
      const harness = await Harness.open(storage, { models, registry }, ctx);
      const conversation = await harness.root(ctx, {
        agent: { model: { provider: faux.getModel().provider, modelId: faux.getModel().id } },
      });
      harness.resume();
      return { storage, harness, conversation, before: storage.commitMs.length };
    }),
  );
  const w0 = await wal();
  const t0 = performance.now();
  await Promise.all(
    opened.map(async (o) => {
      await o.conversation.submit({ type: 'input', content: 'go' }, ctx);
      await o.harness.waitForIdle(ctx);
    }),
  );
  const ms = performance.now() - t0;
  const wrote = (await wal()) - w0;
  await Promise.all(opened.map((o) => o.harness.close(ctx)));
  const commits = opened.flatMap((o) => o.storage.commitMs.slice(o.before));
  return {
    会话数: sessions,
    工具步数: steps,
    回答词数: answer,
    总耗时秒: Number((ms / 1000).toFixed(1)),
    每会话提交次数: commits.length / sessions,
    提交p50毫秒: pct(commits, 0.5),
    提交p95毫秒: pct(commits, 0.95),
    每会话WAL千字节: Math.round(wrote / 1024 / sessions),
    进程内存兆: Math.round(process.memoryUsage().rss / 1048576),
  };
}
const rows = [
  await run(1, 0, 1),
  await run(1, 20, 1),
  await run(1, 0, 1000, 100),
  await run(50, 20, 1),
  await run(200, 0, 300, 60),
];
console.log(JSON.stringify(rows, null, 1));
await pool.end();
await root.end();
/* eslint-enable @typescript-eslint/no-explicit-any -- 与文件开头成对 */
