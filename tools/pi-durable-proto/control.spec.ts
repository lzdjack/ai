/* eslint-disable @typescript-eslint/no-explicit-any -- 原型：pi-durable 的记录类型没有逐个写出，正式实现不沿用 */
// 停止、插话、分叉：产品已定的行为（06 §16.2 D7）在 pi-durable 上做不做得到。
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
  defineTool,
  Harness,
  hook,
  ToolTask,
} from '@earendil-works/pi-durable';
import { num, obj } from '@earendil-works/pi-schema';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { admin, app, newSession, reset } from './db.ts';
import { until, wait } from './lib.ts';
import { PgStorage } from './pg-storage.ts';

const root = admin();
const pool = app();
beforeAll(() => reset(root));
afterAll(async () => {
  await pool.end();
  await root.end();
});

const text = (m: any) =>
  typeof m.content === 'string' ? m.content : m.content.map((b: any) => b.text ?? '').join('');

async function open(answer: (users: any[], results: any[]) => any, tokensPerSecond?: number) {
  const s = await newSession(root);
  const faux = fauxProvider(tokensPerSecond ? { tokensPerSecond } : {});
  const step = (c: any) => {
    faux.appendResponses([step as never]);
    return answer(
      c.messages.filter((m: any) => m.role === 'user'),
      c.messages.filter((m: any) => m.role === 'toolResult'),
    );
  };
  faux.setResponses([step as never]);
  const models = createModels();
  models.setProvider(faux.provider);
  const ran: number[] = [];
  let aborted = 0;
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: 'c',
      tools: [
        defineTool({
          name: 'slow',
          description: 'slow',
          parameters: obj({ step: num() }),
          async execute({ step: n }, _api, context) {
            ran.push(n);
            for (let i = 0; i < 100 && !context.abortSignal?.aborted; i++) await wait(10);
            if (context.abortSignal?.aborted) {
              aborted = performance.now();
              throw new Error('被停止');
            }
            return { output: [{ type: 'text', text: `ok ${n}` }] };
          },
        }),
      ],
      hooks: [
        hook(ToolTask, {
          // 有没读到的插话，就不再开始同批剩下的工具
          async beforeTool() {
            const { rows } = await root.query(
              "select 1 from pd.submissions where session_id = $1 and status = 'queued' limit 1",
              [s.sessionId],
            );
            return rows.length > 0 ? { block: '因你插话，未执行' } : undefined;
          },
        }),
      ],
    }),
  );
  const storage = await PgStorage.open({ pool, ...s, leaseToken: 0 });
  const harness = await Harness.open(
    storage,
    { models, registry, settings: { toolExecution: 'sequential' } },
    ctx,
  );
  const conversation = await harness.root(ctx, {
    agent: { model: { provider: faux.getModel().provider, modelId: faux.getModel().id } },
  });
  const entries = async () =>
    (
      await root.query('select record from pd.entries where session_id = $1 order by id', [
        s.sessionId,
      ])
    ).rows.map((r) => r.record);
  return { s, harness, conversation, ran, entries, abortedAt: () => aborted };
}
const three = () =>
  fauxAssistantMessage(
    [1, 2, 3].map((n) => fauxToolCall('slow', { step: n })),
    { stopReason: 'toolUse' },
  );

it('插话：正在跑的工具跑完，同批没开始的跳过，模型随后读到插话', async () => {
  const o = await open((users, results) =>
    results.length === 0
      ? three()
      : fauxAssistantMessage([fauxText(`收到：${text(users.at(-1))}`)]),
  );
  await o.conversation.submit({ type: 'input', content: 'go' }, ctx);
  await until('第一个工具开始', async () => o.ran.length === 1);
  await o.conversation.submit({ type: 'input', content: '换个做法', whenBusy: 'steer' }, ctx);
  await o.harness.waitForIdle(ctx);
  expect(o.ran).toEqual([1]);
  const all = await o.entries();
  const skipped = all.filter(
    (e) => e.kind === 'pi.tool-result' && JSON.stringify(e).includes('因你插话，未执行'),
  );
  expect(skipped).toHaveLength(2);
  expect(JSON.stringify(all.at(-1))).toContain('收到：换个做法');
  await o.harness.close(ctx);
});

it('停止：工具 1 秒内收到信号，剩下的不再开始，会话能接着聊', async () => {
  const o = await open((users) =>
    users.length === 1 ? three() : fauxAssistantMessage([fauxText('继续聊')]),
  );
  await o.conversation.submit({ type: 'input', content: 'go' }, ctx);
  await until('第一个工具开始', async () => o.ran.length === 1);
  const t = performance.now();
  await o.conversation.abort(ctx);
  const total = performance.now() - t;
  expect(o.abortedAt() - t).toBeLessThan(1000);
  expect(total).toBeLessThan(1000);
  console.log(
    `停止工具：信号 ${Math.round(o.abortedAt() - t)} 毫秒，全部收尾 ${Math.round(total)} 毫秒`,
  );
  await wait(300);
  expect(o.ran).toEqual([1]);
  await o.conversation.submit({ type: 'input', content: '还在吗' }, ctx);
  await o.harness.waitForIdle(ctx);
  const all = await o.entries();
  const calls = all
    .filter((e) => e.kind === 'pi.assistant')
    .flatMap((e) => e.model[0].content.filter((b: any) => b.type === 'toolCall')).length;
  expect(all.filter((e) => e.kind === 'pi.tool-result')).toHaveLength(calls); // 调用和结果成对
  expect(JSON.stringify(all.at(-1))).toContain('继续聊');
  await o.harness.close(ctx);
});

it('停止正在输出的回答：1 秒内停，已经说出的部分留在记录里', async () => {
  const o = await open(() => fauxAssistantMessage([fauxText('一二三四五 '.repeat(500))]), 50);
  await o.conversation.submit({ type: 'input', content: 'go' }, ctx);
  await wait(1500);
  const t = performance.now();
  await o.conversation.abort(ctx);
  expect(performance.now() - t).toBeLessThan(1000);
  expect(JSON.stringify(await o.entries())).toContain('一二三四五');
  await o.harness.close(ctx);
});

it('分叉：新话题看得到分叉点之前的内容，两边互不影响', async () => {
  const o = await open((users) => fauxAssistantMessage([fauxText(`第 ${users.length} 句`)]));
  await o.conversation.submit({ type: 'input', content: 'a' }, ctx);
  await o.harness.waitForIdle(ctx);
  const at = (await o.entries()).at(-1).id;
  const fork = await o.conversation.fork(at, { ownership: { type: 'independent' } } as never, ctx);
  await fork.submit({ type: 'input', content: 'b' }, ctx);
  await fork.waitForIdle(ctx);
  const seen = async (c: any) =>
    (await c.entries({}, 50, undefined, ctx)).items.filter((e: any) => e.kind === 'pi.user').length;
  expect(await seen(fork)).toBe(2);
  expect(await seen(o.conversation)).toBe(1);
  await o.harness.close(ctx);
});
/* eslint-enable @typescript-eslint/no-explicit-any -- 与文件开头成对 */
